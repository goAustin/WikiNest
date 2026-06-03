// Phase 2.3 — answer-filing. Persist an APPROVED query answer as a durable,
// interlinked wiki page, so good explorations compound like ingested sources. Reuses
// the ingest write path wholesale (the operation spine + git boundary); the only
// difference is the seed message (a Q + approved answer) and the system prompt.
// Filing is always user-initiated upstream — querying itself stays read-only.

import { FileState } from "../agent/fileState.js";
import type { AgentEvent } from "../agent/loop.js";
import { userText } from "../agent/messages.js";
import type { ToolContext } from "../agent/tools/types.js";
import { ensureRepo } from "../git/repo.js";
import { workspaceRoot } from "../workspace.js";
import { fileAnswerSystemPrompt } from "./prompts.js";
import { runOperation, type OperationResult } from "./runOperation.js";

export interface FileAnswerArgs {
  question: string;
  /** The approved answer text to persist verbatim (not re-derived). */
  answer: string;
  workspaceRoot?: string;
  onEvent?: (event: AgentEvent) => void;
  signal: AbortSignal;
  model?: string;
}

function titleFrom(question: string): string {
  const t = question.trim().replace(/\s+/g, " ");
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
}

/**
 * File `answer` back into the wiki as one atomic, reversible operation. A filing that
 * adds nothing new is a legitimate no-op (empty commit → not committed), which is also
 * what keeps "declining to file" — handled by the caller — leaving the wiki untouched.
 */
export async function fileAnswer(args: FileAnswerArgs): Promise<OperationResult> {
  const root = args.workspaceRoot ?? workspaceRoot();
  const repo = await ensureRepo(root);

  const ctx: ToolContext = { root, fileState: new FileState(), writesAllowed: true };
  const seed = userText(
    `Persist this approved answer as a wiki page, following your filing workflow.\n\n` +
      `--- QUESTION ---\n${args.question}\n\n--- APPROVED ANSWER ---\n${args.answer}\n--- END ---`,
  );

  return runOperation({
    repo,
    ctx,
    systemPrompt: fileAnswerSystemPrompt(),
    seedMessages: [seed],
    commitMessage: (written) =>
      `filed answer: ${titleFrom(args.question)}\n\n` + written.map((p) => `- ${p}`).join("\n"),
    onEvent: args.onEvent,
    signal: args.signal,
    model: args.model,
  });
}
