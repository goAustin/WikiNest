# Phase 3 — Product surface (implementation plan)

*Companion to [`IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md) Phase 3 and
[`ARCHITECTURE.md`](../ARCHITECTURE.md) §4 (the Core↔UI contract), §3.4 (the model
adapter). The plan file says **what** to build; this document says **how**, with
concrete file paths, signatures, and validation steps. It records the deliberate
decisions taken for this phase — see the call-outs.*

**Goal:** non-programmers can use it. A local-first desktop-style client wraps the
Phase 1–2 core so a user can browse pages, ask questions, ingest sources, file
answers, and undo — without a terminal or git — and can switch the model across
providers.

**Phase exit:** a shippable local-first product with multi-model support. `pnpm
serve` exposes the §4 contract over localhost; the Vite UI in `ui/` consumes it; the
model picker spans Anthropic + four OpenAI-compatible providers, greying out any
whose key is unset.

**Toolchain:** Node 22+ · **pnpm** · TypeScript · ESM · run TS via `tsx`. The core
(`src/agent/`, `src/ops/`, `src/search/`, `src/git/`, `src/model/`) is reused
**unchanged in spirit** — Phase 3 adds exactly one new boundary (`src/api/`) and one
new surface (`ui/`). Canonical design reference:
[`agent-loop-skeleton.md`](../agent-loop-skeleton.md).

> **Decision 1 — the §4 contract is a transport-agnostic module, not a server.** The
> boundary lives in `src/api/core.ts` as plain async functions returning documented
> shapes (`src/api/types.ts`). `src/api/server.ts` is *one* transport over it (Node
> `http`, no framework); a future Tauri/Electron shell can bind the same functions to
> IPC instead. This keeps "local-first desktop app" a packaging choice, not an
> architectural commitment — and keeps the contract testable without a socket.
>
> **Decision 2 — streaming ops use SSE; reads/undo/history are plain JSON.** `query`,
> `ingest`, and `fileAnswer` emit incrementally (answer deltas, agent-loop events),
> so they're Server-Sent Events with a small `StreamEvent` envelope. `listPages`,
> `getPage`, `listProviders`, `history`, `undo` are request/response JSON. One closed
> set of event kinds (`delta` / `event` / `done` / `error`) carries every stream.
>
> **Decision 3 — the UI is a Claude Design export, wired to the live core in place.**
> The client was generated as a static, mock-data design (commit `f79f593`) and then
> rewired screen-by-screen to the real API (`430d81c`) rather than rebuilt. Plan §3.2
> is therefore largely a **verify checklist** against the existing surface; the real
> engineering is the `ui/src/api/client.ts` seam that replaced the mock data layer.
>
> **Decision 4 — one registry is the single source of truth for providers/models.**
> `src/model/registry.ts` lists every provider, its wire `kind`, its key env var, and
> its base URL; the model picker is *rendered from it* (served by `GET /api/providers`)
> so there is no second list to drift. Adding a provider is one array entry.
>
> **Decision 5 — one OpenAI-compatible adapter serves four providers.** OpenAI,
> DeepSeek, MiniMax, and GLM all speak `/chat/completions`, so they share
> `src/model/openai.ts`; only `baseURL` + key env var differ per registry row.
> Anthropic alone keeps its own adapter. No LiteLLM, no gateway (per §3.4).

---

## 3.1 Core↔UI API (`src/api/`)

The §4 contract, implemented as the boundary wrapping the working core. The
discipline carried over from the core is explicit in the module header: **query is
read-only; `ingest`/`fileAnswer` are the only mutators and each is one reversible
commit; `raw/` is immutable; the BM25 index is rebuilt by the ops themselves (and by
`undo`)** so reads never see stale state.

**Deliverable — wire shapes (`src/api/types.ts`)**

The shapes every operation returns. Notable fields:

- `PageSummary` / `PageContent` — catalog row vs full page; `PageContent` carries raw
  `markdown` (the core stores markdown, the **UI owns presentation** — the design's
  Block model renders client-side). `getPage` → `null` means not-found.
- `PageKind` / `PageGroup` — classification (`index`/`log`/`concept`/`entity`/
  `summary`/`answer`/`source`/`page`; `wiki` vs `raw`) so the browser can badge/group.
- `QueryResult { answer, grounded, sources }` — `grounded:false` flags the two
  short-circuits (not-indexed / refusal) so the UI can style an ungrounded reply.
- `MutationResult { committed, oid?, touched, terminal, page? }` and
  `IngestResultDto` (adds `rawPath`) — `terminal` exposes how the loop ended
  (`end_turn` = success); `page` is the best page to navigate to after the write.
- `UndoResult { undone: {…} | null }` — `null` = nothing to undo (only baseline left).
- `ProviderInfo` / `ModelInfo` / `ProvidersResult` — the picker snapshot; `configured`
  drives greying-out; key *values* are never exposed, only whether the env var is set.
- `StreamEvent` — the SSE envelope (`delta` | `event` | `done` | `error`).

**Deliverable — the boundary functions (`src/api/core.ts`)**

```ts
export function listPages(): Promise<{ pages: PageSummary[] }>;
export function getPage(path: string): Promise<PageContent | null>;
export function listProviders(): Promise<ProvidersResult>;
export function query(question: string, opts?: { onDelta?; model? }): Promise<QueryResult>;
export function ingest(source: string, opts: { onEvent?; signal; model? }): Promise<IngestResultDto>;
export function fileAnswer(question: string, answer: string, opts: { onEvent?; signal; model? }): Promise<MutationResult>;
export function undo(): Promise<UndoResult>;
export function history(page?: string): Promise<HistoryEntry[]>;
```

Each is a thin wrapper over the existing core, all rooted at `workspaceRoot()` via
`ensureWorkspace` so a fresh clone works:

- `listPages` walks `wiki/` + `raw/` for `.md`, deriving title (first `# Heading`,
  else filename) and `classify`ing each (the schema's `**Type:**` line distinguishes
  entity/concept/summary). Reads no model.
- `getPage` contains the read to the vault — rejects `..` traversal and non-`.md`.
- `query` loads (or first-run rebuilds) the BM25 index, runs `runQuery`, and sets
  `grounded` by comparing the answer to the two canned short-circuit messages.
- `ingest` / `fileAnswer` delegate to the Phase 2 ops verbatim and compute `page` via
  `primaryPage(touched)` (first `wiki/` page that isn't `index.md`/`log.md`).
- `undo` calls `undoLast` then **rebuilds the index** so queries match the reverted
  tree — the one place outside the ops that must reindex.

**Deliverable — local HTTP transport (`src/api/server.ts`, `scripts/serve.ts`)**

Node `http`, no framework. CORS-open (localhost dev), `OPTIONS` preflight handled.
Routes map 1:1 to the contract:

| Method | Path | Kind | → core |
|---|---|---|---|
| GET | `/api/pages` | JSON | `listPages` |
| GET | `/api/page?path=` | JSON | `getPage` (404 on null) |
| GET | `/api/providers` | JSON | `listProviders` |
| GET | `/api/history?page=` | JSON | `history` |
| POST | `/api/undo` | JSON | `undo` |
| POST | `/api/query` | SSE | `query` (delta → answer chunks) |
| POST | `/api/ingest` | SSE | `ingest` (event → agent-loop events) |
| POST | `/api/file-answer` | SSE | `fileAnswer` |

The streaming routes wire an `AbortController` to `req.on("close")` so a client
disconnect aborts the operation (which then rolls back per Phase 2). `pnpm serve`
loads `dotenv/config` (for the provider keys), starts the server on `API_PORT`
(default `8787`), and installs SIGINT/SIGTERM shutdown.

**Validate**

```bash
pnpm serve &
curl -s localhost:8787/api/pages | head        # catalog of seed pages
curl -s 'localhost:8787/api/page?path=wiki/Ada%20Lovelace.md' | head
curl -s localhost:8787/api/providers            # provider/model snapshot, configured flags
curl -sN -XPOST localhost:8787/api/query -d '{"question":"Who designed the Analytical Engine?"}'
```

Every operation is callable across the boundary and returns the documented shape;
the SSE routes stream `delta`/`event` frames then a `done` payload.

---

## 3.2 Client UI (`ui/`)

Local-first client (Vite + React + TS). Each sub-step from the plan is independently
useful and present in the export; Phase 3.2 wires them to the live core.

**Deliverable — the API seam (`ui/src/api/client.ts`)**

The mock data layer is replaced by a browser client whose wire types mirror
`src/api/types.ts`. `getJson` for the read paths; `postSse` reads the streamed
response, splits on `\n\n` frames, dispatches `delta`/`event` to a callback, resolves
on `done`, rejects on `error`. Exposes the contract 1:1: `listPages`, `getPage`,
`getProviders`, `history`, `undo`, `query`, `ingest`, `fileAnswer`. Vite proxies
`/api` to `pnpm serve` in dev.

**Deliverable — the screens (verify checklist)**

- **(a) page browser + viewer** — sidebar from `listPages` (grouped wiki/raw, badged
  by `kind`); `Reader.tsx` renders a page's `markdown` (`lib/markdown.ts`), resolving
  `[[wikilinks]]` to navigation.
- **(b) chat / query pane** — `Chat.tsx` streams an answer via `query`'s `onDelta`,
  shows cited `sources` and a grounded/ungrounded treatment; offers **file this
  answer** → `fileAnswer` (streaming agent events), then navigates to the new `page`.
- **(c) ingest** — drag-drop / paste a path or URL → `ingest`, render the agent-loop
  `event` stream as progress, land on the touched page; surface a non-`end_turn`
  `terminal` as "rolled back, nothing committed".
- **(d) undo / history panel** — `history` lists operations; `undo` reverts the last
  and refetches the catalog (the core reindexed already).
- **model picker** — rendered from `getProviders`; a provider with `configured:false`
  is greyed with its `envKey` shown; the chosen `model` is threaded into `query` /
  `ingest` / `fileAnswer`.

**Validate**

A non-technical user can, with `pnpm serve` + the UI running: ingest a source, ask a
question, read the cited answer, optionally file it, and undo a change — without
touching a terminal or git. (Pending: a Claude-in-Chrome end-to-end pass.)

---

## 3.3 Remaining model providers (`src/model/`)

Add OpenAI and OpenAI-compatible providers (DeepSeek, MiniMax, GLM) behind the
existing adapter interface (§3.4) — no LiteLLM, no gateway.

**Deliverable — the registry (`src/model/registry.ts`)**

The single source of truth. `ProviderSpec` (id, label, `kind`, `envKey?`, `baseURL?`,
display glyph/color) and `ModelSpec` (vendor `id`, name, `provider`, `ctx`, flags).
Ships Anthropic + OpenAI + DeepSeek + MiniMax + GLM, each one array row; models grouped
under their provider with one `isDefault`. Helpers: `resolveProvider(model)` (unknown
id → default provider, but the unknown id still flows through so the vendor's own "no
such model" surfaces honestly), `apiKeyFor`, `isConfigured` (keyless **or** env var
present).

> **Base URLs and model ids are the vendors' documented defaults at time of writing**
> and live *only* here — confirm against each provider's docs and adjust in this one
> place.

**Deliverable — the dispatch + adapter (`src/model/index.ts`, `openai.ts`)**

`getProvider(model)` resolves the registry row → `AnthropicProvider` for
`kind:"anthropic"`, else the single `OpenAICompatibleProvider` configured with that
row's `baseURL` + key. Callers stay provider-agnostic; only the model id crosses the
boundary.

**Deliverable — key handling**

Keys live in a gitignored `.env`, loaded by `dotenv/config` in the scripts; one var
per provider. `listProviders` reports `configured` per provider (never the key value)
so the picker greys-out instead of failing a request.

**Validate**

With a second provider's key in `.env`, switch the active model in the picker and
confirm `pnpm ask` / the chat pane still answer; with the key absent, that provider
shows greyed (`configured:false`) and the default keeps working.

> **Local models (Ollama).** The same keyless OpenAI-compatible adapter also serves a
> local Ollama server for both chat and tool-execution ops. Making the agentic path
> work needed two Ollama-specific fixes (context-window truncation; per-model tool
> capability) — see [`ollama-local-models.md`](./ollama-local-models.md).

---

## Out of scope for Phase 3

Deferred — do not build now (Phase 4, each behind its own trigger):

- Python ingestion service (PDFs / messy docs), lint, richer answer forms.
- Any vector-DB / FTS5 / index-sharding swap of the BM25 path.
- Packaging into an actual Tauri/Electron binary — the boundary is ready for it
  (Decision 1), but the localhost server is the Phase 3 shell.
- No test framework is added — validation stays runnable (`curl` against `pnpm
  serve`, the UI walkthrough) plus `pnpm typecheck`, matching the repo's style.
