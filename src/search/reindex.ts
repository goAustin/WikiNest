// Rebuild + persist the BM25 index for a vault. The index (`workspace/.kb/`) is a
// derived cache outside any git commit, so it must be refreshed whenever the wiki
// changes: after an ingest / filed answer (src/ops/runOperation.ts) and after an
// undo (scripts/undo.ts). Shared so those paths can't drift from `pnpm kb:index`.

import { join } from "node:path";
import { KbIndex } from "./bm25.js";

export async function rebuildIndex(
  workspaceRoot: string,
): Promise<{ filesIndexed: number; sectionsIndexed: number }> {
  const index = new KbIndex();
  const stats = await index.build(join(workspaceRoot, "wiki"));
  await index.save(join(workspaceRoot, ".kb", "index.json"));
  return stats;
}
