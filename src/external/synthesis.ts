import { getProvider } from "../model/index.js";
import { assertModelConfigured } from "../model/validate.js";
import type {
  ExternalSearchRequest,
  ExternalSearchResult,
  RecommendationCard,
} from "../api/types.js";

interface ModelCard {
  title?: unknown;
  fit?: unknown;
  evidence?: unknown;
  confidence?: unknown;
  caveats?: unknown;
  sourceIndexes?: unknown;
}

function compactResult(r: ExternalSearchResult, i: number): Record<string, unknown> {
  return {
    index: i,
    provider: r.provider,
    title: r.title,
    url: r.url,
    ...(r.sourceLabel ? { sourceLabel: r.sourceLabel } : {}),
    ...(r.author ? { author: r.author } : {}),
    ...(r.score != null ? { score: r.score } : {}),
    ...(r.comments != null ? { comments: r.comments } : {}),
    ...(r.createdAt ? { createdAt: r.createdAt } : {}),
    ...(r.snippet ? { snippet: r.snippet.slice(0, 700) } : {}),
  };
}

function jsonFromText(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1];
  const raw = fenced ?? trimmed;
  return JSON.parse(raw) as unknown;
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.map(asString).filter((x): x is string => !!x).slice(0, 4) : [];
}

function sourceIndexes(v: unknown, max: number): number[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<number>();
  for (const item of v) {
    const n = Number(item);
    if (Number.isInteger(n) && n >= 0 && n < max) seen.add(n);
  }
  return [...seen].slice(0, 4);
}

function confidence(v: unknown): "low" | "medium" | "high" {
  return v === "high" || v === "medium" || v === "low" ? v : "low";
}

export function cardsFromModelJson(raw: unknown, results: ExternalSearchResult[]): RecommendationCard[] {
  const cardsRaw = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>).cards
    : raw;
  if (!Array.isArray(cardsRaw)) return [];

  const cards: RecommendationCard[] = [];
  for (const item of cardsRaw.slice(0, 6) as ModelCard[]) {
    if (!item || typeof item !== "object") continue;
    const title = asString(item.title);
    const fit = asString(item.fit);
    const evidence = asString(item.evidence);
    if (!title || !fit || !evidence) continue;
    const indexes = sourceIndexes(item.sourceIndexes, results.length);
    cards.push({
      id: `card-${cards.length + 1}`,
      title,
      fit,
      evidence,
      confidence: confidence(item.confidence),
      caveats: asStringArray(item.caveats),
      sources: indexes.length ? indexes.map((i) => results[i]) : results.slice(0, 1),
    });
  }
  return cards;
}

export async function synthesizeRecommendationCards(
  request: ExternalSearchRequest,
  results: ExternalSearchResult[],
  opts: { model?: string; signal?: AbortSignal } = {},
): Promise<RecommendationCard[]> {
  if (results.length === 0) return [];
  assertModelConfigured(opts.model);
  const provider = getProvider(opts.model);
  const system = `You rank external search results into recommendation cards for a local wiki gap.
Return strict JSON only. Do not include markdown.
Schema: {"cards":[{"title":"...","fit":"...","evidence":"...","confidence":"low|medium|high","caveats":["..."],"sourceIndexes":[0]}]}
Rules:
- Produce at most 4 cards.
- Preserve sourceIndexes from the provided results; do not invent URLs.
- Use "low" confidence for weak, sparse, or user-generated-only evidence.
- Include a caveat for Reddit/user-generated sources or weak verification.`;
  const user = JSON.stringify({
    topic: request.topic,
    query: request.query,
    context: request.context ?? {},
    results: results.map(compactResult),
  });
  const stream = provider.stream([{ role: "user", content: user }], {
    system,
    model: opts.model,
    maxTokens: 1200,
    signal: opts.signal,
  });
  for await (const event of stream) {
    void event;
    // Drain the stream so adapters complete consistently; final carries full text.
  }
  const final = await stream.final;
  return cardsFromModelJson(jsonFromText(final.text), results);
}
