# Phase 1 — Agent core & query path (implementation plan)

*Companion to [`IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md) Phase 1 and
[`ARCHITECTURE.md`](../ARCHITECTURE.md) §3.3, §5, §6.1. The plan file says **what**
to build; this document says **how**, with concrete file paths, signatures, and
validation steps. It also records two deliberate divergences from the original
plan — see the call-outs.*

**Goal:** from a terminal, ask a question and get a good, citation-grounded answer
from hand-written wiki pages — the whole concept proven before any UI. *This is the
riskiest part; validate it first.*

**Phase exit:** `pnpm kb:index` builds a search index from `wiki/`, and
`pnpm ask "…"` returns a grounded answer citing the pages it used. The hand-rolled
agent loop + six filesystem tools also run headless (`pnpm agent`).

**Toolchain:** Node 22+ · **pnpm** · TypeScript · ESM · run TS via `tsx`. The model
adapter from Phase 0 (`src/model/`) is reused unchanged. Canonical design reference:
[`agent-loop-skeleton.md`](../agent-loop-skeleton.md).

> **Divergence 1 — tool names.** The skeleton uses a `task.*` namespace. The
> Anthropic API rejects `.` in tool names (`^[a-zA-Z0-9_-]+$`), so the implemented
> names are `task_read`, `task_write`, `task_edit`, `task_list`, `task_glob`,
> `task_grep`.
>
> **Divergence 2 — the query path is classic BM25 RAG, not agentic search.** Plan
> 1.2 / ARCHITECTURE §5 describe an agentic grep/read loop. By explicit decision the
> live query path is instead **single-shot BM25 RAG over heading-sections** with a
> persisted index (§1.2 below), ported from the `markdown_kb` reference. The agent
> loop + tools (§1.1) remain for tool-driven / ingest work (Phase 2); they are
> simply no longer how questions are answered. See the supersede notes in
> ARCHITECTURE §5/§6.1 and WIKI_SCHEMA's Query workflow.

---

## 1.1 Agent loop + the six filesystem tools

A hand-rolled tool-use loop — no orchestration framework. Built in the skeleton's
§10 order. All code under `src/agent/`.

**Deliverable — internal message representation (`src/agent/messages.ts`)**

- `LoopMessage` = the wire `Message` (`src/model/types.ts`) plus a `flags` bag
  (`isMeta`, `stopReason`, `turn`) that lives only inside the loop.
- Factory functions (`userText`, `userBlocks`, `assistantBlocks`, `toolResultBlock`,
  `metaMessage`, …) — messages are never built as bare object literals.
- `toWireMessages(LoopMessage[]) => Message[]` strips flags at the adapter boundary.

**Deliverable — normalization pipeline (`src/agent/normalize.ts`)**

`normalize(LoopMessage[]) => Message[]`, run before *every* model call, composed of
independently testable steps (skeleton §5): strip meta → ensure every `tool_use` has
a matching `tool_result` (synthesize an error result if missing) → strip orphaned
tool results → merge consecutive same-role messages.

**Deliverable — tool interface + registry (`src/agent/tools/`)**

- `types.ts` — the uniform `Tool` interface (skeleton §3): `name`, `description`,
  `inputSchema`, `validateInput`, `checkPermissions`, `call(input, ctx, signal)`,
  plus `isReadOnly` / `isMutating` / `isConcurrencySafe?`. `ToolContext =
  { root, fileState, writesAllowed }`.
- `registry.ts` — `ToolRegistry` resolves `name → Tool` and exposes `toolDefs()`
  for the model. Adding a tool = one file + one array entry.
- `paths.ts` — `resolveInRoot(root, p)` confines every path to the workspace root
  (rejects `..`/absolute escapes).
- `../fileState.ts` — read-before-write cache: `task_write`/`task_edit` refuse a file
  not read this session.

**Deliverable — the six tools (`src/agent/tools/{read,list,glob,grep,write,edit}.ts`)**

| Tool | Notes | Flags |
|---|---|---|
| `task_read` | line-numbered, optional offset/limit; records the read | read-only, concurrency-safe |
| `task_list` | directory listing, dirs suffixed `/` | read-only, concurrency-safe |
| `task_glob` | Node `fs/promises.glob`, results relative to root | read-only, concurrency-safe |
| `task_grep` | ripgrep (`rg`); **falls back to a built-in JS scanner when no `rg` binary is present** (both capped at 200 matches, hidden files skipped) | read-only, concurrency-safe |
| `task_write` | create/overwrite; **gated on `--allow-writes`**; read-before-write on overwrite | mutating |
| `task_edit` | exact **unique** string replace (fails on absent/non-unique); **gated**; requires prior read | mutating |

**Deliverable — the loop (`src/agent/loop.ts`)**

`runAgent(provider, registry, ctx, systemPrompt, messages, signal, opts)` — a
`while (true)` async generator yielding `AgentEvent` (`text_delta`, `tool_use_start`,
`tool_call`, `tool_result`, `turn_end`) and returning `Terminal { reason, messages,
error? }` with reasons `end_turn | max_turns | aborted | error`. Per iteration:
normalize → stream → accumulate the assistant turn → extract tool calls (none ⇒
`end_turn`) → execute via validate→permission→call (**concurrency-safe tools fan out
under a cap, mutating run serially, results emitted in input order**) → append
results → loop. One `AbortSignal` threaded throughout; `max_turns` cap; a one-shot
`max_tokens` escalation+nudge (only when there are no tool calls, so complete tool
calls are never dropped).

**Deliverable — headless driver (`scripts/agent.ts`, `pnpm agent`)**

One-shot (`pnpm agent "q"`) and a multi-turn REPL (bare `pnpm agent`, loop state kept
across turns). Streams text to stdout, a compact tool trace to stderr; `SIGINT` →
abort into valid paired state. `--allow-writes` enables the mutating tools.

**Validate**

- `pnpm agent "…"` invokes each read tool correctly against `wiki/`.
- With `--allow-writes`, `task_write`/`task_edit` mutate a scratch file (read-before-
  write enforced; non-unique edit rejected); without it, both are denied.
- Ctrl-C mid-run exits cleanly (`[stopped: aborted]`), every `tool_use` paired.

---

## 1.2 Query path — classic BM25 RAG over heading-sections

*Ported from `Projects/build-moat-live-sessions/knowledge_base_qa_bot/scaffold/
markdown_kb` (`app/indexer.py`, `app/retrieval.py`). Single-shot: parse pages into
heading-sections → BM25-rank → inline top-k into one prompt → one grounded model
call with stable `file#heading` citations. All code under `src/search/`.*

**Deliverable — tokenization & slugs (`src/search/tokenize.ts`)**

`tokenize(text)` (lowercase → `[a-z0-9]+` runs → drop a small stop-word list) and
`slugify(text)` (`[^a-z0-9]+` → `-`, trim). Verbatim from the reference.

**Deliverable — heading-section parsing (`src/search/sections.ts`)**

`parseMarkdown(file, text) => Section[]`. `Section = { id, file, heading,
headingPath, content, tokens }`. A heading (`^#{1,6}\s+…`) flushes the previous
section and updates a level stack so a deep heading carries its ancestors in
`headingPath`. `id = "<file>#<slug(heading)>"` (e.g. `Ada Lovelace.md#design`) is the
citation surface. `tokens` mix heading-path + body words. Pre-heading content
synthesizes a `# <filename>` section so intros aren't dropped.

**Deliverable — BM25 index (`src/search/bm25.ts`)**

`KbIndex` class (the reference's module globals wrapped for testability):

- `build(wikiDir)` — parse every `wiki/*.md` **except `index.md` and `log.md`**
  (orientation map + op log are meta, not retrievable content); `rebuildStats()`.
- `bm25Score(queryTokens, section, k1=1.5, b=0.75)` — standard BM25 plus a
  **heading boost** (`+0.5` per query token overlapping the heading path).
- `search(query, k=3)` — top-k sections with `score > 0`.
- `save(path)` / `static load(path)` — persist/restore `.kb/index.json` (gitignored).

**Deliverable — query pipeline (`src/search/query.ts`)**

- `SYSTEM_PROMPT` — answer only from CONTEXT; every claim followed by a verbatim
  `[Source: file#heading]`; refuse with exactly *"I cannot confirm from the knowledge
  base."* when unsupported.
- `buildPrompt(query, ranked)` — a `CONTEXT:` block per section (`[Source: id]` /
  `Heading path: …` / content) then `QUESTION:`.
- `runQuery(index, question, opts?) => { answer, sources }`. **No-model
  short-circuits:** empty index → "not indexed yet"; zero BM25 hits → refusal. The
  `sources` array is assembled from the ranking (independent of the model), giving a
  verifiable round-trip: answer `[Source: id]` → `sources[]` → `Section.id` in
  `.kb/index.json` → a real heading in the page. `opts.onDelta` streams the answer.

**Deliverable — CLI (`scripts/kb-index.ts`, `scripts/ask.ts`)**

- `pnpm kb:index` → build + save the index; prints `{ files_indexed, sections_indexed }`.
- `pnpm ask "question"` → load `.kb/index.json` (clear error if missing), run the
  query, **stream** the answer to stdout, print a `Sources:` footer to stderr.

**Validate**

```bash
pnpm kb:index                                   # → {"files_indexed":N,"sections_indexed":M}
pnpm ask "Who designed the Analytical Engine?"  # answer cites [Source: Analytical Engine.md#…]
pnpm ask "What is the capital of France?"       # → "I cannot confirm…" (zero hits, no model call)
```

- Citation round-trip holds (answer id = `sources[]` id = `Section.id` = real heading).
- Removing `.kb/` makes `pnpm ask` report "not indexed yet" with no model call.
- A fresh `pnpm ask` process answers from the persisted index without re-indexing.

---

## Out of scope for Phase 1

Deferred — do not build now:

- Git versioning wrapper, ingest, answer-filing — **Phase 2** (the agent loop + the
  gated `task_write`/`task_edit` are the foundation; git undo lands before real edits).
- Core↔UI API and the client UI — **Phase 3**.
- Additional model providers — **3.3**.
- Python ingestion, lint, and a vector DB / FTS5 / `qmd` swap or index sharding —
  **Phase 4** (note: the BM25 search index was pulled forward into §1.2, but heavier
  search infrastructure remains deferred behind its original trigger).
