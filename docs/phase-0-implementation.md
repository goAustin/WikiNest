# Phase 0 — Skeleton & plumbing (implementation plan)

*Companion to [`IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md) Phase 0 and
[`ARCHITECTURE.md`](../ARCHITECTURE.md) §3.1–§3.4. The plan file says **what** to
build; this document says **how**, with concrete file paths, interface
signatures, and validation steps.*

**Goal:** be able to call a model from code, and have a place to put files.

**Phase exit:** the directory tree (`raw/`, `wiki/index.md`, `wiki/log.md`,
`WIKI_SCHEMA.md`) exists, and a throwaway script can send a prompt to a model and
print the response.

**Toolchain:** Node 20+ · **pnpm** · TypeScript · ESM · run TS via `tsx`.

---

## 0.0 Project scaffolding *(prerequisite — the phase assumes it)*

The repo is greenfield (only the markdown docs exist). Stand up the minimum TS
project before anything else.

**Deliverable**

- `pnpm init` → `package.json` with `"type": "module"`.
- Dev dependencies: `typescript`, `tsx`, `@anthropic-ai/sdk`, `dotenv`.
- `tsconfig.json`: `strict: true`, `target: "ES2022"`, `module: "ESNext"`,
  `moduleResolution: "nodenext"` (accurate for Node ESM run via `tsx`;
  `"bundler"` also works), `verbatimModuleSyntax: true` (so type-only imports
  must use `import type`).
- `src/` directory (created below in 0.2).
- `git init`.
- `.gitignore`: `node_modules`, `.env` (`dist` only if/when a build step is
  added — the `tsx`-only toolchain produces none).
- `.env.example`: `ANTHROPIC_API_KEY=`.
- Convenience scripts in `package.json`, e.g. `"check:model": "tsx scripts/check-model.ts"`.

**Validate**

- `pnpm install` succeeds.
- `pnpm tsx -e "console.log('ok')"` prints `ok`.

---

## 0.1 Folder layout + schema file

**Deliverable — directory tree**

```
raw/                 # immutable sources (empty for now)
  .gitkeep
wiki/                # LLM-owned markdown
  index.md           # seed stub: the orientation map
  log.md             # seed stub: append-only operation log
WIKI_SCHEMA.md       # repo root — conventions the agent follows
```

- `raw/` and `wiki/` mirror ARCHITECTURE.md §1 / §3.1.
- `wiki/index.md` and `wiki/log.md` start as empty/seed stubs (a heading + a
  one-line note on their purpose is enough for v0).

**Deliverable — `WIKI_SCHEMA.md` (outline + key conventions)**

The schema file is *configuration, not code* (§3.2) and the thing we iterate on
most — so v0 ships an **outline plus seed conventions**, not an exhaustive spec.
Author these sections:

- **Page types** — one line each:
  - *Summary page* — condensed view of a single ingested source.
  - *Entity page* — a person/place/org/thing referenced across sources.
  - *Concept page* — an idea/topic that spans sources.
  - *`index.md`* (special) — the orientation map the agent reads first.
  - *`log.md`* (special) — append-only record, one entry per operation.
- **Wikilink conventions** — `[[Page Name]]` style; link liberally; links *are*
  the graph the agent traverses during agentic search (§5).
- **`index.md` format** — what the orientation map lists and how it's grouped, so
  the agent can read it in one pass and drill in.
- **`log.md` format** — one entry per ingest / filed answer (what changed).
- **Ingest workflow** (seed bullets, §3.3 / §3.5 first stage) — read source →
  write summary page → update related entity/concept pages → update `index.md`
  → append to `log.md`.
- **Query workflow** (§5 / §6.1) — read-only; orient via `index.md`, grep/read
  pages, iterate until sufficient, answer with citations.
- **Lint workflow** — *placeholder only* (deferred to Phase 4); named here so it
  isn't forgotten.
- **Co-evolution note** — when the agent does something you want corrected,
  refine this file rather than hard-coding behavior.

**Validate**

- The directory tree above exists.
- `WIKI_SCHEMA.md` documents the conventions the agent will follow in Phase 1.

---

## 0.2 Model provider adapter (single provider: Anthropic)

The **one abstraction required up front** (§3.4), because multi-model is a
product goal. Keep it minimal — a single internal interface with one concrete
implementation. The interface is *shaped* for multiple providers; only Anthropic
is implemented now (OpenAI/Google/OpenAI-compatible land in 3.3 with no interface
change). **No LiteLLM / gateway** (§3.4, §8).

**Deliverable — `src/model/types.ts` (provider-neutral shapes)**

- `Message` — `{ role: "user" | "assistant"; content: ... }`. **No `system`
  role** — the system prompt is a separate argument (below), matching
  `agent-loop-skeleton.md` §4 (internal message union is `user | assistant`
  only) and the Anthropic SDK, where `system` is a top-level request parameter,
  not a message role.
- `ToolDef` — name, description, JSON-schema input (shape only; tools are wired
  in Phase 1). This is the **model-facing** tool shape, a different layer from
  the executable `Tool` interface in `agent-loop-skeleton.md` §3
  (`validateInput` / `checkPermissions` / `call`, `isReadOnly`…) — not a
  conflict. v0 tool **names** follow the skeleton's `task.*` namespace
  (`task.read`, `task.write`, …); the `read_file`/… names elsewhere in this doc
  and the sibling planning docs should be reconciled to `task.*` before Phase 1.
- `ToolUse` / `ToolResult` — provider-neutral tool-call request/result.
- `CompletionResponse` — text + any tool-use requests + stop reason + usage.
- The interface — **streaming-capable** (`agent-loop-skeleton.md` §1/§6 treats
  streaming as a core invariant, and `ARCHITECTURE.md` §4 specifies
  `query → streamed answer`):

  ```ts
  interface ModelProvider {
    // Streams text_delta / tool_use_start events live; resolves to the final
    // accumulated response. The adapter accumulates the API stream → internal
    // shapes (agent-loop-skeleton §4). `system` is passed here, not as a message.
    stream(
      messages: Message[],
      opts?: { system?: string; tools?: ToolDef[] },
    ): AsyncIterable<ModelEvent> & { final: Promise<CompletionResponse> };
  }
  ```

  This is the `complete(messages, tools) -> response` of §3.4, shaped for
  streaming up front so Phase 1's loop and Phase 3's UI don't force an interface
  change. Keep it to ~1–3 methods, provider-neutral types throughout. Phase 0's
  `check-model.ts` simply drains the stream (or awaits `.final`) and prints the
  text.

**Deliverable — `src/model/anthropic.ts`**

- `class AnthropicProvider implements ModelProvider`, wrapping
  `@anthropic-ai/sdk`.
- This is the **single SDK boundary** (`agent-loop-skeleton.md` §4/§7): only
  this file imports the provider SDK. It converts internal → API before sending
  and accumulates the API stream → internal shapes while receiving.
- Maps internal types ⇄ SDK request/response (messages, tools, stop reason),
  lifting `opts.system` to the SDK's top-level `system` parameter.
- Defaults to a strong **long-context** model (§3.4) — e.g.
  `claude-sonnet-4-6` — with the model id configurable.
- Reads the API key from the environment.

**Deliverable — `src/model/index.ts`**

- A minimal factory `getProvider(name): ModelProvider` returning the Anthropic
  implementation for now; structured so future providers register here without
  touching the interface.

**Validate**

- Covered by the script below.

---

## Validation script (phase exit)

**Deliverable — `scripts/check-model.ts` (throwaway)**

- Load `.env` (dotenv), construct the Anthropic provider via `getProvider`, send
  one prompt (no tools), and print the model's text response — either by draining
  the event stream or awaiting `.final`.

**Run**

```bash
pnpm check:model        # requires ANTHROPIC_API_KEY in .env
```

**Phase 0 is done when**

- The tree (`raw/`, `wiki/index.md`, `wiki/log.md`, `WIKI_SCHEMA.md`) exists, and
- `pnpm check:model` prints a real model reply.

---

## Out of scope for Phase 0

Deferred to later phases — do not build now:

- Agent loop + the six filesystem tools — **Phase 1**.
- Git versioning wrapper, ingest, answer-filing — **Phase 2**.
- Core↔UI API and the client UI — **Phase 3**.
- Additional model providers (OpenAI/Google/OpenAI-compatible) — **3.3**
  (interface is shaped for them now; implementations land later).
- Python ingestion, lint, search infrastructure — **Phase 4** (each gated on its
  own trigger, §8).
