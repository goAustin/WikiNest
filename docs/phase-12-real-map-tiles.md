# Phase 12 — Real map tiles (MapLibre + OpenFreeMap)

**Goal:** the display half of "real map information". The data half is done —
coordinates are stored at ingest, verified by OpenCage, validated at commit — so
this phase only swaps what the pins are drawn ON: real OSM streets when a cluster
has the geography to stand on, the stylized canvas otherwise. Nothing in the data
layer moves: same map fence, same Coords lines, same history deltas.

## Renderer and tiles

- **MapLibre GL JS** (`maplibre-gl`, the UI's first heavyweight dep, ~250 KB gz) —
  renderer only; it ships no data.
- **OpenFreeMap** (`tiles.openfreemap.org/styles/liberty`) — free, keyless,
  unlimited OSM vector tiles. The style URL is the one knob in `RealMap.tsx`;
  swapping to a self-hosted or Protomaps-PMTiles style (the fully-offline upgrade)
  is a config change, not surgery.
- The `liberty` style is used (over the muted `positron`) so parks, water, and the
  road hierarchy read at a glance — legibility wins over the warm-paper aesthetic
  here. The canvas carries no CSS filter; a sepia wash would flatten that contrast.
- OSM attribution stays visible (MapLibre's control, styled to match the sheet).

## The degradation ladder (extended, not replaced)

1. **Every pin in the cluster has valid stored coords** (`allPinsGeo`) → real
   tiles: MapLibre map fitted to the pin bounding box (`maxZoom` 15 so tight
   clusters keep neighborhood context), pins as DOM markers reusing the exact
   bub/tail/label visuals and the pin↔legend hover sync.
2. **Any pin coordless, tiles unreachable, or no WebGL** → the Phase 8/9 stylized
   canvas with projected pins, exactly as before. Runtime failures fall back per
   cluster (`onFail` flips state); an error before the style loads means offline /
   blocked — errors after load (a dropped tile) are cosmetic and keep the map.
3. **Fewer than two geo pins** → schematic placement, as before.

Plans therefore still never *require* network to render — tiles are display
sugar. And the Phase 10 backfill banner gains a visible payoff: geocoding the
missing pages is what promotes a cluster from canvas to streets.

Interaction is deliberately tame: `cooperativeGestures` (ctrl/cmd + scroll to
zoom) so maps never hijack page scrolling.

## Decisions

- **All-pins-or-nothing per cluster.** A schematic x/y pin has no geography; on
  real tiles it can't be placed honestly, so one coordless pin keeps its whole
  cluster on the stylized canvas rather than mixing true and fake positions on
  real streets.
- **OpenFreeMap over MapTiler/Stadia** (no key, no quota, most local-first of the
  hosted options) and **over PMTiles first** (no download-management UI to build;
  PMTiles stays the documented offline upgrade path).
- **Markers share the existing pin CSS** (selectors extended `.mp-pin, .rm-pin`)
  — one visual language across all three ladder rungs.

## Validation

- Playwright E2E (8 checks, real app + real tiles): the demo plan renders both
  rungs side by side — Granada (all pins geo after the Mirador pin was geocoded
  via a real OpenCage lookup, vault commit `b26b261`) on real MapLibre tiles with
  3 markers and visible OSM attribution; Seville (schematic) on the stylized
  canvas. Legend hover activates the right marker. With `tiles.openfreemap.org`
  blocked, Granada falls back to the stylized canvas with all 3 projected pins.
- Visual: Granada's real-tile screenshot also demonstrated the predicted
  data-quality dynamic — the precisely-geocoded Mirador pin sits inside the
  Albaicín while the Albaicín stay pin (city-level 2-decimal coords from the
  Granada page) sits visibly west of it. Real tiles expose coarse coordinates;
  decimals-as-precision said so, and re-geocoding pages is the cure.
- Follow-up fixture fix (vault commit `3835bc7`): the Seville & Cordoba pins were
  geocoded via real OpenCage lookups (Alcázar/Setas/Mezquita confidence 9, old
  town district-level conf 7 → 3 decimals) and the fence updated — both clusters
  now render real tiles, so the stylized rung is demoed only via the tile-block
  fallback. The 140 km Seville↔Cordoba span makes the three Seville pins huddle
  at fit zoom — Phase 9's predicted sub-cluster problem, now visible (legend
  hover still disambiguates; inset/zoom remains the future answer). Why that map
  had zero geo pins, for the record: the fence predates Phase 9 (filed plans are
  immutable; nothing rewrites them), and most of its stops have no wiki pages to
  copy coords from — schematic is what "the KB doesn't know yet" looks like, a
  valid state, not an error.

## Future (deliberately not built)

- **Protomaps PMTiles** per-region downloads → fully offline real maps.
- A proper warm-paper MapLibre style JSON (replacing the CSS-filter approximation).
- A hint on stylized clusters naming the coordless pin(s) holding them back from
  real tiles (today the ladder is silent about why a cluster fell back).
- Re-geocode affordance for coarse (≤2-decimal) coords on pages whose pins now
  sit on real streets.
