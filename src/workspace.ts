// The wiki vault lives in a standalone directory (`workspace/`), separate from the
// dev source repo, so its per-operation git history (undo/history, Phase 2.1) is
// independent of source-control. The seed pages are tracked in the dev repo under
// `seed/` as the reproducible template; `ensureWorkspace` copies them into a fresh
// `workspace/` on first run, so a clean clone still has a wiki to index and answer
// from. See docs/phase-2-implementation.md §2.0.

import { cp, mkdir, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Repo root = the parent of this file's `src/` directory. */
function repoRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..");
}

/**
 * Absolute path to the wiki vault. Overridable via `WIKI_WORKSPACE` (e.g. tests
 * pointing at a temp dir); defaults to `<cwd>/workspace`.
 */
export function workspaceRoot(): string {
  return process.env.WIKI_WORKSPACE ?? join(process.cwd(), "workspace");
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
 * Ensure the vault exists, bootstrapping it from `seed/` if absent or empty.
 * Files only — no git (that's `ensureRepo`). Idempotent: a populated workspace is
 * left untouched. Returns the workspace root for convenience.
 */
export async function ensureWorkspace(dir: string = workspaceRoot()): Promise<string> {
  if (await isPopulated(dir)) return dir;
  await mkdir(dir, { recursive: true });
  const seed = join(repoRoot(), "seed");
  await cp(seed, dir, { recursive: true });
  return dir;
}
