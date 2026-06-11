# Phase 10 — Geo as a per-topic opt-in + lazy geocode backfill

**Goal:** stop treating geocoding as a global ingest behavior. Only topics whose
schema declares place types get geocoding at all (the shared ingest rules were
teaching geography to message-log vaults), and place pages that slipped through
without coordinates can be backfilled exactly when a map needs them — as a stored,
undoable operation, never as a render-time lookup.

## The schema flag

A type in a vault's `schema.json` may declare `"coords": true`, meaning "this
type's pages are single physical places". The travel template sets it on
`location` and `attraction`; the knowledge and message-log templates set nothing.
`readSchema` passes the flag through (and never onto `summary` — one-per-source
by invariant, never a place).

Two consumers, both derived from the same flag:

1. **Prompt assembly** (`src/ops/prompts.ts`): the ingest "Geocode place pages"
   rule is generated from the coord-flagged types — naming exactly them — and is
   **absent entirely** in vaults with none. A non-geo topic's ingest prompt
   carries zero geocoding text.
2. **The commit chokepoint** (`src/ops/coords.ts` via `runOperation`): the
   validator now takes the set of coord-type ids and strips a `**Coords:**` line
   from any page whose `**Type:**` is not in the set. What Phase 9 could only
   enforce for the engine invariants (Summary/Plan) is now enforced for **every**
   type — placement went from prompt rule to code guarantee, per topic. A vault
   with no geo types keeps no Coords line at all, no matter what a model writes.

## The lazy backfill

Pages can lack coordinates legitimately: ingested before Phase 9, or the agent
wasn't confident at ingest time. Rather than geocoding eagerly (wasted lookups on
places never mapped) or at render time (network-dependent, unstored,
uncorrectable), the backfill is **triggered by need and persisted as data**:

- `GET /api/ungeocoded` (`core.ungeocodedPlaces`) — the coord-typed pages with no
  valid Coords line. Empty for non-geo topics.
- After a plan turn completes, the chat pane shows a banner: *"N place pages have
  no stored coordinates — their map pins use schematic placement"*, with an
  **Add coordinates** button.
- The button runs `POST /api/geocode` (`src/ops/geocode.ts`): one agent pass over
  the list — read each page, add a `**Coords:**` line when confident (page-embedded
  coordinates beat memory; decimals match certainty), leave it untouched when not —
  landing as **one undoable commit** (`geocoded places: …`) through the same spine
  and validator as ingest. Skipping every page is a legitimate no-op (empty diff,
  nothing committed). The page list is recomputed server-side, so a stale client
  can't re-geocode pages that already gained coords.

The model-memory source is interim: a real geocoder adapter slots into this op
(and into ingest's provenance ladder) without changing the shape — same Coords
line, same chokepoint, same commit.

## Decisions

- **Flag on the type, not the topic.** "Which pages are places" is taxonomy, and
  the taxonomy already lives per-type in schema.json (Phase 7's tuning surface).
  It also gives the validator a per-type allowlist for free.
- **No UI for setting the flag.** Templates ship it; hand-editing schema.json is
  the documented co-evolution path. Topics created from custom KNOWLEDGE elements
  get no geo unless edited — acceptable until proven otherwise.
- **Backfill recomputes server-side** rather than trusting the client's list —
  the banner count is advisory; the op's inputs are not.
- **Banner is per-plan-turn, advisory, dismissible by ignoring it.** Plans render
  fine without coords (schematic pins); the banner names the degradation instead
  of blocking on it.

## Validation

- Unit (tsx smoke, 24 checks): validator keeps coords only on coord-typed pages
  (location kept; summary/plan/concept/typeless/no-geo-vault stripped; duplicates,
  out-of-range, (0,0) dropped; idempotent); `readSchema` passes `coords` through,
  never onto summary; travel ingest prompt teaches geocoding naming the types,
  knowledge prompt contains none; `ungeocodedPlaces` on the Trips vault listed
  exactly the five Seoul pages (Gwangjang Market excluded — cuisine isn't a coord
  type) and excluded the three geocoded Spain pages.
- Live op (gpt-4o-mini, throwaway vault copy): first run exposed the Phase 7
  log-rewrite wart — the model's `task_write` dropped 8 prior log entries; fixed
  with the same explicit whole-file-rewrite instruction recategorize uses; second
  run preserved all 9 entries + appended the 10th, coords accurate and placed
  under `**Type:**`, commit `geocoded places: …` with the five pages.
- E2E (Playwright against the real app, gpt-4o-mini): plan turn on the Trips vault
  → banner "5 place pages have no stored coordinates" → Add coordinates → toast
  "Stored coordinates on 5 places" → banner gone, `/api/ungeocoded` now empty,
  vault commit `08757e7` with log intact (10 entries). The Seoul pages now carry
  accurate coords (e.g. Seoul `37.5665, 126.978`, Gyeongbokgung `37.5789, 126.9769`).

## Future (deliberately not built)

- **Geocoder adapter** (OpenCage-class, storage-permissive) replacing model memory
  as the backfill's and ingest's lookup source — the precision upgrade; everything
  here is the plumbing it drops into.
- Schema-editor UI for the `coords` flag (today: templates or hand-editing).
- Surfacing the ungeocoded count outside plan turns (e.g. on the map fence itself
  when a pin's page lacks coords).
