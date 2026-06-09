// task.write — create or overwrite a file. MUTATING and gated: refuses unless
// ctx.writesAllowed (the driver's --allow-writes flag). Phase 1 keeps writes off
// by default until the git undo safety-net lands in Phase 2.1.
//
// Read-before-write: overwriting an existing file requires it to have been read
// this session, so the model can't blindly clobber content it hasn't seen.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isImmutableSource, isReadOnlySidecar, resolveInRoot } from "./paths.js";
import type { Tool, ToolContext } from "./types.js";

interface WriteInput {
  path: string;
  content: string;
}

function parse(input: unknown): WriteInput | null {
  if (typeof input !== "object" || input === null) return null;
  const { path, content } = input as Record<string, unknown>;
  if (typeof path !== "string" || typeof content !== "string") return null;
  return { path, content };
}

async function fileExists(abs: string): Promise<boolean> {
  try {
    const { stat } = await import("node:fs/promises");
    await stat(abs);
    return true;
  } catch {
    return false;
  }
}

export const writeTool: Tool = {
  name: "task_write",
  description:
    "Create a new file or overwrite an existing one with the given content. " +
    "Overwriting a file requires having read it first this session.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path to write, relative to the workspace root." },
      content: { type: "string", description: "Full file contents to write." },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  isReadOnly: false,
  isMutating: true,
  getPath: (input) => parse(input)?.path,

  async validateInput(input, ctx) {
    const args = parse(input);
    if (!args) return { valid: false, message: "Expected { path: string, content: string }." };

    let abs: string;
    let rel: string;
    try {
      ({ abs, rel } = resolveInRoot(ctx.root, args.path));
    } catch (err) {
      return { valid: false, message: (err as Error).message };
    }

    if (isImmutableSource(rel)) {
      return {
        valid: false,
        message: "raw/ is immutable: sources cannot be modified. Write the summary page in wiki/ instead.",
      };
    }

    if (isReadOnlySidecar(rel)) {
      return {
        valid: false,
        message: "collections.json is read-only — collections are managed by the user, not the agent.",
      };
    }

    if ((await fileExists(abs)) && !ctx.fileState.hasRead(abs)) {
      return {
        valid: false,
        message: `Refusing to overwrite ${args.path}: read it first (task_read) so you don't clobber unseen content.`,
      };
    }
    return { valid: true };
  },

  async checkPermissions(_input, ctx) {
    return ctx.writesAllowed
      ? { behavior: "allow" }
      : { behavior: "deny", message: "Writes are disabled. Restart the agent with --allow-writes to enable task_write." };
  },

  async call(input: unknown, ctx: ToolContext) {
    const args = parse(input)!;
    const { abs, rel } = resolveInRoot(ctx.root, args.path);
    try {
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, args.content, "utf8");
    } catch (err) {
      return { content: `Could not write ${args.path}: ${(err as Error).message}`, isError: true };
    }
    ctx.fileState.markRead(abs); // now reflects on-disk content
    return { content: `Wrote ${rel} (${args.content.length} bytes).`, isError: false };
  },
};
