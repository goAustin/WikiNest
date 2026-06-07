// Provider-neutral shapes for the model adapter (ARCHITECTURE §3.4).
//
// These types are the boundary the rest of the system speaks; only the concrete
// provider files (e.g. anthropic.ts) import a vendor SDK and convert to/from
// these shapes. Per agent-loop-skeleton §4, the internal message union is
// `user | assistant` only — there is no `system` role; the system prompt is a
// separate argument on the request (see `CompleteOptions.system`).

/** Who authored a message. No `system` — that's a top-level request option. */
export type Role = "user" | "assistant";

export interface TextBlock {
  type: "text";
  text: string;
}

/**
 * An image, carried on a user turn for vision-capable models. `data` is raw
 * base64 (no `data:` prefix); `mediaType` is the IANA type (e.g. "image/png").
 * Used by the ingest image/OCR path; the providers translate it to each vendor's
 * shape (Anthropic base64 source / OpenAI `image_url` data-URI).
 */
export interface ImageBlock {
  type: "image";
  data: string;
  mediaType: string;
}

/** A model's request to invoke a tool. */
export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}

/** The result of a tool invocation, fed back to the model. */
export interface ToolResultBlock {
  type: "tool_result";
  toolUseId: string;
  content: string;
  isError?: boolean;
}

export type ContentBlock = TextBlock | ImageBlock | ToolUseBlock | ToolResultBlock;

/** A single conversational turn. Content may be plain text or structured blocks. */
export interface Message {
  role: Role;
  content: string | ContentBlock[];
}

/**
 * Model-facing description of a tool (name + JSON-schema input). This is a
 * different layer from the executable `Tool` interface in agent-loop-skeleton
 * §3 — it is only what the model is told about a tool. Tools are wired in
 * Phase 1; this shape exists so the adapter can already pass tool definitions.
 */
export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema, `type: "object"`. */
  inputSchema: Record<string, unknown>;
}

/** A tool-use request surfaced on the final response. */
export interface ToolUse {
  id: string;
  name: string;
  input: unknown;
}

export type StopReason =
  | "end_turn"
  | "tool_use"
  | "max_tokens"
  | "stop_sequence"
  | "other";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

/** The fully accumulated result of one model call. */
export interface CompletionResponse {
  text: string;
  toolUses: ToolUse[];
  stopReason: StopReason;
  usage: Usage;
}

/** Live events emitted while streaming, normalized across providers. */
export type ModelEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_use_start"; id: string; name: string }
  | { type: "tool_use_input_delta"; id: string; partialJson: string }
  | { type: "done"; response: CompletionResponse };

export interface CompleteOptions {
  /** System prompt — lifted to the SDK's top-level `system` parameter. */
  system?: string;
  /** Tools the model may call (wired in Phase 1). */
  tools?: ToolDef[];
  /** Override the provider's default model id. */
  model?: string;
  /** Max output tokens. */
  maxTokens?: number;
  /** Abort the in-flight request (stops token use mid-response when honored). */
  signal?: AbortSignal;
}

/**
 * The streaming handle returned by `ModelProvider.stream`: an async-iterable of
 * live events that also exposes a `final` promise resolving to the accumulated
 * response. Drain the iterator for live output, or just `await stream.final`.
 */
export type ModelStream = AsyncIterable<ModelEvent> & {
  final: Promise<CompletionResponse>;
};

/**
 * The one abstraction required up front (ARCHITECTURE §3.4). Streaming-capable
 * by design (agent-loop-skeleton §1/§6) so Phase 1's loop and Phase 3's UI
 * don't force an interface change. One concrete implementation per provider.
 */
export interface ModelProvider {
  stream(messages: Message[], opts?: CompleteOptions): ModelStream;
}
