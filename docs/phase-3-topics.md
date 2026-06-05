# Phase 3 — Topics (per-topic vaults)

*Companion to [`docs/phase-3-implementation.md`](./phase-3-implementation.md). Records
**how** the topics/workspaces feature was built and the deliberate decisions taken —
see the call-outs.*

**Goal:** different kinds of knowledge (a coffee wiki, a trip, a message log) stay in
separate **topics**, each its own self-contained vault — own pages, own git history
(undo/history), own BM25 index. Ingest / file-answer / undo on one topic never touch
another. A topic switcher at the top of the sidebar makes switching ≤3 steps.

## Decisions
- **Layout — uniform `topics/<id>/` + migration.** Every topic (including the built-in
  `default`) lives at `<container>/topics/<id>/`. On first use, a one-time idempotent
  migration moves a legacy `<container>/{wiki,raw,.git,.kb}` into `topics/default/`,
  preserving git history and the `.kb` index.
- **New topics are seeded** from `seed/` (same demo content as `default`), each an
  independent vault. *(Trade-off: every new topic starts with the sample wiki rather
  than empty.)*
- **Metadata is client-side.** The topic list + name + colour live in the browser
  (localStorage); the **vault** is auto-provisioned server-side the first time a
  `topic=<id>` is seen. No `topics.json` manifest and **no `/api/topics` CRUD** routes.

> **Call-out — `WIKI_WORKSPACE` semantics changed.** It now points at the topics
> *container* (which holds `topics/<id>/`), not at a single vault. The default vault is
> `$WIKI_WORKSPACE/topics/default`. CLI scripts and tests that set `WIKI_WORKSPACE` keep
> working — absent a `topic` param the API resolves to `default`.

## What changed

**Backend (the single seam — `workspaceRoot()` → routes):**
- `src/workspace.ts` — `topicsContainer()`, `topicVaultRoot(id)`, `safeId()` (rejects
  path separators / `..`), `migrateLegacyLayout()` (idempotent), and `ensureTopicVault(id)`
  (migrate → seed-if-empty → return root). `workspaceRoot()` is now a backward-compat
  alias for the `default` vault.
- `src/api/core.ts` — `topicId` is the first arg of `listPages`, `getPage`, `query`,
  `ingest`, `fileAnswer`, `undo`, `history`; each resolves its root via
  `ensureTopicVault(topicId)`. `ingest`/`fileAnswer` now pass `workspaceRoot` into the
  ops (previously they relied on the global default). `listProviders`/`saveUpload` stay
  global.
- `src/api/server.ts` — `topicOf()` reads `topic` from the query string (GET) or JSON
  body (POST); `/api/undo` gained a JSON body. Default `"default"`. Response shapes and
  SSE framing unchanged.
- **Unchanged** (already root-parameterized): `src/agent/*` (`ctx.root`), `src/git/*`
  (`ensureRepo(dir)`), `src/search/*` (`rebuildIndex(dir)`), `src/ops/prompts.ts`
  (`wikiDir` is vault-relative).

**UI:**
- `ui/src/api/client.ts` — every vault call carries `topic` (query param for GET, body
  field for POST), mirroring how `model` is threaded.
- `ui/src/components/TopicSwitcher.tsx` — `useTopics` (localStorage) + the switcher pill
  / popover (switch, rename, recolour, add). Built-in topic id is `default`. Popover
  shows the live count only for the active topic (no per-topic counts endpoint).
- `ui/src/components/App.tsx` — threads `topics.activeId` into all data calls; on switch
  it clears the path-keyed page cache (paths collide across vaults — every vault has
  `wiki/index.md`), reloads the catalog, reopens the topic's index, and clears the chat.

## Validation
- `pnpm typecheck`; `cd ui && pnpm build` — both clean.
- **Migration / isolation (`src/workspace.ts`):** a legacy container migrates into
  `topics/default` (index + `.git` preserved); a new topic auto-seeds its own vault;
  container holds only `topics/`; a traversal id is contained to `topics/default`.
- **HTTP:** `GET /api/pages?topic=default` vs `?topic=topic-x` return independent seeded
  catalogs; no `topic` param ⇒ `default` (200).
- **UI (`pnpm serve` + `cd ui && pnpm dev`):** switching reloads the catalog; the
  breadcrumb and pill are topic-aware; creating a topic provisions a separate vault dir.

## Out of scope
Server-side topic metadata/manifest, rename/recolour persistence across browsers,
`/api/topics` CRUD, deleting a topic, per-topic counts for inactive topics, and
topic-type-aware seeding.
