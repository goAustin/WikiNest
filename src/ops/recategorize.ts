// Phase 7 — one-time re-categorization. When an existing topic switches to a different
// page-type schema, one agent pass re-types every knowledge page and rebuilds index.md
// under the new labels. Reuses the operation spine; schema.json is written up front so
// it lands in the SAME commit (commitOperation stages every change), and is restored
// by hand on rollback — the spine only reverts the agent's own writes.

import type { Dirent } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FileState } from "../agent/fileState.js";
import type { AgentEvent } from "../agent/loop.js";
import { userText } from "../agent/messages.js";
import type { ToolContext } from "../agent/tools/types.js";
import { readSchema, schemaPath, writeSchema } from "../api/schema.js";
import type { TopicType } from "../api/types.js";
import { ensureRepo } from "../git/repo.js";
import { workspaceRoot } from "../workspace.js";
import { recategorizeSystemPrompt } from "./prompts.js";
import { runOperation, type OperationResult } from "./runOperation.js";

export interface RecategorizeArgs {
  /** The new taxonomy to apply (already resolved from a template). */
  types: TopicType[];
  workspaceRoot?: string;
  onEvent?: (event: AgentEvent) => void;
  signal: AbortSignal;
  model?: string;
}

/** The knowledge pages to re-type: wiki/*.md minus the special files and the
 *  engine-kind subdirectories (plans/, answers/ — their types don't change). */
async function knowledgePages(root: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = (await readdir(join(root, "wiki"), { withFileTypes: true })) as Dirent[];
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && /\.md$/i.test(e.name) && e.name !== "index.md" && e.name !== "log.md")
    .map((e) => `wiki/${e.name}`)
    .sort();
}

/**
 * Apply `types` as the topic's schema and re-categorize its pages — one atomic,
 * reversible operation. On rollback the previous schema.json is restored too, so the
 * vault never holds a new schema with old-vocabulary pages.
 */
export async function recategorize(args: RecategorizeArgs): Promise<OperationResult> {
  const root = args.workspaceRoot ?? workspaceRoot();
  const repo = await ensureRepo(root);

  // A same-taxonomy switch is a no-op up front (the empty-diff guard would also catch
  // it, but only after a full agent run).
  const current = await readSchema(root);
  if (JSON.stringify(current.types) === JSON.stringify(args.types)) {
    return { committed: false, touched: [], terminal: "end_turn" };
  }

  // Capture the schema file as it is on disk (null = none yet) so rollback can put it back.
  let previous: string | null = null;
  try {
    previous = await readFile(schemaPath(root), "utf8");
  } catch {
    /* no schema.json yet — vault predates Phase 7 */
  }
  const restoreSchema = async (): Promise<void> => {
    if (previous !== null) await writeFile(schemaPath(root), previous, "utf8");
    else await rm(schemaPath(root), { force: true });
  };

  await writeSchema(root, { types: args.types });

  const pages = await knowledgePages(root);
  const ctx: ToolContext = { root, fileState: new FileState(), writesAllowed: true };
  // The model has no clock — hand it the log-entry timestamp.
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const seed = userText(
    `The wiki's page-type schema has changed. Re-categorize these pages, following your workflow (current timestamp: ${stamp}):\n\n` +
      (pages.length ? pages.map((p) => `- \`${p}\``).join("\n") : "(no knowledge pages yet — just confirm and stop)"),
  );

  let result: OperationResult;
  try {
    result = await runOperation({
      repo,
      ctx,
      systemPrompt: recategorizeSystemPrompt({ types: args.types }),
      seedMessages: [seed],
      commitMessage: (written) =>
        `re-categorized: ${pages.length} pages\n\n` + ["schema.json", ...written].map((p) => `- ${p}`).join("\n"),
      onEvent: args.onEvent,
      signal: args.signal,
      model: args.model,
    });
  } catch (err) {
    await restoreSchema();
    throw err;
  }

  if (!result.committed && result.terminal !== "end_turn") await restoreSchema();
  return result;
}
