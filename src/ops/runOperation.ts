// The shared spine for the two mutating operations (Phase 2.2 / 2.3). It drives the
// existing agent loop in write mode, then makes the operation atomic at the git
// boundary: on natural completion → ONE commit (+ index rebuild); on any other
// terminal → roll the working tree back to HEAD, committing nothing. The wiki only
// ever moves between consistent, committed states. See docs §2.4 / §2.2.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runAgent, type AgentEvent, type TerminalReason } from "../agent/loop.js";
import type { LoopMessage } from "../agent/messages.js";
import { geocodeTool } from "../agent/tools/geocode.js";
import { ALL_TOOLS, ToolRegistry } from "../agent/tools/registry.js";
import { geocodeConfigured } from "../geo/geocode.js";
import { resolveInRoot } from "../agent/tools/paths.js";
import type { ToolContext } from "../agent/tools/types.js";
import { commitOperation, restorePaths, type WikiRepo } from "../git/repo.js";
import { getProvider } from "../model/index.js";
import { assertModelCan, assertModelConfigured } from "../model/validate.js";
import { readSchema } from "../api/schema.js";
import { rebuildIndex } from "../search/reindex.js";
import { sanitizeCoordsLines } from "./coords.js";

// Generous caps: a normal ingest can touch 10–15 files and make ~25–30 tool calls with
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
  assertModelCan(model, "tools");

  // Fail fast on a model whose provider has no API key, instead of letting the request
  // reach the vendor and bounce back as an opaque 401. The UI never sends an unconfigured
  // model (it falls back to the configured chat model), but direct API callers — e.g.
  // scripts/e2e.ts — can, so surface a clear setup error here. Keyless providers (local
  // Ollama) report configured:true and skip this.
  assertModelConfigured(model);

  const provider = getProvider(model);
  // Write ops gain task_geocode when the OpenCage key is set (Phase 11). Presence is
  // key-gated only; whether a prompt TEACHES it is schema-gated (coord types).
  const registry = new ToolRegistry(geocodeConfigured() ? [...ALL_TOOLS, geocodeTool] : ALL_TOOLS);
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
    // A provider/stream failure carries the real cause (e.g. a vendor 429). Rethrow it
    // after the rollback so it surfaces via the callers' try/catch → SSE error with the
    // vendor's message, instead of an opaque `terminal: "error"` result.
    if (terminal === "error" && step.value.error) throw step.value.error;
    return { committed: false, touched: [], terminal };
  }

  // Phase 9: before anything is committed, deterministically validate every
  // `**Coords:**` line the agent wrote on wiki pages — malformed/out-of-range/
  // duplicate coordinates are stripped, valid ones normalized, and (Phase 10) a
  // line on any page whose schema type doesn't declare `coords: true` is stripped
  // as a misfiling. The guard lives here, at the single commit chokepoint, so NO
  // operation can persist an invalid coordinate regardless of which prompt
  // produced it.
  const coordTypes = new Set(
    (await readSchema(ctx.root)).types.filter((t) => t.coords).map((t) => t.id),
  );
  for (const rel of written) {
    if (!rel.startsWith("wiki/") || !rel.endsWith(".md")) continue;
    const abs = join(ctx.root, rel);
    try {
      const md = await readFile(abs, "utf8");
      const { text } = sanitizeCoordsLines(md, coordTypes);
      if (text !== md) await writeFile(abs, text, "utf8");
    } catch {
      /* a written-then-deleted page; nothing to sanitize */
    }
  }

  // Natural completion → one commit. An empty diff (model made no real change, e.g. a
  // filing that added nothing) is a legitimate no-op, not a failure.
  const commit = await commitOperation(repo, commitMessage([...written].sort()));
  if (!commit) return { committed: false, touched: [], terminal };

  await rebuildIndex(repo.dir);
  return { committed: true, oid: commit.oid, touched: commit.touched, terminal };
}
