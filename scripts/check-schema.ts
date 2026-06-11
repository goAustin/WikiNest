// `pnpm check:schema` — deterministic validation of the Phase 7 per-topic schema
// surface. Mirrors check-api.ts: no test framework, no model/API key, a throwaway
// temp workspace. Covers readSchema's tolerant read (missing/corrupt/normalized),
// schema-driven classification through listPages, eager provisioning via createTopic,
// and recategorize's same-taxonomy no-op. The model-driven re-categorization pass
// itself is exercised manually (it needs a live key).

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failures = 0;
function check(label: string, cond: boolean): void {
  process.stdout.write(`${cond ? "  ok  " : "FAIL  "}${label}\n`);
  if (!cond) failures++;
}

async function main(): Promise<void> {
  const ws = await mkdtemp(join(tmpdir(), "llm-wiki-schema-"));
  process.env.WIKI_WORKSPACE = ws;

  // Import after WIKI_WORKSPACE is set so vaults resolve into the temp container.
  const { readSchema, writeSchema, templateById, TEMPLATES } = await import("../src/api/schema.js");
  const core = await import("../src/api/core.js");
  const { recategorize } = await import("../src/ops/recategorize.js");
  const { ensureTopicVault } = await import("../src/workspace.js");

  try {
    // --- templates ---
    check("three built-in templates", TEMPLATES.length === 3);
    check("every template keeps the summary type", TEMPLATES.every((t) => t.types.some((x) => x.id === "summary")));
    check("unknown template id falls back to knowledge", templateById("nope").id === "knowledge");

    // --- readSchema: tolerant read ---
    const bare = await mkdtemp(join(tmpdir(), "llm-wiki-vault-"));
    const missing = await readSchema(bare);
    check("missing schema.json → knowledge fallback", missing.types.some((t) => t.id === "entity"));
    await writeFile(join(bare, "schema.json"), "{ not json", "utf8");
    const corrupt = await readSchema(bare);
    check("corrupt schema.json → knowledge fallback", corrupt.types.some((t) => t.id === "concept"));
    await writeSchema(bare, { types: [{ id: "location", label: "Locations", rule: "a place" }] });
    const noSummary = await readSchema(bare);
    check("dropped summary type is re-added on read", noSummary.types.some((t) => t.id === "summary"));
    await writeFile(
      join(bare, "schema.json"),
      JSON.stringify({ types: [{ id: "Bad Id!", label: "X", rule: "r" }, { id: "cuisine", label: "Cuisine", rule: "food" }] }),
      "utf8",
    );
    const normalized = await readSchema(bare);
    check("malformed type ids are dropped", !normalized.types.some((t) => t.id === "Bad Id!"));
    check("valid types survive normalization", normalized.types.some((t) => t.id === "cuisine"));
    await rm(bare, { recursive: true, force: true });

    // --- classification through listPages, against a custom schema ---
    const dir = await ensureTopicVault("schema-check");
    await writeSchema(dir, { types: templateById("travel").types });
    await writeFile(join(dir, "wiki", "Granada.md"), "# Granada\n\n**Type:** Location\n\nA city.\n", "utf8");
    await writeFile(join(dir, "wiki", "Mystery.md"), "# Mystery\n\n**Type:** Widget\n\nUnknown type.\n", "utf8");
    await mkdir(join(dir, "wiki", "plans"), { recursive: true });
    await writeFile(join(dir, "wiki", "plans", "Trip.md"), "# Trip\n\n**Type:** Plan\n\n## Day 1 — go\n", "utf8");
    const { pages, types } = await core.listPages("schema-check");
    check("listPages returns the topic's types", types.some((t) => t.id === "attraction"));
    check('custom type line classifies to its id ("location")', pages.find((p) => p.path === "wiki/Granada.md")?.kind === "location");
    check('unknown type falls back to "page"', pages.find((p) => p.path === "wiki/Mystery.md")?.kind === "page");
    check('plans/ stays engine kind "plan"', pages.find((p) => p.path === "wiki/plans/Trip.md")?.kind === "plan");
    check('old-vocabulary type is NOT its kind under the travel schema ("entity" → "page")', (await (async () => {
      await writeFile(join(dir, "wiki", "Old.md"), "# Old\n\n**Type:** Entity\n\nPre-switch page.\n", "utf8");
      const relisted = await core.listPages("schema-check");
      return relisted.pages.find((p) => p.path === "wiki/Old.md")?.kind;
    })()) === "page");

    // --- createTopic: eager provisioning, established vaults untouched ---
    const created = await core.createTopic("schema-check-create", "travel");
    check("createTopic returns the template's types", created.types.some((t) => t.id === "cuisine"));
    const again = await core.createTopic("schema-check-create", "message-log");
    check("createTopic on an established vault keeps its schema", again.types.some((t) => t.id === "cuisine"));

    // --- recategorize: same-taxonomy switch is a no-op before any model call ---
    const noop = await recategorize({
      types: templateById("travel").types,
      workspaceRoot: await ensureTopicVault("schema-check-create"),
      signal: new AbortController().signal,
    });
    check("recategorize to the same taxonomy → no-op", !noop.committed && noop.terminal === "end_turn");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }

  process.stdout.write(`\n${failures === 0 ? "All schema checks passed." : `${failures} check(s) FAILED.`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
