// Phase 10 — lazy geocode backfill. When a plan surfaces place pages with no stored
// coordinates (pre-Phase-9 pages, or ingests where the agent wasn't confident), this
// op adds their `**Coords:**` lines as one atomic, undoable commit — lookup happens
// only when a map needs it, but the result is STORED, so rendering itself never
// re-derives geography. Reuses the operation spine: the commit-time validator
// applies to these writes exactly as it does to ingest's.

import { basename } from "node:path";
import { FileState } from "../agent/fileState.js";
import type { AgentEvent } from "../agent/loop.js";
import { userText } from "../agent/messages.js";
import type { ToolContext } from "../agent/tools/types.js";
import { readSchema } from "../api/schema.js";
import { ensureRepo } from "../git/repo.js";
import { workspaceRoot } from "../workspace.js";
import { geocodeSystemPrompt } from "./prompts.js";
import { runOperation, type OperationResult } from "./runOperation.js";

export interface GeocodeArgs {
  /** Workspace-relative paths of the place pages lacking coordinates. */
  paths: string[];
  workspaceRoot?: string;
  onEvent?: (event: AgentEvent) => void;
  signal: AbortSignal;
  model?: string;
}

/**
 * Add `**Coords:**` lines to the listed place pages — one reversible operation.
 * Confidence-bounded like ingest geocoding: the agent skips pages it can't place,
 * and skipping every page is a legitimate no-op (empty diff, nothing committed).
 */
export async function geocodePlaces(args: GeocodeArgs): Promise<OperationResult> {
  const root = args.workspaceRoot ?? workspaceRoot();
  const repo = await ensureRepo(root);
  if (args.paths.length === 0) return { committed: false, touched: [], terminal: "end_turn" };

  const ctx: ToolContext = { root, fileState: new FileState(), writesAllowed: true };
  // The model has no clock — hand it the log-entry timestamp.
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const seed = userText(
    `Add stored coordinates to these place pages (each currently has no \`**Coords:**\` line), ` +
      `following your workflow (current timestamp: ${stamp}):\n\n` +
      args.paths.map((p) => `- \`${p}\``).join("\n"),
  );

  return runOperation({
    repo,
    ctx,
    systemPrompt: geocodeSystemPrompt({ types: (await readSchema(root)).types }),
    seedMessages: [seed],
    commitMessage: (written) => {
      const pages = written.filter((p) => p.startsWith("wiki/") && p !== "wiki/log.md" && p !== "wiki/index.md");
      return (
        `geocoded places: ${pages.map((p) => basename(p, ".md")).join(", ") || "none"}\n\n` +
        written.map((p) => `- ${p}`).join("\n")
      );
    },
    onEvent: args.onEvent,
    signal: args.signal,
    model: args.model,
  });
}
