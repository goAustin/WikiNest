// Image ingest route (ARCHITECTURE §3.5): OCR a screenshot/image to markdown via a
// vision-capable model. This is the ONE extraction step that runs in TS rather than the
// Python seam — doing it here reuses the provider abstraction, the registry, and the API
// keys (model/*), instead of re-implementing provider selection in Python and breaking
// the single-SDK-seam discipline. Stateless: path in, markdown out; the caller (ingest's
// captureSource) validates the model has vision BEFORE calling this, and owns where the
// original image is stored.

import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { imageBlock, textBlock } from "../agent/messages.js";
import { getProvider } from "../model/index.js";
import type { Message } from "../model/types.js";

/** Headroom for a dense page of text; truncation is treated as a failure (see below). */
const OCR_MAX_TOKENS = 16384;
/** Match the Python converters' subprocess ceiling so an OCR call can't hang ingest. */
const OCR_TIMEOUT_MS = 5 * 60_000;
/**
 * Cap on the base64 payload. Vision APIs reject images far below the 50MB upload limit
 * (Anthropic ~5MB/image, after base64), so guard the *encoded* size and fail clearly
 * rather than letting the request bounce back as an opaque 400.
 */
const MAX_B64_LENGTH = 5 * 1024 * 1024;

/** Image extensions the major vision APIs accept. bmp/tiff/svg are NOT here on purpose. */
const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const INSTRUCTION =
  "Transcribe ALL text in this image verbatim as clean markdown, preserving structure " +
  "(headings, lists, tables). Also briefly describe any charts, diagrams, or figures and " +
  "transcribe their labels. Output only the transcription and description — no preamble.";

export interface OcrOptions {
  /** Vision-capable model id; omitted ⇒ provider default. */
  model?: string;
  /** Caller's abort signal; composed with a hard timeout. */
  signal: AbortSignal;
}

/** The IANA media type for a vision-supported image path, else undefined. */
export function imageMediaType(path: string): string | undefined {
  return MEDIA_TYPES[extname(path).toLowerCase()];
}

/**
 * OCR one image file to markdown. Rejects on an unsupported type, an oversize image, an
 * empty result, or a truncated result — mirroring the converters' "never feed the agent
 * an empty/garbage source" contract so a bad OCR rolls the ingest back.
 */
export async function ocrImage(source: string, opts: OcrOptions): Promise<string> {
  const mediaType = imageMediaType(source);
  if (!mediaType) throw new Error(`Unsupported image type for OCR: ${source}`);

  const bytes = await readFile(source);
  const data = bytes.toString("base64");
  if (data.length > MAX_B64_LENGTH) {
    throw new Error(
      `Image ${source} is too large for OCR (~${Math.round(bytes.length / 1024 / 1024)}MB) — ` +
        "vision models cap around 5MB. Resize it and try again.",
    );
  }

  const messages: Message[] = [
    { role: "user", content: [imageBlock(data, mediaType), textBlock(INSTRUCTION)] },
  ];
  // OCR runs in-process, so it lacks the subprocess timeout that protects the Python
  // converters; compose the caller's signal with a hard timeout to keep that guarantee.
  const signal = AbortSignal.any([opts.signal, AbortSignal.timeout(OCR_TIMEOUT_MS)]);

  const provider = getProvider(opts.model);
  const stream = provider.stream(messages, {
    ...(opts.model ? { model: opts.model } : {}),
    maxTokens: OCR_MAX_TOKENS,
    signal,
  });
  // Drive the stream to completion. Required: the OpenAI-compatible provider only settles
  // `final` while its event generator is iterated (Anthropic's is eager). We don't need
  // the incremental deltas for a one-shot OCR, so just drain them.
  for await (const _event of stream) void _event;
  const result = await stream.final;

  const text = result.text.trim();
  if (!text) throw new Error(`OCR produced no text for ${source}.`);
  if (result.stopReason === "max_tokens") {
    throw new Error(
      `OCR of ${source} was truncated at the ${OCR_MAX_TOKENS}-token limit — the image ` +
        "has more text than one pass can transcribe.",
    );
  }
  return text;
}
