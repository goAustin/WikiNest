# LLM-Wiki — Implementation Plan (v0)

A phased, dependency-ordered build sequence for the v0 product. This is the
reference a coding agent should follow when implementing features. Read it
alongside [`ARCHITECTURE.md`](./ARCHITECTURE.md) — this file says *what to build
in what order*; that file says *why*. Section references like (§4) point into
`ARCHITECTURE.md`.

## How to use this document

- **Build thin vertical slices, not whole layers.** Each phase ends with
  something runnable and dogfoodable.
- **Respect the dependency spine** (below). Do not start a phase until its
  prerequisites pass their validation checks.
- **Honor the deferral rules** (§8): do not build anything in Phase 4 until its
  named trigger actually fires. No vector DB, no orchestration framework, no
  server, no Python ingestion before it's needed.
- Treat the schema file as **co-evolved throughout**, not a one-time artifact.
- Each task has a checkbox, a deliverable, and a validation check. A phase is
  "done" only when every validation check in it passes.

## Dependency spine

```
model adapter → loop + tools → ( query | git → ingest → answer-filing ) → Core API → UI
                                                                              │
                                              Phase 4 (deferred) hangs off the side,
                                              each item gated on its own trigger
```

---

## Phase 0 — Skeleton & plumbing

*Goal: be able to call a model and have a place to put files.*

- [x] **0.1 Folder layout + schema file.**
  - Deliverable: `raw/`, `wiki/` (containing empty `index.md` and `log.md`), and
    the schema file (`WIKI_SCHEMA.md`, §3.2) with v0 conventions for page
    types and the ingest / query / lint workflows.
  - Validate: the directory tree exists and the schema file documents the
    conventions the agent will follow.
- [x] **0.2 Model provider adapter (single provider).**
  - Deliverable: the thin `complete(messages, tools) -> response` interface
    (§3.4) with **one** concrete implementation (Anthropic). Interface shaped for
    multiple providers; others not yet implemented.
  - Validate: a throwaway script sends a prompt and prints the model's response.

**Phase exit:** you can call a model from code, and the file layout exists.

---

## Phase 1 — Agent core (headless, terminal-driven)

*Goal: ask a question, get a grounded answer from markdown files. The whole
concept, proven, before any UI.* **This is the riskiest part — validate it first.**

- [x] **1.1 Agent loop + filesystem tools.**
  - Deliverable: a hand-rolled tool-use loop (§3.3) with the fixed six tools:
    `read_file`, `write_file`, `edit_file`, `list_dir`, `glob`, `grep` (ripgrep).
    No orchestration framework.
  - Validate: the agent can be driven from the terminal and correctly invokes
    each tool against the `wiki/` folder.
- [x] **1.2 Query / agentic search.**
  - Deliverable: the read-only query path (§5, §6.1) — agent reads `index.md`,
    greps/reads pages, iterates until sufficient, returns a citation-grounded
    answer. This is emergent from loop + tools + system prompt, not new infra.
  - Validate: **hand-seed a few markdown pages in `wiki/`** and confirm the agent
    answers questions with correct citations and iterates when the first search
    is insufficient. No ingest required yet.

**Phase exit:** from a terminal, you can ask a question and get a good,
citation-grounded answer from hand-written wiki pages. If answer quality is poor
here, fix it before proceeding.

---

## Phase 2 — Write path + safety net

*Goal: the wiki populates and compounds — and bad edits can be undone.*

> **Implemented — companion: [`docs/phase-2-implementation.md`](./docs/phase-2-implementation.md).**
> Key decision: wiki data lives in a standalone `workspace/` git repo (bootstrapped
> from a tracked `seed/`), so per-operation `undo` / `history` are independent of the
> dev source repo. Operations are agentic (reuse the Phase 1 loop + tools in write
> mode) and commit once at the operation boundary — atomic-or-nothing. CLIs:
> `pnpm ingest`, `pnpm file-answer`, `pnpm undo`, `pnpm history`.

- [x] **2.1 Git versioning wrapper.**
  - Deliverable: `isomorphic-git` embedded as an invisible library (§3.1):
    commit-per-operation and an `undo` that reverts the last operation. Built
    **before** the agent makes real multi-file edits.
  - Validate: a simulated multi-file write produces one commit; `undo` restores
    the prior state.
- [x] **2.2 Ingest (text / web / markdown only — no Python yet).**
  - Deliverable: the ingest operation (§3.5 first stage) — read a source, write a
    summary page, update relevant entity/concept pages, update `index.md` and
    append to `log.md`, all as one git commit.
  - Validate: ingesting a sample article creates/updates the expected pages and
    produces a single reversible commit.
- [x] **2.3 Answer-filing.**
  - Deliverable: `fileAnswer` (§6.2) — write a query answer back as a wiki page,
    wiring wikilinks and updating `index.md` / `log.md`. Reuses the 2.2 write
    path.
  - Validate: filing an answer creates a navigable, committed page; declining to
    file leaves the wiki unchanged (query stays read-only).

**Phase exit:** the wiki grows from real sources and from filed answers, every
mutation is one reversible commit — still terminal-driven.

---

## Phase 3 — Product surface

*Goal: non-programmers can use it.*

- [ ] **3.1 Core↔UI API.**
  - Deliverable: implement the §4 contract (`ingest`, `query`, `fileAnswer`,
    `listPages`, `getPage`, `undo`, `history`) as the boundary wrapping the
    working core. This boundary is the one legitimate new structure — not a
    framework.
  - Validate: every operation is callable across the boundary and returns the
    documented shape.
- [ ] **3.2 Client UI (incremental, in order).** Local-first desktop app
  (Tauri or Electron). Each sub-step is independently useful:
  - [ ] (a) page browser + viewer
  - [ ] (b) chat / query pane
  - [ ] (c) ingest (drag-drop a file)
  - [ ] (d) undo / history panel
  - Validate: a non-technical user can ingest a source, ask a question, read the
    cited answer, optionally file it, and undo a change — without touching a
    terminal or git.
- [ ] **3.3 Remaining model providers.**
  - Deliverable: add OpenAI, Google, and an OpenAI-compatible implementation
    behind the existing adapter interface (§3.4). Do **not** introduce LiteLLM /
    a gateway.
  - Validate: the user can switch the active model across providers and queries
    still work.

**Phase exit:** a shippable local-first product with multi-model support.

---

## Phase 4 — Thicken only as bottlenecks appear (deferred)

Do **not** build these preemptively. Each is gated on a real, observed trigger
(§7/§8). Listed here so they aren't forgotten.

- [ ] **Python ingestion service** — *trigger:* PDFs / messy documents that TS
  converters handle poorly. Coarse, stateless seam (§3.5): `file path in →
  markdown + assets out`; invoked as a subprocess / local service.
- [ ] **Lint operation** — *trigger:* the wiki is large enough to drift.
  Health-check for contradictions, stale claims, orphan pages, missing
  cross-references, concepts lacking their own page.
- [x] **Search infrastructure** — *pulled forward by user decision* (no longer
  trigger-gated). The query path is now **classic BM25 RAG over heading-sections**
  with a persisted `.kb/index.json` (`src/search/`, `pnpm kb:index` / `pnpm ask`),
  ported from the `markdown_kb` reference. This supersedes the §5 agentic-search
  query path (see ARCHITECTURE §5/§6.1 notes). A future cloud vector DB / FTS5 / `qmd`
  swap, or index sharding, remains deferred behind the original trigger.
- [ ] **Richer answer forms** — *trigger:* concrete demand. Comparison tables,
  charts, Marp slide decks, canvases (§6.3) — a presentation layer over the same
  query result, not a core change.

---

## Cross-cutting notes

- **Schema file co-evolves throughout.** Every time the agent does something you
  want corrected, refine the schema rather than hard-coding behavior.
- **Multi-model is off the critical path.** Get the adapter *interface* right in
  Phase 0; additional providers can land anytime after (scheduled for 3.3).
- **Git is invisible to users at all times.** It is surfaced only as Undo /
  History in the UI — never as commands users run.
- **Query is read-only by default.** The wiki mutates only on ingest (2.2) or an
  explicit `fileAnswer` (2.3) — never as a side effect of answering.
