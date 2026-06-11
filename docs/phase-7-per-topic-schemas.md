# Phase 7 — Per-topic schemas (each vault owns its organizational structure)

**Goal:** let each topic vault define its *own* page-type taxonomy instead of inheriting
My Wiki's. A knowledge topic organizes by Concepts/Entities/Summaries; a travel topic by
Locations/Attractions/Cuisine; a message-log topic by People/Events/Key Notes. The
schema becomes a per-vault file the agent, the server, and the UI all read — today the
taxonomy is hardcoded in ~5 disconnected places and nothing reads `WIKI_SCHEMA.md` at
runtime.

> **Context — why now.** The Trips vault exposed the problem: its pages are literally
> typed in My Wiki's vocabulary (8 × `**Type:** Entity`, 3 × Summary, 1 × Concept —
> the Alhambra is an "Entity") because the shared ingest preamble gives every topic's
> agent the same three kinds and no others (`src/ops/prompts.ts:32-33`). The
> organization the user actually wants for Trips — locations, attractions, dining —
> exists nowhere in the system. With a single global schema, every topic gets squeezed
> into the knowledge-wiki mold.

## Decisions

- **Split the schema into two layers; only one goes per-topic.** The *engine contract*
  stays global and singular: `index.md`/`log.md` mechanics, wikilinks-are-the-graph,
  immutable `raw/`, the workflow shapes (ingest, read-only query, explicit filing),
  grounding/citation rules. Code depends on these — forking them per topic would mean
  N drifting copies of the prompt contract. The *taxonomy* — which page types exist,
  how the agent categorizes, how `index.md` and the sidebar group — moves into the
  vault. `WIKI_SCHEMA.md` shrinks to the engine contract plus a pointer to the
  per-vault file.
- **`<vault>/schema.json` is the machine-read SSOT** (sibling of `collections.json`,
  same tolerant-read pattern). Each type entry: `id` (the singular written in the page's
  `**Type:**` line), `label` (plural — the `index.md` section and sidebar group name),
  `rule` (one sentence; becomes the agent's categorize instruction verbatim). Unlike
  `collections.json` (display-only, gitignored), `schema.json` shapes what the LLM
  writes, so it is **tracked in the vault's git** — a schema switch and its
  re-categorization land as one undoable commit.
- **Built-in templates seed the file; the vault owns it afterward.** Three templates
  ship as constants in a leaf module (`src/api/schema.ts`, like `COLLECTION_COLORS`):
  **knowledge** (Concepts/Entities/Summaries — byte-for-byte today's behavior),
  **travel** (Locations/Attractions/Cuisine/Summaries), **message-log**
  (People/Events/Key Notes/Summaries). Topic creation gains a template picker
  (TopicSwitcher's add flow) and a new `POST /api/topics` that provisions the vault
  eagerly with the chosen template. A vault with no `schema.json` (the `default` vault,
  pre-phase vaults) reads as the knowledge template — zero migration for My Wiki.
- **Every template keeps a source-summary type.** "One summary page per ingested
  source" is an engine invariant (it's how `raw/` sources stay discoverable and
  citable), not a taxonomy choice — so the `summary` type is required in every
  template, relabelable but not removable. The freely-varying part is the *knowledge*
  types the ingest agent files entities-of-interest into.
- **Engine kinds stay out of the schema.** `index`, `log`, `source`, `answer`, `plan`,
  and the `page` catch-all are structural (path-classified, renderer contracts, mode
  plumbing) and remain hardcoded. `schema.json` defines only the kinds the ingest
  agent categorizes into via `**Type:**` lines.
- **Consumers derive, never hardcode.** The write-prompt preamble's "grouped by kind
  (Summaries, Entities, Concepts)" line and its "Categorize correctly: …" rules are
  generated from the vault's schema (`preamble(wikiDir)` gains a `types` argument; the
  ops load the schema next to the vault they're editing). `fileAnswer`'s "a Concept or
  Summary page, as fits" becomes "one of this topic's types, as fits", listing them.
  `classify()` matches the `**Type:**` line against the schema's ids case-insensitively;
  no match keeps falling back to `page`. `listPages` returns the schema's
  `{ id, label }` list alongside the pages, and the Reader builds its sidebar `GROUPS`
  from that instead of the hardcoded array (engine groups — Filed answers, Plans,
  Pages — appended as today). `kindIcon` keeps its known-id mappings and falls back to
  the file icon for custom types.
- **`PageKind` opens up to `string`.** The closed union in `src/api/types.ts` and
  `ui/src/types.ts` can't name user-vocabulary kinds. Engine kinds keep their literal
  meanings; knowledge kinds become open strings carried from `classify()` to the UI.
  This is the riskiest mechanical change — every `switch`/comparison on `kind` gets
  re-checked rather than trusting the compiler.
- **Schema switch on an existing topic = one re-categorization op.** Applying a
  different template to a populated vault runs a one-time agent pass over the wiki
  (skipping `index.md`, `log.md`, `plans/`, `answers/`): read the new schema, rewrite
  each page's `**Type:**` line to the best-fitting new type, rebuild `index.md`'s
  sections under the new labels, append one `log.md` entry. It reuses the op spine —
  one commit, undo restores both the schema file and every re-typed page. First real
  use: switching Trips to the travel template re-types its 12 pages (Granada →
  Location, Gwangjang Market → Cuisine, …).
- **Topic names stay client-side; schemas are server-side.** The schema affects what
  the LLM writes, so it must live where the agent runs — in the vault. Names remain
  display-only localStorage metadata (Phase 3), unchanged.

## The schema file

```json
{
  "types": [
    { "id": "location",   "label": "Locations",   "rule": "a city, region, or neighborhood the trip moves through or stays in" },
    { "id": "attraction", "label": "Attractions", "rule": "a specific sight, activity, or place worth visiting" },
    { "id": "cuisine",    "label": "Cuisine",     "rule": "a dish, food market, restaurant, or eating experience" },
    { "id": "summary",    "label": "Summaries",   "rule": "the condensed view of a single ingested source (one per source)" }
  ]
}
```

A page declares its type exactly as today — `**Type:** Location` on its own line —
so re-categorization touches one line per page and `classify()` changes only its
match table.

## What changes

**Backend:** `src/api/schema.ts` (new leaf module — read/normalize/write
`schema.json`, built-in templates, knowledge fallback), `src/api/types.ts`
(`PageKind` → `string`, `TopicSchema` shapes, `types` on the list-pages result),
`src/api/core.ts` (`classify()` schema-driven, `listPages` returns types, topic-create
and schema-switch operations), `src/api/server.ts` (`POST /api/topics`,
`POST /api/topics/schema`), `src/ops/prompts.ts` (preamble + filing prompts take the
type list; new re-categorization prompt), `src/workspace.ts` (provision with a chosen
template), `seed/schema.json` (the knowledge template, visible in fresh vaults).

**UI:** `ui/src/types.ts` (`kind: string`, schema types on the catalog),
`ui/src/components/Reader.tsx` (sidebar groups from the catalog's types),
`ui/src/components/TopicSwitcher.tsx` (template picker in the add-topic flow),
`ui/src/api/client.ts` (create-topic + switch-schema calls).

**Docs:** `WIKI_SCHEMA.md` — "Page types" section replaced by the engine/taxonomy
split and a pointer to `schema.json`; the `index.md` format line becomes "grouped by
the topic's types" (also closing the stale three-kinds wording Plan pages already
outgrew).

**Untouched:** BM25 search (heading-sections carry no type semantics), plan
generation/filing and the renderer, collections, multi-turn chat, git/undo plumbing,
`raw/` handling.

## Validation

- `pnpm typecheck` (root and `ui/`) — load-bearing given the `PageKind` → `string` move.
- Unit: `readSchema` tolerant-read (missing → knowledge fallback, malformed rows
  dropped); `classify()` against a custom schema (id match, case-insensitivity,
  unknown → `page`).
- Manual E2E (use `gpt-4o-mini` — the Anthropic key is out of credits): create a topic
  with the travel template → ingest a destination source → pages file as
  Location/Attraction/Cuisine and `index.md` groups under those labels; switch the
  Trips vault to the travel template → the re-categorization op re-types all 12 pages
  in one commit, the sidebar regroups, undo restores Entity/Concept/Summary.
  Regression: the `default` topic (no `schema.json`) ingests and lists exactly as
  before; a BM25 query and a plan generation behave unchanged.

## Out of scope

Schema-editing UI in the app (rename/add/retire types — v2; for now edit
`schema.json` directly, which the co-evolution principle already endorses), per-type
search-index flags (whether `plans/` belongs in BM25 is a separate decision),
per-type icons/colors, template management beyond the three built-ins, re-running
re-categorization automatically on schema edits, sharding `index.md`.
