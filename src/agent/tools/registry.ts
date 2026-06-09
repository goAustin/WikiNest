// Tool registry — resolves `name → Tool` and projects the model-facing tool
// definitions. Adding a tool is one import + one array entry here.

import type { ToolDef } from "../../model/types.js";
import { editTool } from "./edit.js";
import { globTool } from "./glob.js";
import { grepTool } from "./grep.js";
import { listTool } from "./list.js";
import { listCollectionsTool } from "./listCollections.js";
import { readTool } from "./read.js";
import { toToolDef, type Tool } from "./types.js";
import { writeTool } from "./write.js";

/** The fixed v0 tool set (agent-loop-skeleton §2). */
export const ALL_TOOLS: readonly Tool[] = [
  readTool,
  listTool,
  globTool,
  grepTool,
  writeTool,
  editTool,
];

/**
 * Read-only tool set for the agentic query path (collections-aware ask). No write/edit; adds
 * `task_list_collections` so the agent can expand a collection name into its member pages.
 * Kept separate from `ALL_TOOLS` so ingest/file-answer never gain the collections tool.
 */
export const QUERY_TOOLS: readonly Tool[] = [
  readTool,
  listTool,
  globTool,
  grepTool,
  listCollectionsTool,
];

export class ToolRegistry {
  private readonly byName = new Map<string, Tool>();

  constructor(tools: readonly Tool[] = ALL_TOOLS) {
    for (const tool of tools) this.byName.set(tool.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.byName.get(name);
  }

  /** Model-facing definitions for every registered tool. */
  toolDefs(): ToolDef[] {
    return [...this.byName.values()].map(toToolDef);
  }
}
