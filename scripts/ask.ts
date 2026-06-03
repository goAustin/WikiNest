// `pnpm ask "question"` — answer a question from the persisted KB index using the
// single-shot BM25 RAG pipeline. Mirrors the reference markdown_kb `POST /chat`
// plus its startup `load_index_json` (loads `.kb/index.json` at process start).

import "dotenv/config";
import { join } from "node:path";
import { KbIndex } from "../src/search/bm25.js";
import { runQuery } from "../src/search/query.js";
import { ensureWorkspace, workspaceRoot } from "../src/workspace.js";

async function main(): Promise<void> {
  const question = process.argv.slice(2).join(" ").trim();
  if (!question) {
    process.stderr.write('Usage: pnpm ask "your question"\n');
    process.exit(2);
  }

  const root = await ensureWorkspace(workspaceRoot());
  const indexPath = join(root, ".kb", "index.json");

  const index = await KbIndex.load(indexPath);
  if (!index) {
    process.stderr.write(
      `No index at ${indexPath}. Run \`pnpm kb:index\` first.\n`,
    );
    process.exit(1);
  }

  // Stream the model's answer live; the short-circuit paths (not-indexed /
  // refusal) don't fire onDelta, so print their returned answer instead.
  let streamed = false;
  const { answer, sources } = await runQuery(index, question, {
    onDelta: (text) => {
      streamed = true;
      process.stdout.write(text);
    },
  });

  if (streamed) process.stdout.write("\n");
  else process.stdout.write(answer.trimEnd() + "\n");

  if (sources.length > 0) {
    process.stderr.write("\nSources:\n");
    for (const s of sources) {
      process.stderr.write(`  ${s.source}  (score=${s.score})\n`);
    }
  }
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
