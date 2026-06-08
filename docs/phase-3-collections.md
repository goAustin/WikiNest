# Phase 3 — Collections (user page-grouping overlay)

*Companion to [`docs/phase-3-implementation.md`](./phase-3-implementation.md). Records
**how** the Collections feature was built and the deliberate decisions taken — see the
call-outs.*

**Goal:** let the user organize wiki pages into personal, named groups — e.g.
sub-grouping **Entities** into "Companies", "Notable Figures", "Universities" — **without
disturbing** the semantic `kind` ontology (Concept / Entity / Summary) the LLM reads and
writes. A Collection *references* existing pages; it never copies or moves them. The zone
renders **above** the kind-groups in the sidebar and is display-only — the LLM never reads
it.

> **Context.** A prior ad-hoc "sections" attempt (client gazetteer + `wiki/sections.json`
> + LLM hint-routing + accent themes) was reverted by the user as too tangled. Collections
> is the clean-slate replacement: a smaller, server-authoritative, LLM-invisible overlay
> with a single storage file and no agent-prompt changes.

## Decisions

- **Storage — per-topic server-side file.** `<vault>/collections.json`
  (`{ collections: [{ id, name, members: [] }] }`); `members` are workspace-relative page
  paths. Durable (survives browser cache clears), co-located with the pages, single source
  of truth. *(Trade-off over localStorage: a small CRUD API surface — but the data
  references real vault content, so it belongs with the vault.)*
- **Reference by path, not by id.** The whole system uses path as page identity
  (wikilinks, citations, `getPage`, git history are all path-keyed); there are no page
  IDs. Collections follow suit rather than introducing a parallel identity scheme.
- **Many-to-many.** A page may belong to multiple collections (membership lives in each
  collection's `members[]`).
- **Display-only.** The LLM is never told about collections — no `ingest`/`fileAnswer`
  prompt changes. Manual filing only; the storage leaves room for opt-in auto-filing later
  (a per-collection `hint`), but that is **not** built.

> **Call-out — gitignored, so edits stay out of Undo/History.** `collections.json` is
> added to `IGNORED_PREFIXES` in `src/git/repo.ts` (the load-bearing runtime guard:
> `commitOperation`'s status-matrix loop skips it, so a later ingest/file op can't sweep
> it into a content commit and a reset-style `undo` never reverts it) **and** to the
> `.gitignore` written at vault init (belt-and-suspenders for fresh vaults' `git status`).
> Collection edits are therefore immediate and unlogged — they are metadata, not wiki
> content.

> **Call-out — ghost members are pruned on read.** The agent occasionally rewrites/merges
> a page, leaving a dead member path. `listCollections` drops members not present in the
> live page catalog (display-only; the stored file is left as-is until the next edit
> rewrites it). Deliberate, not a silent gap — pages are not auto-rerouted.

> **Call-out — invisible to the LLM by construction.** The JSON sidecar is not walked by
> `listPages`/`walkMarkdown` nor indexed by BM25 (both touch only `.md`), and no agent
> tool reads it. The pages' `kind` and `**Type:**` line are completely untouched.

## What changed

**Backend (the §4 core boundary + its transport):**
- `src/api/types.ts` — `Collection { id, name, members[] }` and `CollectionsResult`.
- `src/api/core.ts` — storage helpers (`readCollections` tolerant of missing/corrupt →
  empty; `writeCollections` pretty JSON) and CRUD: `listCollections` (with ghost-prune),
  `createCollection` (returns the new row so the UI can immediately add a member),
  `renameCollection`, `deleteCollection`, `setCollectionMember` (idempotent add/remove).
  Ids are `"col-" + randomUUID().slice(0,8)`. Read-modify-write — fine for a single local
  user.
- `src/api/server.ts` — JSON routes (no streaming): `GET /api/collections`,
  `POST /api/collections` (+ `/rename`, `/delete`, `/member`), all `topic`-scoped via the
  existing `topicOf`/`send`/`readJson` helpers.
- `src/git/repo.ts` — `collections.json` added to `IGNORED_PREFIXES` and the init
  `.gitignore` (see the git call-out above).

**UI:**
- `ui/src/api/client.ts` — `Collection`/`CollectionsResult` types + mirrored client
  functions over a new `postJson` helper, all carrying `topic`.
- `ui/src/components/App.tsx` — `collections` state + `loadCollections` (keyed by
  `topicId`, loaded alongside pages and on topic switch) + create/rename/delete/set-member
  handlers that update state from the server's returned (pruned) listing. An `undo` also
  reloads collections so removed pages drop out.
- `ui/src/components/Reader.tsx` — `CollectionsZone` (sidebar group **above** `GROUPS`;
  each member reuses the page-row renderer and `nav`s to the *same* page; inline create /
  rename / delete / per-member remove) and `PageCollections` (chips + "＋ Collection" menu
  in the reader `sheet-meta` — the primary "add to collection" affordance, including "New
  collection…").
- `ui/src/styles.css` — `.col-*`, `.page-col*`, `.pc-*`, reusing existing tokens; no new
  design language.

> **Call-out — a thin "Collections ＋" header shows even when empty.** The collection
> *list* stays hidden until the first collection exists (additive — kind-groups remain the
> default), but a one-line header with a create affordance is always present in the
> sidebar so the action is discoverable there as well as from a page's header.

## Validation
- `pnpm typecheck`; `cd ui && pnpm build` — both clean.
- **HTTP E2E (`pnpm serve`):** create → add members → second collection sharing a page
  (many-to-many) → remove / rename / delete all return the expected pruned listings.
- **Git isolation (fresh vault):** the vault `.gitignore` includes `collections.json`;
  `git status` is clean; the file is untracked and absent from the baseline commit.
- **Ghost-prune:** deleting a member page's `.md`, then `GET /api/collections`, drops that
  member.
- **Per-topic isolation:** collections on one topic do not appear on `default`.

## Out of scope
LLM auto-filing into collections (the deferred per-collection `hint`), cross-device sync,
drag-reordering of members, nested collections, and any change to the page `kind`/`**Type:**`
ontology.
