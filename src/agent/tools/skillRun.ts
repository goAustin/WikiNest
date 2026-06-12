// task_skill_run — execute one bundled skill script under the v1 spec-in/file-out
// contract (Phase 13). The model supplies a skill, a script NAME (must exist under
// that skill's scripts/), and the JSON spec; the tool owns the argv and the output
// path, so there is no model-controlled command line. The artifact lands in the
// vault's artifacts/ dir (never committed — see IGNORED_PREFIXES in git/repo.ts)
// and is recorded on ctx.artifacts, which the query result carries to the UI as a
// download — deterministic plumbing, not model goodwill.

import { randomBytes } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { runSkillScript } from "../../skills/run.js";
import type { Tool, ToolContext } from "./types.js";

/** One safe path segment: no separators, no traversal, no dotfiles. */
const SAFE_SEGMENT = /^[\w][\w.-]*$/;

interface RunInput {
  skill: string;
  script: string;
  spec: string | Record<string, unknown>;
  filename?: string;
}

/** The artifact's download id: an ASCII slug of the model's filename + a collision
 *  suffix, keeping the extension. The display name keeps the original (CJK etc.). */
export function artifactId(filename: string): string {
  const dot = filename.lastIndexOf(".");
  const ext = dot > 0 ? filename.slice(dot) : ".xlsx";
  const base =
    (dot > 0 ? filename.slice(0, dot) : filename)
      .replace(/\s+/g, "-")
      .replace(/[^\w-]/g, "")
      .replace(/^[-.]+/, "")
      .slice(0, 60) || "artifact";
  return `${base}-${randomBytes(3).toString("hex")}${ext}`;
}

export const skillRunTool: Tool = {
  name: "task_skill_run",
  description:
    "Run one of a skill's bundled scripts to produce a file for the user. Read the skill's " +
    "SKILL.md first (task_skill_read) and assemble `spec` exactly as it instructs — the spec " +
    "is the complete JSON the script consumes. The produced file is offered to the user as a " +
    "download automatically; mention it in one closing line, never invent a link to it.",
  inputSchema: {
    type: "object",
    properties: {
      skill: { type: "string", description: "The skill's name, as listed in the system prompt" },
      script: { type: "string", description: "Script filename under the skill's scripts/, e.g. \"build_itinerary.py\"" },
      spec: { type: "string", description: "The complete JSON spec the script consumes (per SKILL.md)" },
      filename: { type: "string", description: "Suggested output filename, e.g. \"kyoto-trip.xlsx\"" },
    },
    required: ["skill", "script", "spec"],
    additionalProperties: false,
  },
  isReadOnly: false, // writes the artifact (never the wiki) — serialized by default
  isMutating: false, // not vault content: nothing to commit, roll back, or undo

  async validateInput(input: unknown) {
    const { skill, script, spec } = (input ?? {}) as Partial<RunInput>;
    if (typeof skill !== "string" || !skill.trim()) {
      return { valid: false, message: "skill must be a non-empty string" };
    }
    if (typeof script !== "string" || !SAFE_SEGMENT.test(script.trim())) {
      return { valid: false, message: "script must be a bare filename (no paths)" };
    }
    // Models hand the spec over as a JSON string or as the object itself — accept both,
    // but reject unparseable JSON here so a garbled spec never reaches a subprocess.
    if (typeof spec === "string") {
      try {
        JSON.parse(spec);
      } catch (err) {
        return { valid: false, message: `spec is not valid JSON: ${(err as Error).message}` };
      }
    } else if (typeof spec !== "object" || spec === null || Array.isArray(spec)) {
      return { valid: false, message: "spec must be a JSON object (as a string or inline)" };
    }
    return { valid: true };
  },

  async checkPermissions() {
    return { behavior: "allow" };
  },

  async call(input: unknown, ctx: ToolContext, signal) {
    const { skill, script, spec, filename } = input as RunInput;
    const info = (ctx.skills ?? []).find((s) => s.name === skill.trim());
    if (!info) {
      const known = (ctx.skills ?? []).map((s) => s.name).join(", ") || "(none)";
      return { content: `Unknown skill "${skill}". Available: ${known}`, isError: true };
    }
    const scriptAbs = join(info.dir, "scripts", script.trim());
    if (!(await stat(scriptAbs).catch(() => null))) {
      return { content: `Skill "${info.name}" has no script "${script.trim()}".`, isError: true };
    }

    const name = (filename ?? "").replace(/[/\\]/g, "").trim() || "itinerary.xlsx";
    const id = artifactId(name);
    const outDir = join(ctx.root, "artifacts");

    try {
      await mkdir(outDir, { recursive: true });
      const specJson = typeof spec === "string" ? spec : JSON.stringify(spec);
      await runSkillScript(scriptAbs, specJson, join(outDir, id), signal);
    } catch (err) {
      return { content: (err as Error).message, isError: true };
    }

    (ctx.artifacts ??= []).push({ id, name });
    return {
      content:
        `Created ${name}. It will be offered to the user as a download alongside your ` +
        `answer — mention the file in one closing line; do not invent a link or path to it.`,
      isError: false,
    };
  },
};
