// OpenAI-compatible provider (Phase 3.3). The second (and only other) SDK boundary
// besides anthropic.ts — but it uses no SDK: the OpenAI `/chat/completions` wire
// format is plain JSON + SSE, so a `fetch` against `${baseURL}/chat/completions`
// covers OpenAI, DeepSeek, MiniMax, GLM (Zhipu) and local Ollama alike (model/
// registry.ts maps each to a baseURL + key). This keeps the repo's no-framework
// discipline and avoids a dependency. It converts internal shapes ⇄ OpenAI request
// params on the way out, and accumulates the SSE stream → internal shapes on the
// way in. Everything else speaks the provider-neutral model/types.ts shapes.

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

const DEFAULT_MAX_TOKENS = 4096;

export interface OpenAICompatibleOptions {
  apiKey?: string;
  baseURL: string;
  model?: string;
  /** Human-facing provider label, for clearer error messages. */
  label?: string;
  /** Env var name that supplies the key, for a clearer "not set" message. */
  envKey?: string;
  /**
   * Extra fields merged into every request body. Provider-neutral escape hatch for
   * non-standard params (e.g. local Ollama's `num_ctx`); ignored by providers that
   * don't recognize them. Keeps this adapter from learning any one provider's quirks.
   */
  extraBody?: Record<string, unknown>;
}

export class OpenAICompatibleProvider implements ModelProvider {
  private readonly apiKey: string | undefined;
  private readonly baseURL: string;
  private readonly model: string;
  private readonly label: string;
  private readonly extraBody: Record<string, unknown>;

  constructor(opts: OpenAICompatibleOptions) {
    this.apiKey = opts.apiKey;
    // Trim a trailing slash so `${baseURL}/chat/completions` is always well-formed.
    this.baseURL = opts.baseURL.replace(/\/$/, "");
    this.model = opts.model ?? "";
    this.label = opts.label ?? "OpenAI-compatible";
    this.extraBody = opts.extraBody ?? {};
    // Keyless providers (e.g. local Ollama) are allowed; only complain if an
    // env var was expected but is empty.
    if (opts.envKey && !this.apiKey) {
      throw new Error(
        `${opts.envKey} is not set — required for ${this.label}. Add it to your environment or .env file.`,
      );
    }
  }

  stream(messages: Message[], opts: CompleteOptions = {}): ModelStream {
    const model = opts.model ?? this.model;
    if (!model) throw new Error(`No model id given for ${this.label}.`);

    const body: Record<string, unknown> = {
      ...this.extraBody, // provider-neutral extras (e.g. Ollama num_ctx); explicit fields below win
      model,
      max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      stream: true,
      stream_options: { include_usage: true },
      messages: toApiMessages(messages, opts.system),
      ...(opts.tools?.length ? { tools: opts.tools.map(toApiTool) } : {}),
    };

    const url = `${this.baseURL}/chat/completions`;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    const signal = opts.signal; // abort the in-flight stream on cancel

    let settleFinal!: (r: CompletionResponse) => void;
    let rejectFinal!: (e: unknown) => void;
    const final = new Promise<CompletionResponse>((resolve, reject) => {
      settleFinal = resolve;
      rejectFinal = reject;
    });
    const label = this.label;
    // MiniMax M3 interleaves its reasoning into the content stream inside
    // <think>…</think> tags. Strip them so the chat shows only the answer.
    const stripThink = /minimax/i.test(model);

    async function* events(): AsyncGenerator<ModelEvent> {
      try {
        const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal });
        if (!res.ok || !res.body) {
          const detail = await safeText(res);
          throw new Error(`${label} request failed (${res.status} ${res.statusText})${detail ? `: ${detail}` : ""}`);
        }

        const acc = new ResponseAccumulator(stripThink);
        for await (const data of sseData(res.body)) {
          if (data === "[DONE]") break;
          let chunk: ChatChunk;
          try {
            chunk = JSON.parse(data) as ChatChunk;
          } catch {
            continue; // ignore keep-alive / non-JSON frames
          }
          for (const ev of acc.ingest(chunk)) yield ev;
        }
        for (const ev of acc.flush()) yield ev; // emit any trailing held-back text

        const response = acc.finish();
        settleFinal(response);
        yield { type: "done", response };
      } catch (err) {
        rejectFinal(err);
        throw err;
      }
    }

    return Object.assign(events(), { final });
  }
}

// ---- streaming accumulation ---------------------------------------------------

interface ChatChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: Array<{
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

/** Accumulates streamed deltas into a CompletionResponse, emitting ModelEvents. */
class ResponseAccumulator {
  private text = "";
  private finishReason: string | null = null;
  private usage = { inputTokens: 0, outputTokens: 0 };
  // tool calls arrive as fragments keyed by `index`; we assemble id/name/args.
  private readonly toolsByIndex = new Map<number, { id: string; name: string; args: string; started: boolean }>();
  // <think> stripping state (only used when stripThink is set): whether we're
  // currently inside a think block, and a tail held back in case a tag spans
  // two content deltas (e.g. "<thi" + "nk>").
  private inThink = false;
  private holdback = "";

  constructor(private readonly stripThink = false) {}

  *ingest(chunk: ChatChunk): Generator<ModelEvent> {
    if (chunk.usage) {
      this.usage = {
        inputTokens: chunk.usage.prompt_tokens ?? 0,
        outputTokens: chunk.usage.completion_tokens ?? 0,
      };
    }
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) this.finishReason = choice.finish_reason;

    const delta = choice.delta;
    if (!delta) return;

    if (typeof delta.content === "string" && delta.content.length > 0) {
      const visible = this.stripThink ? this.filterThink(delta.content) : delta.content;
      if (visible.length > 0) {
        this.text += visible;
        yield { type: "text_delta", text: visible };
      }
    }

    for (const tc of delta.tool_calls ?? []) {
      const slot = this.toolsByIndex.get(tc.index) ?? { id: "", name: "", args: "", started: false };
      if (tc.id) slot.id = tc.id;
      if (tc.function?.name) slot.name += tc.function.name;
      if (tc.function?.arguments) slot.args += tc.function.arguments;
      this.toolsByIndex.set(tc.index, slot);

      // Announce the tool once we know its id + name.
      if (!slot.started && slot.id && slot.name) {
        slot.started = true;
        yield { type: "tool_use_start", id: slot.id, name: slot.name };
      }
      if (slot.started && tc.function?.arguments) {
        yield { type: "tool_use_input_delta", id: slot.id, partialJson: tc.function.arguments };
      }
    }
  }

  /**
   * Strip <think>…</think> reasoning from a content delta, returning only the
   * visible (answer) text. Stateful across deltas: a tag split over two chunks
   * is buffered in `holdback` until the next delta completes (or doesn't) it.
   */
  private filterThink(content: string): string {
    let buf = this.holdback + content;
    let out = "";
    for (;;) {
      if (this.inThink) {
        const close = buf.indexOf("</think>");
        if (close === -1) {
          // still thinking; hold a tail that might be a partial "</think>".
          this.holdback = partialTail(buf, "</think>");
          return out;
        }
        buf = buf.slice(close + "</think>".length);
        this.inThink = false;
      } else {
        const open = buf.indexOf("<think>");
        if (open === -1) {
          // hold a tail that might be a partial "<think>"; emit the rest.
          const tail = partialTail(buf, "<think>");
          out += buf.slice(0, buf.length - tail.length);
          this.holdback = tail;
          return out;
        }
        out += buf.slice(0, open);
        buf = buf.slice(open + "<think>".length);
        this.inThink = true;
      }
    }
  }

  /** Flush any held-back tail at end-of-stream (real trailing text, not a tag). */
  *flush(): Generator<ModelEvent> {
    if (!this.inThink && this.holdback.length > 0) {
      const text = this.holdback;
      this.text += text;
      yield { type: "text_delta", text };
    }
    this.holdback = "";
  }

  finish(): CompletionResponse {
    const toolUses: ToolUse[] = [];
    for (const slot of [...this.toolsByIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v)) {
      if (!slot.id || !slot.name) continue;
      toolUses.push({ id: slot.id, name: slot.name, input: parseArgs(slot.args) });
    }
    return {
      text: this.text,
      toolUses,
      stopReason: mapStopReason(this.finishReason, toolUses.length > 0),
      usage: this.usage,
    };
  }
}

/** Longest suffix of `buf` that is a proper prefix of `tag` (for split-tag holdback). */
function partialTail(buf: string, tag: string): string {
  const max = Math.min(buf.length, tag.length - 1);
  for (let n = max; n >= 1; n--) {
    if (buf.endsWith(tag.slice(0, n))) return buf.slice(buf.length - n);
  }
  return "";
}

function parseArgs(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {}; // a truncated/invalid arg blob fails the tool's own validateInput later
  }
}

function mapStopReason(reason: string | null, hasTools: boolean): StopReason {
  switch (reason) {
    case "stop":
      return "end_turn";
    case "length":
      return "max_tokens";
    case "tool_calls":
    case "function_call":
      return "tool_use";
    case "content_filter":
      return "other";
    default:
      // Some providers omit finish_reason when the turn is purely tool calls.
      return hasTools ? "tool_use" : "end_turn";
  }
}

// ---- SSE framing --------------------------------------------------------------

/** Yield the payload of each `data:` line from an SSE byte stream. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const frames = buf.split("\n\n");
    buf = frames.pop() ?? "";
    for (const frame of frames) {
      for (const line of frame.split("\n")) {
        const trimmed = line.trimStart();
        if (trimmed.startsWith("data:")) yield trimmed.slice(5).trim();
      }
    }
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 500);
  } catch {
    return "";
  }
}

// ---- internal ⇄ OpenAI conversion --------------------------------------------

/** OpenAI vision content parts — only valid on a `user` message. */
type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

interface ApiMessage {
  role: "system" | "user" | "assistant" | "tool";
  // A parts array is only used for user turns that carry images; system/assistant/tool
  // content stays a plain string (the vision array shape is user-only in the chat API).
  content: string | null | ContentPart[];
  tool_call_id?: string;
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
}

/**
 * Convert internal messages → OpenAI chat messages. The two format gaps handled:
 * (1) the system prompt is a leading `system` message (not a request field), and
 * (2) Anthropic-style tool_result blocks (carried on a user turn) become separate
 * `role:"tool"` messages, while tool_use blocks (on an assistant turn) become
 * `tool_calls`.
 */
function toApiMessages(messages: Message[], system?: string): ApiMessage[] {
  const out: ApiMessage[] = [];
  if (system) out.push({ role: "system", content: system });

  for (const m of messages) {
    if (typeof m.content === "string") {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    if (m.role === "assistant") {
      const text = textOf(m.content);
      const toolUses = m.content.filter((b): b is Extract<ContentBlock, { type: "tool_use" }> => b.type === "tool_use");
      const msg: ApiMessage = { role: "assistant", content: text || null };
      if (toolUses.length) {
        msg.tool_calls = toolUses.map((b) => ({
          id: b.id,
          type: "function",
          function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
        }));
      }
      out.push(msg);
    } else {
      // user turn: split tool results (→ tool messages) from any text/image content.
      const results = m.content.filter((b): b is Extract<ContentBlock, { type: "tool_result" }> => b.type === "tool_result");
      for (const r of results) {
        out.push({ role: "tool", tool_call_id: r.toolUseId, content: r.content });
      }
      const text = textOf(m.content);
      const images = m.content.filter((b): b is Extract<ContentBlock, { type: "image" }> => b.type === "image");
      if (images.length) {
        // Vision turn → a content-parts array (user-only). Image(s) first, then the
        // instruction text — models attend better to text that follows the image.
        const parts: ContentPart[] = images.map((img) => ({
          type: "image_url",
          image_url: { url: `data:${img.mediaType};base64,${img.data}` },
        }));
        if (text) parts.push({ type: "text", text });
        out.push({ role: "user", content: parts });
      } else if (text) {
        out.push({ role: "user", content: text });
      }
    }
  }
  return out;
}

function textOf(blocks: ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
}

function toApiTool(tool: ToolDef): {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
} {
  return {
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
  };
}
