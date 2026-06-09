// Collections storage primitives — the low-level read/write of the user's display-only
// page groupings (`<vault>/collections.json`). Extracted from api/core.ts so the agent's
// read-only `task_list_collections` tool (and the CLI chat) can reuse `readCollections`
// without importing the whole Core↔UI API. This is a leaf module: it has no ops, agent,
// or git deps — only the `Collection` type and node fs/path. The higher-level CRUD and
// ghost-pruned `listCollections` stay in core.ts (they need ensureTopicVault/listPages).

import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Collection } from "./types.js";

export function collectionsPath(dir: string): string {
  return join(dir, "collections.json");
}

// Curated mark palette (mirrors the UI's TOPIC_COLORS). New collections cycle through the
// first colour not already in use, so a fresh set reads as visually distinct out of the box.
export const COLLECTION_COLORS = ["#c2683f", "#3f7d5a", "#3a6ea5", "#6b5bd1", "#b0832c", "#a85470", "#8a5fb0", "#5c6b7a"];

/** Read the stored collections, normalizing away malformed rows. Empty on missing/corrupt. */
export async function readCollections(dir: string): Promise<Collection[]> {
  try {
    const parsed = JSON.parse(await readFile(collectionsPath(dir), "utf8")) as { collections?: unknown };
    const rows = Array.isArray(parsed.collections) ? parsed.collections : [];
    return rows
      .filter((c): c is Collection => !!c && typeof (c as Collection).id === "string" && typeof (c as Collection).name === "string")
      .map((c, i) => ({
        id: c.id,
        name: c.name,
        // Tolerate pre-colour files: fall back to a palette colour by position.
        color: typeof (c as Collection).color === "string" ? (c as Collection).color : COLLECTION_COLORS[i % COLLECTION_COLORS.length],
        members: Array.isArray(c.members) ? c.members.filter((m): m is string => typeof m === "string") : [],
      }));
  } catch {
    return [];
  }
}

export async function writeCollections(dir: string, collections: Collection[]): Promise<void> {
  await writeFile(collectionsPath(dir), JSON.stringify({ collections }, null, 2) + "\n", "utf8");
}

/** Stable, collision-resistant id; paths and names can change, this doesn't. */
export function newCollectionId(): string {
  return "col-" + randomUUID().slice(0, 8);
}
