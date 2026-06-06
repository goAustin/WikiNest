// The shared spine for the two mutating operations (Phase 2.2 / 2.3). It drives the
// existing agent loop in write mode, then makes the operation atomic at the git
// boundary: on natural completion → ONE commit (+ index rebuild); on any other
// terminal → roll the working tree back to HEAD, committing nothing. The wiki only
// ever moves between consistent, committed states. See docs §2.4 / §2.2.

import { runAgent, type AgentEvent, type TerminalReason } from "../agent/loop.js";
import type { LoopMessage } from "../agent/messages.js";
import { ToolRegistry } from "../agent/tools/registry.js";
import { resolveInRoot } from "../agent/tools/paths.js";
import type { ToolContext } from "../agent/tools/types.js";
import { commitOperation, restorePaths, type WikiRepo } from "../git/repo.js";
import { getProvider } from "../model/index.js";
import { isConfigured, modelById, resolveProvider } from "../model/registry.js";
import { rebuildIndex } from "../search/reindex.js";

// Generous caps: ARCHITECTURE anticipates 10–15-file ingests, ~25–30 tool calls with
// read-before-write — well over the loop's default 20 turns, which would otherwise
// abort a normal ingest into a rollback.
const OP_MAX_TURNS = 50;
const OP_MAX_TOKENS = 8192;

export interface OperationResult {
  /** Whether a commit was made. False on rollback OR on a genuine no-op (empty diff). */
  committed: boolean;
  oid?: string;
  /** Paths in the commit (empty when not committed). */
  touched: string[];
  /** How the agent loop stopped — `end_turn` is success; anything else rolled back. */
  terminal: TerminalReason;
}

export interface RunOperationArgs {
  repo: WikiRepo;
  /** Must have `root = repo.dir`, `writesAllowed: true`, and a fresh FileState. */
  ctx: ToolContext;
  systemPrompt: string;
  seedMessages: LoopMessage[];
  /** Commit subject/body, given the set of paths the agent wrote. */
  commitMessage: (written: string[]) => string;
  onEvent?: (event: AgentEvent) => void;
  signal: AbortSignal;
  model?: string;
}

export async function runOperation(args: RunOperationArgs): Promise<OperationResult> {
  const { repo, ctx, systemPrompt, seedMessages, commitMessage, onEvent, signal, model } = args;

  // Fail fast on a model that can't drive tools. Otherwise such a model would run the
  // loop, never call a tool, stop at `end_turn`, and commit an empty no-op — a silent
  // wrong result. A clear throw surfaces via the callers' try/catch → SSE error.
  if (model && modelById(model)?.tools === false) {
    throw new Error(
      `Model "${model}" does not support tool use — choose a tool-capable model ` +
        `for ingest/file-answer (the cloud default, or a local model registered ` +
        `tools:true — see docs/ollama-local-models.md).`,
    );
  }

  // Fail fast on a model whose provider has no API key, instead of letting the request
  // reach the vendor and bounce back as an opaque 401. The UI never sends an unconfigured
  // model (it falls back to the configured chat model), but direct API callers — e.g.
  // scripts/e2e.ts — can, so surface a clear setup error here. Keyless providers (local
  // Ollama) report configured:true and skip this. resolveProvider falls a blank/unknown
  // id back to the default model's provider, so that case is validated too.
  const providerSpec = resolveProvider(model);
  if (!isConfigured(providerSpec)) {
    throw new Error(
      `${providerSpec.label} is not configured — set ${providerSpec.envKey} to use ` +
        `${model ? `model "${model}"` : "the default model"} for ingest/file-answer.`,
    );
  }

  const provider = getProvider(model);
  const registry = new ToolRegistry();
  const messages: LoopMessage[] = [...seedMessages];

  // Track the paths THIS operation wrote, so a rollback reverts exactly those and
  // never touches an unrelated file. tool_result carries no input, so map id→path
  // from the announced tool_call and confirm on a non-error result.
  const pathById = new Map<string, string>();
  const written = new Set<string>();

  const gen = runAgent(provider, registry, ctx, systemPrompt, messages, signal, {
    maxTurns: OP_MAX_TURNS,
    maxTokens: OP_MAX_TOKENS,
    ...(model ? { model } : {}),
  });

  let step = await gen.next();
  while (!step.done) {
    const event = step.value;
    onEvent?.(event);

    if (event.type === "tool_call" && (event.name === "task_write" || event.name === "task_edit")) {
      const p = (event.input as { path?: unknown })?.path;
      if (typeof p === "string") pathById.set(event.id, p);
    } else if (event.type === "tool_result" && !event.isError) {
      const p = pathById.get(event.id);
      if (p) {
        try {
          written.add(resolveInRoot(ctx.root, p).rel);
        } catch {
          /* path escapes were already rejected by the tool; ignore here */
        }
      }
    }
    step = await gen.next();
  }
  const terminal = step.value.reason;

  // Atomic-or-nothing: a non-natural stop reverts the operation's own writes.
  if (terminal !== "end_turn") {
    await restorePaths(repo, [...written], "HEAD");
    return { committed: false, touched: [], terminal };
  }

  // Natural completion → one commit. An empty diff (model made no real change, e.g. a
  // filing that added nothing) is a legitimate no-op, not a failure.
  const commit = await commitOperation(repo, commitMessage([...written].sort()));
  if (!commit) return { committed: false, touched: [], terminal };

  await rebuildIndex(repo.dir);
  return { committed: true, oid: commit.oid, touched: commit.touched, terminal };
}
