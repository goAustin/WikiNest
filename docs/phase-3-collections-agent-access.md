# Phase 3 — Collections agent access (chat reads collections; still can't write them)

*Companion to [`docs/phase-3-collections.md`](./phase-3-collections.md). That doc built
Collections as a **display-only, LLM-invisible** overlay. This doc records the deliberate
reversal of the "invisible" half **for the chat agent only**, and why every other path is
left untouched.*

**Goal:** let the **chat / query agent** answer questions *about* a collection — e.g.
"compare the companies in `COMPANIES`" — without copying files, without letting the LLM
modify collections, and without touching the ingest/file-answer or BM25-query paths. The
member pages already live in `wiki/` (which the agent can read); the only missing input is
the **name → members** mapping that lives in the LLM-invisible `collections.json`.

> **Context — why this is needed.** Collections are stored as references
> (`{ name, members: ["wiki/Tesla Inc.md", …] }`) and were deliberately hidden from the
> LLM (not indexed, not walked, no agent tool reads them — see `phase-3-collections.md`).
> So the agent *can already read every member page's content*, but has no way to learn
> that `COMPANIES` exists or which pages belong to it. The barrier is the grouping
> metadata, not the content — so the fix is a read-only name→members lookup, not file
> copying or a writable collections surface.

## Decisions

- **Chat only.** The `list_collections` tool and the ambient collection names go to the
  **query/answer agent** (`querySystemPrompt`, driven by `scripts/agent.ts`) — the only
  tool-using answer path. Ingest and file-answer get **neither**.

> **Call-out — ingest/file-answer are deliberately excluded.** They are write/filing
> operations that *cannot* modify collections (read-only) and re-filing into a collection
> is a manual user step (decided separately). Collection awareness there would be a
> capability for an action the agent cannot take — so by the harness principle ("give a
> function only the tools it needs") and CLAUDE.md §2 (no features for impossible
> scenarios), they are left exactly as they are. This is enforced structurally: the tool
> is **not** added to `ALL_TOOLS`; only the chat's registry includes it.

- **Ambient names + expand-on-demand.** The chat prompt always carries the *names* of the
  user's collections (cheap; a handful of tokens). To get a collection's member pages the
  agent calls `task_list_collections` on demand; it then reads those pages and follows
  `[[wikilinks]]` as it already does. Names give the agent the vocabulary; the tool keeps
  membership out of every prompt so context doesn't grow with the collection count.

- **The product UI ask box is unchanged *(in the foundation).*** It used `core.query` →
  `runQuery` (BM25 + one grounded model call, **no tools**), so the foundation was reachable
  only from the **CLI chat** (`npm run agent`). **Superseded by the follow-on below** —
  "[Routing the ask path through the agent](#routing-the-ask-path-through-the-agent-follow-on)"
  — which makes `core.query` a router so the ask box reaches the agent automatically.

- **Read-only enforced in code, not by obscurity.** Once the agent is told collections
  exist, the old "invisible by construction" protection no longer covers `collections.json`.
  Writes to it are blocked at the tool layer, mirroring the existing `raw/` immutability
  guard — so the read-only-to-the-LLM invariant becomes a real guard, satisfying the
  requirement that the LLM cannot modify collections.

> **Call-out — path-scoping alone does NOT protect `collections.json`.** It lives inside
> the vault root, so `resolveInRoot` permits it; a `--allow-writes` chat could otherwise
> `task_write` it. The guard is a code-level deny (see step 5), not a prompt instruction —
> never rest an invariant on the model behaving.

## Non-goals

No rename/merge propagation into collections, no auto-filing, no UI changes, no changes to
the BM25 query path, no changes to ingest/file-answer prompts or tools. (Membership
stays manually user-managed; a renamed page drops out of its collection on read via the
existing ghost-prune — unchanged here.)

## Implementation

1. **Shared collections reader — `src/api/collections.ts` (new leaf module).**
   `readCollections(dir)` is a private helper in `src/api/core.ts:288`. Move it (plus the
   collections-file path helper) into a leaf module with no agent-layer imports, so both the
   new tool and `scripts/agent.ts` reuse it without the agent layer importing the whole
   `core.ts` API. Re-point `core.ts` to import from it (import swap only — `readCollections`
   is used by `listCollections` and the collection CRUD fns; no logic change).
   *(Minimal alternative: just `export` `readCollections` from `core.ts`. The leaf module is
   preferred for clean layering.)*

2. **New read-only tool — `src/agent/tools/listCollections.ts` (new).** Implements `Tool`
   (`src/agent/tools/types.ts:36`); model name **`task_list_collections`** (matches the
   `task_*` convention). Empty input schema (returns all collections — they're few; the
   agent filters by name). `isReadOnly: true`, concurrency-safe, no write gating. `call`
   reads `readCollections(ctx.root)`, **existence-prunes** dead member paths via `fs.stat`
   under `ctx.root` (cheap; mirrors `listCollections`'s ghost-prune without pulling in
   `listPages`), and returns a compact text listing of names + member paths.

3. **Ambient names in the chat prompt — `src/agent/systemPrompt.ts`.** Extend
   `PromptOptions` with `collections?: string[]`; in `querySystemPrompt`, when non-empty,
   render a short **Collections** section (match the existing backtick/bold style, 2–4
   lines): list the names, state they are the user's display-only groupings, and that
   `task_list_collections` returns the member pages to read. No-op when empty.

4. **Wire the chat — `scripts/agent.ts`.** Fetch names
   `(await readCollections(workspaceRoot)).map(c => c.name)`; pass
   `querySystemPrompt({ collections: names })` (currently no-arg at `:125`); build the
   registry with the extra tool: `new ToolRegistry([...ALL_TOOLS, listCollectionsTool])`
   (replaces `new ToolRegistry()` at `:93`). `runOperation.ts:62` stays `new ToolRegistry()`,
   so ingest/file-answer never see the tool.

5. **Enforce read-only — `src/agent/tools/{paths,write,edit}.ts`.** Add a sibling to
   `isImmutableSource` (`paths.ts:40`), e.g. `isReadOnlySidecar(rel)` returning true for
   `collections.json`; add a deny in `write.ts validateInput` (~`:65`) and
   `edit.ts validateInput` (~`:75`) mirroring the `raw/` deny, message: *"collections.json
   is read-only — collections are managed by the user, not the agent."*

## Reused pieces

- `readCollections` — `src/api/core.ts:288` (moved to the leaf module).
- `Tool` / `ToolContext` (carries `root`, `writesAllowed`) — `src/agent/tools/types.ts:8,36`.
- `ToolRegistry(tools = ALL_TOOLS)` already accepts a custom list — `registry.ts:25`.
- Write-guard pattern — `isImmutableSource` + denies in `write.ts:65` / `edit.ts:75`.
- `querySystemPrompt` + `PromptOptions` — `src/agent/systemPrompt.ts`.

## Routing the ask path through the agent (follow-on)

The foundation above left the product ask box on BM25, so "Compare the companies in
`COMPANIES`" returned the `CANNOT_CONFIRM_MESSAGE` refusal there. This follow-on makes
`core.query` a **router**: simple lookups stay on the fast BM25 path; questions that need
tools go to a read-only agentic path. Both return the same `QueryResult { answer, grounded,
sources }`, so the SSE endpoint (`/api/query`) and the UI are untouched.

> **Context — why a router, not "always agent".** BM25 + one model call is fast, cheap, and
> gives ranked, scored sources; it's the right tool for "When was Ada Lovelace born?". The
> agent is multi-turn (several model calls) and only it can resolve a collection name or
> follow links across pages. Routing keeps the cheap path cheap and pays for the agent only
> when the question actually needs it.

### Decisions

- **Heuristic routing, no extra model call.** `core.query` picks the path from the prompt:
  (1) the question names a known collection → **agent** (BM25 searches page *content*, so it
  structurally can't resolve a collection *name*); (2) otherwise run BM25, and if it would
  refuse with **zero hits**, **escalate to the agent** instead of returning the refusal;
  (3) a model that can't use tools (`tools: false`) → always BM25.

> **Call-out — why not an LLM classifier.** A classifier would add a model call (latency +
> cost) to *every* question and need a configured tool-capable model. The two deterministic
> signals — a collection name appears, or BM25 finds nothing — cover the cases that actually
> need the agent, for free. Mis-routing to the agent is cheap (it answers general questions
> fine); the zero-hit escalation backstops the reverse mistake.

- **The agentic query is the read-only subset of an operation.** It reuses `runAgent` with
  `writesAllowed: false` and a read-only tool set (`QUERY_TOOLS` = read/list/glob/grep +
  `task_list_collections`) — no commit, no write/path tracking (unlike `runOperation`). The
  system prompt is the same collections-aware `querySystemPrompt({ collections })`.

- **Sources = pages the agent read.** `FileState` already records every `task_read`; the
  agentic path reports those (minus `index.md`/`log.md`) as sources. `QuerySource.heading`,
  `score`, and `content` become optional — the UI already null-guards them, so a payload
  with only `source` renders as title + path with **no UI change**.

> **Call-out — agentic sources are coarser than BM25's, by design.** No per-section score,
> heading, or snippet, and inline citation-number linking is approximate (the agent cites
> `(wiki/Foo.md)`, a different format than BM25's `file#heading`). Accepted for v1: the
> sources box still lists the right pages and they're clickable. Refine later if it matters.

### Implementation

6. **Expose reads — `src/agent/fileState.ts`.** Add `reads(): string[]` (enumerate the
   existing private read-set; `task_read` already calls `markRead`).
7. **Read-only tool set — `src/agent/tools/registry.ts`.** Add `export const QUERY_TOOLS =
   [readTool, listTool, globTool, grepTool, listCollectionsTool]`. `ALL_TOOLS` stays as-is
   (still excludes the collections tool, so ingest/file-answer are unaffected).
8. **Agentic query driver — `src/agent/queryAgent.ts` (new).** `runAgentQuery(root, question,
   opts) → { answer, readPaths }`: build a read-only `ctx`, `new ToolRegistry(QUERY_TOOLS)`,
   `querySystemPrompt({ collections })`, drive `runAgent` (bounded `maxTurns`/`maxTokens`),
   forward `text_delta` to `onDelta`, take the final answer via `textOf`, return
   `fileState.reads()` relativized.
9. **Router — `src/api/core.ts` `query()`.** Keep the index load + `NOT_INDEXED` path; then
   compute `goAgent = toolCapable && (mentionsCollection(question, names) ||
   index.search(question, K).length === 0)`. If so, call `runAgentQuery`, map `readPaths` →
   `sources`, set `grounded = answer non-empty && sources.length > 0`; else delegate to
   `runQuery` as today. `mentionsCollection` = case-insensitive whole-word match on the
   topic's collection names.
10. **Optional fields — `src/api/types.ts`.** Make `QuerySource.{heading,score,content}`
    optional.
11. **CLI parity — `scripts/ask.ts`.** Call `core.query(...)` instead of `runQuery` so
    `npm run ask` is routed too.

### Verification (routing)

- `npm run ask -- "Compare the companies in COMPANIES."` → routes to the agent, calls
  `task_list_collections`, reads BYD/OpenAI/Tesla, answers (no refusal); sources list those
  pages.
- `npm run ask -- "When was Ada Lovelace born?"` → BM25 fast path, one cited answer.
- `npm run ask -- "How do my universities relate?"` → no collection name, ~zero BM25 hits →
  escalates to the agent.
- Same three via the UI ask box (`npm run serve` + UI dev server): streaming works, the answer
  renders, the sources box appears.
- A `tools:false` model on a collection question stays on BM25 (no crash).

## Verification

1. **Typecheck:** `npm run typecheck`.
2. **Ambient + expand:** `npm run agent`; ask *"What collections do I have?"* → agent names
   `COMPANIES` without being told its members (ambient). Then *"Compare the companies in
   COMPANIES"* → it calls `task_list_collections`, gets `wiki/BYD.md` / `wiki/OpenAI.md` /
   `wiki/Tesla Inc.md`, reads them, follows `[[wikilinks]]` (e.g. `[[Elon Musk]]`), answers
   grounded.
3. **Read-only guard:** `npm run agent -- --allow-writes`; ask it to *"edit collections.json"*
   or *"add a page to COMPANIES"* → `task_write`/`task_edit` denied with the read-only
   message; agent reports it cannot modify collections.
4. **Scope isolation:** confirm `task_list_collections` is absent from ingest/file-answer
   (not in `ALL_TOOLS`; only the chat registry adds it) — an `npm run ingest` run exposes the
   original 6 tools only.
5. **Empty-collections vault:** a topic with no `collections.json` → no Collections section
   in the prompt; `task_list_collections` returns an empty listing (no crash).
