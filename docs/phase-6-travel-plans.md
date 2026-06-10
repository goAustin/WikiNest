# Phase 6 — Travel plans (KB-grounded itineraries)

**Goal:** turn stored knowledge into an actionable output: a day-by-day travel itinerary
generated *from the user's own wiki* — their saved trails, restaurants, places, and trip
notes — rendered as a page attractive enough that they actually take it on the trip.
This is the first "knowledge → artifact" feature; the wiki stays the artifact (the plan
is a wiki page, not an export).

> **Context — origin.** The idea comes from evaluating `travel-planner.skill` (a claude.ai
> skill: web-research a trip, render a styled .xlsx via openpyxl). Its delivery mechanism
> doesn't fit this product (no web search, no Python tool, no file downloads — and the
> wiki, not a spreadsheet, is where output should live). What we keep is its planning
> methodology and visual vocabulary: geographically coherent days, realistic pacing,
> highlighted food/tips, red time-sensitive warnings, links on places. The user is the
> "search engine": they ingest what interests them; the plan is personal because the
> corpus is.

## Decisions

- **Planning is an explicit mode, not inferred intent.** The chat pane gains a
  "Plan a trip" affordance that sends `mode: "plan"` in the `/api/query` body. No
  router heuristics guessing that a question is a trip request — explicit beats
  inference, matching how filing and collections work. Plain questions are untouched.
- **Plan mode always takes the agent path** (`runAgentQuery` with a plan system prompt) —
  it inherently needs multi-page traversal, link-following, and collections. It requires
  a tool-capable model; with a `tools:false` model the UI disables the affordance.
  Generation is **read-only**, same as any query; persisting is a separate explicit step.
- **Grounding contract: structure is the model's, facts are the KB's.** The model may
  shape the plan from general competence (day ordering, pacing, what makes a coherent
  day). Every *content claim* — a place, dish, trail, transport fact, opening
  constraint — must either cite the wiki page it came from or not appear. No silent
  fill-in from model memory: that would break the product's whole promise.
- **Gaps are first-class, not failures.** Where the KB lacks something the plan needs
  (typically logistics — transport between bases, hours), the plan says so inline with a
  visible **Gap** callout naming exactly what to ingest ("no transport info between
  Kanazawa and Takayama — add a bus/rail source"). A gap is an ingestion prompt: the
  user adds the source and asks for a revision *in the same chat thread* — multi-turn
  history (Phase 5) already carries the prior plan, so "regenerate with the new sources"
  needs no new machinery.
- **The plan files as a `Plan` page.** A per-turn "File into wiki" reuses the
  `fileAnswer` operation spine with a plan prompt variant: persist the itinerary
  verbatim under `wiki/plans/<Trip>.md` with a `**Type:** Plan` line, wire wikilinks to
  the pages it cites, update `index.md` + `log.md`. One reversible commit, undo works,
  no new op. `classify()` learns `wiki/plans/` → kind `plan`; the sidebar gets a
  "Plans" knowledge group. `## Day N` headings are BM25 heading-sections for free, so
  plans are queryable like everything else.
- **The renderer learns three blocks — this is where "attractive" lives.** The Reader's
  markdown adapter currently parses only headings/paragraphs/bullets/bold/wikilinks;
  a plan written in plain markdown would render as a wall of text. `mdToBlocks` +
  `Block` gain, usable by *every* page kind:
  - **Tables** (GFM pipe tables) — the day schedule grid. Cells run through
    `parseInline`, so places in cells are live wikilinks with hover-preview cards:
    the itinerary becomes a navigable surface over the KB, which no spreadsheet can do.
  - **Callouts from blockquotes**, three tones: `> **Tip:** …` (warm amber — food/
    don't-miss, the skill's signature highlight), `> **Warning:** …` (red tint —
    time-sensitive: last bus, closures, reservation needed), `> **Gap:** …`
    (dashed neutral border — what the KB is missing). The existing `flag` block gains a
    `tone`; rendering stays one component.
  - **External links** `[text](https://…)` in `parseInline` — map/booking URLs that
    came from ingested sources belong in the plan.
- **Plan pages get the "day band" look.** When `kind === "plan"`, `## Day …` headings
  render as full-width tinted accent bands (the skill's DAY dividers) instead of plain
  `h2` — CSS scoped to the plan kind, no new block type. Table styling: compact
  time column, generously padded wrapping notes column, hairline rules. The goal is a
  page that reads like a designed trip planner, not a database dump.
- **Chat shows the real thing once the turn completes.** While streaming, the answer
  renders as today (plain inline parts — half a table is noise). On `done`, the plan
  turn re-parses through `mdToBlocks` so tables, bands, and callouts appear in the
  thread itself — the user judges the plan before filing it.
- **Language follows the user** (kept from the skill): the entire plan — day headings,
  table labels, notes — is written in the language the user asked in. One prompt line;
  the renderer is language-agnostic.

## The plan page format

Written by the prompt, documented in `WIKI_SCHEMA.md` (the co-evolution surface — tune
the format there, not in code):

```markdown
# Kyoto & Kanazawa — 5 days

**Type:** Plan

Five relaxed days for temples, gardens, and food, drawn from your saved sources.
Pace: easy mornings, one anchor sight per day.

## Day 1 — Arrive, Higashiyama on foot

| Time  | Plan                          | Notes                                   |
|-------|-------------------------------|-----------------------------------------|
| 14:00 | Check in near [[Gion]]        | Your notes favour this base (wiki/Gion.md) |
| 16:00 | [[Kiyomizu-dera]] at golden hour | The walk down Sannenzaka is the point (wiki/Kyoto Temples.md) |

> **Tip:** You clipped three izakaya in [[Pontocho]] — book the counter one (wiki/Kyoto Food.md)

> **Warning:** Kiyomizu-dera closes 18:00 — don't start later than 16:30 (wiki/Kyoto Temples.md)

## Day 2 — …

> **Gap:** No transport info between Kyoto and Kanazawa in your wiki — ingest a
> Thunderbird/Shinkansen source and ask me to revise this day.
```

## What changes

**Backend:** `src/api/types.ts` (`mode` on the query request, `PageKind` "plan"),
`src/api/server.ts` (parse `mode`), `src/api/core.ts` (plan mode → agent path,
`classify()` plans/ rule), `src/agent/systemPrompt.ts` (`planSystemPrompt` — the
methodology + format + grounding/gap contract), `src/agent/queryAgent.ts` (accept the
prompt variant), `src/ops/prompts.ts` (file-plan variant of the filing prompt).

**UI:** `ui/src/lib/markdown.ts` (tables, callout blockquotes, external links),
`ui/src/types.ts` (`table` block, `flag` tone, `PageKind`), `ui/src/components/Reader.tsx`
(table + toned-callout rendering, plan day-band styling, "Plan" kind tag/group),
`ui/src/components/Chat.tsx` ("Plan a trip" affordance, block rendering of completed
plan turns), `ui/src/api/client.ts` (`mode` in the query body), styles.

**Docs:** `WIKI_SCHEMA.md` gains the Plan page type and format conventions.

**Untouched:** the agent loop/tools/normalize, BM25 search and its prompt, ingest,
git/undo, collections, `scripts/ask.ts`.

## Validation

- `pnpm typecheck` (root and `ui/`).
- Renderer unit coverage: `mdToBlocks` on the format example above — table parsing,
  the three callout tones, wikilinks inside cells, external links.
- Manual E2E on a fresh travel topic (use `gpt-4o-mini` — see memory: the Anthropic key
  is out of credits): ingest 2–3 travel sources (a destination article, a food list),
  plan a trip → every concrete claim cites a page; logistics the KB lacks surface as
  Gap callouts, **not** invented facts; file it → `wiki/plans/` page renders bands,
  tables, callouts; ingest a transport source, ask for a revision in-thread → the gap
  resolves. Regression: a plain BM25 question, a non-plan agent question, and a
  pre-existing page all render unchanged.

## Out of scope

.xlsx/PDF export (revisit only if a general artifact-export capability is ever
justified), web search, auto-detecting plan intent from phrasing, one-click
"ingest this gap" CTA (v2 candidate), cost columns with currency conversion,
in-place plan editing (revise by regenerating through chat), themed color palettes
per destination (one house accent for now).
