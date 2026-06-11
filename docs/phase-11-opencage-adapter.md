# Phase 11 — OpenCage geocoder adapter (`task_geocode`)

**Goal:** replace model memory as the source of coordinates with a verified lookup.
The Phase 9/10 plumbing (Coords line, chokepoint validation, per-topic opt-in, lazy
backfill) was built so this would drop in without shape changes — and it does: the
adapter writes the same line through the same validator into the same commits.

OpenCage because its terms permit **permanent storage** of results — coordinates
live in the vault's markdown forever, which Google's terms forbid (30-day cache
cap, no display on non-Google maps).

## The split that keeps lookups honest

The **model** supplies the disambiguating context — it has the source or page in
front of it and knows *which* Namsan is meant. The **geocoder** supplies the
numbers. The tool result is a ready-to-paste `**Coords:**` line, so the model
copies rather than transcribes, plus the matched address so it can verify the hit
is the intended place.

- `src/geo/geocode.ts` — the adapter. Configured by `OPENCAGE_API_KEY` (same
  pattern as the model registry; no key → absent). One result per query;
  confidence maps to decimals per the schema's decimals-are-the-precision-claim
  rule (≥8 → 4 decimals, 6–7 → 3, 4–5 → 2, ≤3 → treated as no confident match).
- `src/agent/tools/geocode.ts` — `task_geocode`, registered in write ops only when
  the key is set (`runOperation`). Read-only but **serialized**
  (`isConcurrencySafe: false`) — OpenCage's free tier is 1 request/second. A
  no-match result tells the model to omit, *not* to fall back to memory; transport
  errors surface as tool errors with OpenCage's own message.
- **Prompts** (`src/ops/prompts.ts`): when the key is set, rank 2 of the provenance
  ladder becomes the lookup in both the ingest geocode rule and the backfill
  prompt — and model memory drops out entirely ("never fall back to memory").
  Without the key, the Phase 9 memory-with-confidence-bar text returns verbatim.
  The read-only query/plan paths never see the tool: plans still copy stored
  coordinates; rendering never looks anything up.

Provenance ladder, final form: **source-embedded > OpenCage lookup > omit**
(model memory only exists in no-key installs).

## MiniMax key forensics (found testing this phase)

A stale shell-session env carried an old Token-Plan **Subscription Key**
(`sk-cp-…`) which 401s on `api.minimax.io` and only auths on the China platform
(`api.minimaxi.com`) — where it was quota-capped. The user's real key in
`.zshrc` is a pay-as-you-go **API Key** (`sk-api-…`, per the platform quickstart's
two key kinds), which works on the international host. Registry baseURL stays
`api.minimax.io`, with a comment recording which key kind auths where.

## Validation

- Unit (tsx smoke, 21 checks): confidence→decimals mapping, query/key/limit on the
  wire, no-results and low-confidence → null, HTTP errors throw with OpenCage's
  message; tool returns the paste-ready line + matched address, says "omit" on
  no-match (not an error), surfaces 429s as errors, rejects empty queries, is
  serialized; prompt gating both ways (key set → task_geocode rank 2, no memory
  text; no key → Phase 9 text returns; non-geo vaults unchanged).
- Live ingest (real gpt-4o-mini agent, OpenCage intercepted with canned responses):
  the agent called `task_geocode("Gamcheon Culture Village, Busan, South Korea")`
  unprompted with correct locality context and committed the canned value **exactly**
  (35.0978, 129.0108 — copy, not transcription); the source-embedded Haeundae pin
  won rank 1. A second run showed weak-model variance: no lookups at all (page
  landed coord-less — exactly what the Phase 10 backfill catches) and one real
  misattribution: the Haeundae *beach* pin written onto the *Busan* city page.
  In-range and on a coord-typed page, so no deterministic guard can catch it —
  the Phase 9 cluster-sanity idea remains the future answer.
- Live backfill (gpt-4o-mini + intercepted OpenCage) on the page the flaky ingest
  missed: read page → query formed from page title + its own locality context →
  exact canned value inserted → log preserved-and-appended → one undoable
  `geocoded places:` commit.
- **Real network, real keys** (after the key forensics above): the OpenCage smoke
  returned Alhambra at 37.1761, -3.5881 (confidence 9 — matches the stored Phase 9
  value), an honest city-level fallback for a Korean POI it doesn't know (Gamcheon
  → confidence 4 → 2 decimals: the decimals-from-confidence rule self-limiting),
  and a cautionary fuzzy match: a garbage query confidently matched the village of
  *Placé, France* — the reason the tool returns the matched address for the model
  to reject. Then the full-real **MiniMax M3** runs: ingest of an Andalusia note
  read 7 pages to orient, made three locality-correct lookups, committed the
  Mezquita at OpenCage's exact 37.879, -4.7795, backlinked, and **preserved the
  log**; Ronda landed coord-less, and the M3 backfill then filled it at 36.74,
  -5.17 (2 decimals — town-level confidence honestly claimed; true value agrees
  at that precision). M3 was markedly more disciplined than gpt-4o-mini
  throughout.
- Found and fixed in passing: the ingest prompt never got Phase 7's whole-file
  log-rewrite instruction (recategorize/geocode had it) — gpt-4o-mini flattened
  log.md during an ingest. Instruction added; note the model can still disobey it
  (observed once post-fix) — git history keeps the log recoverable, and stronger
  models comply.

## Future (deliberately not built)

- Cluster sanity check at plan time (would have flagged the Busan/Haeundae
  misattribution by distance-from-cluster — carried over from Phase 9).
- Deterministic log-append (engine writes the log entry; the model stops touching
  log.md) — would retire the weak-model log wart for every op at once.
- Rate-limit pacing beyond serialization (free tier: 2,500 req/day; irrelevant at
  personal-wiki scale).
