# WikiNest

WikiNest is a local-first workspace for turning saved sources into a durable, queryable Markdown wiki with LLM assistance.

WikiNest is built around three designs:

- **Importer:** captures files or URLs into immutable `raw/` Markdown, choosing the right extractor per source: verbatim text, PDF text plus embedded images, vision OCR for screenshots, or MarkItDown for Office/HTML/CSV/audio formats. The agent then turns the captured source into typed wiki pages, backlinks, index entries, and one operation log entry.
- **Agent:** treats the wiki as a durable graph, not a chat transcript. It answers and plans from saved pages with citations, follows wikilinks, respects each topic's `schema.json`, marks missing facts as explicit `Gap` callouts, and commits every mutating operation as one reversible vault commit.
- **OpenCLI:** provides opt-in external gap research. When the wiki lacks context, WikiNest can search Reddit, Google, Xiaohongshu, or Bilibili through OpenCLI, synthesize recommendation cards, and file only user-approved findings back through the normal ingest path.

![WikiNest showing a grounded Seoul itinerary with map pins, collections, and source-cited chat](assets/readme/wikinest-trip-planner.png)

## Requirements

- Node.js 20 or newer.
- pnpm 9.15.0 or compatible.
- Python 3, only for ingest and skill workflows that use Python helpers.

## Setup

Install root dependencies:

```bash
pnpm install
```

Install UI dependencies:

```bash
cd ui
pnpm install
```

Create a local environment file:

```bash
cp .env.example .env
```

Fill in only the provider keys you plan to use. Deterministic checks do not require model API keys.

## Try The Trips Demo

Install the public sample Trips vault:

```bash
pnpm demo:trips
```

Then run the app:

```bash
pnpm serve
cd ui
pnpm dev
```

Open the UI and switch to the **Trips** topic. The demo vault includes travel page
types, coordinates, a rendered map plan, source summaries, tips, warnings, and Gap
callouts. It is synthetic sample data under `examples/trips/`; runtime copies live
under ignored `workspace/topics/trips/`.

## Run Locally

Start the API server from the repo root:

```bash
pnpm serve
```

In a second terminal, start the UI:

```bash
cd ui
pnpm dev
```

The API listens on `http://localhost:8787` by default. The UI dev server proxies `/api` to that port. To change the API port, set `API_PORT`; to point the UI at a different API server, set `VITE_API_URL`.

## Useful Commands

```bash
pnpm typecheck
pnpm check:api
pnpm check:schema
pnpm check:skills
pnpm check:gaps
pnpm kb:index
```

UI checks:

```bash
cd ui
pnpm typecheck
pnpm build
```

Model-backed commands, such as `pnpm ask`, `pnpm ingest`, and the live E2E scripts, require the relevant API keys in `.env`.

## Local Data

Runtime data lives in `workspace/`, which is ignored by Git. Each topic vault has its own Git repository for app-level undo/history. Source seed files live in `seed/` and are copied into new vaults on first use.

Generated indexes live in `.kb/` and can be rebuilt with:

```bash
pnpm kb:index
```

## Environment Variables

See [.env.example](.env.example) for supported provider keys.

Common local settings:

```bash
API_PORT=8787
VITE_API_URL=http://localhost:8787
WIKI_WORKSPACE=/path/to/workspace
```

Optional geocoding support requires `OPENCAGE_API_KEY`.

## Model Instructions

The wiki maintenance conventions used by the product's LLM workflows live in
[src/prompts/WIKI_SCHEMA.md](src/prompts/WIKI_SCHEMA.md). Update that file when the
desired wiki behavior changes.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development workflow and pull request expectations.

## Security

Do not commit `.env`, runtime vault data, generated indexes, or private planning notes. See [SECURITY.md](SECURITY.md) for reporting guidance.

## Acknowledgements

WikiNest is inspired by [Andrej Karpathy](https://karpathy.ai/)'s LLM-wiki concept: a personal, evolving wiki that gives an LLM durable, user-curated context.

WikiNest also builds on these open-source projects:

- [React](https://react.dev/), [React DOM](https://react.dev/reference/react-dom), [Vite](https://vite.dev/), [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react), and [TypeScript](https://www.typescriptlang.org/) for the web UI and TypeScript runtime.
- [isomorphic-git](https://isomorphic-git.org/) for per-vault Git history, undo, and history views.
- [MapLibre GL JS](https://maplibre.org/) and [OpenFreeMap](https://openfreemap.org/) for map rendering in travel plans.
- [Microsoft MarkItDown](https://github.com/microsoft/markitdown), [PyMuPDF](https://pymupdf.readthedocs.io/), and [openpyxl](https://openpyxl.readthedocs.io/) for document ingest and generated spreadsheet artifacts.
- [OpenCLI](https://github.com/jackwener/opencli) for optional user-triggered external research.
- [Ollama](https://github.com/ollama/ollama), [Anthropic's TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript), [dotenv](https://github.com/motdotla/dotenv), and [tsx](https://tsx.is/) for local model support, model integration, and local development.
- [Newsreader](https://github.com/productiontype/Newsreader), [IBM Plex Sans](https://github.com/IBM/plex), and [IBM Plex Mono](https://github.com/IBM/plex) for the UI type system.
- The BM25 retrieval path adapts ideas from a reference `markdown_kb` implementation for section parsing, tokenization, and ranked Markdown search.

## License

Licensed under the MIT License. See [LICENSE](LICENSE).
