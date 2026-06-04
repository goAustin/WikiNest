// Single-shot RAG query pipeline.
//
// Ported from the reference markdown_kb `app/retrieval.py`: BM25 top-k sections
// are inlined into one CONTEXT block, a single grounded model call answers with
// verbatim `[Source: file#heading]` citations, and the same ids are echoed back
// in a structured `sources` array (assembled here, independent of the model).
// Mirrors the reference's refusal contract and its no-model short-circuits.

import { getProvider } from "../model/index.js";
import type { ModelProvider } from "../model/types.js";
import type { KbIndex, RankedSection } from "./bm25.js";

export const SYSTEM_PROMPT = `You are a knowledge base assistant. Answer the user's QUESTION using only the information in CONTEXT below.

Rules:
1. Use only facts that appear in CONTEXT. Do not use outside knowledge, prior conversations, or assumptions.
2. Every factual claim in your answer must be followed by an inline citation using the exact source ID from the matching [Source: ...] header in CONTEXT. The ID format is filename#heading (for example: [Source: refund_policy.md#refund-timeline]). Never invent, abbreviate, or modify a source ID.
3. If CONTEXT does not contain enough information to answer the QUESTION, reply with exactly: I cannot confirm from the knowledge base.
   Do not guess, do not paraphrase from memory, and do not add citations in that case.
4. Keep answers concise. Quote or paraphrase the CONTEXT; do not embellish.`;

export const NOT_INDEXED_MESSAGE =
  "The knowledge base has not been indexed yet. Run `pnpm kb:index` first.";
export const CANNOT_CONFIRM_MESSAGE = "I cannot confirm from the knowledge base.";

export interface SourceInfo {
  source: string;
  heading: string;
  score: number;
  content: string;
}

export interface QueryResult {
  answer: string;
  sources: SourceInfo[];
}

/** Inline the ranked sections as a CONTEXT block followed by the QUESTION. */
export function buildPrompt(query: string, ranked: RankedSection[]): string {
  const blocks = ranked.map(({ section }) => {
    const headingPath =
      section.headingPath.length > 0 ? section.headingPath.join(" > ") : section.heading;
    return `[Source: ${section.id}]\nHeading path: ${headingPath}\n${section.content}`;
  });
  const context = blocks.length > 0 ? blocks.join("\n\n") : "(no context)";
  return `CONTEXT:\n${context}\n\nQUESTION:\n${query}`;
}

function sourcesFrom(ranked: RankedSection[]): SourceInfo[] {
  return ranked.map(({ section, score }) => ({
    source: section.id,
    heading: section.headingPath.join(" > "),
    score: Math.round(score * 1000) / 1000,
    content: section.content.slice(0, 240),
  }));
}

export interface QueryOptions {
  k?: number;
  provider?: ModelProvider;
  /** Model id to answer with; selects the provider when `provider` is not given. */
  model?: string;
  /**
   * Called with each text chunk as the model streams its answer. Invoked only on
   * the model-call path — the no-model short-circuits (not-indexed / refusal)
   * never fire it, so a caller can tell "streamed" from "returned verbatim".
   */
  onDelta?: (text: string) => void;
  /** Abort the in-flight model call (e.g. the browser navigated away). */
  signal?: AbortSignal;
}

/**
 * Answer `question` from `index`. Pre-model short-circuits (no API call):
 * empty index → not-indexed message; zero BM25 hits → refusal. Otherwise one
 * grounded model call, with the structured `sources` assembled from the ranking.
 */
export async function runQuery(
  index: KbIndex,
  question: string,
  opts: QueryOptions = {},
): Promise<QueryResult> {
  const k = opts.k ?? 3;

  if (index.sections.length === 0) {
    return { answer: NOT_INDEXED_MESSAGE, sources: [] };
  }

  const ranked = index.search(question, k);
  if (ranked.length === 0) {
    return { answer: CANNOT_CONFIRM_MESSAGE, sources: [] };
  }

  const provider = opts.provider ?? getProvider(opts.model);
  const stream = provider.stream([{ role: "user", content: buildPrompt(question, ranked) }], {
    system: SYSTEM_PROMPT,
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });

  if (opts.onDelta) {
    // Guard against an unhandled rejection on `final` if iteration throws first.
    void stream.final.catch(() => {});
    for await (const event of stream) {
      if (event.type === "text_delta") opts.onDelta(event.text);
    }
  }
  const final = await stream.final;

  return { answer: final.text, sources: sourcesFrom(ranked) };
}
