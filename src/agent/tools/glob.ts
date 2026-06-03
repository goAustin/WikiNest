// task.glob — find files by glob pattern. Read-only, concurrency-safe. Uses the
// Node built-in `glob` from node:fs/promises (stable in Node 22+), rooted at the
// workspace so results stay confined. Matches are returned relative to root.

import { glob } from "node:fs/promises";
import { relative, resolve } from "node:path";
import type { Tool, ToolContext } from "./types.js";

interface GlobInput {
  pattern: string;
}

function parse(input: unknown): GlobInput | null {
  if (typeof input !== "object" || input === null) return null;
  const { pattern } = input as Record<string, unknown>;
  if (typeof pattern !== "string") return null;
  return { pattern };
}

export const globTool: Tool = {
  name: "task_glob",
  description:
    "Find files in the workspace matching a glob pattern (e.g. 'wiki/*.md', '**/*.ts'). " +
    "Returns matching paths relative to the workspace root.",
  inputSchema: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern, evaluated from the workspace root." },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  isReadOnly: true,
  isMutating: false,

  async validateInput(input) {
    return parse(input)
      ? { valid: true }
      : { valid: false, message: "Expected { pattern: string }." };
  },

  async checkPermissions() {
    return { behavior: "allow" };
  },

  async call(input: unknown, ctx: ToolContext) {
    const args = parse(input)!;
    const rootAbs = resolve(ctx.root);

    const matches: string[] = [];
    try {
      for await (const entry of glob(args.pattern, { cwd: rootAbs })) {
        // glob yields paths relative to cwd; normalize and keep those inside root.
        const abs = resolve(rootAbs, entry);
        const rel = relative(rootAbs, abs);
        if (!rel.startsWith("..")) matches.push(rel);
      }
    } catch (err) {
      return { content: `Glob failed: ${(err as Error).message}`, isError: true };
    }

    if (matches.length === 0) {
      return { content: `(no files match ${args.pattern})`, isError: false };
    }
    matches.sort((a, b) => a.localeCompare(b));
    return { content: matches.join("\n"), isError: false };
  },
};
