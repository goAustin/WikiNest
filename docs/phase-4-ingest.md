# Phase 4 — Ingest seam: `markitdown` importer (implementation plan)

*Companion to [`IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md) Phase 4 (Python
ingestion service) and [`ARCHITECTURE.md`](../ARCHITECTURE.md) §3.5 (ingest seam —
"TypeScript for the agent/core; **Python for ingestion**… coarse and stateless:
`file path in → markdown out`"). The plan file says **what** to build; this document
says **how**, with concrete file paths, signatures, and validation steps. It records
the deliberate decisions taken for this phase — see the call-outs.*

**Goal:** the importer accepts essentially any common document or URL — PDF, Word/
Excel/PowerPoint, images, audio, HTML, CSV/JSON/XML, EPub — not just `.md`/`.txt`
and web HTML. It does so by standing up the long-deferred Python seam with
Microsoft's [`markitdown`](https://github.com/microsoft/markitdown), which converts
all of those to Markdown. Everything downstream (atomic commit, reindex, undo) is
untouched.

**Phase exit:** `pnpm ingest <file|url>` converts a rich source to markdown in
`raw/`, the agent folds it into the wiki as **one reversible commit**, and `pnpm
undo` reverts it. A converter failure rolls back with no commit and no orphan
`raw/` file (existing atomic guard in `ingest()`).

**Toolchain:** Node 22+ · **pnpm** · TypeScript · ESM · `tsx`, **plus** Python ≥3.10
for the converter only. The TS core invokes Python as a coarse subprocess (one
process per source); no long-running service. Canonical design reference:
[`agent-loop-skeleton.md`](../agent-loop-skeleton.md).

## Context — why now

`captureSource` in [`src/ops/ingest.ts`](../src/ops/ingest.ts) currently accepts only
local `.md`/`.txt` and http(s) URLs (HTML → markdown via `turndown`); every other
extension is rejected with *"Unsupported source… v0 ingest takes a local .md/.txt
file or an http(s) URL."* ARCHITECTURE §3.5 always planned to defer rich-format
conversion to a Python seam and *"stand up the Python service when we actually hit
PDFs / messy documents."* That time is now, and `markitdown` is purpose-built for it.

> **Decision 1 — one Python wrapper for *all* sources; drop `turndown`.** Rather than
> keep two converters (turndown for URLs, markitdown for files), a single
> `convert.py` handles both: local paths via `MarkItDown.convert`, URLs via
> `convert_uri` (which also covers PDF-at-URL, YouTube, etc.). One converter, one
> code path. `turndown` and `@types/turndown` are removed. *Trade-off:* a URL
> ingest now needs Python — acceptable, since the whole point is to make markitdown
> the importer.

> **Decision 2 — `.md`/`.txt` stay a pure-TS verbatim read.** Plain text and
> markdown need no conversion (and markdown should not be round-tripped through a
> converter). These keep the existing `readFile` path and require no Python — so a
> **local** `.md`/`.txt`-only workflow still runs single-language. **Note the
> regression:** URL ingest, which previously worked with zero Python (turndown), now
> requires Python (Decision 1) and will fail until `pnpm ingest:setup` has run. This
> is an accepted cost of unifying on markitdown, not a single-language path for URLs.

> **Decision 3 — a dedicated project venv (`.venv`), not the anaconda base.**
> `markitdown[all]` is heavy (pdfminer, python-docx, openpyxl, pptx, audio libs, …);
> installing it into the shared anaconda base risks conflicts and is hard to cleanly
> undo. Instead create a project-local `.venv` (bootstrapped from `python3 -m venv`,
> the anaconda 3.11 being fine as the seed) and install the **exact pinned version**
> (§2) into it. The TS wrapper spawns `.venv/bin/python` by an explicit repo-relative
> path, so the venv is disposable (`rm -rf .venv`) and the Python footprint stays
> isolated from the rest of the machine. No `uv`/`pipx` needed.
>
> *This also removes the PATH ambiguity:* the machine has several `python3`s on PATH
> (anaconda 3.11, a 3.9 framework, `/usr/local`, `/usr/bin`). Pointing setup *and*
> runtime at the same explicit `.venv/bin/python` means install and runtime can never
> diverge regardless of PATH ordering — no reliance on which `python3`/`pip` wins.
> `PYTHON_BIN` still overrides the interpreter for anyone who wants to.
>
> *Cross-platform note:* `.venv/bin/python` is POSIX (fine on this macOS dev box);
> Windows uses `.venv/Scripts/python.exe`. Flagged for the Phase 3 packaging to-do.

> **Decision 4 — the seam stays coarse and stateless.** `convert.py` takes one
> argument (path or URL) and writes markdown to stdout. It knows nothing about the
> wiki, the agent, or git — matching §3.5. All wiki/commit/index logic remains in
> the unchanged TS core.

## How — files & changes

### 1. Python converter — new `src/ingest/convert.py`
```python
import sys
from markitdown import MarkItDown

def main() -> int:
    if len(sys.argv) != 2:
        print("usage: convert.py <path-or-url>", file=sys.stderr)
        return 2
    src = sys.argv[1]
    md = MarkItDown(enable_plugins=False)
    result = (md.convert_uri(src) if src.startswith(("http://", "https://"))
              else md.convert(src))
    text = result.markdown
    if not text.strip():
        print(f"markitdown produced no text for {src}", file=sys.stderr)
        return 1
    sys.stdout.write(text)
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
```
At implementation time, confirm the installed API surface (`convert_uri`, `.markdown`)
with a quick `python3 -c "import markitdown; ..."`; fall back to `md.convert(src)` /
`result.text_content` if the version differs — then **pin that verified version** in
§2 so the API can't drift out from under this script. The empty-output guard turns an
exotic/failed conversion into a non-zero exit (a clean TS-side error) rather than a
silent empty `raw/` file fed to the agent.

*Packaging to-do (future):* everything runs via `tsx` on source today, so `convert.py`
is resolved next to the module via `import.meta.url` and just works. Phase 3's
shippable target is Tauri/Electron, and `tsc`/Vite will **not** copy a `.py` asset
into a bundle — packaging must explicitly include `convert.py` (and a bundled Python /
markitdown) as a resource. Out of scope here; noted so it isn't a surprise at package
time.

### 2. Python deps — new `src/ingest/requirements.txt`
```
markitdown[all]==<VERSION>   # exact version, captured at setup time (see below)
```
**Pin an exact version** (Decision 3 / §1) — an unpinned `markitdown[all]` could later
resolve a release whose API doesn't match `convert.py`. Bootstrap procedure: create
the venv, install latest once, verify the API surface, then freeze the resolved
version:
```
python3 -m venv .venv
.venv/bin/python -m pip install 'markitdown[all]'
.venv/bin/python -m pip show markitdown   # read the version, write it into requirements.txt
```
`ingest:setup` is a tiny tsx script (`scripts/ingest-setup.ts`) — cleaner and
cross-platform vs. a shell one-liner — that creates the venv if absent, then installs
the pinned set into it via that venv's own interpreter (`.venv/bin/python -m pip`),
so the deps land in exactly the interpreter the wrapper spawns. Set `PYTHON_BIN` to
install into your own interpreter instead (venv creation is then skipped), matching
`convert.ts`'s override. `package.json`: `"ingest:setup": "tsx scripts/ingest-setup.ts"`.
`[all]` pulls the per-format extras (pdf, docx, pptx, xlsx, audio-transcription, etc.).
Creating + populating `.venv` is the one real system change in the phase.

> **Pinned version (this implementation): `markitdown[all]==0.1.6`** — verified to
> expose `convert_uri` and `result.markdown`, which `convert.py` relies on.

### 3. TS subprocess wrapper — new `src/ingest/convert.ts`
Export `convertToMarkdown(source: string, opts: { signal: AbortSignal }): Promise<string>`:
- Resolve `convert.py` next to the module via `import.meta.url`; resolve the default
  interpreter to the repo-relative venv — `process.env.PYTHON_BIN ?? <repoRoot>/.venv/bin/python`
  (derive `<repoRoot>` from the module URL, don't assume `cwd`).
- `spawn(pythonBin, [scriptPath, source], { signal, timeout })` — use `spawn`, **not**
  `execFile`, to avoid `maxBuffer` truncation on large PDFs.
- **Honor cancellation/timeout.** Thread the caller's `AbortSignal` (the one
  `ingest()` already owns — the CLI wires SIGINT to it) straight into `spawn`'s
  `signal` option so an in-flight conversion (slow audio transcription, a hung URL
  fetch) is killed on Ctrl-C. Also pass a generous `timeout` (e.g. via
  `AbortSignal.timeout` composed with the caller's signal) so a wedged subprocess
  can't hang ingest forever; on abort/timeout, throw a clear cancelled/timed-out error.
- **Multibyte-safe stdout.** Collect raw `Buffer` chunks into an array and decode
  **once** at the end: `Buffer.concat(chunks).toString("utf8")`. Do **not**
  `.toString()` per chunk — a multibyte codepoint can straddle a chunk boundary (common
  in non-ASCII PDFs/docx) and decoding per-chunk corrupts it.
- On non-zero exit, throw with stderr. The empty-output guard in `convert.py` (§1)
  surfaces here as a normal non-zero-exit error. If stderr shows `No module named
  'markitdown'` / `ModuleNotFoundError`, or the spawn `ENOENT`s, throw a clear hint:
  *"markitdown not available — run `pnpm ingest:setup`."* (Args are passed as an array,
  not a shell string — no shell injection from source paths/URLs.)

### 4. Rewire `captureSource` in `src/ops/ingest.ts`
- Drop `import TurndownService from "turndown"`; add
  `import { convertToMarkdown } from "../ingest/convert.js"`.
- Thread the abort signal in: add a `signal: AbortSignal` param to `captureSource` and
  pass `args.signal` at the call site (so conversion is cancellable alongside the rest
  of ingest).
- **URL branch:** replace the `fetch` + content-type sniff + turndown block with
  `text = await convertToMarkdown(source, { signal })`; keep the existing
  hostname+pathname slug filename.
- **Local branch:**
  - `.md`/`.txt` → keep verbatim `readFile`, `filename = basename(source)`.
  - any other extension → `text = await convertToMarkdown(absPath, { signal })`,
    `filename = \`${slugify(basename(source, ext))}.md\`` (output is markdown, so the
    stored name normalizes to `.md`). Reuse the existing `slugify` import from
    `../search/tokenize.js`.
  - Delete the "Unsupported source… .md/.txt" throw.
- Refresh the file-header comment (lines 1–5): the Python seam is now implemented.

### 5. `package.json` + `.gitignore`
Remove `turndown` and `@types/turndown` from `devDependencies` (grep first to confirm
no other importers); add the `ingest:setup` script (§2). Add `.venv/` to the dev
repo's `.gitignore` — the venv is a disposable, machine-local artifact rebuilt by
`ingest:setup`, never committed.

### 6. (Optional) deterministic check — new `scripts/check-ingest-convert.ts`
In the repo's `check-*.ts` no-model style: convert a tiny committed fixture (small
`.csv` or `.html`) via `convertToMarkdown`, assert non-empty markdown; skip with a
clear message if markitdown isn't installed.

**Unchanged:** `runOperation.ts`, `scripts/ingest.ts` (already streams events and
prints the commit summary), reindex, the git wrapper, and the ingest prompts.

## Validation
1. `pnpm ingest:setup` — creates `.venv` (if absent) and installs the pinned
   `markitdown[all]` into it; confirm `.venv/bin/python -m markitdown --help` works.
2. `pnpm typecheck` — clean; `grep -r turndown src` returns nothing.
3. *(optional)* `tsx scripts/check-ingest-convert.ts` — fixture → non-empty markdown.
4. End-to-end, per format — for a URL, a PDF, and a `.docx`:
   - run `pnpm ingest <src>`;
   - confirm `workspace/raw/<name>.md` is real markdown, the wiki pages + `index.md`
     + `log.md` are updated, and there is exactly **one** commit (`pnpm history`);
   - `pnpm undo` restores the prior state.
5. Failure path: `pnpm ingest ./does-not-exist.pdf` → clean error, rollback, no
   commit, no orphan `raw/` file.
6. Cancellation: start ingesting a large/slow source and press Ctrl-C → the spawned
   `python3` is killed promptly (not orphaned), ingest rolls back, no commit.
7. Empty conversion: feed a source markitdown extracts nothing from → non-zero exit
   surfaces as a clean "converter produced no text" error, no empty `raw/` file, no
   commit (rather than a confusing empty-source "success").

## Notes / follow-ups
- The full converted `text` is still inlined into the agent's seed prompt (existing
  behavior). Large PDFs → large prompts; chunking / file-reference is a future
  follow-up, out of scope here.
- Image-OCR and audio-transcription quality depend on the `[all]` extras and system
  libs (e.g. `ffmpeg` for audio). LLM image captioning (markitdown's Python-API
  `llm_client`) is not wired; it can be added to `convert.py` later.
- **Packaging (Phase 3 shippable target):** `convert.py` is loose source resolved via
  `import.meta.url`; a Tauri/Electron bundle won't copy it (or a Python runtime /
  markitdown) automatically. Bundling must include them as resources — tracked here,
  out of scope for this phase.
