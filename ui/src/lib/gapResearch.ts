export type GapResearchProvider = "reddit" | "google";

export interface GapResearchDraft {
  topic: string;
  provider?: GapResearchProvider;
  query: string;
  context?: {
    pagePath?: string;
    heading?: string;
    gapText?: string;
  };
  limit?: number;
}

export interface GapActivation {
  id: string;
  text: string;
  heading?: string;
}

type TextPart =
  | string
  | { strong: string }
  | { text: string }
  | { cite: string };

interface GapContext {
  topic: string;
  pagePath?: string;
  heading?: string;
  gapText: string;
}

const CALLOUT = /^\*\*(Tip|Warning|Gap)[:：]?\*\*[:：]?\s*/i;

export function inlineText(parts: TextPart[]): string {
  return parts
    .map((part) => {
      if (typeof part === "string") return part;
      if ("strong" in part) return part.strong;
      if ("text" in part) return part.text;
      if ("cite" in part) return part.cite;
      return "";
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanTopic(topic: string): string {
  return topic
    .replace(/\bin\s+\d+\s+days?\b/gi, "")
    .replace(/\b\d+\s+days?\b/gi, "")
    .replace(/[()[\]{}"']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function headingPlace(heading?: string): string {
  if (!heading) return "";
  return heading
    .replace(/^day\s+\d+\s*[—-]\s*/i, "")
    .replace(/^\d+\.\s*/, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function gapPlace(gapText: string): string {
  const match = gapText.match(/\bin\s+([A-Z][\p{L}\p{M}'-]*(?:\s+[A-Z][\p{L}\p{M}'-]*){0,3})\b/u);
  return match?.[1]?.replace(/\s+/g, " ").trim() ?? "";
}

function focusTerms(gapText: string): string {
  const clean = gapText.toLowerCase();
  const priority = [
    "dinner",
    "lunch",
    "breakfast",
    "brunch",
    "coffee",
    "cafe",
    "restaurant",
    "hotel",
    "venue",
    "market",
    "museum",
    "transport",
    "train",
    "bus",
  ];
  const hit = priority.find((word) => new RegExp(`\\b${word}\\b`, "i").test(clean));
  if (hit === "cafe") return "cafe";
  if (hit) return hit;
  return gapText
    .replace(/^no\s+/i, "")
    .replace(/\brecorded\b/gi, "")
    .replace(/\bfor\s+day\s+\d+\b/gi, "")
    .replace(/[^\p{L}\p{M}\p{N}\s'-]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2)
    .slice(0, 4)
    .join(" ");
}

function pushUnique(parts: string[], value: string): void {
  const v = value.trim();
  if (!v) return;
  if (!parts.some((p) => p.toLowerCase() === v.toLowerCase())) parts.push(v);
}

export function suggestGapQuery(ctx: GapContext): string {
  const parts: string[] = [];
  pushUnique(parts, headingPlace(ctx.heading) || gapPlace(ctx.gapText));
  pushUnique(parts, cleanTopic(ctx.topic));
  pushUnique(parts, focusTerms(ctx.gapText));
  pushUnique(parts, "recommendations");
  pushUnique(parts, "Reddit");
  return parts.join(" ");
}

export function buildGapResearchDraft(ctx: GapContext): GapResearchDraft {
  return {
    topic: ctx.topic,
    query: suggestGapQuery(ctx),
    context: {
      ...(ctx.pagePath ? { pagePath: ctx.pagePath } : {}),
      ...(ctx.heading ? { heading: ctx.heading } : {}),
      gapText: ctx.gapText,
    },
  };
}

export function extractGapActivations(markdown: string): GapActivation[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const gaps: GapActivation[] = [];
  let heading: string | undefined;
  let quote: string[] = [];

  const flushQuote = () => {
    if (!quote.length) return;
    const text = quote.join(" ").trim();
    quote = [];
    const match = text.match(CALLOUT);
    if (!match || match[1].toLowerCase() !== "gap") return;
    const gapText = text.slice(match[0].length).replace(/\s+/g, " ").trim();
    if (!gapText) return;
    gaps.push({
      id: `gap-${gaps.length + 1}`,
      text: gapText,
      ...(heading ? { heading } : {}),
    });
  };

  for (const raw of lines) {
    const line = raw.trim();
    const h = line.match(/^#{2,6}\s+(.+)/);
    const quoted = line.match(/^>\s?(.*)/);
    if (quote.length && !quoted) flushQuote();
    if (h) {
      heading = h[1].trim();
      continue;
    }
    if (quoted) quote.push(quoted[1]);
  }
  flushQuote();
  return gaps;
}
