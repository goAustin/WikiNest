// task_skill_read — read a skill package's SKILL.md (default) or one of its
// bundled files (references/, scripts/). Progressive disclosure (Phase 13): the
// plan prompt carries only each skill's name + trigger description; the model
// calls this to pull the full workflow instructions into context when it commits
// to using a skill. Read-only and concurrency-safe; paths are confined to the
// package folder with the same discipline as the vault tools.

import { readFile } from "node:fs/promises";
import { resolveInRoot } from "./paths.js";
import type { Tool, ToolContext } from "./types.js";

function skillByName(ctx: ToolContext, name: string) {
  return (ctx.skills ?? []).find((s) => s.name === name);
}

export const skillReadTool: Tool = {
  name: "task_skill_read",
  description:
    "Read a skill package's instructions. With only `skill`, returns its SKILL.md — the " +
    "full workflow to follow. Pass `file` (e.g. \"references/themes.md\") to read one of " +
    "the package's bundled reference docs when SKILL.md points to it. Always read SKILL.md " +
    "before using a skill.",
  inputSchema: {
    type: "object",
    properties: {
      skill: { type: "string", description: "The skill's name, as listed in the system prompt" },
      file: {
        type: "string",
        description: "Optional package-relative file, e.g. \"references/spec_schema.md\" (default SKILL.md)",
      },
    },
    required: ["skill"],
    additionalProperties: false,
  },
  isReadOnly: true,
  isMutating: false,

  async validateInput(input: unknown) {
    const { skill, file } = (input ?? {}) as { skill?: unknown; file?: unknown };
    if (typeof skill !== "string" || !skill.trim()) {
      return { valid: false, message: "skill must be a non-empty string" };
    }
    if (file !== undefined && (typeof file !== "string" || !file.trim())) {
      return { valid: false, message: "file, when given, must be a non-empty string" };
    }
    return { valid: true };
  },

  async checkPermissions() {
    return { behavior: "allow" };
  },

  async call(input: unknown, ctx: ToolContext) {
    const { skill, file } = input as { skill: string; file?: string };
    const info = skillByName(ctx, skill.trim());
    if (!info) {
      const known = (ctx.skills ?? []).map((s) => s.name).join(", ") || "(none)";
      return { content: `Unknown skill "${skill}". Available: ${known}`, isError: true };
    }
    try {
      const { abs } = resolveInRoot(info.dir, file?.trim() || "SKILL.md");
      return { content: await readFile(abs, "utf8"), isError: false };
    } catch (err) {
      return { content: (err as Error).message, isError: true };
    }
  },
};
