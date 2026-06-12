// Phase 2.1 — the git versioning wrapper (ARCHITECTURE §3.1). `isomorphic-git` as
// an invisible library over the standalone `workspace/` vault: one commit per
// operation, and a two-mode `undo` — reset-style for the newest operation (the
// commit disappears), inverse-commit for any older one (history is never
// rewritten under later operations). Surfaced to users only as Undo / History —
// never as git commands. See docs/phase-2-implementation.md §2.1.
//
// The vault is its own repo (gitdir = workspace/.git), so its history is fully
// independent of the dev source repo, and a commit can stage the whole vault. The
// load-bearing invariant: deletion is ALWAYS scoped to an explicit path set
// (restorePaths) — never "remove every untracked file" — so a rollback or undo can
// never nuke an unrelated draft note or the gitignored `.kb/` index.

import fs from "node:fs";
import { join } from "node:path";
import git from "isomorphic-git";
import { ensureWorkspace } from "../workspace.js";

/** A vault git repo: working tree `dir` + its `.git` store. */
export interface WikiRepo {
  dir: string;
  gitdir: string;
}

export interface CommitMeta {
  oid: string;
  subject: string;
  date: string;
  touched: string[];
  /** First parent's oid — absent on the baseline commit. */
  parent?: string;
}

/** Fixed identity for vault commits — the agent acts on the user's behalf. */
const AUTHOR = { name: "LLM-Wiki", email: "agent@llm-wiki.local" } as const;

/**
 * Files the vault keeps but never commits, so they stay out of operation history and
 * undo: the derived BM25 cache (`.kb/`), `collections.json` — the user's display-only
 * page groupings (Collections), which are metadata, not wiki content (see api/core.ts) —
 * and `artifacts/` — regenerable skill outputs (Phase 13), binaries that would bloat
 * undo/history. This list is the authoritative gate (commitOperation), so existing
 * vaults whose .gitignore predates an entry are covered without migration.
 */
const IGNORED_PREFIXES = [".kb/", "collections.json", "artifacts/"];

function isIgnored(filepath: string): boolean {
  return IGNORED_PREFIXES.some((p) => filepath === p.replace(/\/$/, "") || filepath.startsWith(p));
}

function subjectOf(message: string): string {
  return message.split("\n", 1)[0];
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.promises.stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensure the vault exists (bootstrapped from `seed/`) and is a git repo. On first
 * init: write the vault `.gitignore`, then make a `baseline` commit of the seed so
 * the first real operation always has a parent to undo back to. Idempotent.
 */
export async function ensureRepo(dir: string): Promise<WikiRepo> {
  await ensureWorkspace(dir);
  const repo: WikiRepo = { dir, gitdir: join(dir, ".git") };

  if (!(await exists(repo.gitdir))) {
    await git.init({ fs, dir, gitdir: repo.gitdir, defaultBranch: "main" });
    await fs.promises.writeFile(
      join(dir, ".gitignore"),
      "# Derived BM25 index — rebuilt with `pnpm kb:index`, never committed.\n.kb/\n" +
        "# User's display-only page groupings (Collections) — metadata, not wiki content.\ncollections.json\n" +
        "# Skill outputs (Phase 13) — regenerable derived files, never committed.\nartifacts/\n",
      "utf8",
    );
    await commitOperation(repo, "baseline: seed workspace");
  }
  return repo;
}

/**
 * Stage every change in the vault and make ONE commit. Returns `{ oid, touched }`,
 * or `null` when nothing changed (the empty-diff guard — also how a declined
 * answer-filing stays a no-op). `.kb/` is excluded.
 */
export async function commitOperation(
  repo: WikiRepo,
  message: string,
): Promise<{ oid: string; touched: string[] } | null> {
  const { dir, gitdir } = repo;
  const matrix = await git.statusMatrix({ fs, dir, gitdir });

  const touched: string[] = [];
  for (const [filepath, head, workdir, stage] of matrix) {
    if (isIgnored(filepath)) continue;
    if (head === 1 && workdir === 1 && stage === 1) continue; // unmodified
    if (workdir === 0) await git.remove({ fs, dir, gitdir, filepath });
    else await git.add({ fs, dir, gitdir, filepath });
    touched.push(filepath);
  }
  if (touched.length === 0) return null;

  const oid = await git.commit({ fs, dir, gitdir, message, author: AUTHOR });
  return { oid, touched: touched.sort() };
}

/** The set of files (blobs) that differ between commits `a` and `b`. */
async function diffPaths(repo: WikiRepo, a: string, b: string): Promise<string[]> {
  const { dir, gitdir } = repo;
  const changed = await git.walk({
    fs,
    dir,
    gitdir,
    trees: [git.TREE({ ref: a }), git.TREE({ ref: b })],
    map: async (filepath, entries) => {
      if (filepath === ".") return undefined;
      const [A, B] = entries;
      const aType = A ? await A.type() : undefined;
      const bType = B ? await B.type() : undefined;
      if (aType === "tree" || bType === "tree") return undefined; // descend, don't record dirs
      const aOid = A ? await A.oid() : undefined;
      const bOid = B ? await B.oid() : undefined;
      return aOid === bOid ? undefined : filepath;
    },
  });
  return (changed as string[]).sort();
}

/**
 * Revert ONLY `paths` to their state at `ref` (default HEAD). Present in ref's tree
 * → checkout that version; absent (created after ref) → delete from working tree and
 * index. Never enumerates or removes unrelated untracked files — deletion is scoped
 * to `paths`. Used by failed-op rollback (paths = the op's writes) and by undo
 * (paths = the C-vs-P tree-diff).
 */
export async function restorePaths(
  repo: WikiRepo,
  paths: string[],
  ref = "HEAD",
): Promise<void> {
  if (paths.length === 0) return;
  const { dir, gitdir } = repo;
  const present = new Set(await git.listFiles({ fs, dir, gitdir, ref }));

  for (const filepath of paths) {
    if (present.has(filepath)) {
      await git.checkout({ fs, dir, gitdir, ref, filepaths: [filepath], force: true });
    } else {
      await fs.promises.rm(join(dir, filepath), { force: true });
      await git.remove({ fs, dir, gitdir, filepath });
    }
  }
}

/**
 * Reset-style undo: drop the tip commit and restore the working tree to its parent.
 * History stays linear (no inverse commit). Returns the removed commit's metadata,
 * or `null` if HEAD has no parent (only the baseline exists — nothing to undo).
 */
export async function undoLast(
  repo: WikiRepo,
): Promise<{ oid: string; subject: string; touched: string[] } | null> {
  const { dir, gitdir } = repo;
  const recent = await git.log({ fs, dir, gitdir, depth: 2 });
  if (recent.length < 2) return null;

  const [head, parent] = recent;
  const touched = await diffPaths(repo, head.oid, parent.oid);
  await restorePaths(repo, touched, parent.oid);

  const branch = await git.currentBranch({ fs, dir, gitdir, fullname: true });
  await git.writeRef({ fs, gitdir, ref: branch ?? "refs/heads/main", value: parent.oid, force: true });

  return { oid: head.oid, subject: subjectOf(head.commit.message), touched };
}

/**
 * Undo an arbitrary past operation. The newest commit is delegated to the
 * reset-style `undoLast`; an older commit is undone with a NEW inverse commit, so
 * the operations after it are never rewritten. Per-path safety: a file is reverted
 * to its pre-operation state only when its current blob still matches the commit's
 * (no later operation touched it); paths a later operation changed are returned in
 * `skipped`, never clobbered. Returns `null` for the parentless baseline.
 */
export async function undoCommit(
  repo: WikiRepo,
  oid: string,
): Promise<{ oid: string; subject: string; touched: string[]; skipped: string[] } | null> {
  const { dir, gitdir } = repo;
  const head = await git.resolveRef({ fs, gitdir, ref: "HEAD" });
  if (oid === head) {
    const undone = await undoLast(repo);
    return undone && { ...undone, skipped: [] };
  }

  const { commit } = await git.readCommit({ fs, gitdir, oid });
  const parent = commit.parent[0];
  if (!parent) return null;

  // One walk over current HEAD, the commit (C) and its parent (P): a path is part
  // of the operation when C ≠ P, and safe to revert when current still equals C.
  const entries = (await git.walk({
    fs,
    dir,
    gitdir,
    trees: [git.TREE({ ref: head }), git.TREE({ ref: oid }), git.TREE({ ref: parent })],
    map: async (filepath, walkers) => {
      if (filepath === ".") return undefined;
      const types = await Promise.all(walkers.map((w) => w?.type()));
      if (types.includes("tree")) return undefined; // descend, don't record dirs
      const [cur, atC, atP] = await Promise.all(walkers.map((w) => w?.oid()));
      if (atC === atP) return undefined; // untouched by this operation
      return { filepath, clean: cur === atC };
    },
  })) as { filepath: string; clean: boolean }[];

  const touched: string[] = [];
  const skipped: string[] = [];
  for (const e of entries) (e.clean ? touched : skipped).push(e.filepath);
  touched.sort();
  skipped.sort();

  const subject = subjectOf(commit.message);
  if (touched.length > 0) {
    await restorePaths(repo, touched, parent);
    await commitOperation(repo, `undo: ${subject}\n\n` + touched.map((p) => `- ${p}`).join("\n"));
  }
  return { oid, subject, touched, skipped };
}

/**
 * The operation log for the History panel. Whole-vault by default; with `page`,
 * only commits whose tree-diff touches that path. Newest first.
 */
export async function history(repo: WikiRepo, page?: string): Promise<CommitMeta[]> {
  const { dir, gitdir } = repo;
  const entries = await git.log({ fs, dir, gitdir });

  const out: CommitMeta[] = [];
  for (const entry of entries) {
    const parentOid = entry.commit.parent[0];
    const touched = parentOid
      ? await diffPaths(repo, entry.oid, parentOid)
      : (await git.listFiles({ fs, dir, gitdir, ref: entry.oid })).filter((p) => !isIgnored(p)).sort();
    if (page && !touched.includes(page)) continue;
    out.push({
      oid: entry.oid,
      subject: subjectOf(entry.commit.message),
      date: new Date(entry.commit.author.timestamp * 1000).toISOString(),
      touched,
      ...(parentOid ? { parent: parentOid } : {}),
    });
  }
  return out;
}

/** A file's text content at a commit, or null when it didn't exist there. */
export async function readFileAt(repo: WikiRepo, oid: string, filepath: string): Promise<string | null> {
  const { dir, gitdir } = repo;
  try {
    const { blob } = await git.readBlob({ fs, dir, gitdir, oid, filepath });
    return new TextDecoder().decode(blob);
  } catch {
    return null;
  }
}
