# Phase 5 — Multi-turn chat (conversation history for the ask path)

**Goal:** make follow-up questions in the chat pane actually work. Today the pane says
"Ask a follow-up…" but every layer of the stack is stateless single-turn, so a follow-up
like *"Compare the companies in this collection"* (after *"What's in my companies
collection?"*) gets routed to the BM25 path and answers "I cannot confirm from the
knowledge base."

> **Context — the reported bug, traced.** The router (`src/api/core.ts`) sends a question
> to the agent only if the *current message* names a collection or BM25 finds nothing.
> "this collection" names no collection; BM25 finds lexical hits; the BM25 path can't see
> collections (the JSON sidecar isn't indexed) and its prompt forbids outside context — so
> it refuses. And even on the agent path, `queryAgent.ts` seeds
> `messages = [userText(question)]`: prior turns never reach the model. The UI likewise
> keeps only one Q/A pair (`ask()` *replaces* `conv`) and sends no history.

## Decisions

- **History travels with the request; the server stays stateless.** The client sends
  `history: Array<{ q: string; a: string }>` — prior *completed* turns, oldest-first — in
  the `/api/query` body. The UI already holds exactly this shape; no loop-internal message
  types cross the §4 core boundary. No server-side session state, no persistence across
  reloads.
- **Any history-carrying question goes to the agent** (when the model is tool-capable):
  `goAgent = toolCapable && (history.length > 0 || mentionsCollection(...) || bm25Empty)`.
  The BM25 path stays byte-identical — its retrieval is keyed on the literal question text
  ("compare them" retrieves garbage) and its prompt contract forbids prior context, so
  threading history there would mean query rewriting plus a prompt change. Turn-1 behavior
  is unchanged.

> **Call-out — chat-only models keep stateless follow-ups.** A `tools:false` model can
> never take the agent path, so its follow-ups remain single-turn BM25. Deliberate
> limitation, documented not fixed; threading history into the BM25 prompt is a possible
> later phase.

- **Agent seeding via existing factories.** `runAgentQuery` gains `history` and seeds
  `[...history.flatMap(t => [userText(t.q), assistantBlocks([textBlock(t.a)])]), userText(question)]`.
  Roles already alternate; `normalize.ts` guards defensively. No loop / system-prompt /
  tool changes.
- **Server-side cap is authoritative.** `/api/query` validates the array, drops empty
  entries, truncates each answer to ~8k chars, and keeps the last 6 turns. The client also
  slices to 6 as a courtesy. Missing/invalid history ⇒ `[]`, so old clients and
  `scripts/ask.ts` are unaffected.
- **UI becomes a real thread.** `Conversation` → `Turn` (+ stable `id` so streaming
  updates stop matching on question text, which breaks when the same question is asked
  twice); App holds `Turn[]`; ChatPane maps over turns reusing the existing
  q-bubble/a-block markup, with per-turn citation numbering and a per-turn "File into
  wiki" CTA. The ambient AskBar (visible only when the pane is closed) starts a **new**
  conversation; the chat-foot input **appends**. Topic switch clears turns.
- **Input is blocked while a turn streams.** Appending mid-stream would snapshot a
  half-written answer into the next request's history. No cancel UI added (none exists
  today).

## What changes

**Backend:** `src/api/types.ts` (`QueryTurn`), `src/agent/queryAgent.ts` (history
seeding), `src/api/core.ts` (router rule + pass-through), `src/api/server.ts`
(`parseHistory` validation/cap).

**UI:** `ui/src/api/client.ts` (history in the query body), `ui/src/types.ts`
(`Turn`), `ui/src/components/App.tsx` (turns state, append-style `ask`, per-turn filing,
streaming guard), `ui/src/components/Chat.tsx` (thread rendering, auto-scroll, disabled
input while streaming).

**Untouched:** `src/search/query.ts`, the agent loop/normalize/messages/system prompt,
ingest and file-answer paths, `scripts/ask.ts`.

## Validation

- `pnpm typecheck` (root) and `cd ui && pnpm typecheck`.
- Manual E2E on `workspace/topics/default` (COMPANIES = BYD, OpenAI, Tesla Inc): ask the
  collection-listing question, then the exact reported failure *"Compare the companies in
  this collection"* — must route to the agent, resolve the reference from turn 1, and
  ground the comparison; then "Compare them". Per-turn sources and filing; AskBar starts
  fresh; topic switch clears; regression-check a plain BM25 question and the `pnpm ask`
  CLI.

## Out of scope

Chat persistence across reloads, history-aware BM25 answering for chat-only models,
cancel/abort UI, filing a whole conversation (filing stays one Q/A pair).
