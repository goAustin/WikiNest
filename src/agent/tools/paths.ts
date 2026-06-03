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
