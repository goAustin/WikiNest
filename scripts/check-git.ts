// Deterministic proof of the Phase 2.1 git wrapper — NO model involved. This is the
// gate the rest of Phase 2 depends on (docs/phase-2-implementation.md §2.1 Validate):
// a simulated multi-file write produces exactly one commit; `undo` restores the prior
// state; the empty-diff guard holds; and undo at the baseline is a no-op.
//
//   tsx scripts/check-git.ts

import fs from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import git from "isomorphic-git";
import { commitOperation, ensureRepo, history, undoLast, type WikiRepo } from "../src/git/repo.js";

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) process.stdout.write(`  ok   ${msg}\n`);
  else {
    failures += 1;
    process.stdout.write(`  FAIL ${msg}\n`);
  }
}

async function logLen(repo: WikiRepo): Promise<number> {
  return (await git.log({ fs, dir: repo.dir, gitdir: repo.gitdir })).length;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const tmp = await mkdtemp(join(tmpdir(), "wiki-git-"));
  try {
    const repo = await ensureRepo(tmp);
    const base = await logLen(repo);
    check(base === 1, "ensureRepo makes a single baseline commit");

    // --- a multi-file write becomes ONE commit ---
    const files = ["wiki/A.md", "wiki/B.md", "wiki/C.md"];
    for (const f of files) await writeFile(join(tmp, f), `# ${f}\n`, "utf8");
    const commit = await commitOperation(repo, "test: three new pages");
    check(commit !== null, "commitOperation returns a commit");
    check(commit?.touched.length === 3, "commit reports the 3 touched paths");
    check((await logLen(repo)) === base + 1, "history grew by exactly 1 commit");

    // --- empty-diff guard ---
    const noop = await commitOperation(repo, "test: no changes");
    check(noop === null, "empty diff makes no commit");
    check((await logLen(repo)) === base + 1, "no extra commit was created");

    // --- undo restores prior state ---
    const undone = await undoLast(repo);
    check(undone?.touched.length === 3, "undoLast reports the reverted paths");
    check((await logLen(repo)) === base, "history shrank back by 1 commit");
    let allGone = true;
    for (const f of files) if (await fileExists(join(tmp, f))) allGone = false;
    check(allGone, "the 3 created files are gone after undo");

    // --- undo of a MODIFIED file restores its content (not just deletes) ---
    const idx = join(tmp, "wiki", "index.md");
    const original = await readFile(idx, "utf8");
    await writeFile(idx, `${original}\n## scratch\n`, "utf8");
    await commitOperation(repo, "test: edit index");
    await undoLast(repo);
    check((await readFile(idx, "utf8")) === original, "undo restores a modified file's content");

    // --- nothing to undo at the baseline ---
    while ((await logLen(repo)) > 1) await undoLast(repo);
    check((await undoLast(repo)) === null, "undo at the baseline is a no-op (returns null)");

    // --- history shape ---
    const hist = await history(repo);
    check(hist.length === 1 && hist[0].subject === "baseline: seed workspace", "history lists the baseline");

    process.stdout.write(failures === 0 ? "\nAll git-wrapper checks passed.\n" : `\n${failures} check(s) FAILED.\n`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
