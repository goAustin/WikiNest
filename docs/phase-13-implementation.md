# Phase 13 — Skills (wiki knowledge → tangible artifacts)

**Goal:** let the agent turn wiki content into files the user keeps — starting with
the bundled `travel-planner` skill, which renders a researched itinerary as a styled
Excel workbook. A query answer is ephemeral; a spreadsheet the user opens, edits, and
sends to a travel partner is the wiki paying off. Phases 6–12 built the knowledge side
(grounded plans, coords, maps); this phase adds the artifact side.

We adopt the **Agent Skills package format** rather than hard-coding an Excel
exporter: a skill is a folder with a `SKILL.md` (frontmatter `name` + trigger
`description`, body = workflow instructions), optional `references/` docs, and
`scripts/` the model never reimplements. The format's own division of labor is the
reason it fits this codebase: *the model researches and assembles a declarative JSON
spec; a bundled script owns all rendering deterministically.* That maps one-to-one
onto our tool model, and it means skill #2 (an .ics calendar, a packing-list PDF) is
a dropped-in folder, not a code change.

## The execution decision: spec-in / file-out, not bash

The skill was authored for Claude.ai's sandbox (general bash, `/mnt/user-data`,
`present_files`). We deliberately do **not** add a shell tool. Instead the host
contract for v1 skills is narrow: *a skill script accepts `--spec <json> --out
<file>` and writes one artifact.* The tool always builds the argv itself — the model
supplies only a skill name, a script name (must exist under that skill's `scripts/`),
and the spec JSON. No model-controlled command lines, no arbitrary execution; the
trust boundary is "scripts you installed," the same as an npm dependency. This honors
the skill format's architecture exactly (the spec/render split is the format's whole
point) while keeping the attack surface a fixed subprocess shape — same pattern as
the PDF converter (`src/ingest/convert.ts` spawns `PYTHON_BIN` with a fixed argv).

What we give up: skills whose workflow genuinely needs ad-hoc commands. Acceptable —
this skill doesn't, and a general executor can rank up later if a skill demands it
(the ladder pattern again).

## Components

- **Skill packages** — `skills/<name>/` at the repo root, unpacked and tracked
  (the `travel-planner.skill` zip currently at the root gets extracted there and the
  zip removed). Skills are host-level, not per-topic; per-topic enablement can come
  later via the schema if needed.
- **Registry** (`src/skills/registry.ts`) — scan `skills/*/SKILL.md`, parse
  frontmatter (`name`, `description`), expose `{ name, description, dir }`. No
  YAML library needed for two known string fields. An unparseable skill is skipped
  with a warning, never fatal.
- **Two tools** (`src/agent/tools/skill*.ts`, registered in `QUERY_TOOLS`'s
  plan-mode superset — see prompt gating below):
  - `task_skill_read(skill, file?)` — returns `SKILL.md` (default) or a
    `references/` file. Read-only, concurrency-safe. This is progressive disclosure:
    only frontmatter rides in the system prompt; the body enters context when the
    model commits to using the skill.
  - `task_skill_run(skill, script, spec)` — validates `skill` against the registry
    and `script` against that skill's `scripts/` dir (single path segment, same
    discipline as `safeId` in `src/workspace.ts`), writes `spec` to a temp file,
    spawns `PYTHON_BIN scripts/<script> --spec <tmp> --out <artifacts>/<id>.xlsx`,
    returns the artifact id + filename to the model. Not concurrency-safe
    (subprocess; serialized like `task_geocode`). Writes only to the artifacts dir —
    `writesAllowed: false` still holds for the vault.
- **Artifact channel** — the genuinely new infrastructure, reusable by every future
  skill:
  - Files land in `workspace/topics/<id>/artifacts/` — per-topic like everything
    else, ignored by the vault's git. The collections.json precedent turned out to
    be in-code, not a .gitignore migration: `IGNORED_PREFIXES` in `git/repo.ts` is
    the authoritative commit gate, so adding `artifacts/` there covers existing
    vaults with no migration (new vaults also get the .gitignore line).
  - `GET /api/artifact?topic=&id=` in `src/api/server.ts` — id constrained to one
    safe path segment, served with `Content-Disposition: attachment` and the xlsx
    content type. 404 on anything missing or out-of-range.
  - **Deterministic plumbing, not model goodwill:** `ToolContext` collects artifacts
    the run produced (the `fileState.reads()` pattern), `runAgentQuery` returns
    them, and `QueryResult` gains an optional `artifacts: [{ id, name }]`. The UI
    renders a download chip from the result; the answer text mentioning the file is
    nice but nothing depends on it.
- **Prompt surface** — plan mode only for v1 (`planSystemPrompt`): when the registry
  is non-empty, an ambient Skills section in the style of `collectionsSectionFor` —
  each skill's name + frontmatter description, plus the two-step protocol ("read the
  skill first, then assemble the spec from pages you already read and run it").
  Query mode keeps zero skill awareness, so nothing changes for plain questions.
- **`SKILL.md` adaptation** — light edit for this host, keeping the styling
  vocabulary, themes, and spec format verbatim:
  - the "Research with web search" step becomes "ground in the wiki" — in practice
    the plan-mode prompt has already made the model read the trip's pages before it
    invokes the skill, so the spec is assembled from KB facts under the same
    grounding contract (gaps stay gaps; the spreadsheet must not paper over them);
  - Claude-sandbox paths, `present_files`, and the recalc step go (Excel and Numbers
    recalculate formulas on open; the recalc helper only mattered for Claude's
    preview tooling — `show_totals` keeps working).
- **Python dep** — `openpyxl` joins `src/ingest/requirements.txt` (one shared
  `.venv` via `scripts/ingest-setup.ts`; a per-skill dependency manifest is
  deliberately not built at one skill).
- **UI** (`ui/src/components/Chat.tsx`) — a download chip on the turn (filename +
  icon, href to `/api/artifact`), rendered when the result carries artifacts. Filing
  the plan as a wiki page does *not* capture the artifact — plans are markdown,
  artifacts are derived outputs; re-running the skill regenerates them.

## One known tension: token budget

The spec JSON is emitted as *tool input*, so a long trip's spec (easily 4–6k tokens)
must fit in one assistant turn. `PLAN_MAX_TOKENS` is 8192 for day tables; a plan turn
that also builds a spec may need 16384. Start by raising the plan-mode cap when
skills are registered and watch for `max_tokens` truncation in testing — a truncated
tool input surfaces as a JSON parse error in the tool result, which the model can
retry, but one clean pass is the goal.

## End-to-end flow

User asks for a plan in a Trips topic → plan agent reads index, place/food/plan
pages, writes the itinerary with map fences as today → recognizes the itinerary-file
intent from the skill's description → `task_skill_read("travel-planner")` →
assembles the spec (theme by destination mood, columns per trip, highlights/warnings
from the same cited facts, map links from wiki pages) → `task_skill_run(...)` → tool
returns artifact id → answer closes mentioning the file; the turn shows a download
chip; the user opens a styled .xlsx.

## The bug the E2E found: answer assembly, not model behavior

`runAgentQuery` returned "the final assistant turn's text" as the answer — right
for every pre-skills turn, where tool calls precede the prose. A skill turn inverts
that by design: the plan streams FIRST, then the skill calls run, and the final
assistant message is just the one-line closer. So the first E2E runs returned a
253-char answer while a complete 5k-char plan (map fence, day tables, callouts) sat
discarded in an earlier assistant turn — and the UI, which swaps the streamed text
for the final answer at `done`, showed the user their plan and then deleted it.
Fix: when the run produced artifacts, the answer is ALL assistant text in order
(joined `\n\n`); without artifacts the old heuristic stands, so non-skill turns are
byte-identical. (A session pitfall worth recording: two of the "failed" verification
runs were actually hitting a stale server process — kill by listener PID, not by
pgrep pattern, before re-testing.)

## Validation

- **Unit (`pnpm check:skills`, 38 checks, all green):** registry parses the real
  travel-planner frontmatter (folded `>-` description joins to one line) and skips a
  broken package; `task_skill_read` serves SKILL.md and references but rejects
  traversal and absolute paths; `task_skill_run` rejects unknown skill/script names
  and malformed spec JSON before any subprocess, runs the real builder end-to-end
  (zip magic verified), surfaces script stderr as a tool error, and records the
  artifact on ctx; prompt gating both ways (no skills ≡ empty skills, byte-identical
  to the Phase 12 prompt); `artifactFile` nulls traversal/dotfile/missing ids; the
  HTTP route serves attachment headers + the exact bytes and 400/404s bad requests;
  `commitOperation` excludes `artifacts/` while committing wiki content beside it.
- **Builder direct:** `build_itinerary.py` against the SKILL.md compact example spec
  → sakura title banner, header row, DAY band, CJK content intact (inspected
  programmatically via openpyxl).
- **Live E2E (MiniMax M3, real key, Trips vault)** — "Plan me 3 days in Seoul from
  my notes, and make me a spreadsheet itinerary file I can keep":
  - Read 8 Seoul pages → SKILL.md → both reference docs → assembled a grounded spec
    → ran the builder → answer = full plan (map fence with 4 stored-coordinate
    pins, 3 day sections, Tip/Warning/Gap callouts) + one closing line naming the
    file, no invented link.
  - The spreadsheet honors the skill's vocabulary unprompted: midnight theme chosen
    *for* Seoul ("dark slate + electric blue — nightlife, modern cities"), warm-fill
    highlights on exactly the food cells, red warnings ("Closed Tuesdays"), a map
    hyperlink lifted from a wiki page.
  - **The grounding contract carried into the file:** every spot-checked cell traces
    to a wiki page (hanbok = free entry, bindaetteok/mayak gimbap/yukhoe,
    galmaegisal + naengmyeon, cable-car queues — all verified in source pages), most
    cells carry inline `(wiki/….md)` citations, and missing knowledge appears as
    explicit Gap rows ("no Mapo BBQ venue or Jongno↔Mapo transit in your wiki —
    ingest a source") instead of invented venues.
  - Download via `GET /api/artifact` → correct xlsx content type, attachment
    disposition, file opens clean.
- **Known warts (recorded, not blocking):** M3 narrates between tool calls ("Now
  let me read the travel-planner skill…") and those short segments ride along in
  the joined answer — honest but chatty; a quiet-tool-use prompt nudge or smarter
  assembly could trim it. One run defined a `Stay` column it then left empty
  (violating the skill's own "no empty leftover columns" bar) — model quality, not
  host. No `max_tokens` truncation observed at 16384.

## Future (deliberately not built)

- General script/bash execution for skills whose workflow needs more than
  spec-in/file-out.
- Skill installation UI (upload a `.skill` zip) and per-skill Python deps/venvs —
  at one skill, a folder in the repo and one shared venv are enough.
- Per-topic skill enablement (schema-gated, like coords) — all skills are visible to
  every topic's plan mode for now; revisit when a non-travel skill exists.
- Filing artifacts into the vault (versioned outputs) — binaries in the vault's git
  would bloat undo/history; artifacts stay regenerable derived state.
- Query-mode skills ("turn these notes into a file" without a plan) — plan mode is
  where the itinerary intent lives; widen the surface only on real demand.
