# Agent Loop Skeleton

A concise blueprint for designing a hand-rolled tool-use agent loop, distilled from
Ultron's core execution model. No orchestration framework — just a streaming loop, a
typed tool boundary, and an LLM adapter. Adapt the names and structure to your own
system; the invariants are the load-bearing part.

---

## 1. Core idea

An agent loop is a single `while (true)` (not recursion) that repeats:

```
normalize messages → call model (stream) → collect tool calls
  → if no tool calls: return (done)
  → else: execute tools → append results → loop
```

State lives in one mutable `LoopState` object passed across iterations, never on the
call stack. This avoids stack-depth limits on long tool chains and makes every
continuation point an explicit, inspectable transition.

```
User input
    │
  loop() ── async generator, while(true)
    │
    ├─ 1. normalize messages
    ├─ 2. convert to provider API format (adapter boundary)
    ├─ 3. stream model response → assistant message
    ├─ 4. extract tool calls
    │      ├─ none  → return Terminal(done)
    │      └─ some  → execute → append results → continue
    └─ yields a typed event stream to the consumer (CLI / UI / SDK)
```

---

## 2. The six filesystem tools (`task.*`)

Use the `task.*` namespace for every tool so callers can recognize agent-issued
actions at a glance. The fixed starter set:

| Tool          | Purpose                                  | Mutating | Read-only |
|---------------|------------------------------------------|----------|-----------|
| `task.read`   | Read a file (with offset/limit)          | no       | yes       |
| `task.write`  | Create or overwrite a file               | yes      | no        |
| `task.edit`   | Exact string replacement in a file       | yes      | no        |
| `task.list`   | List a directory                         | no       | yes       |
| `task.glob`   | Find files by glob pattern               | no       | yes       |
| `task.grep`   | Content search (ripgrep)                 | no       | yes       |

Conventions that pay off later:
- **Read-before-write.** `task.edit` / `task.write` require the file to have been read
  in this session (track a file-state cache) so the model can't blindly clobber.
- **Read-only tools are concurrency-safe** and can fan out in parallel; mutating tools
  run serially. Declare both flags on the tool, not at the call site.
- **`task.edit` matches exactly**, including indentation, and fails on non-unique
  matches — this forces the model to gather enough context first.

---

## 3. Tool interface

Every tool implements one interface. No per-tool special-casing in the loop.

```ts
interface Tool {
  name: string                 // e.g. "task.read"
  description: string
  inputSchema: JSONSchema      // type: "object"

  validateInput(input, ctx): Promise<{ valid: true } | { valid: false; message }>
  checkPermissions(input, ctx): Promise<{ behavior: "allow" | "deny" | "ask"; message? }>
  call(input, ctx, signal): Promise<{ content: string; isError: boolean }>

  isReadOnly?: boolean         // default false (conservative)
  isMutating?: boolean         // default true  (conservative)
  isConcurrencySafe?(input): boolean
  getPath?(input): string      // for permission routing
}
```

The loop only ever sees this interface plus a registry that resolves `name → Tool`.
Adding a tool = one new file + one registry entry. The execution boundary
(validate → check permissions → call) is identical for all tools.

---

## 4. Messages: own your representation

Do **not** thread the provider SDK's message types through your system. Define an
internal message representation and convert at exactly one boundary.

- Content blocks are a discriminated union on `type`:
  `text | thinking | tool_use | tool_result | image`.
- Messages are a discriminated union on `role`: `user | assistant`.
- Construct messages only through factory functions — never object literals.
- Keep a `flags` bag (`isMeta`, `stopReason`, …) as the extensibility point.

**Adapter boundary:** one — and only one — file imports the provider SDK. It converts
internal → API before sending and accumulates the API stream → internal during
receiving. Everything else is provider-agnostic, which is what lets you swap or add
providers behind a registry later.

---

## 5. Normalization (run before every model call)

A small pipeline that guarantees the message array is always API-valid:

1. **Strip meta messages** (internal-only bookkeeping).
2. **Ensure tool pairing** — every `task.*` `tool_use` has a matching `tool_result`;
   inject a synthetic error result if one is missing.
3. **Strip orphaned tool results** with no preceding `tool_use`.
4. **Enforce role alternation** — merge consecutive same-role messages.
5. **Strip stale thinking blocks** from older turns; keep them in the current trajectory.

Make each step independently testable.

---

## 6. The loop, step by step

Each iteration:

1. **Check abort** → return `aborted` terminal early.
2. **Normalize** the message array.
3. **Convert** to API format via the adapter.
4. **Stream** the model response; yield `text_delta` / `tool_use_start` events live;
   accumulate into one assistant message; record `stopReason` and input-token count.
5. **Yield the turn**; append the assistant message to state.
6. **Check abort** again (streaming may have been interrupted).
7. **Extract tool calls.** If none → handle terminal/error recovery and **return**.
8. **Execute tools** through the validate → permission → call boundary:
   - Read-only/concurrency-safe runs may fan out in parallel (with a concurrency cap);
     mutating runs stay serial.
   - Emit `tool_result` events in **input order** regardless of execution order.
9. **Handle abort during tools** — synthesize error results for unexecuted calls.
10. **Check max-turns** safety limit → return `max_turns`.
11. **Continue** — append results, increment turn count, set a named transition, loop.

---

## 7. Invariants (the part you must not break)

- **Every `tool_use` has a matching `tool_result`** in the final array — even on abort,
  error, or a tool that was never reached. Synthesize error results to keep the pair.
- **Messages always pass through normalization** before an API call.
- **Abort propagates everywhere** — thread one `AbortSignal` through the loop and into
  each tool's `call()`; aborting at any point must leave valid, paired state.
- **One SDK boundary** — the provider SDK is isolated to a single adapter file.
- **Tools are conservative by default** — write-capable and unsafe-to-parallelize unless
  a tool explicitly declares otherwise.

---

## 8. Terminal & recovery conditions

The loop returns a `Terminal { reason, messages, error? }`:

| Reason       | When                                              |
|--------------|---------------------------------------------------|
| `end_turn`   | Model produced no tool calls — natural completion |
| `max_turns`  | Hit the safety turn cap                           |
| `aborted`    | User cancelled                                    |
| `error`      | Unrecoverable failure                             |

Recoverable mid-loop transitions (retry, don't return):
- **Output-token cap** → escalate the cap once, then retry up to N times with a
  "continue from where you left off" nudge.
- **Prompt too long (413)** → attempt compaction once, then retry.

---

## 9. The query path (read-only / grounded answering)

Citation-grounded answering is **emergent** from `loop + tools + system prompt` — it is
not new infrastructure. To make it work:

- Seed a known entry point (e.g. an `index.md`) and tell the model to start there.
- The model uses `task.grep` / `task.glob` to locate pages, `task.read` to read them,
  and **iterates** when the first search is insufficient.
- The system prompt mandates citing the source file for every claim and reading more
  before answering when evidence is thin.

Validate by hand-seeding a few markdown pages and confirming: correct citations, and a
visible second search when the first pass doesn't answer the question.

---

## 10. Build order

1. Internal message types + factories.
2. Provider adapter (the single SDK boundary).
3. Normalization pipeline.
4. The `while(true)` loop with a stubbed tool runner.
5. The tool interface + registry.
6. The six `task.*` tools.
7. System prompt + the grounded query path on top — no new infra.

Drive it from the terminal first (headless), prove the loop and tools against a real
folder, then add any UI.
