import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExternalFileRequest, ExternalSearchResult, RecommendationCard } from "../api/types.js";
import { slugify } from "../search/tokenize.js";

function fenceJson(value: unknown): string {
  return `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``;
}

function line(label: string, value: string | undefined): string {
  return value ? `- ${label}: ${value}` : "";
}

function displayTopic(req: ExternalFileRequest): string {
  return req.topicName?.trim() || req.topic;
}

function sourceSummary(source: ExternalSearchResult): string {
  const meta = [
    source.sourceLabel ?? source.provider,
    source.author ? `author: ${source.author}` : "",
    source.createdAt ? `created: ${source.createdAt}` : "",
    source.score != null ? `score: ${source.score}` : "",
    source.comments != null ? `comments: ${source.comments}` : "",
  ].filter(Boolean).join("; ");

  return [
    `### ${source.title}`,
    line("Provider", source.provider),
    line("URL", source.url),
    meta ? `- Metadata: ${meta}` : "",
    source.snippet ? `- Snippet: ${source.snippet}` : "",
    "",
    "Raw normalized metadata:",
    fenceJson(source),
  ].filter((part) => part !== "").join("\n");
}

function cardMarkdown(card: RecommendationCard, index: number): string {
  return [
    `## Selected Recommendation ${index + 1}: ${card.title}`,
    `- Confidence: ${card.confidence}`,
    `- Why it fits: ${card.fit}`,
    `- Evidence summary: ${card.evidence}`,
    card.caveats.length ? `- Caveats: ${card.caveats.join("; ")}` : "",
    "",
    "### Sources",
    ...card.sources.map(sourceSummary),
  ].filter((part) => part !== "").join("\n\n");
}

export function buildExternalResearchTranscript(req: ExternalFileRequest, retrievedAt: string): string {
  const context = req.context ?? {};
  const title = context.gapText ? `External Research: ${context.gapText}` : `External Research: ${req.query}`;
  const providers = [...new Set([req.provider, ...req.cards.flatMap((c) => c.sources.map((s) => s.provider))])];

  return [
    `# ${title}`,
    "",
    "> **Externally researched, user-approved source.** This transcript was created from explicit user-triggered OpenCLI research and selected by the user for filing. The original plan has not been modified.",
    "",
    "## Filing Instructions",
    "- When creating the wiki summary page, clearly mark this material as externally researched and user-approved.",
    "- Preserve source URLs in the summary where useful, so future answers can cite the filed wiki page.",
    "",
    "## Original Gap Context",
    line("Topic", displayTopic(req)),
    line("Page", context.pagePath),
    line("Section", context.heading),
    line("Gap", context.gapText),
    "",
    "## Retrieval",
    line("Query", req.query),
    line("Providers", providers.join(", ")),
    line("Retrieved at", retrievedAt),
    "",
    ...req.cards.map(cardMarkdown),
    "",
    "## Selected Cards JSON",
    fenceJson(req.cards),
  ].filter((part) => part !== "").join("\n");
}

export async function writeExternalResearchTranscript(req: ExternalFileRequest): Promise<{ path: string; retrievedAt: string }> {
  if (req.cards.length === 0) throw new Error("at least one recommendation card is required");
  const retrievedAt = new Date().toISOString();
  const dir = await mkdtemp(join(tmpdir(), "llm-wiki-external-"));
  const seed = req.context?.gapText || req.query || "external research";
  const stamp = retrievedAt.replace(/[-:.TZ]/g, "").slice(0, 14);
  const path = join(dir, `external-research-${slugify(seed).slice(0, 48)}-${stamp}.md`);
  await writeFile(path, buildExternalResearchTranscript(req, retrievedAt), "utf8");
  return { path, retrievedAt };
}

function promptHeading(heading: string | undefined): string {
  return (heading ?? "")
    .replace(/[\u2014-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function promptFocus(gapText: string | undefined): string {
  const text = (gapText ?? "").toLowerCase();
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
  return priority.find((word) => new RegExp(`\\b${word}\\b`, "i").test(text)) ?? "";
}

export function revisePromptForExternalResearch(req: ExternalFileRequest): string {
  const subject = [promptHeading(req.context?.heading), promptFocus(req.context?.gapText), "research"]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return `Revise the ${displayTopic(req)} plan using the newly filed ${subject || "research"}.`;
}
