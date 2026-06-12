# Phase 14 — Multi-file Importer

**Goal:** the Importer accepts **N files at once** and ingests them as **one
logical source** — the canonical use case is a long screenshot from a phone
that had to be captured in 2–4 pieces, but the same shape covers a multi-part
PDF, a folder of photos from a single trip, or a single recipe split across
several phone photos. The agent sees all parts together and writes **one**
Summary + the relevant knowledge pages, not N copies.

The wire contract gains `sources: string[]` (parallel `source: string` kept
for back-compat); the Importer modal grows a file queue with per-item remove
and a primary "Ingest N files" button; the URL text input stays for the
single-source path and is hidden when the queue is loaded (one mode at a
time). One undoable commit covers the whole batch.

## Why the design is "one ingest op, not N"

The naive implementation would loop `ingest()` once per file: N summaries, N
log entries, N commits, the agent seeing each piece in isolation and
duplicating content. The right model is the opposite — the user is providing
**one source split across N carrier files**, so the op boundary is the
source, not the file. This matches the existing
[`raw/` is immutable](../../WIKI_SCHEMA.md) discipline (one captured file per
upload) and the existing "one source = one commit" contract (one
`ingest: <title>` commit, not N).

The agent's seed message is the load-bearing piece: it lists every captured
`raw/<slug>.md` with a "Part N of M" label and an explicit "treat them as
one source" line, and the system prompt grows a one-sentence rule
(`src/ops/prompts.ts`) telling the model that the source may arrive as
multiple files and that the rule is to read all parts and write a single
Summary. Live tests with a 2-part blue-widget fixture and a 3-part
sourdough-recipe fixture both produced the expected output: one Summary
covering all parts, one log entry, one commit.

## Components

### 1. Server — array-shaped contract

- **`src/api/types.ts`** — `IngestResultDto` gains `rawPaths?: string[]`
  (singular ingests omit it; readers fall back to the still-present
  `rawPath`).
- **`src/api/server.ts`** — `POST /api/ingest` accepts either
  `{ source: string }` (back-compat) or `{ sources: string[] }`. Empty
  `sources` ⇒ falls back to the singular field ⇒ 400 "missing source" if
  neither is set. The existing single-element `[s]` shape is what a back-
  compat caller produces; the wire is forward and backward compatible in
  one hop.
- **`src/api/core.ts`** — `ingest(topicId, sources: string[], opts)` →
  `IngestResultDto`. Carries the first `rawPaths[0]` into `rawPath` for
  back-compat with any client that hasn't been updated.
- **`src/ops/ingest.ts`** — the actual op. `IngestArgs.source: string`
  becomes `sources: string[]`; `IngestResult` gains `rawPaths: string[]`.
  `captureSource()` gains a `disambiguate: boolean` opt that suffixes
  `-2`, `-3`, … when the computed `raw/<slug>.md` (and matching
  `raw/assets/<slug>/` for PDF/image routes) would collide with an
  existing path; the **default stays "throw on collision"** so the single-
  source "raw/ is immutable" guarantee is preserved (re-ingesting a same-
  named file is still a user error). Rollback now drops **all** captured
  outputs, not just one.
- **`src/ops/prompts.ts`** — `ingestSystemPrompt`'s workflow step 1 grows
  one sentence: *"The source may arrive as multiple files (e.g. a long
  screenshot captured in pieces) — when it does, treat them as ONE source:
  read every part before integrating, and write a single Summary."* The
  preamble is unchanged. (The seed message itself labels the parts, so the
  system-prompt addendum is a small reinforcement, not a full re-instruct.)
- **`scripts/ingest.ts`** — CLI wraps a single path in a 1-element array.
  No new flags; multi-file ingestion from a shell isn't a goal (the Importer
  modal is the path).

### 2. Client — `uploadFiles` + queue

- **`ui/src/api/client.ts`** — new `uploadFiles(files: File[],
  signal?): Promise<string[]>` does parallel `POST /api/upload` calls and
  returns the temp paths in the same order. `ingest(source | sources[],
  opts)` is overloaded: array → wire body `{ sources }`; string → wire body
  `{ source }` (back-compat). `IngestResultDto` mirrors the server with
  `rawPaths?: string[]`. The old single-file `uploadFile` is kept exported
  (it's a one-liner wrapper, and the new function reuses it).
- **`ui/src/components/App.tsx`** — `runIngest` callback's `source: string`
  parameter becomes `sources: string[]`; body unchanged otherwise.
- **`ui/src/components/Modals.tsx`** — `IngestModal` grows a `files: File[]`
  queue state. Drop and file-pick both **append all** files (no more
  `files?.[0]`); the picker gains `multiple`. The URL text input is hidden
  when the queue is loaded (one mode at a time). A new queue list (file
  icon · name · size · ×) shows below the dropzone; a `Clear` button resets
  the queue; a primary `Ingest N files` button uploads in parallel and calls
  `runIngest(paths)`. The working header shows `N×` (vs. `SRC`) and
  `+N more` when batched; the done panel renders one `Source captured to
  raw/…` row per `rawPaths` entry (or the existing single row when only
  `rawPath` is present). The queue is **preserved across cancel** so a
  mid-batch abort doesn't force the user to re-pick.

### 3. CSS — queue rows + "+N more" + multi-raw-list

`ui/src/styles.css` grows three small rules: `.file-queue` (compact
scrollable list, max-height 220px so 10+ screenshots don't blow the
modal), `.fq-item` (icon · name with ellipsis · size · remove ×), and
`.raw-list` (the multi-row container used in the done state). The
existing `.raw-captured` style is reused per row.

## The "treat as one source" guarantee — and its limit

Live E2E (OpenAI gpt-4o-mini, the configured default for the user's tests):

1. **Single .txt, the regression check** (`pnpm ingest /tmp/sample.txt`)
   — committed, 4 files touched, identical to pre-Phase 14.
2. **2-part .txt (blue widget)** — agent wrote ONE Summary ("Multi-file
   Source Test") and ONE Concept page ("Blue Widget") weaving information
   from BOTH parts; `rawPaths: ["raw/part-1.txt", "raw/part-2.txt"]`.
3. **3-part .txt (sourdough recipe, three "screens" of the same note)** —
   agent wrote ONE Summary page containing the full ingredients, method,
   and tips merged into a single Markdown document; one concept page
   ("Sourdough Bread") and four distinct extracted entity/concept pages
   (`Sourdough Starter`, `Dutch Oven`, `Banneton`, `Hydration`,
   `Autolyse`). The Summary's "Glossy open crumb" tip appears once (in
   the Crumb section), not three times. One log entry, one commit.
4. **Slug-collision** (two `notes.txt` from different directories) —
   `rawPaths: ["raw/notes.txt", "raw/notes.txt-2.md"]`. The first
   keeps its `.txt` extension (verbatim text route); the second gets
   `.txt-2.md` (the disambiguator suffixes the filename, the `text`
   route's "keep basename" rule applies to the base). The agent still
   integrated both as one source.

The guarantee, stated precisely: **the same content from N parts is not
repeated N times within a single wiki page.** What the agent writes is
still model output, so a 4+ part batch with noisier content could see
the model hesitate (e.g. writing a "part 1 / part 2" style summary). The
seed message and the system-prompt rule are the strongest we can make
that prompt-level — if a batch behaves badly, that's a prompt-tuning
follow-up, not a code bug.

## Files changed

```
scripts/ingest.ts                  | CLI: wrap single path in a 1-element array
src/api/core.ts                    | ingest(topicId, sources: string[], opts)
src/api/server.ts                  | route accepts both `source` and `sources`
src/api/types.ts                   | IngestResultDto.rawPaths?: string[]
src/ops/ingest.ts                  | captureSource gains disambiguate flag; ingest() loops & builds combined seed
src/ops/prompts.ts                 | one-line rule: "may arrive as multiple files — treat as one"
ui/src/api/client.ts               | uploadFiles + ingest accepts array
ui/src/components/App.tsx          | runIngest signature: source → sources[]
ui/src/components/Modals.tsx       | files[] state, queue UI, multi-file flow, working/done state for N
ui/src/styles.css                  | .file-queue, .fq-item, .raw-list
```

## Validation

- `pnpm typecheck` (server) and `pnpm typecheck` (ui) — both clean.
- `pnpm build` — Vite build clean, no chunk-size regression.
- `pnpm check:api` — 21 boundary checks pass; the
  "POST /api/ingest missing source → SSE error event" check still fires
  when neither `source` nor `sources` is set (the new validation order
  normalises `sources` first, then falls back to `source`, then errors).
- **Live smoke (OpenAI gpt-4o-mini):**
  - single .txt — regression, one commit, four touched files.
  - 2-part .txt (blue widget) — one Summary, one Concept, `rawPaths` has
    both files.
  - 3-part .txt (sourdough) — one merged Summary, distinct knowledge
    pages, one log entry, one commit.
  - slug-collision (`notes.txt` × 2) — `rawPaths: [".txt", ".txt-2.md"]`.
- **HTTP smoke:** `POST /api/ingest` with `{sources: []}` → 400 "missing
  source"; with `{sources: ["/nonexistent-1", "/nonexistent-2"]}` → routes
  to the new branch and fails at the FS read; with back-compat
  `{source: "/nonexistent"}` → also fails at FS read, proving the
  back-compat path is preserved.

## Known limitations / follow-ups

- The agent's behavior is still non-deterministic. The "one source" rule
  is enforced by the seed message + system-prompt addendum, not by
  hard code. A bad batch becomes a prompt-tuning task, not a code fix.
- The disambiguator's `-N.md` suffix applies even when the original
  extension isn't `.md` (e.g. `notes.txt` → `notes.txt-2.md`). This is a
  cosmetic wart for the rare `.txt` collision case; the agent reads the
  file as text either way, and the renderer's `.md` hint is heuristic.
  Image/PDF collisions (the realistic case) slugify cleanly to e.g.
  `screenshot-2.md`.
- The queue is **deliberately preserved across cancel**: a mid-batch
  abort shouldn't force the user to re-pick 5 files. The trade-off is
  that the modal can re-open with a stale queue if the user navigates
  away while ingesting and comes back; the modal is unmounted on close
  (state lost) and remounted on re-open, so this is a non-issue in
  practice. If we ever cache modal state, the queue should NOT be one of
  the cached fields.
- The CLI (`pnpm ingest`) still takes a single path. A multi-file CLI is
  not a goal — the Importer modal is the path. If a user needs batch
  ingest from a shell, they can call the op directly with
  `tsx -e '…ingest({sources: […]})…'`.
