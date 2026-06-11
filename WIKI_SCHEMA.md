# Wiki Schema

Conventions the agent follows when maintaining this wiki. This file is
**configuration, not code** — it is the primary tuning surface and is expected
to **co-evolve**: when the agent does something you want done differently, refine
this file rather than hard-coding behavior elsewhere.

This is a v0 **outline plus seed conventions**, not an exhaustive spec. It will
grow as the wiki and the workflows mature.

---

## Page types

Since Phase 7 the page-type taxonomy is **per-topic**: each vault defines its own
types in `<vault>/schema.json` (seeded from a template at topic creation — knowledge,
travel, message log — and editable per vault afterward). Each type has an `id` (the
singular word written in a page's `**Type:**` line), a `label` (the plural used for
`index.md` sections and the sidebar), and a `rule` (the agent's one-sentence
categorize instruction). The knowledge template — Concepts, Entities, Summaries — is
the default and the fallback for vaults with no `schema.json`.

Two constraints hold across every schema:

- a **`summary`** type always exists (one summary page per ingested source is how
  `raw/` sources stay discoverable — an engine invariant, relabelable not removable);
- the **engine kinds stay out of the schema**: `index.md` / `log.md` (the special
  files below), raw sources, filed answers (`wiki/answers/`), Plan pages
  (`wiki/plans/`, `**Type:** Plan`, see the "Plan" workflow), and the catch-all for
  pages with no parseable type.

Special files:

- **`index.md`** — the orientation map the agent reads first.
- **`log.md`** — append-only record, one entry per operation.

All pages live in `wiki/` as markdown. Sources live in `raw/` and are
**immutable** — the agent reads them but never edits them.

## Wikilinks

- Link between pages with `[[Page Name]]` (the page's title/filename without
  extension).
- **Link liberally.** Wikilinks *are* the knowledge graph the agent traverses
  during agentic search — an unlinked page is hard to discover. Whenever a page
  mentions an entity or concept that has (or should have) its own page, link it.
- Links are bidirectional in spirit: when you add a page, add links to it from
  the related pages it belongs near, not just from it outward.

## Coordinates (`**Coords:**` line)

Geo is a **per-topic opt-in**: a type in the vault's `schema.json` may declare
`"coords": true`, meaning its pages are single physical places (the travel template
sets it on Locations and Attractions). Only such a page may carry a single engine
line directly under `**Type:**`:

```
**Coords:** 37.3891, -5.9845
```

Decimal degrees, `lat, lng`. Written at **ingest time** (the ingest prompt teaches
geocoding only in vaults whose schema has coord types); trip-map pins then derive
their positions from this data instead of the model's spatial judgment. Pages that
slipped through without coordinates can be **backfilled lazily**: when a plan is
generated, the UI counts coord-typed pages with no Coords line and offers a
one-click geocode operation (its own undoable commit).

- **Provenance order:** coordinates found *in the source* (printed, or embedded in a
  maps URL) always win — they are the user's own saved truth. Next, the **OpenCage
  geocoder** (`task_geocode`, available when `OPENCAGE_API_KEY` is set): the agent
  supplies the disambiguating locality, the geocoder supplies verified numbers.
  Model memory is a fallback only when no geocoder is configured, and only when the
  place's identity and location are confidently known.
- **Decimals signal precision:** 2 decimals ≈ a town, 3–4 ≈ an exact site. Never
  more decimals than actually known. When unsure, the line is **omitted** — maps
  degrade gracefully to schematic placement; a wrong coordinate is worse than none.
- **Validated before commit** (`src/ops/coords.ts`, applied in the operation spine):
  unparseable, out-of-range (|lat| > 90, |lng| > 180), (0, 0), and duplicate lines
  are stripped — and so is any Coords line on a page whose type does **not** declare
  `coords: true` (summaries, plans, concepts, people…). Placement is enforced in
  code for every type, not by prompt alone.
- Like `**Type:**`, the line is engine data: the reader hides it from the page body
  and surfaces it as a small chip in the page header.

## `index.md` format

The orientation map. Lists the pages that exist, **grouped by the topic's types**
(the labels from the vault's `schema.json`), each with a one-line gloss. It must
stay scannable in a single read so the agent can orient and then drill into the
right page. When it grows too large to read in one pass, shard it (deferred — see
ARCHITECTURE §9).

## `log.md` format

Append-only, newest at the bottom. **One entry per operation** (ingest or filed
answer). Each entry records the operation, a short title, and which pages were
`created` / `updated`, using wikilinks. The log is the human-readable history;
git holds the exact diffs underneath.

---

## Workflows

### Ingest

When a new source is added (`raw/`):

1. Read the source.
2. Write a **summary page** for it in `wiki/`.
3. Create or update the related **entity** and **concept** pages, wiring
   wikilinks in both directions.
4. Update `index.md` so the new/changed pages are discoverable.
5. Append one entry to `log.md`.

(Image caveat: read a source's text first, then view any referenced images
separately — models can't read markdown with inline images in one pass.)

### Query (read-only)

Answering a question must **not modify the wiki**. The query path is now
**classic BM25 RAG over heading-sections** (`src/search/`, `pnpm kb:index` then
`pnpm ask`), superseding the agentic grep/read loop for queries:

1. Rebuild the index from `wiki/` with `pnpm kb:index` (parses every page except
   `index.md` / `log.md` into heading-sections → `.kb/index.json`).
2. A query BM25-ranks those sections (heading matches get a boost) and inlines
   the top-k into one prompt.
3. The model answers **grounded only in the inlined sections, citing
   `[Source: file#heading]`** verbatim; if nothing supports the question it
   replies exactly "I cannot confirm from the knowledge base."
4. Section parsing keys off Markdown headings, so **link liberally and use clear
   `##` headings** — they become the retrieval and citation units.

Filing a good answer back into the wiki is a **separate, explicit** step
(`fileAnswer`, Phase 2) — never a side effect of answering.

### Plan (read-only generation; explicit filing)

Phase 6: plan mode (the chat pane's "Plan a trip" toggle) turns the wiki's travel
knowledge into a day-by-day itinerary. Generation is read-only, like a query; the
per-turn "File into wiki" persists it to `wiki/plans/<Trip Title>.md`.

The grounding contract: **structure is the model's, facts are the wiki's.** Day
ordering and pacing come from the model; every concrete place, dish, or transport
fact must cite a wiki page or appear as a Gap callout naming what to ingest —
never filled from model memory.

Format contract (the UI renders these specially — keep to them):

- A short lead paragraph (trip concept, pace, assumptions); the `#` title and
  `**Type:** Plan` line are added at filing.
- One `## Day N — <theme>` section per day (rendered as a colored day band).
- A markdown pipe table per day with only the columns the trip needs; places as
  `[[wikilinks]]`; citations in the Notes cell.
- Callouts as blockquotes with English keywords (content follows the user's
  language): `> **Tip:** …` (food / don't-miss), `> **Warning:** …`
  (time-sensitive), `> **Gap:** …` (missing knowledge → what source to add).

### Lint

_Placeholder — deferred to Phase 4._ A health-check pass for contradictions,
stale claims, orphan (unlinked) pages, missing cross-references, and concepts
that lack their own page. Named here so it isn't forgotten; not implemented in
v0.

---

## Co-evolution

This file is the place to encode corrections to the **engine conventions** —
workflows, linking, formats. If the agent under-links, writes summaries that are
too long, or drifts from these conventions, **edit this file** rather than patching
behavior in code. Corrections to **categorization** belong in the topic's own
`schema.json`: refine the type's `rule` there (it feeds the agent's categorize
instruction verbatim).
