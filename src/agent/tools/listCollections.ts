// task.list_collections — list the user's Collections (named, display-only page
// groupings) and the member pages of each. Read-only and concurrency-safe. The agent
// sees the collection NAMES ambiently in the system prompt; it calls this to expand a
// name into its member page paths, then reads those pages itself (task_read) and follows
// their wikilinks. Collections are the user's own layer: the agent can read them but never
// writes them (collections.json is denied in write.ts/edit.ts).

import { stat } from "node:fs/promises";
import { join } from "node:path";
import { readCollections } from "../../api/collections.js";
import type { Tool, ToolContext } from "./types.js";

async function fileExists(abs: string): Promise<boolean> {
  try {
    await stat(abs);
    return true;
  } catch {
    return false;
  }
}

export const listCollectionsTool: Tool = {
  name: "task_list_collections",
  description:
    "List the user's Collections — named, display-only groupings of wiki pages — with the " +
    "member pages of each. Use this to turn a collection name (e.g. \"COMPANIES\") into the " +
    "pages it contains, then task_read those pages to answer. Read-only: you cannot create, " +
    "modify, or delete collections.",
  inputSchema: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  isReadOnly: true,
  isMutating: false,

  async validateInput() {
    return { valid: true };
  },

  async checkPermissions() {
    return { behavior: "allow" };
  },

  async call(_input: unknown, ctx: ToolContext) {
    const collections = await readCollections(ctx.root);
    if (collections.length === 0) {
      return { content: "No collections defined.", isError: false };
    }

    // Prune members whose page no longer exists — mirrors listCollections' ghost-prune,
    // but by an existence check (keeps this tool self-contained, no page-catalog dep).
    const blocks = await Promise.all(
      collections.map(async (c) => {
        const checked = await Promise.all(
          c.members.map(async (m) => ((await fileExists(join(ctx.root, m))) ? m : null)),
        );
        const members = checked.filter((m): m is string => m !== null);
        const body = members.length ? members.map((m) => `  - ${m}`).join("\n") : "  (no pages)";
        return `${c.name}:\n${body}`;
      }),
    );
    return { content: blocks.join("\n\n"), isError: false };
  },
};
