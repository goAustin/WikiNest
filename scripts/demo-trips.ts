// `pnpm demo:trips` — install the public Trips demo vault into the ignored runtime
// workspace so a fresh clone can exercise travel schemas, maps, plans, gaps and history.

import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { ensureRepo } from "../src/git/repo.js";
import { rebuildIndex } from "../src/search/reindex.js";
import { topicVaultRoot } from "../src/workspace.js";

async function populated(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length > 0;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const force = process.argv.includes("--force");
  const source = join(process.cwd(), "examples", "trips");
  const dest = topicVaultRoot("trips");

  if ((await populated(dest)) && !force) {
    process.stderr.write(
      `Trips demo already exists at ${dest}\n` +
        "Run `pnpm demo:trips -- --force` to replace it.\n",
    );
    return;
  }

  if (force) await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  await cp(source, dest, { recursive: true });

  const repo = await ensureRepo(dest);
  const { filesIndexed, sectionsIndexed } = await rebuildIndex(dest);

  process.stdout.write(
    `Installed WikiNest Trips demo at ${dest}\n` +
      `Initialized vault git history at ${repo.gitdir}\n` +
      `Indexed ${filesIndexed} file(s), ${sectionsIndexed} section(s).\n` +
      "Start `pnpm serve` and `cd ui && pnpm dev`, then open the Trips topic.\n",
  );
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
