// Deterministic check of the markitdown ingest seam — NO model involved. Converts a tiny
// temp CSV via convertToMarkdown and asserts non-empty markdown that carries the data.
// Skips cleanly (exit 0) if the converter venv isn't set up yet, so it's CI-safe.
//
//   tsx scripts/check-ingest-convert.ts   (or: pnpm check:ingest)

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertToMarkdown } from "../src/ingest/convert.js";

async function main(): Promise<void> {
  const tmp = await mkdtemp(join(tmpdir(), "wiki-ingest-"));
  const csv = join(tmp, "sample.csv");
  await writeFile(
    csv,
    "name,role\nAda Lovelace,mathematician\nAlan Turing,computer scientist\n",
    "utf8",
  );
  try {
    const md = await convertToMarkdown(csv, { signal: AbortSignal.timeout(120_000) });
    const ok = md.trim().length > 0 && md.includes("Ada Lovelace") && md.includes("Turing");
    if (ok) {
      process.stdout.write(
        "  ok   markitdown converts a CSV to non-empty markdown\n\nIngest-convert check passed.\n",
      );
      process.exit(0);
    }
    process.stdout.write(`  FAIL converted markdown missing expected content:\n${md}\n`);
    process.exit(1);
  } catch (err) {
    const msg = (err as Error).message;
    if (/ingest:setup|interpreter not found|markitdown not available/i.test(msg)) {
      process.stdout.write(`  skip converter not set up — run \`pnpm ingest:setup\`:\n       ${msg}\n`);
      process.exit(0);
    }
    process.stderr.write(`\nFatal: ${msg}\n`);
    process.exit(1);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
