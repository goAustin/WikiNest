# Phase 2 — Write path & safety net (implementation plan)

*Companion to [`IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md) Phase 2 and
[`ARCHITECTURE.md`](../ARCHITECTURE.md) §3.1 (git as invisible library), §3.5
(ingest seam), §6.2 (answer-filing). The plan file says **what** to build; this
document says **how**, with concrete file paths, signatures, and validation steps.
It records the deliberate decisions taken for this phase — see the call-outs.*

**Goal:** the wiki populates and compounds — from real sources and from filed
answers — and **every mutation is one reversible commit**. Still terminal-driven.

**Phase exit:** `pnpm ingest <file|url>` and `pnpm file-answer` grow the wiki, each
operation a single commit; `pnpm undo` reverts the last operation and `pnpm history`
lists them. Git is never surfaced as commands a user runs — only as undo/history.

**Toolchain:** Node 22+ · **pnpm** · TypeScript · ESM · run TS via `tsx`. Reuses the
Phase 0 model adapter (`src/model/`) and the Phase 1 agent loop + six tools
(`src/agent/`) and BM25 query path (`src/search/`) **unchanged in spirit** — the
write path is built *on top*, not by rewriting them. Canonical design reference:
[`agent-loop-skeleton.md`](../agent-loop-skeleton.md).

> **Decision 1 — wiki data lives in a standalone `workspace/` git repo.** The repo
> root currently tracks dev source *and* wiki data in one history. A per-operation
> `undo` (reset to `HEAD~1`) on that shared repo could clobber source commits, so
> the wiki-data history must be independent. `wiki/` + `raw/` move into a
> self-contained `workspace/` that is its **own** git repo (gitignored from the dev
> repo). This mirrors the shipped product (a user opens a vault) and *simplifies*
> the wrapper: the workspace repo holds only wiki data, so a commit can stage the
> whole repo — no path scoping. **To keep onboarding/CI reproducible**, the seed
> pages stay **tracked in the dev repo under `seed/`**; `ensureWorkspace` copies
> `seed/` into a fresh `workspace/` on first run, so a clean clone → `pnpm kb:index`
> → `pnpm ask` still has the seed wiki to answer from. (Without this, a fresh clone
> would start from an empty baseline and Phase 1's hand-seeded validation would no
> longer reproduce from the repo.)
>
> **Decision 2 — `undo` is reset-style, not a revert commit.** The undone operation
> *disappears* from history (move the branch tip to its parent, restore the working
> tree), so History reads as "operations that currently exist" — matching an Undo
> button. `isomorphic-git` has no `reset --hard`; it is built from `log` / `checkout`
> / `writeRef` (§2.1).
>
> *Amended later (any-operation undo):* reset-style still applies to the **newest**
> operation; an **older** operation is undone with a new `undo: <subject>` inverse
> commit instead (`undoCommit` in §2.1), since moving the tip there would discard
> everything after it. Per-path safety: a file is reverted only when no later
> operation changed it after the undone commit; the rest are reported as skipped.
>
> **Decision 3 — operations are agentic.** Ingest and answer-filing reuse `runAgent`
> with a write-mode system prompt and `writesAllowed: true`; the model makes the
> multi-file edits through the existing `task_write`/`task_edit`. The commit is
> deterministic, made **once at the operation boundary**. Minimal new infra.
>
> **Decision 4 — atomic-or-nothing.** An operation that ends in
> `aborted`/`error`/`max_turns` rolls the working tree back to HEAD and makes no
> commit. An empty diff makes no commit — which is also how *declining to file* an
> answer leaves the wiki unchanged.

---

## 2.0 Workspace move & dependencies

*Prerequisite groundwork so the data repo is self-contained before any git code.*

**Deliverable — dependencies & ignore**

- Add (to `devDependencies`, matching the repo convention): `isomorphic-git`,
  `turndown`, `@types/turndown`.
- Dev repo `.gitignore`: add `workspace/`.
- `package.json` scripts: add `ingest`, `file-answer`, `undo`, `history` (each
  `tsx scripts/<name>.ts`). `scripts/check-git.ts` is run directly via `tsx`.

**Deliverable — seed template & the move**

- `git mv wiki seed/wiki` and `git mv raw seed/raw` — the seed pages (`index.md`,
  `log.md`, the five seed pages, `raw/.gitkeep`) stay **tracked in the dev repo
  under `seed/`** as the reproducible template.
- `workspace/` is created at runtime (gitignored from the dev repo), bootstrapped
  from `seed/` by `ensureWorkspace`. The BM25 index lives at `workspace/.kb/`.

**Deliverable — workspace resolver (`src/workspace.ts`)**

- `workspaceRoot()` → `process.env.WIKI_WORKSPACE ?? join(process.cwd(), "workspace")`.
  Single source of truth for where the vault lives.
- `ensureWorkspace(dir)` — if `dir` is absent/empty, copy `seed/` into it (files
  only, **no git**). Idempotent. `scripts/kb-index.ts` and `scripts/ask.ts` call it
  before reading so a fresh clone works; `ensureRepo` (§2.1) builds on it.

**Deliverable — repoint existing scripts**

- `scripts/agent.ts` — `const root = workspaceRoot()` (replaces `process.cwd()`);
  `ctx.root` is now the workspace, `wikiDir` stays `"wiki"`.
- `scripts/kb-index.ts`, `scripts/ask.ts` — resolve `wiki/` and `.kb/index.json`
  under `workspaceRoot()`.

**Validate**

```bash
pnpm kb:index
pnpm ask "Who designed the Analytical Engine?"   # still answers from the moved wiki
```

---

## 2.1 Git versioning wrapper (`src/git/repo.ts`)

`isomorphic-git` embedded as an invisible library — commit-per-operation and an
`undo` that reverts the last operation. **Built and validated before** any real
multi-file edit. Because `workspace/` is its own repo, `dir`/`gitdir` are the
standard pair (`gitdir = workspace/.git`) — no split-gitdir trick. A fixed commit
identity (`LLM-Wiki <agent@llm-wiki.local>`), since `isomorphic-git` requires an
author on every commit.

**Deliverable — the wrapper API**

```ts
export interface WikiRepo { dir: string; gitdir: string; }

// ensureWorkspace(dir) (copy seed/ if absent), then create workspace/.git if absent,
// write workspace/.gitignore (".kb/"), stage all, and make a "baseline" commit — so
// the first real operation always has a parent to undo to.
export function ensureRepo(dir: string): Promise<WikiRepo>;

// Stage every change (git.statusMatrix → add new/modified, remove deleted) and make
// ONE commit. Returns { oid, touched } or null if nothing changed (empty-diff guard).
export function commitOperation(repo: WikiRepo, message: string):
  Promise<{ oid: string; touched: string[] } | null>;

// Revert ONLY the given paths to their state at `ref` (default HEAD). For each path:
// present in ref's tree → checkout that version; absent (created after ref) → fs.rm
// + git.remove. Deletion is ALWAYS scoped to `paths` — it never enumerates or
// removes unrelated untracked files (a user draft note, workspace/.kb/, …). Used by
// failed-op rollback (paths = the op's writes) and by undo (paths = the tree-diff).
export function restorePaths(repo: WikiRepo, paths: string[], ref?: string): Promise<void>;

// Reset-style undo: git.log(depth:2) → parent P; compute the C-vs-P tree-diff path
// set; restorePaths(diff, P); writeRef branch → P. Returns the removed commit's
// { oid, subject, touched }, or null if HEAD has no parent (nothing to undo).
export function undoLast(repo: WikiRepo):
  Promise<{ oid: string; subject: string; touched: string[] } | null>;

// Operation list for a future History panel. Whole-wiki = map git.log(); for a page,
// keep commits whose tree-diff vs parent touches it (git.walk over TREEs, since
// isomorphic-git's log has no pathspec).
export function history(repo: WikiRepo, page?: string):
  Promise<Array<{ oid: string; subject: string; date: string; touched: string[] }>>;
```

The load-bearing detail is that deletion is **scoped to an explicit path set**,
never "all untracked files" (which would be `git clean -fdx`, not `reset --hard`, and
would nuke a user's unrelated draft on every rollback/undo). `checkout` restores
files tracked in `ref` but won't remove a created file absent from `ref`'s tree, so
`restorePaths` walks its given `paths` and `fs.rm` + `git.remove`s exactly the ones
`ref` lacks. `undoLast` feeds it the C-vs-P tree-diff; rollback feeds it the op's own
writes (§2.2).

**Deliverable — Undo / History CLIs**

- `scripts/undo.ts` (`pnpm undo`) — `ensureRepo` + `undoLast`; print
  `Undid: <subject>` or `Nothing to undo.`; rebuild the BM25 index afterward.
- `scripts/history.ts` (`pnpm history [page]`) — print the operation log.

**Validate (deterministic, no model — gates everything downstream)**

`scripts/check-git.ts` against a temp dir: `ensureRepo` → write 3 files under
`wiki/` → `commitOperation` → assert `git.log` grew by exactly 1 → `undoLast` →
assert the 3 files are gone/restored and the log shrank by 1. This is the plan's
"a simulated multi-file write produces one commit; `undo` restores the prior state."

---

## 2.2 Ingest (`src/ops/` + `scripts/ingest.ts`)

The ingest operation: read a source → write a summary page, update relevant
entity/concept pages, update `index.md`, append `log.md` — all as one commit.
Text / web / markdown only; **no Python yet** (ARCHITECTURE §3.5 keeps that seam
deferred behind the PDF/messy-document trigger).

**Deliverable — write-mode prompts (`src/ops/prompts.ts`)**

`ingestSystemPrompt()` extends the discipline in `src/agent/systemPrompt.ts` but in
write mode: the `[[Page Name]]` ⇄ `wiki/Page Name.md` mapping; "read `index.md`
first; read a page before editing it (the tools enforce this); link liberally and
bidirectionally; **`raw/` is immutable — never write there**." It mirrors the
WIKI_SCHEMA *Ingest* steps verbatim (summary page → entity/concept pages →
`index.md` → one `log.md` entry) so the schema stays the tuning surface.

**Deliverable — `raw/` tool guard (`src/agent/tools/write.ts`, `edit.ts`)**

In `validateInput`, after `resolveInRoot`, reject when `rel === "raw"` or
`rel.startsWith("raw/")` with *"raw/ is immutable: sources cannot be modified."* —
independent of `writesAllowed`. (Ingest's own copy into `raw/` uses plain `fs`, not
the tool, so it isn't blocked.)

**Deliverable — operation spine (`src/ops/runOperation.ts`)**

```ts
export async function runOperation(args: {
  repo: WikiRepo; ctx: ToolContext;           // writesAllowed:true, fresh FileState
  systemPrompt: string; seedMessages: LoopMessage[];
  commitMessage: (touched: string[]) => string;
  onEvent?: (e: AgentEvent) => void; signal: AbortSignal; model?: string;
}): Promise<{ committed: boolean; oid?: string; touched: string[]; terminal: TerminalReason }>;
```

Drives `runAgent` with a **raised cap** — `{ maxTurns: 50, maxTokens: 8192 }`.
ARCHITECTURE.md anticipates 10–15-file ingests; with read-before-write that's
~25–30 tool calls, well over the loop's `DEFAULT_MAX_TURNS` of 20 (`loop.ts:58`), so
the default would abort a normal ingest into a rollback. As the agent streams,
collect the paths it writes from the `task_write`/`task_edit` events — that exact set
is what rollback reverts (§2.1), so unrelated files are never touched.

On `end_turn` → `commitOperation` (and, on a real commit, rebuild the BM25 index via
`KbIndex.build` + `.save` so queries see new pages); on any other terminal →
`restorePaths(opWrites, "HEAD")` (atomic rollback), no commit; on empty diff →
`committed:false`. A non-`end_turn` terminal is **reported, not silent** — the CLI
prints e.g. `Stopped (max_turns) — rolled back, nothing committed` so the user never
gets an empty result with no explanation. Reuses the event-render pattern from
`scripts/agent.ts`.

**Deliverable — ingest operation (`src/ops/ingest.ts`)**

`ingest({ repo, ctx, source, onEvent, signal, model })`:
1. **Capture the source into `raw/` deterministically** (immutable): a local
   `.md`/`.txt` is copied verbatim; a URL (`http(s)`) is `fetch`ed and converted with
   `turndown(html)` → markdown. Filename from a slug; refuse on collision (raw is
   immutable). Returns the `raw/` path.
2. `seedMessages = [userText(<instructions + inlined source text + its raw/ path>)]`.
3. `runOperation` with `ingestSystemPrompt()`.

**Deliverable — CLI (`scripts/ingest.ts`, `pnpm ingest`)**

`pnpm ingest <path-or-url> [--model …]` — renders the agent stream like
`scripts/agent.ts`; on success prints the touched pages and the commit.

**Validate**

- `pnpm ingest <fixture article.md>` → a summary page + entity/concept pages
  created/updated, `index.md`/`log.md` updated; `git log` in `workspace/` shows
  **exactly one** new commit. `pnpm undo` restores the prior state. Repeat with a URL.
- A `task_write`/`task_edit` aimed at `raw/…` is rejected by the guard.

---

## 2.3 Answer-filing (`src/ops/fileAnswer.ts` + `scripts/file-answer.ts`)

`fileAnswer` — write a query answer back as a wiki page, wiring wikilinks and
updating `index.md` / `log.md`. **Reuses the 2.2 write path** end to end.

**Deliverable — file prompt (`src/ops/prompts.ts`)**

`fileAnswerSystemPrompt()`: "You are filing an *approved* answer as a durable page.
The question and answer are below. Create one new page capturing the answer, wire
wikilinks to the pages it relates to (and a backlink from at least one of them),
update `index.md`, append one `log.md` entry. Do not re-derive or change the
answer — you are persisting it. If it adds nothing new, make no changes." The last
clause + the empty-diff guard implement "declining leaves the wiki unchanged."

**Deliverable — file operation (`src/ops/fileAnswer.ts`)**

`fileAnswer({ repo, ctx, question, answer, … })`:
`seedMessages = [userText(<instructions + question + approved answer>)]`, then
`runOperation` with `fileAnswerSystemPrompt()`. No new infra beyond §2.2.

**Deliverable — combined REPL (`scripts/file-answer.ts`, `pnpm file-answer`)**

A loop: read a question → `runQuery` (BM25, from `src/search/`) → print the cited
answer → prompt `file this answer? [y/N]` → on `y`, run `fileAnswer` (write + one
commit + reindex); on `n`, do nothing. The query stays **read-only** unless the user
opts in.

**Validate**

- Ask, then file → a new navigable, committed page + `index.md`/`log.md` update +
  **one** commit; the page is then answerable by `pnpm ask` (index rebuilt).
- The decline path leaves `workspace/` `git status` clean — no commit, working tree
  unchanged (query stayed read-only).

---

## Out of scope for Phase 2

Deferred — do not build now:

- Core↔UI API and the client UI (the undo/history/ingest/file operations exposed
  above become the §4 contract) — **Phase 3**; additional model providers — **3.3**.
- Python ingestion service (PDFs / messy docs), lint, richer answer forms, and any
  vector-DB / FTS5 / index-sharding swap — **Phase 4**, each behind its own trigger.
- No test framework is added — validation stays runnable `tsx` scripts
  (`scripts/check-git.ts`) plus `pnpm typecheck`, matching the repo's existing style.
```
