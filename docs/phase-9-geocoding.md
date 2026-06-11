# Phase 9 — Geocoding prep (coordinates stored at ingest)

**Goal:** make trip-map pin positions *data-derived* instead of model-judged. Place
pages gain a stored coordinate, written when knowledge enters the wiki (ingest), so
that by the time a plan is generated the map's geography is a lookup, not a guess.
This is the "accurate map information" preparation flagged in Phase 8.

## The convention

A page about **one physical place** carries a single engine line under `**Type:**`:

```
**Coords:** 37.3891, -5.9845
```

Decimal degrees, `lat, lng`. Documented in WIKI_SCHEMA.md (the agent-facing spec);
like `**Type:**`, it is hidden from the rendered body and surfaced as a small chip
in the page header, so the user can always see — and via an edit request, correct —
exactly what the maps will be drawn from.

## The pipeline

1. **Written at ingest** (`ingestSystemPrompt`): when a created/updated page is a
   single place, the agent adds the line. Provenance order is explicit: coordinates
   **found in the source** (printed, or embedded in a maps URL like `@37.88,-4.78`)
   always beat model memory; memory is allowed only for confidently-known places,
   with decimals matched to certainty (2 ≈ a town, 3–4 ≈ an exact site); when
   unsure, omit.
2. **Validated at the commit chokepoint** (`src/ops/coords.ts`, hooked into
   `runOperation` before `commitOperation`, so every mutating op is covered):
   - *value*: unparseable, out-of-range (|lat| > 90, |lng| > 180), and (0, 0)
     null-island lines are stripped; duplicates collapse to the first valid line;
     valid lines are normalized (decimals preserved — they signal precision).
   - *placement*: a Coords line on an engine-kind page that is never a place
     (`**Type:** Summary` / `Plan`) is stripped regardless of value. (Schema-defined
     types are user vocabulary code can't classify; their placement stays a prompt
     rule.) This check exists because the failure was observed live — gpt-4o-mini
     geocoded the source's Summary page.
3. **Used at plan time** (`planSystemPrompt`): pins **copy** a stop's stored
   coordinates into `"lat"`/`"lng"` (never invent them — explicitly forbidden);
   `"x"`/`"y"` schematic fractions remain the fallback for stops without coords.
   The gap distance may be computed from coords instead of estimated.
4. **Projected at render time** (`ui/src/lib/geo.ts`): pins with lat/lng are placed
   by a local equirectangular projection (x = lng·cos(midLat), y = −lat, uniform
   scale, centered, aspect-true against the 1000×580 canvas), so relative positions
   are exact math. Pins without coords keep their schematic x/y on the same canvas;
   fewer than two projectable pins (or coincident ones) → everything falls back to
   schematic. Parser-side (`parseMapFence`) re-validates lat/lng with the same rules.

## How precision is guaranteed — and what is not

The honest framing: **correctness of a model-memory coordinate cannot be guaranteed
without an external geocoding source.** What the system guarantees instead is that
every stored coordinate is *valid, provenance-ordered, deterministically used,
visible, and reversible* — bounding the damage a wrong one can do:

- **Nothing invalid ever persists.** The validator runs at the single commit
  chokepoint; no prompt, model, or op can write a malformed, out-of-range,
  duplicated, or mis-placed (Summary/Plan) coordinate into the vault.
- **Grounded beats remembered.** Source-extracted coordinates (maps URLs, printed
  coords) are preferred by rule; model memory is a fallback with a confidence bar,
  and *omission is the honest default* — a missing coordinate degrades to the
  schematic map, a wrong one would poison it.
- **Stated precision.** Decimals are the precision claim (2 ≈ town, 3–4 ≈ site);
  the model is told never to emit more decimals than it knows. Normalization
  preserves them.
- **Deterministic use.** Once stored, layout is arithmetic: the projection is
  aspect-true and identical on every render; the plan agent copies rather than
  re-judges. Verified numerically: projected pin spacing matched the geographic
  ratio to two decimals.
- **Inspectable and reversible.** The coordinate is plain markdown plus a visible
  chip; every write lands in one undoable commit, and Phase 8's history itemization
  shows when a plan's maps changed because of it.

## Validation

- Unit (tsx smoke): validator keeps + normalizes the first valid line; drops
  duplicate / out-of-range / (0,0) / unparseable / Summary-or-Plan-placed lines;
  idempotent. `coordsOf` reads the chip value; Coords line hidden from the rendered
  body. Projection: Seville/Cordoba/Granada triangle reproduces true bearings, the
  no-coords pin keeps x/y, one-geo-pin and coincident cases fall back, aspect ratio
  8.9 ≈ expected 8.8.
- Live ingest (gpt-4o-mini, throwaway workspace): the model extracted the source's
  maps-URL coordinate exactly (grounded path works) but placed it on the Summary
  page — the placement guard now strips that at commit (second run verified clean).
  Known wart: gpt-4o-mini tends not to create separate place pages at all (Phase 4
  merge-quality issue), so weak-model ingests may geocode nothing; stronger models
  create the place pages where coords land.
- Visual (Playwright on the Trips vault): Seville page shows the coords chip;
  the plan's Granada map renders projected (Albaicín ↗ Alhambra true ESE bearing,
  pixel ratio = geographic ratio) with the schematic Mirador pin coexisting; the
  Seville map falls back gracefully (only one stop has a page with coords). The
  geocode commit shows the Phase 8 "maps updated" zero-delta chip in History.

## Future (deliberately not built)

- **External geocoder** (Nominatim/OSM) for online-optional installs — would turn
  "confidence-bounded" into "verifiable"; the Coords line doesn't care who wrote it.
- Cluster sanity check at plan time (all stops of one map within a plausible
  radius) — would catch a same-name-different-place mix-up.
- Sub-cluster inset/zoom: with true geography, a base city's stops huddle when the
  map also spans a far day trip; an inset (or min-spacing nudge) would keep both
  readable.
