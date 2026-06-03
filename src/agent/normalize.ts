// Normalization pipeline (agent-loop-skeleton §5). Runs before every model call
// and guarantees the message array is always API-valid. Each step is a pure,
// independently testable function; `normalize` composes them and projects to the
// wire `Message[]` the adapter accepts.
//
// Invariant (skeleton §7): every `tool_use` ends up with a matching `tool_result`
// — a synthetic error result is injected for any that is missing, so the array is
// valid even after an abort or a tool that never ran.

import type { ContentBlock, Message } from "../model/types.js";
import {
  blocksOf,
  toolResultBlock,
  toWireMessages,
  type LoopMessage,
} from "./messages.js";

const MISSING_RESULT = "Tool result missing (synthesized): the tool did not run to completion.";

/** Run the full pipeline and return the wire-shaped array for the adapter. */
export function normalize(messages: LoopMessage[]): Message[] {
  let out: LoopMessage[] = stripMeta(messages);
  out = ensureToolPairing(out);
  out = stripOrphanedToolResults(out);
  out = mergeConsecutiveRoles(out);
  return toWireMessages(out);
}

/** 1. Drop internal-only bookkeeping messages. */
export function stripMeta(messages: LoopMessage[]): LoopMessage[] {
  return messages.filter((m) => !m.flags?.isMeta);
}

/**
 * 2. Ensure every assistant `tool_use` has a matching `tool_result` somewhere
 * after it. Any unmatched id gets a synthetic error result appended as a new
 * user message, preserving the pairing invariant.
 */
export function ensureToolPairing(messages: LoopMessage[]): LoopMessage[] {
  const satisfied = new Set<string>();
  for (const m of messages) {
    if (m.role !== "user") continue;
    for (const block of blocksOf(m)) {
      if (block.type === "tool_result") satisfied.add(block.toolUseId);
    }
  }

  const missing: ContentBlock[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const block of blocksOf(m)) {
      if (block.type === "tool_use" && !satisfied.has(block.id)) {
        missing.push(toolResultBlock(block.id, MISSING_RESULT, true));
        satisfied.add(block.id); // avoid duplicate synthesis for the same id
      }
    }
  }

  if (missing.length === 0) return messages;
  return [...messages, { role: "user", content: missing }];
}

/**
 * 3. Remove `tool_result` blocks whose `tool_use` never appeared before them.
 * Messages left with no content are dropped.
 */
export function stripOrphanedToolResults(messages: LoopMessage[]): LoopMessage[] {
  const seenToolUse = new Set<string>();
  const out: LoopMessage[] = [];

  for (const m of messages) {
    if (typeof m.content === "string") {
      out.push(m);
      continue;
    }

    if (m.role === "assistant") {
      for (const block of m.content) {
        if (block.type === "tool_use") seenToolUse.add(block.id);
      }
      out.push(m);
      continue;
    }

    // user message: filter out tool_results with no preceding tool_use
    const kept = m.content.filter(
      (b) => b.type !== "tool_result" || seenToolUse.has(b.toolUseId),
    );
    if (kept.length > 0) out.push({ ...m, content: kept });
  }

  return out;
}

/** 4. Merge consecutive same-role messages so roles strictly alternate. */
export function mergeConsecutiveRoles(messages: LoopMessage[]): LoopMessage[] {
  const out: LoopMessage[] = [];

  for (const m of messages) {
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role) {
      out[out.length - 1] = {
        ...prev,
        content: [...blocksOf(prev), ...blocksOf(m)],
      };
    } else {
      out.push(m);
    }
  }

  return out;
}
