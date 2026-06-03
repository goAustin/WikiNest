# Wiki Schema

Conventions the agent follows when maintaining this wiki. This file is
**configuration, not code** — it is the primary tuning surface and is expected
to **co-evolve**: when the agent does something you want done differently, refine
this file rather than hard-coding behavior elsewhere.

This is a v0 **outline plus seed conventions**, not an exhaustive spec. It will
grow as the wiki and the workflows mature.

---

## Page types

- **Summary page** — a condensed view of a single ingested source (one summary
  page per source in `raw/`).
- **Entity page** — a person, place, organization, or thing referenced across
  sources. Accumulates what the wiki knows about that entity.
- **Concept page** — an idea or topic that spans sources (broader than a single
  entity).
- **`index.md`** _(special)_ — the orientation map the agent reads first.
- **`log.md`** _(special)_ — append-only record, one entry per operation.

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

## `index.md` format

The orientation map. Lists the pages that exist, **grouped by kind** (Summaries,
Entities, Concepts), each with a one-line gloss. It must stay scannable in a
single read so the agent can orient and then drill into the right page. When it
grows too large to read in one pass, shard it (deferred — see ARCHITECTURE §9).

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

### Lint

_Placeholder — deferred to Phase 4._ A health-check pass for contradictions,
stale claims, orphan (unlinked) pages, missing cross-references, and concepts
that lack their own page. Named here so it isn't forgotten; not implemented in
v0.

---

## Co-evolution

This file is the place to encode corrections. If the agent miscategorizes a
page, under-links, writes summaries that are too long, or drifts from these
conventions, **edit this schema** to make the desired behavior explicit rather
than patching it in code.
