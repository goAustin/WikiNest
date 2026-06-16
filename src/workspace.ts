// The wiki vaults live under a standalone container directory (`workspace/`), separate
// from the dev source repo, so each vault's per-operation git history (undo/history,
// Phase 2.1) is independent of source-control. Each TOPIC is its own self-contained
// vault at `workspace/topics/<id>/` (its own wiki/, raw/, .git and .kb index), so
// different kinds of knowledge stay fully isolated. The skeleton vault (empty index.md
// + log.md + the knowledge schema.json — no demo pages) is tracked in the dev repo
// under `seed/`; `ensureWorkspace` copies it into a fresh vault on first use.

import { cp, mkdir, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The built-in topic, mapped to the legacy/default vault. */
export const DEFAULT_TOPIC = "default";

/** Repo root = the parent of this file's `src/` directory. */
function repoRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..");
}

/**
 * The container holding every topic's vault. Overridable via `WIKI_WORKSPACE` (e.g.
 * tests pointing at a temp dir); defaults to `<cwd>/workspace`. NOTE: this is the
 * *container* (it holds `topics/<id>/`), not a vault itself.
 */
function topicsContainer(): string {
  return process.env.WIKI_WORKSPACE ?? join(process.cwd(), "workspace");
}

/** Constrain a topic id to a single safe path segment (it becomes a directory name). */
function safeId(id: string): string {
  const trimmed = (id ?? "").trim();
  if (!trimmed || trimmed === "." || trimmed === ".." || /[/\\]/.test(trimmed)) {
    return DEFAULT_TOPIC;
  }
  return trimmed;
}

/** Absolute path to a single topic's vault. Defaults to the built-in `default` topic. */
export function topicVaultRoot(id: string = DEFAULT_TOPIC): string {
  return join(topicsContainer(), "topics", safeId(id));
}

/**
 * Absolute path to the default topic's vault. Kept under its original name as a
 * backward-compatible alias so CLI scripts and tests that predate topics keep working
 * against the `default` vault.
 */
export function workspaceRoot(): string {
  return topicVaultRoot(DEFAULT_TOPIC);
}

/** True if `dir` exists and contains at least one entry. */
async function isPopulated(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length > 0;
  } catch {
    return false;
  }
}

/**
 * One-time, idempotent migration from the pre-topics layout. If the container holds a
 * legacy vault directly (`<container>/wiki/`) and no `topics/` directory yet, move the
 * vault's contents into `topics/default/` — preserving git history and the .kb index.
 */
async function migrateLegacyLayout(): Promise<void> {
  const container = topicsContainer();
  const legacyWiki = join(container, "wiki");
  const topicsDir = join(container, "topics");
  if (!(await isPopulated(legacyWiki)) || (await isPopulated(topicsDir))) return;

  const dest = join(topicsDir, DEFAULT_TOPIC);
  await mkdir(dest, { recursive: true });
  for (const name of ["wiki", "raw", ".git", ".kb", ".gitignore"]) {
    try {
      await rename(join(container, name), join(dest, name));
    } catch {
      // absent entry (e.g. no raw/ yet) — nothing to move
    }
  }
}

/**
 * Ensure a vault exists at `dir`, bootstrapping it from `seed/` if absent or empty.
 * Runs the one-time legacy-layout migration first. Files only — no git (that's
 * `ensureRepo`). Idempotent: a populated vault is left untouched. Returns the vault root.
 */
export async function ensureWorkspace(dir: string = workspaceRoot()): Promise<string> {
  await migrateLegacyLayout();
  if (await isPopulated(dir)) return dir;
  await mkdir(dir, { recursive: true });
  const seed = join(repoRoot(), "seed");
  await cp(seed, dir, { recursive: true });
  return dir;
}

/**
 * Ensure a topic's vault exists (migrate legacy → skeleton if empty) and return its
 * root. This is the topic-aware entry point used by the API; new topics are
 * auto-provisioned (the empty skeleton from `seed/`) the first time they're touched.
 */
export async function ensureTopicVault(id: string = DEFAULT_TOPIC): Promise<string> {
  return ensureWorkspace(topicVaultRoot(id));
}

/** Existing topic vault ids, sorted for stable UI discovery. Does not create vaults. */
export async function listTopicVaultIds(): Promise<string[]> {
  await migrateLegacyLayout();
  try {
    const entries = await readdir(join(topicsContainer(), "topics"), { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Permanently remove a topic's vault directory — its wiki/, raw/, git history and .kb
 * index, everything. Irreversible (the per-operation undo can't reach across this; the
 * whole `.git` is gone). The built-in `default` topic is protected: its id — and any
 * unsafe id that `safeId` would fold onto it — is refused, so the fallback vault can
 * never be destroyed. A no-op if the vault doesn't exist (force).
 */
export async function deleteTopicVault(id: string): Promise<void> {
  if (safeId(id) === DEFAULT_TOPIC) throw new Error("the default topic can't be deleted");
  await rm(topicVaultRoot(id), { recursive: true, force: true });
}
