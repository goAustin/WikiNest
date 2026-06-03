# LLM-Wiki — Architecture (v0)

Initial development documentation for a personal knowledge-base product with an
embedded, multi-model LLM. Inspired by Karpathy's `llm-wiki.md` idea file.

This document records the v0 architecture and the reasoning behind each decision.
The guiding principle throughout: **build only what is strictly necessary, and
defer every piece of scaling infrastructure until a measured bottleneck forces
it.** Each "deferred" item below names the specific trigger that should make us
revisit it.

---

## 1. The core idea

Most "chat with your documents" products are **read-time RAG**: store raw
documents, and on every query retrieve chunks and re-derive the answer. Nothing
accumulates — synthesis is recomputed from scratch each time.

LLM-Wiki does the synthesis at **write-time** instead. When a source is added,
the LLM integrates it into a persistent, interlinked artifact (the wiki):
summaries, entity/concept pages, cross-references, contradiction flags. This is
the database concept of a **materialized view** — the expensive cross-document
reasoning is computed once at ingest and then kept current, rather than
recomputed on every question.

Consequence: the wiki *is* the knowledge graph (stored as wikilinks between
markdown files), so we get the main benefit of GraphRAG without building or
maintaining a separate graph store, and the main benefit of agentic RAG without
an orchestration framework.

Three layers (from the idea file):

- **`raw/`** — immutable source documents. The LLM reads but never modifies them.
- **`wiki/`** — LLM-owned markdown: summaries, entity pages, concept pages,
  `index.md`, `log.md`. The LLM creates, updates, and cross-references these.
- **schema file** — conventions + ingest/query/lint workflows that make the
  agent a disciplined maintainer rather than a generic chatbot. Co-evolves over
  time.

---

## 2. System overview

A local-first application over a folder of markdown. The **core** (agent loop +
filesystem + versioning + model adapter + ingestion) is a self-contained module
that the **custom client UI** talks to over a small, explicit API.

```
┌─────────────────────────────────────────────┐
│                 Client UI                     │  custom-built (replaces Obsidian)
│   page browser · editor · chat · undo/history │
└───────────────────────┬───────────────────────┘
                         │  Core API (small, explicit contract)
┌───────────────────────▼───────────────────────┐
│                     Core                        │
│  ┌──────────────┐  ┌───────────────────────┐  │
│  │  Agent loop   │  │  Model provider adapter│  │
│  │ (hand-rolled) │  │  (Anthropic/OpenAI/... )│  │
│  └──────┬───────┘  └───────────────────────┘  │
│         │ tools: read/write/edit/list/glob/grep │
│  ┌──────▼───────┐  ┌───────────────────────┐  │
│  │  Filesystem   │  │  Versioning (git lib)  │  │
│  │  raw/ + wiki/ │  │  embedded, invisible    │  │
│  └──────────────┘  └───────────────────────┘  │
└───────────────────────┬───────────────────────┘
                         │  subprocess / local service (coarse, stateless seam)
┌───────────────────────▼───────────────────────┐
│            Ingestion (Python, deferred)         │
│   file path in → markdown + assets out          │
└─────────────────────────────────────────────────┘
```

---

## 3. Components (the strictly-necessary set)

### 3.1 Storage — filesystem + git

- Two directories: `raw/` (immutable sources) and `wiki/` (LLM-owned markdown).
  **No database.**
- **Git is the versioning engine, used as an embedded library — not a
  user-facing feature.** Users have no programming background and never touch
  git; they click **Undo** or open a **History** panel in our UI, and the code
  makes the commit underneath.
  - Library: **`isomorphic-git`** (pure JS, no system git binary required, ships
    inside the app).
  - **One commit per operation** (per ingest, per filed query result). A
    15-file ingest is therefore one atomic, reversible unit.
  - Rationale: an LLM that edits 10–15 files per ingest *will* occasionally make
    a bad pass; one-click rollback is essential. Git gives us atomic multi-file
    operations, diffs, and undo for near-zero cost — reinventing it (operation
    log + per-file backups, or folder snapshots) would be a worse hand-rolled
    git.
  - Note: git ≠ GitHub ≠ command line. We use only the local content-addressed
    store.

### 3.2 Schema file

- A `CLAUDE.md` / `AGENTS.md`-equivalent describing page types and the
  ingest / query / lint workflows.
- This is **configuration, not code**, and the thing we will iterate on most.

### 3.3 Agent loop — hand-rolled

- We implement the loop ourselves (no LangChain / LlamaIndex — those are exactly
  the abstraction layers we are avoiding, and buy nothing over a plain tool-use
  loop here).
- Fixed v0 tool set:
  - `read_file`
  - `write_file`
  - `edit_file`
  - `list_dir`
  - `glob`
  - `grep` (ripgrep)
- Flow: the agent reads `index.md` to orient, drills into pages, edits across
  files, updates `index.md` and `log.md`. On ingest, it reads the source,
  writes a summary page, and updates related entity/concept pages.

### 3.4 Model provider adapter — thin, multi-model

- The **one abstraction required up front**, because multi-model support is a
  product goal.
- Keep it minimal: a single internal interface, e.g.
  `complete(messages, tools) -> response`, with one concrete implementation per
  provider: **Anthropic, OpenAI, Google, plus an OpenAI-compatible adapter**
  (covers most local / other models).
- **Do not** pull in a heavy gateway (e.g. LiteLLM) on day one — it's a large
  dependency for a ~3-method interface. Add it only if we end up reimplementing
  routing / retries / cost-tracking across many providers.
- Default the agent to a strong **long-context** model — the long context is
  what lets the agent read `index.md` + a handful of pages instead of needing
  retrieval infrastructure at moderate scale.

### 3.5 Ingestion — Python (deferred until needed), coarse stateless seam

- Source → markdown conversion: PDF (layout-aware extraction), HTML/web
  (readability converter), images (pass to a vision model).
- **Language split:** TypeScript for the agent/core; **Python for ingestion**,
  to leverage its richer document-parsing ecosystem.
- Keep the seam **coarse and stateless**: ingestion is a distinct phase —
  `file path in → markdown (+ extracted image assets) out`. It knows nothing
  about the wiki, the agent, or git; it just writes clean markdown into `raw/`.
  The TS core invokes it as a subprocess or tiny local service.
- **Don't pay for the split before we need it:** if early sources are mostly
  web / text / markdown, TS converters suffice and single-language is simpler.
  Stand up the Python service when we actually hit PDFs / messy documents.
- Image caveat (from the idea file): models can't read markdown with inline
  images in one pass — read the text first, then view referenced images
  separately.

### 3.6 Client UI — custom (replaces Obsidian)

- We build our own client. Obsidian was only the leanest way to *avoid building
  an editor* for a technical personal setup; our users are non-programmers, so a
  purpose-built client is the right call.
- The client is the **Viewer**: page browser + editor + chat pane + undo/history.
  (This is the general UI — not Obsidian's Graph View, which we are skipping for
  now; see §5.)
- Local-first desktop app (Tauri or Electron). The "backend" can be an
  in-process module or a localhost server — no network services required.

---

## 4. The Core ↔ UI API contract

Building a custom client introduces exactly **one** legitimate new piece of
structure: the boundary between the UI (thin client) and the core (everything
heavy). This is the actual shape of the product, not premature abstraction — and
notably it is **not** an agent/orchestration framework.

Everything heavy (agent loop, models, git, ingestion) lives behind this API; the
UI stays thin.

Initial operation set:

```
ingest(filePath)         → progress events, list of touched wiki pages
query(question)          → streamed answer + citations
fileAnswer(answer)       → write an answer back as a wiki page (git-backed); returns new page path
listPages()              → catalog for the browser
getPage(path)            → page content for display/editing
undo()                   → revert last operation (git-backed)
history(path)            → per-page change history (git-backed)
```

---

## 5. Agentic search (how query works)

> **Superseded for the query path (by user decision).** The query path now uses
> **classic single-shot BM25 RAG over heading-sections** with a persisted
> `.kb/index.json` index (`src/search/`, built via `pnpm kb:index`, queried via
> `pnpm ask`), ported from the `markdown_kb` reference. This deliberately reverses
> the stance below and pulls the §8 "search infrastructure" item forward. The
> agentic loop + six tools (§3.3) remain for tool-driven / ingest work; they are
> simply no longer how questions are answered. The section below is retained as
> the original rationale.

Our hand-rolled loop + grep tools **is** agentic search — no separate retrieval
infrastructure.

- Classic RAG: a single fixed step (embed query → top-k → answer) with no
  judgment about result quality.
- Agentic search: a **loop**. The agent searches (`grep` over `wiki/`, or reads
  `index.md`), inspects results, **decides whether they're sufficient**, and if
  not refines the query, reads a full page, follows a wikilink, or searches
  again — then answers once it judges it has enough.
- This behavior is **emergent from loop + tools + system prompt**, not from a
  library. We prompt the agent to keep searching/reading until sufficient and
  otherwise to refine.
- The tuning surface is **judgment, not infrastructure**: a poorly-prompted
  agent under-searches (misses pages) or over-searches (slow/expensive). We tune
  this with the prompt and the quality of the search tool — *not* by adding a
  vector DB.

---

## 6. Query & answer-filing

Answering user questions from the knowledge base — and addressing broader user
needs — is a first-class operation, not an afterthought. It has two parts: the
**query** (read + answer) and the optional **file-back** (turn the answer into
durable wiki content).

### 6.1 Query flow

> **Current implementation: classic BM25 RAG** (see §5 note). The steps below
> describe the original agentic design; the live query path instead ranks
> heading-sections with BM25 and makes a single grounded model call.

1. The user asks a question through the client (`query(question)`).
2. The query path BM25-ranks the heading-sections of the persisted index and
   inlines the top-k into one prompt (originally: agentic grep/read iteration).
3. The model synthesizes an answer **grounded in the inlined sections, with
   `[Source: file#heading]` citations** copied verbatim. With no supporting
   section it must refuse ("I cannot confirm from the knowledge base").
4. The answer is returned to the client, alongside a structured `sources` list.

The agent reads from `wiki/` (and, when needed, the underlying `raw/` sources it
points to); it does **not** modify anything during a query. Query is read-only
by default — the wiki only changes when the user explicitly files an answer back
(§6.2) or runs an ingest.

### 6.2 Answer-filing (compounding explorations)

Good answers are valuable and shouldn't vanish into chat history. After an
answer, the user can choose to **file it back into the wiki** (`fileAnswer`),
so explorations compound just like ingested sources do — a comparison you asked
for, an analysis, a discovered connection becomes a permanent, interlinked page.

- This is a **separate, user-triggered step**, not automatic — the wiki only
  grows with answers the user judges worth keeping, which keeps it curated.
- Mechanically it **reuses the ingest write path**: create a markdown page in
  `wiki/`, wire up wikilinks to related pages, update `index.md` and `log.md`,
  and make one git commit (hence "per filed query result" in §3.1).
- The result is durable, navigable, and versioned exactly like any other wiki
  page.

### 6.3 Output forms — keep minimal for v0

The idea file notes answers can take richer forms (comparison tables, charts,
slide decks via Marp, canvases). For v0 we deliberately keep this to **markdown
answers + answer-filing**. Richer output formats are deferred until there's a
concrete need — they're a presentation concern layered on top of the same query
result, not a change to the core.

---

## 7. Navigation without Graph View

Graph View is **deferred** (we don't need it at v0). Wikilinks still do their
real job:

- In the UI, as **clickable navigation** between pages.
- As the structure the agent traverses during agentic search.

The visual graph is just one optional way to *render* links that already live in
the markdown — cheap to add later, no cost to omit now.

---

## 8. Deliberately NOT building yet

Each is a known answer to a scaling problem we don't have. Adding it
pre-emptively pays maintenance and consistency cost for capability we can't use.

| Tempting addition        | Why skip now                                                                 | Trigger to add it                                                                 |
|--------------------------|------------------------------------------------------------------------------|-----------------------------------------------------------------------------------|
| Vector DB + embeddings   | `index.md` + grep + long-context reading works at ~100 sources / 100s pages. | Grep + index start missing relevant pages, or `index.md` is too large to read in one pass. Then add hybrid search — **qmd** (local BM25+vector+rerank) or SQLite **FTS5** before any cloud vector DB. |
| GraphRAG pipeline        | The wiki already *is* the graph (wikilinks). A second graph = duplicate state. | Essentially never for a personal wiki.                                            |
| Orchestration framework  | Pure overhead over a tool-use loop.                                          | Never for this.                                                                   |
| Server / multi-user      | Local-first is simpler, private, matches the Memex spirit.                   | Genuine team sharing/sync — and even then, a git remote covers a lot.             |
| Background ingest queue  | One-at-a-time, human-in-the-loop ingest is the intended workflow.            | Move to unsupervised batch ingest of large source sets.                           |
| LiteLLM / model gateway  | Heavy dependency for a ~3-method interface.                                  | Reimplementing routing/retries/cost-tracking across many providers by hand.       |

---

## 9. Staged growth path

> For the concrete, task-by-task build sequence (phases, deliverables, and
> validation checks for v0), see
> [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md). This section gives the
> high-level scaling arc; that file is the coding-agent reference for *what to
> build in what order*.


- **v0:** `raw/` + `wiki/` + embedded git + schema file + hand-rolled agent loop
  (6 filesystem tools) + thin multi-model adapter + custom client UI. Ingestion
  in TS to start (or stand up the Python seam if PDFs are a day-one need).
- **First bottleneck — search:** grep + index degrades → add qmd or SQLite FTS5
  as one more agent tool. Change nothing else.
- **Second bottleneck — index too large to read:** shard `index.md` by category,
  or maintain per-section indexes. Still files, not a DB.
- **Only if we outgrow files entirely:** consider a real store. We likely never
  will at personal scale.

---

## 10. Decision log

| Decision                                | Choice                                                        | Rationale                                                                 |
|-----------------------------------------|---------------------------------------------------------------|---------------------------------------------------------------------------|
| Synthesis timing                        | Write-time (materialized wiki), not read-time RAG             | Knowledge compounds; cross-document reasoning done once.                  |
| Storage                                 | Filesystem (`raw/` + `wiki/`), no DB                          | Simplest durable store; the wiki is the product.                          |
| Versioning                              | Git via `isomorphic-git`, embedded & invisible                | Atomic multi-file ops + undo for near-zero cost; users never see git.     |
| Knowledge graph                         | Wikilinks in markdown (no separate graph store)               | The wiki *is* the graph; avoids GraphRAG infrastructure.                  |
| Agent loop                              | Hand-rolled, fixed 6-tool set                                 | Avoids orchestration-framework abstraction.                               |
| Retrieval                               | Agentic search (grep + index + iterate), no vector DB         | Works at moderate scale; defer embeddings to a measured bottleneck.       |
| Query                                   | Read-only, citation-grounded answers from the wiki            | Answering is first-class; wiki only mutates on ingest or explicit filing. |
| Answer-filing                           | User-triggered `fileAnswer`, reuses the ingest write path     | Explorations compound; user curation keeps the wiki clean.                |
| Answer output forms                     | Markdown + filing for v0; richer forms (tables/charts/Marp) deferred | Presentation concern over the same query result; defer until needed.|
| Models                                  | Thin internal adapter, per-provider implementations           | Multi-model is a product goal; keep the abstraction minimal.              |
| Ingestion                               | Python service, coarse stateless seam (deferred if not needed)| Richer document-parsing ecosystem; clean phase boundary.                  |
| UI                                      | Custom client (Tauri/Electron), local-first                   | Non-programmer users; Obsidian assumes a technical user.                  |
| New structural boundary                 | Core ↔ UI API contract (not a framework)                      | The real shape of the product; everything heavy stays behind it.          |
| Graph View                              | Deferred                                                      | Wikilinks already provide clickable navigation; visual graph is optional. |
