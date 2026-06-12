// The uniform tool interface (agent-loop-skeleton §3). The loop only ever sees
// this interface plus the registry — there is no per-tool special-casing in the
// execution boundary (validate → check permissions → call).

import type { ToolDef } from "../../model/types.js";
import type { ArtifactRef, SkillInfo } from "../../skills/registry.js";
import type { FileState } from "../fileState.js";

/** Shared context handed to every tool invocation. */
export interface ToolContext {
  /** Absolute workspace root; all paths resolve under it. */
  root: string;
  /** Read-before-write tracking, shared across a session. */
  fileState: FileState;
  /** Whether mutating tools (write/edit) are permitted this run. */
  writesAllowed: boolean;
  /** Skill packages available this run (plan mode, Phase 13); absent ⇒ no skill tools registered. */
  skills?: SkillInfo[];
  /** Files task_skill_run produced this run — collected deterministically for the query result. */
  artifacts?: ArtifactRef[];
}

export type ValidationResult =
  | { valid: true }
  | { valid: false; message: string };

export type PermissionResult =
  | { behavior: "allow" }
  | { behavior: "deny"; message: string }
  | { behavior: "ask"; message: string };

export interface ToolCallResult {
  content: string;
  isError: boolean;
}

/**
 * A single executable tool. `input` is the raw JSON the model produced; tools
 * validate it themselves (the loop does not pre-parse against the schema).
 */
export interface Tool {
  readonly name: string;
  readonly description: string;
  /** JSON Schema, `type: "object"` — handed to the model verbatim. */
  readonly inputSchema: Record<string, unknown>;

  validateInput(input: unknown, ctx: ToolContext): Promise<ValidationResult>;
  checkPermissions(input: unknown, ctx: ToolContext): Promise<PermissionResult>;
  call(input: unknown, ctx: ToolContext, signal: AbortSignal): Promise<ToolCallResult>;

  /** Conservative defaults (skeleton §7): unsafe to parallelize, write-capable. */
  readonly isReadOnly?: boolean;
  readonly isMutating?: boolean;
  isConcurrencySafe?(input: unknown): boolean;
  /** The path this call touches, for display / routing. */
  getPath?(input: unknown): string | undefined;
}

/** Project a tool's model-facing description for the adapter. */
export function toToolDef(tool: Tool): ToolDef {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  };
}

/** Is this tool safe to run in parallel for the given input? */
export function isConcurrencySafe(tool: Tool, input: unknown): boolean {
  if (tool.isConcurrencySafe) return tool.isConcurrencySafe(input);
  return tool.isReadOnly === true;
}
