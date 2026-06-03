// `pnpm kb:index` — build the BM25 knowledge-base index from `wiki/` and persist
// it to `.kb/index.json`. Mirrors the reference markdown_kb `POST /index`.

import { join } from "node:path";
import { rebuildIndex } from "../src/search/reindex.js";
import { ensureWorkspace, workspaceRoot } from "../src/workspace.js";

async function main(): Promise<void> {
  const root = await ensureWorkspace(workspaceRoot());
  const { filesIndexed, sectionsIndexed } = await rebuildIndex(root);

  process.stdout.write(
    JSON.stringify({ files_indexed: filesIndexed, sections_indexed: sectionsIndexed }) + "\n",
  );
  process.stderr.write(`Wrote ${join(root, ".kb", "index.json")}\n`);
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
