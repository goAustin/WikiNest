// task.edit — exact string replacement in an existing file. MUTATING and gated
// on ctx.writesAllowed. The `find` string must match EXACTLY (including
// indentation) and must be UNIQUE in the file — a non-unique or absent match is
// an error, which forces the model to gather enough surrounding context first
// (agent-loop-skeleton §2). Requires the file to have been read this session.

import { readFile, writeFile } from "node:fs/promises";
import { isImmutableSource, isReadOnlySidecar, resolveInRoot } from "./paths.js";
import type { Tool, ToolContext } from "./types.js";

interface EditInput {
  path: string;
  find: string;
  replace: string;
}

function parse(input: unknown): EditInput | null {
  if (typeof input !== "object" || input === null) return null;
  const { path, find, replace } = input as Record<string, unknown>;
  if (typeof path !== "string" || typeof find !== "string" || typeof replace !== "string") {
    return null;
  }
  return { path, find, replace };
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === "") return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    count++;
    from = idx + needle.length;
  }
  return count;
}

export const editTool: Tool = {
  name: "task_edit",
  description:
    "Replace an exact, unique substring in a file. `find` must match exactly (including " +
    "whitespace) and occur exactly once; otherwise the edit fails. Read the file first.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path to the file, relative to the workspace root." },
      find: { type: "string", description: "Exact text to replace. Must be unique in the file." },
      replace: { type: "string", description: "Replacement text." },
    },
    required: ["path", "find", "replace"],
    additionalProperties: false,
  },
  isReadOnly: false,
  isMutating: true,
  getPath: (input) => parse(input)?.path,

  async validateInput(input, ctx) {
    const args = parse(input);
    if (!args) {
      return { valid: false, message: "Expected { path: string, find: string, replace: string }." };
    }
    if (args.find === "") return { valid: false, message: "`find` must not be empty." };
    if (args.find === args.replace) {
      return { valid: false, message: "`find` and `replace` are identical — nothing to change." };
    }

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
        message: "raw/ is immutable: sources cannot be modified. Edit the summary page in wiki/ instead.",
      };
    }
    if (isReadOnlySidecar(rel)) {
      return {
        valid: false,
        message: "collections.json is read-only — collections are managed by the user, not the agent.",
      };
    }
    if (!ctx.fileState.hasRead(abs)) {
      return { valid: false, message: `Read ${args.path} first (task_read) before editing it.` };
    }
    return { valid: true };
  },

  async checkPermissions(_input, ctx) {
    return ctx.writesAllowed
      ? { behavior: "allow" }
      : { behavior: "deny", message: "Writes are disabled. Restart the agent with --allow-writes to enable task_edit." };
  },

  async call(input: unknown, ctx: ToolContext) {
    const args = parse(input)!;
    const { abs, rel } = resolveInRoot(ctx.root, args.path);

    let text: string;
    try {
      text = await readFile(abs, "utf8");
    } catch (err) {
      return { content: `Could not read ${args.path}: ${(err as Error).message}`, isError: true };
    }

    const occurrences = countOccurrences(text, args.find);
    if (occurrences === 0) {
      return { content: `No match for the given \`find\` text in ${rel}.`, isError: true };
    }
    if (occurrences > 1) {
      return {
        content: `\`find\` matches ${occurrences} times in ${rel}; include more surrounding context to make it unique.`,
        isError: true,
      };
    }

    const updated = text.replace(args.find, args.replace);
    try {
      await writeFile(abs, updated, "utf8");
    } catch (err) {
      return { content: `Could not write ${args.path}: ${(err as Error).message}`, isError: true };
    }
    ctx.fileState.markRead(abs);
    return { content: `Edited ${rel} (1 replacement).`, isError: false };
  },
};
