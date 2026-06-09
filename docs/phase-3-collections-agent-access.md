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

- **The product UI ask box is unchanged.** It uses `core.query` → `runQuery` (BM25 + one
  grounded model call, **no tools**), a separate path from the agentic chat. This feature
  is therefore reachable from the **CLI chat** (`npm run agent`), not the UI ask box.
  Wiring an agentic ask into the UI is a larger, separate piece and is **out of scope**.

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
