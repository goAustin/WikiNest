// Rename a captured source in `raw/` — a user-initiated metadata move, not a content
// edit (the file's text and its extracted assets under raw/assets/ are untouched, so
// the "raw content is immutable" discipline holds). Wiki pages that reference the old
// path (`raw/old.md` in Source lines / wikilinks) are rewritten to the new one so the
// knowledge graph stays intact. The whole thing is ONE commit, undoable like any other
// operation; on any mid-way failure the working tree is restored to HEAD.

import { readFile, rename, stat, writeFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { commitOperation, ensureRepo, restorePaths } from "../git/repo.js";
import { rebuildIndex } from "../search/reindex.js";

export interface RenameSourceArgs {
  workspaceRoot: string;
  /** The source's current path, e.g. `raw/img-4506.md`. */
  path: string;
  /** The new name (with or without `.md`); slashes are rejected. */
  name: string;
}

export interface RenameSourceResult {
  /** False only for a same-name no-op. */
  committed: boolean;
  oid?: string;
  touched: string[];
  /** The source's path after the rename (the old path if nothing changed). */
  path: string;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Recursively collect workspace-relative `.md` paths under `dir`. */
async function walkMarkdown(base: string, dir: string, out: string[]): Promise<void> {
  let entries: Dirent[];
  try {
    entries = (await readdir(join(base, dir), { withFileTypes: true })) as Dirent[];
  } catch {
    return; // directory absent — nothing to rewrite
  }
  for (const e of entries) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) await walkMarkdown(base, rel, out);
    else if (/\.md$/i.test(e.name)) out.push(rel.split(sep).join("/"));
  }
}

export async function renameSource(args: RenameSourceArgs): Promise<RenameSourceResult> {
  const root = args.workspaceRoot;
  const repo = await ensureRepo(root);

  if (!/^raw\/[^/]+\.md$/.test(args.path)) {
    throw new Error(`not a raw source: ${args.path}`);
  }
  // Containment: a bare filename only — no separators, so the file can't leave raw/.
  const safe = basename(args.name).replace(/[/\\]/g, "").trim();
  if (!safe || safe === ".md") throw new Error("a new name is required");
  const newName = /\.md$/i.test(safe) ? safe : `${safe}.md`;
  const newRel = `raw/${newName}`;

  if (newRel === args.path) return { committed: false, touched: [], path: args.path };
  if (!(await exists(join(root, args.path)))) throw new Error(`no source at ${args.path}`);
  if (await exists(join(root, newRel))) throw new Error(`a source already exists at ${newRel}`);

  // Everything this operation moves/edits, so a failure restores exactly these.
  const changed: string[] = [args.path, newRel];
  try {
    await rename(join(root, args.path), join(root, newRel));

    // Keep references intact: literal old-path mentions in wiki pages → the new path.
    const wikiPages: string[] = [];
    await walkMarkdown(root, "wiki", wikiPages);
    for (const rel of wikiPages) {
      const abs = join(root, rel);
      const text = await readFile(abs, "utf8");
      if (!text.includes(args.path)) continue;
      await writeFile(abs, text.split(args.path).join(newRel), "utf8");
      changed.push(rel);
    }

    const message =
      `rename: ${basename(args.path)} → ${newName}\n\n` +
      changed.sort().map((p) => `- ${p}`).join("\n");
    const commit = await commitOperation(repo, message);
    // The move itself is a real diff, so an empty commit can't happen — but stay honest.
    if (!commit) return { committed: false, touched: [], path: newRel };

    await rebuildIndex(root); // rewritten wiki pages must reindex; cheap when none changed
    return { committed: true, oid: commit.oid, touched: commit.touched, path: newRel };
  } catch (err) {
    await restorePaths(repo, changed, "HEAD");
    throw err;
  }
}
