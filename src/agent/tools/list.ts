// task.list — list the entries of a directory. Read-only, concurrency-safe.
// Directories are suffixed with "/" so the model can tell them apart.

import { readdir } from "node:fs/promises";
import { resolveInRoot } from "./paths.js";
import type { Tool, ToolContext } from "./types.js";

interface ListInput {
  path: string;
}

function parse(input: unknown): ListInput | null {
  if (typeof input !== "object" || input === null) return null;
  const { path } = input as Record<string, unknown>;
  if (typeof path !== "string") return null;
  return { path };
}

export const listTool: Tool = {
  name: "task_list",
  description: "List the files and subdirectories of a directory in the workspace.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Directory path relative to the workspace root (use '.' for root)." },
    },
    required: ["path"],
    additionalProperties: false,
  },
  isReadOnly: true,
  isMutating: false,
  getPath: (input) => parse(input)?.path,

  async validateInput(input) {
    return parse(input)
      ? { valid: true }
      : { valid: false, message: "Expected { path: string }." };
  },

  async checkPermissions() {
    return { behavior: "allow" };
  },

  async call(input: unknown, ctx: ToolContext) {
    const args = parse(input)!;
    let resolved;
    try {
      resolved = resolveInRoot(ctx.root, args.path);
    } catch (err) {
      return { content: (err as Error).message, isError: true };
    }

    let entries;
    try {
      entries = await readdir(resolved.abs, { withFileTypes: true });
    } catch (err) {
      return { content: `Could not list ${args.path}: ${(err as Error).message}`, isError: true };
    }

    if (entries.length === 0) {
      return { content: `(${args.path} is empty)`, isError: false };
    }

    const names = entries
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort((a, b) => a.localeCompare(b));
    return { content: names.join("\n"), isError: false };
  },
};
