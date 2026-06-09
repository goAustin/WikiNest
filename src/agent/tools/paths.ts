// Path confinement for the filesystem tools. Every agent-supplied path is
// resolved against the workspace root and rejected if it escapes (via `..`,
// an absolute path outside root, etc.). Keeps the agent inside the workspace.

import { isAbsolute, relative, resolve } from "node:path";

export interface ResolvedPath {
  /** Absolute, normalized path inside the root. */
  abs: string;
  /** Path relative to root, for display / citations. */
  rel: string;
}

/**
 * Resolve `input` against `root` and confirm it stays within `root`.
 * Throws on escape so callers can surface a clean tool error.
 */
export function resolveInRoot(root: string, input: string): ResolvedPath {
  const rootAbs = resolve(root);
  const abs = isAbsolute(input) ? resolve(input) : resolve(rootAbs, input);
  const rel = relative(rootAbs, abs);

  if (rel === "" ) {
    return { abs, rel: "." };
  }
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(
      `Path escapes the workspace root: ${input} (resolved outside ${rootAbs})`,
    );
  }
  return { abs, rel };
}

/**
 * True if a root-relative path is the immutable sources directory (`raw/`) or inside
 * it. Ingested sources are read-only — the agent edits the derived summary in
 * `wiki/`, never the source. Enforced in the write/edit tools regardless of
 * `writesAllowed` (docs/phase-2-implementation.md §2.2).
 */
export function isImmutableSource(rel: string): boolean {
  return rel.split(/[\\/]/)[0] === "raw";
}

/**
 * True if a root-relative path is the Collections sidecar (`collections.json`). It is the
 * user's own display-only page-grouping data — the agent may read it (via
 * `task_list_collections`) but must never write it. Enforced in the write/edit tools
 * regardless of `writesAllowed`, mirroring `isImmutableSource`.
 */
export function isReadOnlySidecar(rel: string): boolean {
  return rel === "collections.json";
}
