# Ollama local models — local chat, cloud ingest

*Extension of [`phase-3-implementation.md`](./phase-3-implementation.md) §3.3 (provider
forwarding) and [`ARCHITECTURE.md`](../ARCHITECTURE.md) §3.4 (the model adapter). The
plan said **how** to add OpenAI-compatible providers; this records how a **local
Ollama** server fits in, and why the agentic ops (ingest / file-into-wiki) default to
the cloud while chat can run locally.*

**Where this landed:** local Ollama serves **chat / Q&A** token-free; the **agentic
ops default to the cloud** (`DEFAULT_MODEL` = Claude Sonnet). We prototyped a local tool
model and it worked end to end, but a locally-runnable model is either too weak an agent
(llama3.1:8b) or too slow on consumer hardware (qwen3:14b spilled to CPU and stalled), so
local ingest isn't the default. The infrastructure to opt back into it is kept and
documented below.

## Why local ingest isn't the default (two Ollama pitfalls + a speed wall)

Ollama speaks the OpenAI `/chat/completions` wire format, so `getProvider("…")` reaches
it through the OpenAI-compatible adapter (`src/model/openai.ts`) — chat worked on day one.
Tool execution did **not** come for free:

1. **Silent context truncation.** Ollama defaults to ~4k context (VRAM-dependent) and
   truncates from the *start* with no error. The agent loop's system prompt + tool
   definitions + KB context easily exceed 4k, so the model silently loses its tool
   defs/task and degrades into a no-op. `num_ctx` is **not** settable via the OpenAI
   request body in official Ollama — only via a Modelfile or `OLLAMA_CONTEXT_LENGTH`.
2. **Tool-calling reliability varies by model.** The endpoint supports `tools` +
   streaming `tool_calls`, but whether a model *emits* valid calls is model-dependent.
   A model that can't will run the loop, never call a tool, stop at `end_turn`, and
   commit an empty no-op — a silent wrong result.
3. **Speed.** A model big enough to be a competent agent (qwen3:14b) doesn't fully fit
   consumer VRAM at `num_ctx 16384`, spills to CPU, and — with Qwen3's default "thinking"
   — takes many minutes per ingest. Too slow for interactive use, hence cloud by default.

## What was kept (the guard infrastructure)

Even with cloud as the ingest default, two pieces earn their keep because a *chat-only*
local model (gemma) is still selectable:

> **Tool-capability flag + fail-fast guard.** `ModelSpec` has `tools?: boolean` (absent ⇒
> capable, so every cloud model is untouched — rule is `tools !== false`). The local chat
> model is `tools:false`. `runOperation` — the single chokepoint for ingest **and**
> file-answer, on both the HTTP and CLI paths — throws a clear error if asked to run a
> `tools:false` model, reusing the existing throw → try/catch → SSE-`error` plumbing. This
> turns the silent empty-commit failure (pick gemma → ingest → no-op) into a fast, legible
> one. Surfaced to the picker via `tools` on the model info (`GET /api/providers`).

> **Provider-neutral `numCtx` → `extraBody`.** The registry's optional `numCtx` is
> forwarded into the request body as `num_ctx` via a generic `extraBody`
> (`src/model/openai.ts`) — harmless where Ollama ignores it, useful for a local tool
> model. The adapter never learns the word "ollama".

## Setup (local chat)

```bash
ollama pull gemma4                 # local chat model (registered as gemma4:latest)
# optional, point at a non-default host:
# export OLLAMA_BASE_URL=http://host:11434/v1
```

`gemma4:latest` is registered in `src/model/registry.ts` (keyless → always
`configured:true` when Ollama is up) and selectable in the picker for chat. Ingest /
file-answer stay on the cloud default.

## Validate (token-free)

```bash
pnpm check:ollama gemma4:latest   # chat streams; tool/truncation checks skip (chat-only)
```

`scripts/check-ollama.ts` is the token-free stand-in for `pnpm e2e`: chat stream + (for
a tool-capable local model) a real `echo`-tool round-trip and a silent-truncation probe.

## Opting back into local ingest (if you ever want it)

The path is intact — add one registry row and a baked model:

1. Pick a tool-capable model and bake the context window into a Modelfile:
   ```
   FROM <some-tool-capable-model>      # e.g. a stronger/faster Qwen3, Mistral-Small, …
   PARAMETER num_ctx 16384
   ```
   `ollama create llmwiki-local -f Modelfile.llmwiki-local`
2. Register it in `src/model/registry.ts` with `tools: true, numCtx: 16384, local: true`.
3. `pnpm check:ollama llmwiki-local` (runs the tool round-trip + truncation probe), then
   `pnpm ingest <file>.md --model llmwiki-local` for the full agent loop locally.

Mind the speed wall above — prefer a model that fits your VRAM at the chosen `num_ctx`.
