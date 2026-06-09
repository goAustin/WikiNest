// Headless terminal driver for the Phase 1 agent (agent-loop-skeleton §10:
// "drive it from the terminal first"). Two modes:
//   pnpm agent "your question"   → one-shot: run once and exit
//   pnpm agent                   → REPL: multi-turn, loop state kept across turns
//
// Flags:
//   --allow-writes   enable task.write / task.edit (off by default in Phase 1)
//   --model <id>     override the provider model
//
// Text streams to stdout; a compact one-line trace per tool call goes to stderr,
// so piping stdout captures just the answer. Ctrl-C aborts the current run
// (leaving valid, paired message state) and, in the REPL, returns to the prompt.

import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { getProvider } from "../src/model/index.js";
import { FileState } from "../src/agent/fileState.js";
import { runAgent, type AgentEvent } from "../src/agent/loop.js";
import { userText, type LoopMessage } from "../src/agent/messages.js";
import { querySystemPrompt } from "../src/agent/systemPrompt.js";
import { ALL_TOOLS, ToolRegistry } from "../src/agent/tools/registry.js";
import { listCollectionsTool } from "../src/agent/tools/listCollections.js";
import type { ToolContext } from "../src/agent/tools/types.js";
import { readCollections } from "../src/api/collections.js";
import { ensureWorkspace, workspaceRoot } from "../src/workspace.js";

interface Cli {
  question: string | null;
  writesAllowed: boolean;
  model?: string;
}

function parseArgs(argv: string[]): Cli {
  const positional: string[] = [];
  let writesAllowed = false;
  let model: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--allow-writes") writesAllowed = true;
    else if (arg === "--model") model = argv[++i];
    else positional.push(arg);
  }

  const question = positional.length > 0 ? positional.join(" ") : null;
  return { question, writesAllowed, model };
}

function previewInput(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const o = input as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["pattern", "path", "find"]) {
    const v = o[key];
    if (typeof v === "string") {
      const short = v.length > 50 ? `${v.slice(0, 47)}…` : v;
      parts.push(JSON.stringify(short));
    }
  }
  return parts.join(" ");
}

/** Render the agent event stream to stdout (text) + stderr (tool trace). */
function renderEvent(ev: AgentEvent): void {
  switch (ev.type) {
    case "text_delta":
      process.stdout.write(ev.text);
      break;
    case "tool_call":
      process.stderr.write(`\n  ↳ ${ev.name} ${previewInput(ev.input)}\n`);
      break;
    case "tool_result":
      if (ev.isError) process.stderr.write(`    ✗ ${ev.content.split("\n")[0]}\n`);
      break;
    default:
      break;
  }
}

async function runOnce(
  messages: LoopMessage[],
  ctx: ToolContext,
  systemPrompt: string,
  model: string | undefined,
): Promise<void> {
  const provider = getProvider(model);
  const controller = new AbortController();

  const onSigint = () => controller.abort();
  process.on("SIGINT", onSigint);

  try {
    const gen = runAgent(
      provider,
      // Chat gets the read-only collections tool on top of the shared set; the write
      // ops (runOperation) deliberately do not — they can't act on collections.
      new ToolRegistry([...ALL_TOOLS, listCollectionsTool]),
      ctx,
      systemPrompt,
      messages,
      controller.signal,
      model ? { model } : {},
    );

    let result = await gen.next();
    while (!result.done) {
      renderEvent(result.value);
      result = await gen.next();
    }
    process.stdout.write("\n");

    const terminal = result.value;
    if (terminal.reason !== "end_turn") {
      process.stderr.write(`[stopped: ${terminal.reason}${terminal.error ? ` — ${terminal.error.message}` : ""}]\n`);
    }
  } finally {
    process.off("SIGINT", onSigint);
  }
}

async function main(): Promise<void> {
  const cli = parseArgs(process.argv.slice(2));
  const root = await ensureWorkspace(workspaceRoot());
  const ctx: ToolContext = {
    root,
    fileState: new FileState(),
    writesAllowed: cli.writesAllowed,
  };
  const collections = (await readCollections(root)).map((c) => c.name);
  const systemPrompt = querySystemPrompt({ collections });
  const messages: LoopMessage[] = [];

  if (cli.question !== null) {
    messages.push(userText(cli.question));
    await runOnce(messages, ctx, systemPrompt, cli.model);
    return;
  }

  // REPL
  process.stderr.write(
    `llm-wiki agent — ask questions about the wiki${cli.writesAllowed ? " (writes ENABLED)" : ""}.\n` +
      `Type a question, or Ctrl-D to exit.\n\n`,
  );
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  for (;;) {
    let line: string;
    try {
      line = (await rl.question("› ")).trim();
    } catch {
      break; // Ctrl-D / closed
    }
    if (line === "") continue;
    messages.push(userText(line));
    await runOnce(messages, ctx, systemPrompt, cli.model);
    process.stderr.write("\n");
  }
  rl.close();
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
