// task.read — read a file's contents, with optional line offset/limit. Read-only
// and concurrency-safe. Records the read in the session file-state so that a
// later write/edit to the same path is permitted (read-before-write).

import { readFile } from "node:fs/promises";
import { resolveInRoot } from "./paths.js";
import type { Tool, ToolContext } from "./types.js";

interface ReadInput {
  path: string;
  offset?: number;
  limit?: number;
}

function parse(input: unknown): ReadInput | null {
  if (typeof input !== "object" || input === null) return null;
  const { path, offset, limit } = input as Record<string, unknown>;
  if (typeof path !== "string") return null;
  if (offset !== undefined && typeof offset !== "number") return null;
  if (limit !== undefined && typeof limit !== "number") return null;
  return { path, offset, limit };
}

export const readTool: Tool = {
  name: "task_read",
  description:
    "Read a UTF-8 text file from the workspace and return its contents with line numbers. " +
    "Optionally start at a 1-based `offset` line and cap at `limit` lines for large files.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path to the file, relative to the workspace root." },
      offset: { type: "number", description: "1-based line to start from (optional)." },
      limit: { type: "number", description: "Maximum number of lines to return (optional)." },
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
      : { valid: false, message: "Expected { path: string, offset?: number, limit?: number }." };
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

    let text: string;
    try {
      text = await readFile(resolved.abs, "utf8");
    } catch (err) {
      return { content: `Could not read ${args.path}: ${(err as Error).message}`, isError: true };
    }

    ctx.fileState.markRead(resolved.abs);

    const lines = text.split("\n");
    const start = args.offset && args.offset > 0 ? args.offset - 1 : 0;
    const end = args.limit ? start + args.limit : lines.length;
    const slice = lines.slice(start, end);

    if (slice.length === 0) {
      return { content: `(${args.path} is empty or the requested range is past end of file)`, isError: false };
    }

    const numbered = slice
      .map((line, i) => `${String(start + i + 1).padStart(5)}\t${line}`)
      .join("\n");
    return { content: numbered, isError: false };
  },
};
