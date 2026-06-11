# Phase 8 — Trip maps (per-cluster itinerary maps)

**Goal:** give Plan pages a visual anchor — a map per geographic cluster of stops,
with numbered pins and a synced legend, so the user can see the shape of the trip
at a glance. The defining rule (from the design handoff): **stops that sit close
together share one map; far-apart stops split into separate maps** — Day 1 in
Lisbon and Day 6 in Porto is two maps, joined by a connector pill describing the
jump ("≈ 300 km north · 3 h by train").

> **Context — origin.** The visual design comes from the Claude Design handoff
> bundle (the same prototype Phase 3's UI was ported from): a stylized, on-brand
> map — warm-paper land, soft parks, procedural street grid, numbered pins
> (terracotta = base/stay, blue = in-city stop, green = day trip), a legend with
> Day badges, and pin ↔ legend hover sync. Deliberately **not** live tiles: the
> product is local-first and offline; the map is schematic, like a hand-drawn
> endpaper map in a guidebook, not navigation.

## Decisions

- **The carrier is a fenced ` ```map ` block of JSON inside the plan markdown.**
  Plans are LLM-generated and persisted verbatim (the filing prompt's byte-for-byte
  rendering contract), so the map data must live *in* the markdown. A fenced block
  with a custom language tag is the established convention for that — invisible to
  generic markdown tools, structured for ours. `mdToBlocks` parses it into a
  `maps` block; a malformed payload is **dropped silently** (the reader never sees
  raw JSON; the bytes stay in the file for a later fix or re-file).
- **Geometry is the model's judgment, schematic by design.** Pins carry `x`/`y`
  as 0–1 fractions of the canvas — relative geography (north = smaller y), not
  coordinates. This matches the grounding contract: spatial arrangement is
  *structure* (the model's), like day ordering and pacing. Facts stay the KB's:
  the gap pill may say "≈ 250 km east" from geographic judgment, but a transit
  mode/time appears only if a wiki page backs it.
- **The canvas is procedural, not authored.** The prototype hand-authored each
  city's river/bridge SVG; a model can't be trusted to emit good path data, so the
  real renderer draws only the seeded street grid + park blobs (seed defaults to a
  hash of the region name, so a map's texture is stable across renders). No
  geography is *invented* — better no river than a wrong river.
- **Defensive parsing.** Pin numbering is assigned by array order (the model can't
  misnumber); out-of-range coordinates clamp into the visible canvas; `day` accepts
  numbers and coerces to string; a `gap` with only one map is suppressed; pins
  without a title and maps without pins are skipped.
- **One renderer, both surfaces.** The `maps` case lives in the shared `Block`
  renderer, so a filed Plan page and a finished in-thread plan turn both show maps
  (the chat pane gets a compact 220px canvas).
- **Streaming never shows raw JSON (follow-along, part 1).** A streaming plan turn
  renders through `StreamingPlan` (Chat.tsx), which lifts map fences out of the
  text: while a fence is still open, a quiet dashed *"Drawing the map…"* card
  stands in; the moment the closing fence arrives, the real maps render mid-answer
  — the map draws in while the rest of the plan keeps streaming. (Half-streamed
  tables still show as plain text — the Phase 6 tradeoff stands; only the JSON
  fence is unreadable enough to warrant special-casing.) To support this,
  `Turn.answerText` now accumulates during streaming instead of arriving only at
  `done`.
- **History itemizes map edits (follow-along, part 2).** `core.history` enriches
  any commit touching a `wiki/plans/*.md` page: it reads the page at the commit
  and its parent (`readFileAt` in the git wrapper), counts *renderable* maps/pins
  on each side with the same validity rules as the UI parser, and attaches the
  net delta. The History modal shows it as an accent chip under the file list —
  "+2 maps · +7 pins", negative deltas for removals, and "maps updated" when the
  fence changed but the counts net to zero (a pin moved or retitled). Comparing
  raw fence text — not just counts — is what catches those in-place edits. The
  entry was already undoable; now the user can see exactly what the maps part of
  the operation did before undoing it.

## Format (what the plan agent emits)

After the lead, a `## ` heading (e.g. "On the map", user's language), one sentence
on how the stops cluster, then:

````markdown
```map
{
  "gap": "≈ 300 km north · 3 h by train",
  "maps": [
    { "region": "Lisbon & Sintra", "note": "Days 1–5 · within ~30 km", "pins": [
      { "x": 0.60, "y": 0.54, "kind": "stay", "title": "Hotel das Flores", "day": "1–4", "sub": "Bairro Alto · your base" },
      { "x": 0.15, "y": 0.40, "kind": "trip", "title": "Sintra · Pena Palace", "day": "5", "sub": "40-min train from Rossio" }
    ] },
    { "region": "Porto & Gaia", "note": "Days 6–8", "pins": [ … ] }
  ]
}
```
````

One map per cluster (a base city + its day trips); separate clusters in trip order
with `gap` describing the jump; `kind` is `stay` (base/hotel) or `trip` (day-trip
stop), omitted for ordinary stops; 3–6 pins per map — the day tables remain the
source of detail.

## Touched files

- `ui/src/types.ts` — `TripMapPin`, `TripMapData`, `Block` gains `{ t: "maps" }`;
  `HistEntry.maps` display string.
- `ui/src/lib/markdown.ts` — ` ```map ` fence detection in `mdToBlocks` +
  `parseMapFence` (validation/clamping/numbering).
- `ui/src/components/Reader.tsx` — `TripMap` (canvas, pins, legend, hover sync),
  `buildCanvas` (seeded procedural streets/parks), `maps` case in `Block`.
- `ui/src/components/Chat.tsx` — `StreamingPlan` (fence lift-out: placeholder →
  live draw-in) for streaming plan turns.
- `ui/src/components/App.tsx` — `answerText` accumulates during streaming;
  `fmtMapDelta` formats the history chip.
- `ui/src/components/Modals.tsx` — History modal renders the `.hist-maps` chip.
- `ui/src/components/icons.tsx` — `pin`, `route`.
- `ui/src/styles.css` — `.tripmap*`, `.mp-*`, `.map-gap` (reader), compact
  `.a-plan` overrides (chat), `.map-drawing`, `.hist-maps`.
- `ui/src/api/client.ts` — `HistoryEntry.maps` delta field.
- `src/agent/systemPrompt.ts` — `planSystemPrompt` output format teaches the
  fence, the cluster rule, and the pin schema.
- `src/ops/prompts.ts` — `filePlanSystemPrompt` adds ` ```map ` blocks to the
  byte-for-byte rendering contract.
- `src/api/types.ts` — `HistoryEntry.maps` delta field.
- `src/api/core.ts` — `mapStats` + history enrichment.
- `src/git/repo.ts` — `CommitMeta.parent`, `readFileAt`.

## Validation

- `pnpm typecheck` (root + ui) and `ui` build clean.
- Parser smoke test: two-cluster fence → `lead,h2,p,maps,h2,table` with gap kept;
  out-of-range pin clamped; numeric day coerced; malformed JSON → block dropped,
  rest of plan intact; single map → gap suppressed.
- Visual: added an "On the map" section to the Trips vault's live-tested
  "Southern Spain in 7 Days" plan (two clusters: Seville + Cordoba day trip,
  Granada) and screenshot-verified via Playwright — both maps, the connector
  pill, pin kinds/colors, day badges, and pin → label hover all render per the
  design. That edit was then committed as a vault operation ("edited plan: …
  — added trip maps"), doubling as the history-enrichment fixture.
- Streaming: no model key in `.env`, so verified against a mock — a scratch proxy
  forwarding `/api` to the real server but replaying `POST /api/query` as a slow
  canned SSE plan stream. Playwright observed, in order: the *"Drawing the map…"*
  placeholder (no raw JSON), both maps drawing in while the cursor still streamed,
  and the finished turn's full block rendering. Same run confirmed the History
  modal chip: "+2 maps · +7 pins" on the vault commit, nothing on older entries.
- Live `mode:"plan"` generation (gpt-4o-mini, Trips vault): the streamed answer
  contained a valid ` ```map ` fence — 2 maps, 7 pins, correct stay/trip kinds,
  gap line, "On the map" section. Caveat: the vault already held a plan with a
  fence the model could (and did) crib from, so this confirms format compliance
  more than from-scratch emission; watch the first plan in a fence-less vault.

## Future (deliberately not built)

- **Real geocoding/tiles** — if the product ever goes online-optional, the same
  `maps` block maps onto a tile layer: swap the procedural SVG for tiles and
  `x`/`y` for geocoded lat/lng. Pins/legend/cluster-split logic carry over.
- Maps on destination pages (the design offered it; scoped to Plans for now).
