// `pnpm ingest <path-or-url> [--model <id>]` — fold a source into the wiki as one
// reversible commit (undo with `pnpm undo`). Streams the agent's narration to stdout
// and a compact tool trace to stderr, like `pnpm agent`.

import "dotenv/config";
import { ingest } from "../src/ops/ingest.js";
import type { AgentEvent } from "../src/agent/loop.js";

interface Cli {
  source: string | null;
  model?: string;
}

function parseArgs(argv: string[]): Cli {
  const positional: string[] = [];
  let model: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--model") model = argv[++i];
    else positional.push(argv[i]);
  }
  return { source: positional.length > 0 ? positional.join(" ") : null, model };
}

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

async function main(): Promise<void> {
  const cli = parseArgs(process.argv.slice(2));
  if (!cli.source) {
    process.stderr.write("Usage: pnpm ingest <path-or-url> [--model <id>]\n");
    process.exit(2);
  }

  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.on("SIGINT", onSigint);

  try {
    const result = await ingest({
      sources: [cli.source],
      onEvent: renderEvent,
      signal: controller.signal,
      model: cli.model,
    });
    process.stdout.write("\n");

    if (result.committed) {
      process.stderr.write(
        `\n✓ Ingested ${cli.source}\n  commit ${result.oid?.slice(0, 8)} — ${result.touched.length} file(s):\n` +
          result.touched.map((p) => `    ${p}`).join("\n") +
          `\n  Undo with: pnpm undo\n`,
      );
    } else if (result.terminal === "end_turn") {
      process.stderr.write("\nIngest made no changes — nothing to add. (raw source removed.)\n");
    } else {
      process.stderr.write(
        `\nIngest stopped (${result.terminal}) — rolled back, nothing committed.\n`,
      );
    }
  } finally {
    process.off("SIGINT", onSigint);
  }
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
