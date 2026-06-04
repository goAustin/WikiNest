// The agent loop (agent-loop-skeleton §6). A single `while (true)` async
// generator — no recursion — that drives one user turn to a terminal state. It
// yields a typed `AgentEvent` stream for the CLI/UI to render live, and returns a
// `Terminal` describing how it stopped. Loop state lives in the caller-owned
// `messages` array (mutated in place) so a REPL can keep the conversation across
// calls.
//
// Invariants honored (skeleton §7): every model call goes through normalization;
// every tool_use ends with a matching tool_result (even on abort/error); one
// AbortSignal threads into every tool's call().

import type {
  CompletionResponse,
  ModelProvider,
  StopReason,
} from "../model/types.js";
import {
  assistantBlocks,
  textBlock,
  toolResultBlock,
  toolUseBlock,
  userBlocks,
  userText,
  type ContentBlock,
  type LoopMessage,
  type ToolResultBlock,
} from "./messages.js";
import { normalize } from "./normalize.js";
import { ToolRegistry } from "./tools/registry.js";
import { isConcurrencySafe, type ToolContext } from "./tools/types.js";

export type AgentEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_use_start"; id: string; name: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; name: string; content: string; isError: boolean }
  | { type: "turn_end"; stopReason: StopReason };

export type TerminalReason = "end_turn" | "max_turns" | "aborted" | "error";

export interface Terminal {
  reason: TerminalReason;
  messages: LoopMessage[];
  error?: Error;
}

export interface RunOptions {
  /** Safety cap on tool-using iterations before bailing out. */
  maxTurns?: number;
  /** Initial max output tokens; escalated once on a max_tokens stop. */
  maxTokens?: number;
  /** Override the provider's default model. */
  model?: string;
  /** Max concurrency-safe tools to run in parallel. */
  concurrency?: number;
}

const DEFAULT_MAX_TURNS = 20;
const DEFAULT_MAX_TOKENS = 4096;
const DEFAULT_CONCURRENCY = 8;

export async function* runAgent(
  provider: ModelProvider,
  registry: ToolRegistry,
  ctx: ToolContext,
  systemPrompt: string,
  messages: LoopMessage[],
  signal: AbortSignal,
  opts: RunOptions = {},
): AsyncGenerator<AgentEvent, Terminal> {
  const maxTurns = opts.maxTurns ?? DEFAULT_MAX_TURNS;
  const cap = opts.concurrency ?? DEFAULT_CONCURRENCY;
  let maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
  let turn = 0;
  let tokenEscalated = false;

  while (true) {
    if (signal.aborted) return { reason: "aborted", messages };

    // 1-3. normalize + convert + stream
    const wire = normalize(messages);
    const stream = provider.stream(wire, {
      system: systemPrompt,
      tools: registry.toolDefs(),
      maxTokens,
      signal,
      ...(opts.model ? { model: opts.model } : {}),
    });
    // The error surfaces through the event iterator below; attach a no-op handler
    // so the same rejection on `final` isn't reported as an unhandled rejection.
    void stream.final.catch(() => {});

    let response: CompletionResponse;
    try {
      for await (const ev of stream) {
        if (ev.type === "text_delta") yield { type: "text_delta", text: ev.text };
        else if (ev.type === "tool_use_start")
          yield { type: "tool_use_start", id: ev.id, name: ev.name };
        // tool_use_input_delta / done are not surfaced to the consumer here
      }
      response = await stream.final;
    } catch (err) {
      if (signal.aborted) return { reason: "aborted", messages };
      return { reason: "error", messages, error: err as Error };
    }

    // 4-5. accumulate the assistant message and append it
    const assistantContent: ContentBlock[] = [];
    if (response.text) assistantContent.push(textBlock(response.text));
    for (const tu of response.toolUses) {
      assistantContent.push(toolUseBlock(tu.id, tu.name, tu.input));
    }
    if (assistantContent.length === 0) assistantContent.push(textBlock(" "));
    messages.push(assistantBlocks(assistantContent, { stopReason: response.stopReason, turn }));
    yield { type: "turn_end", stopReason: response.stopReason };

    if (signal.aborted) return { reason: "aborted", messages };

    // 7. extract tool calls
    if (response.toolUses.length === 0) {
      // No tool calls. If the turn was truncated mid-answer, escalate the cap
      // once and nudge the model to finish; otherwise this is natural completion.
      if (response.stopReason === "max_tokens" && !tokenEscalated) {
        tokenEscalated = true;
        maxTokens *= 2;
        messages.push(userText("Continue from where you left off."));
        continue;
      }
      return { reason: "end_turn", messages };
    }
    // Tool calls present: execute them even if the turn hit the token cap. The
    // complete calls are real work; a call truncated mid-input will fail its own
    // validateInput, which is more honest than a blanket "did not run" result.

    // announce calls in input order
    for (const tu of response.toolUses) {
      yield { type: "tool_call", id: tu.id, name: tu.name, input: tu.input };
    }

    // 8-9. execute through validate → permission → call (read-only parallel,
    // mutating serial); aborted calls return synthetic error results.
    const resultBlocks = await executeTools(response.toolUses, registry, ctx, signal, cap);
    messages.push(userBlocks(resultBlocks));

    // emit results in input order regardless of execution order
    for (let i = 0; i < response.toolUses.length; i++) {
      const rb = resultBlocks[i];
      yield {
        type: "tool_result",
        id: rb.toolUseId,
        name: response.toolUses[i].name,
        content: rb.content,
        isError: rb.isError ?? false,
      };
    }

    if (signal.aborted) return { reason: "aborted", messages };

    // 10. safety cap
    turn += 1;
    if (turn >= maxTurns) return { reason: "max_turns", messages };
    // 11. loop
  }
}

// ---- tool execution -----------------------------------------------------------

type ToolUse = CompletionResponse["toolUses"][number];

function safeFor(registry: ToolRegistry, tu: ToolUse): boolean {
  const tool = registry.get(tu.name);
  return tool ? isConcurrencySafe(tool, tu.input) : false;
}

/**
 * Run tool calls preserving input order in the returned array. Consecutive
 * concurrency-safe calls fan out (capped); a mutating call runs alone, after any
 * preceding safe batch has drained, keeping side effects ordered.
 */
async function executeTools(
  toolUses: ToolUse[],
  registry: ToolRegistry,
  ctx: ToolContext,
  signal: AbortSignal,
  cap: number,
): Promise<ToolResultBlock[]> {
  const results = new Array<ToolResultBlock>(toolUses.length);
  let i = 0;

  while (i < toolUses.length) {
    if (safeFor(registry, toolUses[i])) {
      const batch: number[] = [];
      while (i < toolUses.length && safeFor(registry, toolUses[i])) {
        batch.push(i);
        i += 1;
      }
      await runPool(batch, cap, async (idx) => {
        results[idx] = await runSingleTool(toolUses[idx], registry, ctx, signal);
      });
    } else {
      results[i] = await runSingleTool(toolUses[i], registry, ctx, signal);
      i += 1;
    }
  }

  return results;
}

/** Execute one tool through the uniform boundary; never throws. */
async function runSingleTool(
  tu: ToolUse,
  registry: ToolRegistry,
  ctx: ToolContext,
  signal: AbortSignal,
): Promise<ToolResultBlock> {
  if (signal.aborted) return toolResultBlock(tu.id, "Aborted before execution.", true);

  const tool = registry.get(tu.name);
  if (!tool) return toolResultBlock(tu.id, `Unknown tool: ${tu.name}`, true);

  try {
    const validation = await tool.validateInput(tu.input, ctx);
    if (!validation.valid) {
      return toolResultBlock(tu.id, `Invalid input: ${validation.message}`, true);
    }

    const permission = await tool.checkPermissions(tu.input, ctx);
    if (permission.behavior === "deny" || permission.behavior === "ask") {
      return toolResultBlock(tu.id, permission.message, true);
    }

    const result = await tool.call(tu.input, ctx, signal);
    return toolResultBlock(tu.id, result.content, result.isError);
  } catch (err) {
    if (signal.aborted) return toolResultBlock(tu.id, "Aborted during execution.", true);
    return toolResultBlock(tu.id, `Tool threw: ${(err as Error).message}`, true);
  }
}

/** Run `fn` over `items` with at most `cap` in flight at once. */
async function runPool<T>(
  items: T[],
  cap: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const workers: Promise<void>[] = [];
  const worker = async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      await fn(item);
    }
  };
  const n = Math.max(1, Math.min(cap, items.length));
  for (let k = 0; k < n; k++) workers.push(worker());
  await Promise.all(workers);
}
