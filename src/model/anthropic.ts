// The single SDK boundary (agent-loop-skeleton §4/§7): this is the ONLY file
// that imports a vendor SDK. It converts internal shapes → Anthropic request
// params before sending, and accumulates the API stream → internal shapes while
// receiving. Everything else in the system speaks the provider-neutral types.

import Anthropic from "@anthropic-ai/sdk";
import type {
  CompleteOptions,
  CompletionResponse,
  ContentBlock,
  Message,
  ModelEvent,
  ModelProvider,
  ModelStream,
  StopReason,
  ToolDef,
  ToolUse,
} from "./types.js";

/** Strong long-context default (ARCHITECTURE §3.4); override via opts.model. */
const DEFAULT_MODEL = "claude-sonnet-4-6";
const DEFAULT_MAX_TOKENS = 4096;

export class AnthropicProvider implements ModelProvider {
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(opts: { apiKey?: string; model?: string } = {}) {
    const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error(
        "ANTHROPIC_API_KEY is not set. Add it to your environment or .env file.",
      );
    }
    this.client = new Anthropic({ apiKey });
    this.model = opts.model ?? DEFAULT_MODEL;
  }

  stream(messages: Message[], opts: CompleteOptions = {}): ModelStream {
    const sdkStream = this.client.messages.stream(
      {
        model: opts.model ?? this.model,
        max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
        messages: messages.map(toApiMessage),
        ...(opts.system ? { system: opts.system } : {}),
        ...(opts.tools?.length ? { tools: opts.tools.map(toApiTool) } : {}),
      },
      // Forward the abort signal so cancelling stops the in-flight response (and
      // token use) immediately, not just between turns.
      opts.signal ? { signal: opts.signal } : undefined,
    );

    // finalMessage() is driven by the eagerly-started stream, so `final`
    // resolves whether or not the caller iterates the events below.
    const final: Promise<CompletionResponse> = sdkStream
      .finalMessage()
      .then(toCompletionResponse);

    async function* events(): AsyncGenerator<ModelEvent> {
      // Maps a streaming content-block index → its tool_use id, so that
      // input_json deltas can be attributed to the right tool call.
      const toolIdByIndex = new Map<number, string>();

      for await (const event of sdkStream) {
        switch (event.type) {
          case "content_block_start": {
            const block = event.content_block;
            if (block.type === "tool_use") {
              toolIdByIndex.set(event.index, block.id);
              yield { type: "tool_use_start", id: block.id, name: block.name };
            }
            break;
          }
          case "content_block_delta": {
            const delta = event.delta;
            if (delta.type === "text_delta") {
              yield { type: "text_delta", text: delta.text };
            } else if (delta.type === "input_json_delta") {
              const id = toolIdByIndex.get(event.index) ?? String(event.index);
              yield { type: "tool_use_input_delta", id, partialJson: delta.partial_json };
            }
            break;
          }
          default:
            break; // message_start / *_stop / message_delta — nothing to surface
        }
      }

      yield { type: "done", response: await final };
    }

    return Object.assign(events(), { final });
  }
}

// ---- internal ⇄ SDK conversion ------------------------------------------------

function toApiMessage(m: Message): Anthropic.MessageParam {
  return {
    role: m.role,
    content:
      typeof m.content === "string" ? m.content : m.content.map(toApiBlock),
  };
}

function toApiBlock(block: ContentBlock): Anthropic.ContentBlockParam {
  switch (block.type) {
    case "text":
      return { type: "text", text: block.text };
    case "image":
      return {
        type: "image",
        source: {
          type: "base64",
          media_type: block.mediaType as Anthropic.Base64ImageSource["media_type"],
          data: block.data,
        },
      };
    case "tool_use":
      return {
        type: "tool_use",
        id: block.id,
        name: block.name,
        input: block.input,
      };
    case "tool_result":
      return {
        type: "tool_result",
        tool_use_id: block.toolUseId,
        content: block.content,
        ...(block.isError ? { is_error: true } : {}),
      };
  }
}

function toApiTool(tool: ToolDef): Anthropic.Tool {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
  };
}

function toCompletionResponse(msg: Anthropic.Message): CompletionResponse {
  let text = "";
  const toolUses: ToolUse[] = [];
  for (const block of msg.content) {
    if (block.type === "text") {
      text += block.text;
    } else if (block.type === "tool_use") {
      toolUses.push({ id: block.id, name: block.name, input: block.input });
    }
  }
  return {
    text,
    toolUses,
    stopReason: mapStopReason(msg.stop_reason),
    usage: {
      inputTokens: msg.usage.input_tokens,
      outputTokens: msg.usage.output_tokens,
    },
  };
}

function mapStopReason(reason: Anthropic.Message["stop_reason"]): StopReason {
  switch (reason) {
    case "end_turn":
      return "end_turn";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    case "stop_sequence":
      return "stop_sequence";
    default:
      return "other";
  }
}
