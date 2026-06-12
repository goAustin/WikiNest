// Read-only agentic query path (collections-aware ask). Drives the agent loop with the
// read-only QUERY_TOOLS so a question can resolve a Collection name (via
// `task_list_collections`), read member pages, and follow `[[wikilinks]]` — then returns the
// final answer plus the pages it read (for source attribution). The mutating subset of
// `runOperation` (commit, write/path tracking) is intentionally absent: this never writes.

import { relative } from "node:path";
import { getProvider } from "../model/index.js";
import { loadSkills, type ArtifactRef } from "../skills/registry.js";
import { FileState } from "./fileState.js";
import { runAgent } from "./loop.js";
import { assistantBlocks, textBlock, textOf, userText, type LoopMessage } from "./messages.js";
import { planSystemPrompt, querySystemPrompt } from "./systemPrompt.js";
import { QUERY_TOOLS, SKILL_TOOLS, ToolRegistry } from "./tools/registry.js";
import type { ToolContext } from "./tools/types.js";

const QUERY_MAX_TURNS = 14;
const QUERY_MAX_TOKENS = 4096;
const PLAN_MAX_TOKENS = 8192; // a day-by-day itinerary with tables runs long
// A plan turn that also assembles a skill spec (Phase 13) emits the whole spec as
// one tool input — easily 4–6k tokens for a long trip — on top of the day tables.
const PLAN_SKILL_MAX_TOKENS = 16384;

export interface AgentQueryOpts {
  onDelta?: (text: string) => void;
  model?: string;
  signal?: AbortSignal;
  /** Collection names surfaced ambiently in the system prompt. */
  collections?: string[];
  /** Prior completed exchanges (oldest first), seeded ahead of the question. */
  history?: { q: string; a: string }[];
  /** "plan" swaps in the travel-planning prompt (Phase 6); still strictly read-only. */
  mode?: "plan";
}

export interface AgentQueryResult {
  answer: string;
  /** Root-relative paths of the pages the agent read while answering. */
  readPaths: string[];
  /** Files produced by skill runs (Phase 13) — download ids under the vault's artifacts/. */
  artifacts: ArtifactRef[];
}

export async function runAgentQuery(
  root: string,
  question: string,
  opts: AgentQueryOpts = {},
): Promise<AgentQueryResult> {
  const provider = getProvider(opts.model);
  // Skills (Phase 13) are a plan-mode capability: installed packages add the two
  // skill tools and ride ambiently in the plan prompt. No packages ⇒ the prompt
  // and tool set are exactly the pre-skills ones.
  const skills = opts.mode === "plan" ? await loadSkills() : [];
  const registry = new ToolRegistry(skills.length ? [...QUERY_TOOLS, ...SKILL_TOOLS] : QUERY_TOOLS);
  const fileState = new FileState();
  const ctx: ToolContext = { root, fileState, writesAllowed: false, skills, artifacts: [] };
  const promptFor = opts.mode === "plan" ? planSystemPrompt : querySystemPrompt;
  const systemPrompt = promptFor({ collections: opts.collections, skills });
  const messages: LoopMessage[] = [
    ...(opts.history ?? []).flatMap((t) => [userText(t.q), assistantBlocks([textBlock(t.a)])]),
    userText(question),
  ];

  const signal = opts.signal ?? new AbortController().signal;
  const gen = runAgent(provider, registry, ctx, systemPrompt, messages, signal, {
    maxTurns: QUERY_MAX_TURNS,
    maxTokens:
      opts.mode === "plan"
        ? skills.length
          ? PLAN_SKILL_MAX_TOKENS
          : PLAN_MAX_TOKENS
        : QUERY_MAX_TOKENS,
    ...(opts.model ? { model: opts.model } : {}),
  });

  // Stream answer text live (same contract as the BM25 path); accumulate as a fallback.
  let acc = "";
  let step = await gen.next();
  while (!step.done) {
    const ev = step.value;
    if (ev.type === "text_delta") {
      acc += ev.text;
      opts.onDelta?.(ev.text);
    }
    step = await gen.next();
  }

  // Prefer the final assistant turn's text (clean answer, post tool calls); fall back to the
  // streamed accumulation if the run ended without a trailing assistant message.
  // EXCEPT when a skill produced an artifact (Phase 13): the protocol is plan first,
  // THEN the skill calls, so the plan lives in an earlier assistant turn and the final
  // one is just the closing line — there, the answer is ALL assistant text in order.
  const assistants = step.value.messages.filter((m) => m.role === "assistant");
  const answer = ctx.artifacts?.length
    ? assistants
        .map((m) => textOf(m).trim())
        .filter(Boolean)
        .join("\n\n") || acc
    : (assistants.length ? textOf(assistants[assistants.length - 1]) : "") || acc;

  const readPaths = fileState.reads().map((abs) => relative(root, abs));
  return { answer: answer.trim(), readPaths, artifacts: ctx.artifacts ?? [] };
}
