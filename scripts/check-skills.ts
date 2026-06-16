// `pnpm check:skills` — deterministic validation of the Phase 13 skills surface.
// Mirrors check-schema.ts: no test framework, no model key, throwaway temp dirs.
// Covers the registry's frontmatter parse + broken-package skip, both skill tools
// (path confinement, input validation, the real builder end-to-end through
// task_skill_run), plan-prompt gating both ways, the artifact accessor + HTTP
// route, and the vault-commit gate that keeps artifacts/ out of undo/history.
// The model-driven flow (plan turn → skill read → spec → run) is the live E2E.

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failures = 0;
function check(label: string, cond: boolean): void {
  process.stdout.write(`${cond ? "  ok  " : "FAIL  "}${label}\n`);
  if (!cond) failures++;
}

async function main(): Promise<void> {
  const ws = await mkdtemp(join(tmpdir(), "wikinest-skills-"));
  process.env.WIKI_WORKSPACE = ws;

  // Import after WIKI_WORKSPACE is set so vaults resolve into the temp container.
  const { loadSkills } = await import("../src/skills/registry.js");
  const { skillReadTool } = await import("../src/agent/tools/skillRead.js");
  const { skillRunTool } = await import("../src/agent/tools/skillRun.js");
  const { planSystemPrompt } = await import("../src/agent/systemPrompt.js");
  const { FileState } = await import("../src/agent/fileState.js");
  const { ensureTopicVault } = await import("../src/workspace.js");
  const { ensureRepo, commitOperation } = await import("../src/git/repo.js");
  const core = await import("../src/api/core.js");
  const { startServer } = await import("../src/api/server.js");
  type Ctx = import("../src/agent/tools/types.js").ToolContext;

  const signal = new AbortController().signal;

  try {
    // --- registry: the real package ---
    const skills = await loadSkills();
    const tp = skills.find((s) => s.name === "travel-planner");
    check("loadSkills finds travel-planner", !!tp);
    check("description is the frontmatter trigger text", !!tp && /itinerary/i.test(tp.description));
    check("folded (>-) description joins to one line", !!tp && !tp.description.includes("\n"));

    // --- registry: broken package skipped, missing dir empty ---
    const fakeRoot = await mkdtemp(join(tmpdir(), "wikinest-skdir-"));
    await mkdir(join(fakeRoot, "broken"));
    await writeFile(join(fakeRoot, "broken", "SKILL.md"), "no frontmatter here\n", "utf8");
    await mkdir(join(fakeRoot, "good"));
    await writeFile(join(fakeRoot, "good", "SKILL.md"), "---\nname: good\ndescription: a good one\n---\nBody.\n", "utf8");
    process.env.WIKI_SKILLS_DIR = fakeRoot;
    const scanned = await loadSkills();
    check("unparseable package skipped, good one kept", scanned.length === 1 && scanned[0].name === "good");
    process.env.WIKI_SKILLS_DIR = join(fakeRoot, "nope");
    check("missing skills dir → empty list", (await loadSkills()).length === 0);
    delete process.env.WIKI_SKILLS_DIR;
    await rm(fakeRoot, { recursive: true, force: true });

    // --- task_skill_read ---
    const root = await ensureTopicVault("skills-check");
    const ctx: Ctx = { root, fileState: new FileState(), writesAllowed: false, skills, artifacts: [] };
    const readDefault = await skillReadTool.call({ skill: "travel-planner" }, ctx, signal);
    check("default read returns SKILL.md", !readDefault.isError && readDefault.content.includes("# Travel Planner"));
    const readRef = await skillReadTool.call({ skill: "travel-planner", file: "references/themes.md" }, ctx, signal);
    check("reference file readable", !readRef.isError && /sakura/i.test(readRef.content));
    const readEsc = await skillReadTool.call({ skill: "travel-planner", file: "../../package.json" }, ctx, signal);
    check("traversal rejected", readEsc.isError);
    const readAbs = await skillReadTool.call({ skill: "travel-planner", file: "/etc/hosts" }, ctx, signal);
    check("absolute path rejected", readAbs.isError);
    const readUnknown = await skillReadTool.call({ skill: "nope" }, ctx, signal);
    check("unknown skill is a tool error naming the available ones", readUnknown.isError && readUnknown.content.includes("travel-planner"));

    // --- task_skill_run: validation rejects before any subprocess ---
    const v = (input: unknown) => skillRunTool.validateInput(input, ctx);
    check("script with a path is invalid", !(await v({ skill: "x", script: "../evil.py", spec: "{}" })).valid);
    check("malformed spec JSON is invalid", !(await v({ skill: "x", script: "a.py", spec: "{ nope" })).valid);
    check("spec as inline object is accepted", (await v({ skill: "x", script: "a.py", spec: { days: [] } })).valid);
    const runUnknown = await skillRunTool.call({ skill: "nope", script: "a.py", spec: "{}" }, ctx, signal);
    check("unknown skill is a tool error", runUnknown.isError);
    const runNoScript = await skillRunTool.call({ skill: "travel-planner", script: "missing.py", spec: "{}" }, ctx, signal);
    check("unknown script is a tool error", runNoScript.isError && runNoScript.content.includes("missing.py"));

    // --- task_skill_run: the real builder, end to end ---
    const spec = {
      title: "Check Trip",
      theme: "forest",
      columns: [
        { key: "time", label: "Time", width: 14 },
        { key: "loc", label: "Place", width: 30 },
      ],
      days: [{ label: "DAY - 1", rows: [{ cells: { time: "09:00", loc: "Somewhere" } }] }],
    };
    const run = await skillRunTool.call(
      { skill: "travel-planner", script: "build_itinerary.py", spec: JSON.stringify(spec), filename: "check trip.xlsx" },
      ctx,
      signal,
    );
    check("builder run succeeds", !run.isError);
    check("artifact recorded on ctx", (ctx.artifacts ?? []).length === 1);
    const art = (ctx.artifacts ?? [])[0];
    check("display name keeps the model's filename", art?.name === "check trip.xlsx");
    check("id is one safe ascii segment", !!art && /^[\w-]+\.xlsx$/.test(art.id));
    const bytes = await readFile(join(root, "artifacts", art.id));
    check("artifact is a real xlsx (zip magic)", bytes[0] === 0x50 && bytes[1] === 0x4b);
    const runBad = await skillRunTool.call(
      { skill: "travel-planner", script: "build_itinerary.py", spec: JSON.stringify({ title: "x" }) },
      ctx,
      signal,
    );
    check("script failure surfaces stderr as a tool error", runBad.isError && runBad.content.includes("exit"));

    // --- plan-prompt gating ---
    const bare = planSystemPrompt({});
    check("no skills → prompt has no skills section", !bare.includes("SKILLS") && !bare.includes("task_skill"));
    check("no skills ≡ empty skills (byte-identical)", bare === planSystemPrompt({ skills: [] }));
    const withSkills = planSystemPrompt({ skills: [{ name: "travel-planner", description: "Make xlsx." }] });
    check("skills section lists the package", withSkills.includes("`travel-planner`: Make xlsx."));
    check("skills section teaches the two-step protocol", withSkills.includes("task_skill_read") && withSkills.includes("task_skill_run"));

    // --- artifact accessor + HTTP route ---
    check("artifactFile resolves a real artifact", (await core.artifactFile("skills-check", art.id)) !== null);
    check("traversal id → null", (await core.artifactFile("skills-check", "../wiki/index.md")) === null);
    check("dotfile id → null", (await core.artifactFile("skills-check", ".hidden")) === null);
    check("missing id → null", (await core.artifactFile("skills-check", "nope.xlsx")) === null);

    const port = 8989;
    const server = await startServer(port);
    try {
      const good = await fetch(`http://localhost:${port}/api/artifact?topic=skills-check&id=${encodeURIComponent(art.id)}`);
      check("route serves the artifact", good.status === 200);
      check("route sets the xlsx content type", (good.headers.get("content-type") ?? "").includes("spreadsheetml"));
      check("route serves as attachment", (good.headers.get("content-disposition") ?? "").startsWith("attachment"));
      check("route body is the file", (await good.arrayBuffer()).byteLength === bytes.length);
      const missing = await fetch(`http://localhost:${port}/api/artifact?topic=skills-check&id=nope.xlsx`);
      check("missing artifact → 404", missing.status === 404);
      const noId = await fetch(`http://localhost:${port}/api/artifact?topic=skills-check`);
      check("missing id → 400", noId.status === 400);
    } finally {
      server.close();
    }

    // --- vault commits never see artifacts/ ---
    const repo = await ensureRepo(root);
    await writeFile(join(root, "wiki", "Note.md"), "# Note\n", "utf8");
    const commit = await commitOperation(repo, "test: note beside artifacts");
    check("commit includes wiki content", !!commit && commit.touched.includes("wiki/Note.md"));
    check("commit excludes artifacts/", !!commit && !commit.touched.some((p) => p.startsWith("artifacts/")));
  } finally {
    await rm(ws, { recursive: true, force: true });
  }

  process.stdout.write(failures === 0 ? "\nAll skills checks passed.\n" : `\n${failures} check(s) FAILED.\n`);
  if (failures > 0) process.exitCode = 1;
}

await main();
