// `pnpm ask "question"` — answer a question from the wiki. Goes through `core.query`, the
// same router the UI uses: simple lookups take the fast BM25 path; questions that name a
// Collection (or that BM25 can't match) are escalated to the tool-using agent.

import "dotenv/config";
import { query } from "../src/api/core.js";
import { DEFAULT_TOPIC } from "../src/workspace.js";

async function main(): Promise<void> {
  const question = process.argv.slice(2).join(" ").trim();
  if (!question) {
    process.stderr.write('Usage: pnpm ask "your question"\n');
    process.exit(2);
  }

  // Stream the answer live; the short-circuit paths (not-indexed / refusal) don't fire
  // onDelta, so print their returned answer instead.
  let streamed = false;
  const { answer, sources } = await query(DEFAULT_TOPIC, question, {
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
      process.stderr.write(`  ${s.source}${s.score != null ? `  (score=${s.score})` : ""}\n`);
    }
  }
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
