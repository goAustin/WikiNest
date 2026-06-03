// `pnpm undo` — revert the last wiki operation (ingest or filed answer). The git
// safety net surfaced as a single command; no git knowledge required. Reset-style:
// the operation disappears from history. Rebuilds the BM25 index afterward so the
// query path reflects the reverted state.

import { ensureRepo, undoLast } from "../src/git/repo.js";
import { rebuildIndex } from "../src/search/reindex.js";
import { workspaceRoot } from "../src/workspace.js";

async function main(): Promise<void> {
  const root = workspaceRoot();
  const repo = await ensureRepo(root);

  const undone = await undoLast(repo);
  if (!undone) {
    process.stderr.write("Nothing to undo.\n");
    return;
  }

  await rebuildIndex(root);
  process.stdout.write(`Undid: ${undone.subject}\n`);
  process.stderr.write(
    `Reverted ${undone.touched.length} file(s); search index rebuilt.\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
