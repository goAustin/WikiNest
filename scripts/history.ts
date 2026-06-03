// `pnpm history [page]` — list the wiki's operation log (the user-facing view of the
// vault's git history). With a page path, show only operations that touched it, e.g.
//   pnpm history "wiki/Ada Lovelace.md"

import { ensureRepo, history } from "../src/git/repo.js";
import { workspaceRoot } from "../src/workspace.js";

async function main(): Promise<void> {
  const page = process.argv.slice(2).join(" ").trim() || undefined;
  const repo = await ensureRepo(workspaceRoot());

  const entries = await history(repo, page);
  if (entries.length === 0) {
    process.stderr.write(`No operations${page ? ` touching ${page}` : ""}.\n`);
    return;
  }

  for (const e of entries) {
    process.stdout.write(`${e.date}  ${e.oid.slice(0, 8)}  ${e.subject}\n`);
    if (e.touched.length > 0) {
      process.stdout.write(`    ${e.touched.length} file(s): ${e.touched.join(", ")}\n`);
    }
  }
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
