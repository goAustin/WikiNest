// `pnpm kb:index` — build the BM25 knowledge-base index from `wiki/` and persist
// it to `.kb/index.json`. Mirrors the reference markdown_kb `POST /index`.

import { join } from "node:path";
import { KbIndex } from "../src/search/bm25.js";

async function main(): Promise<void> {
  const root = process.cwd();
  const wikiDir = join(root, "wiki");
  const indexPath = join(root, ".kb", "index.json");

  const index = new KbIndex();
  const { filesIndexed, sectionsIndexed } = await index.build(wikiDir);
  await index.save(indexPath);

  process.stdout.write(
    JSON.stringify({ files_indexed: filesIndexed, sections_indexed: sectionsIndexed }) + "\n",
  );
  process.stderr.write(`Wrote ${indexPath}\n`);
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
