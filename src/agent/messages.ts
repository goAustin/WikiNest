// Internal message representation for the agent loop (agent-loop-skeleton §4).
//
// The model adapter (src/model) speaks the provider-neutral `Message` /
// `ContentBlock` shapes, but those carry no loop bookkeeping. A `LoopMessage`
// wraps a wire `Message` with a `flags` bag (isMeta, stopReason, turn) that
// lives only inside the loop and is stripped before any API call. Construct
// messages only through the factory functions below — never bare object
// literals — so the representation stays the single point of change.

import type {
  ContentBlock,
  ImageBlock,
  Message,
  Role,
  StopReason,
  TextBlock,
  ToolResultBlock,
  ToolUseBlock,
} from "../model/types.js";

export type { ContentBlock, ImageBlock, TextBlock, ToolResultBlock, ToolUseBlock };

/** Loop-only bookkeeping that never reaches the provider. */
export interface MessageFlags {
  /** Internal scaffolding (e.g. a "continue" nudge) — stripped before sending. */
  isMeta?: boolean;
  /** Why the model stopped on the turn that produced this assistant message. */
  stopReason?: StopReason;
  /** Which loop iteration produced this message (0-based). */
  turn?: number;
}

/** A wire `Message` plus loop-only flags. The loop holds these; the adapter never sees them. */
export interface LoopMessage extends Message {
  flags?: MessageFlags;
}

// ---- content-block factories --------------------------------------------------

export function textBlock(text: string): TextBlock {
  return { type: "text", text };
}

/** An image block for a user turn. `data` is base64 (no `data:` prefix). */
export function imageBlock(data: string, mediaType: string): ImageBlock {
  return { type: "image", data, mediaType };
}

export function toolUseBlock(id: string, name: string, input: unknown): ToolUseBlock {
  return { type: "tool_use", id, name, input };
}

export function toolResultBlock(
  toolUseId: string,
  content: string,
  isError = false,
): ToolResultBlock {
  return isError
    ? { type: "tool_result", toolUseId, content, isError: true }
    : { type: "tool_result", toolUseId, content };
}

// ---- message factories --------------------------------------------------------

/** A plain user turn (the question, or a synthesized nudge). */
export function userText(text: string, flags?: MessageFlags): LoopMessage {
  return { role: "user", content: text, ...(flags ? { flags } : {}) };
}

/** A user turn carrying tool results to feed back to the model. */
export function userBlocks(content: ContentBlock[], flags?: MessageFlags): LoopMessage {
  return { role: "user", content, ...(flags ? { flags } : {}) };
}

/** An assistant turn accumulated from a streamed model response. */
export function assistantBlocks(content: ContentBlock[], flags?: MessageFlags): LoopMessage {
  return { role: "assistant", content, ...(flags ? { flags } : {}) };
}

/** Internal-only message; dropped by normalization before the next API call. */
export function metaMessage(role: Role, text: string): LoopMessage {
  return { role, content: text, flags: { isMeta: true } };
}

// ---- projection to the wire shape ---------------------------------------------

/** Strip loop flags so the array is a plain `Message[]` the adapter accepts. */
export function toWireMessages(messages: LoopMessage[]): Message[] {
  return messages.map(({ flags: _flags, ...wire }) => wire);
}

// ---- block helpers ------------------------------------------------------------

/** Normalize a message's content to a block array (strings become one text block). */
export function blocksOf(message: Message): ContentBlock[] {
  return typeof message.content === "string"
    ? [textBlock(message.content)]
    : message.content;
}

/** Concatenate every text block in a message; ignores tool blocks. */
export function textOf(message: Message): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((b): b is TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}
