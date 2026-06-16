// `pnpm file-answer [--model <id>]` — a combined REPL: ask a question (read-only BM25
// RAG, same as `pnpm ask`), see the cited answer, then choose whether to file it back
// into the wiki as a durable page. Querying never mutates; only an explicit "y" does.

import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { KbIndex } from "../src/search/bm25.js";
import { runQuery } from "../src/search/query.js";
import { fileAnswer } from "../src/ops/fileAnswer.js";
import { ensureWorkspace, workspaceRoot } from "../src/workspace.js";
import type { AgentEvent } from "../src/agent/loop.js";

function previewInput(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const o = input as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["pattern", "path", "find"]) {
    const v = o[key];
    if (typeof v === "string") parts.push(JSON.stringify(v.length > 50 ? `${v.slice(0, 47)}…` : v));
  }
  return parts.join(" ");
}

/** Render the filing agent's stream (stdout text, stderr tool trace). */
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

function parseModel(argv: string[]): string | undefined {
  const i = argv.indexOf("--model");
  return i >= 0 ? argv[i + 1] : undefined;
}

/** Read a line, returning null if the input has closed (Ctrl-D / EOF on a pipe). */
async function prompt(
  rl: ReturnType<typeof createInterface>,
  question: string,
): Promise<string | null> {
  try {
    return await rl.question(question);
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const model = parseModel(process.argv.slice(2));
  const root = await ensureWorkspace(workspaceRoot());
  const indexPath = join(root, ".kb", "index.json");

  let index = await KbIndex.load(indexPath);
  if (!index) {
    process.stderr.write(`No index at ${indexPath}. Run \`pnpm kb:index\` first.\n`);
    process.exit(1);
  }

  process.stderr.write(
    "WikiNest — ask a question, then optionally file the answer.\nType a question, or Ctrl-D to exit.\n\n",
  );
  const rl = createInterface({ input: process.stdin, output: process.stderr });

  for (;;) {
    const line = await prompt(rl, "› ");
    if (line === null) break; // Ctrl-D / EOF
    const question = line.trim();
    if (question === "") continue;

    // 1. Answer (read-only). The refusal / not-indexed paths don't stream.
    let streamed = false;
    const { answer, sources } = await runQuery(index, question, {
      onDelta: (text) => {
        streamed = true;
        process.stdout.write(text);
      },
    });
    process.stdout.write(streamed ? "\n" : `${answer.trimEnd()}\n`);

    if (sources.length === 0) {
      process.stderr.write("(No supporting sources — nothing to file.)\n\n");
      continue;
    }
    process.stderr.write("\nSources:\n");
    for (const s of sources) process.stderr.write(`  ${s.source}  (score=${s.score})\n`);

    // 2. Offer to file (the only mutating path).
    const reply = await prompt(rl, "\nFile this answer into the wiki? [y/N] ");
    if (reply === null) break; // input closed at the prompt — exit cleanly
    const confirm = reply.trim().toLowerCase();
    if (confirm !== "y" && confirm !== "yes") {
      process.stderr.write("Not filed.\n\n");
      continue;
    }

    const controller = new AbortController();
    const result = await fileAnswer({
      question,
      answer,
      workspaceRoot: root,
      onEvent: renderEvent,
      signal: controller.signal,
      model,
    });
    process.stdout.write("\n");

    if (result.committed) {
      process.stderr.write(
        `\n✓ Filed — commit ${result.oid?.slice(0, 8)}, ${result.touched.length} file(s). Undo with: pnpm undo\n\n`,
      );
      index = (await KbIndex.load(indexPath)) ?? index; // pick up the new page for later questions
    } else if (result.terminal === "end_turn") {
      process.stderr.write("\nNothing new to file — the wiki already covers it.\n\n");
    } else {
      process.stderr.write(`\nFiling stopped (${result.terminal}) — rolled back, nothing committed.\n\n`);
    }
  }
  rl.close();
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
