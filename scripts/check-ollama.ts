// Headless smoke test for the local Ollama path (Phase 3.3). Proves the provider
// wiring end to end — getProvider() → OpenAICompatibleProvider.stream() — without
// spending a cent of API budget, since the model runs locally. This is the token-free
// stand-in for `pnpm e2e` (which calls the Anthropic API): run it in CI / pre-commit
// to exercise both the chat and tool-execution seams.
//
// It runs up to four checks against the given model:
//   1. registry resolution (keyless local provider)
//   2. chat — streamed text + stop reason + token usage
//   3. tool round-trip — the model emits a parseable tool_use (skipped for chat-only
//      models registered tools:false)
//   4. silent-truncation probe — a sentinel survives a long prompt, proving a declared
//      large context window (numCtx) actually took effect (skipped when none declared)
//
//   pnpm check:ollama                    # default model (gemma4:latest, chat-only)
//   pnpm check:ollama <tool-model>       # a tool-capable local model runs all four checks
//   OLLAMA_BASE_URL=http://host:11434/v1 pnpm check:ollama
//
// Requires: Ollama running and the model available (`ollama list`).
// Exits non-zero on any failed check so it works as a CI gate.

import "dotenv/config";
import { getProvider } from "../src/model/index.js";
import { modelById, resolveProvider, apiKeyFor } from "../src/model/registry.js";
import type { ToolDef } from "../src/model/types.js";

const MODEL = process.argv[2] ?? process.env.OLLAMA_MODEL ?? "gemma4:latest";

let failures = 0;
function check(label: string, cond: boolean): void {
  console.error(`${cond ? "  ok  " : " FAIL "} ${label}`);
  if (!cond) failures++;
}

// 1. The model must be in the registry and resolve to the keyless Ollama provider.
const spec = modelById(MODEL);
check(`model "${MODEL}" is registered`, !!spec);
const provider = resolveProvider(MODEL);
check(`resolves to a keyless (local) provider`, !spec || (provider.id === "ollama" && !apiKeyFor(provider)));

// 2. Stream a short prompt and assert we get real text + a clean stop + usage.
let text = "";
let streamErr: unknown;
try {
  const stream = getProvider(MODEL).stream([
    { role: "user", content: "Reply with exactly one short sentence naming the model you are." },
  ]);
  process.stderr.write("  model: ");
  for await (const event of stream) {
    if (event.type === "text_delta") {
      text += event.text;
      process.stderr.write(event.text);
    }
  }
  process.stderr.write("\n");

  const final = await stream.final;
  console.error(
    `  [stop=${final.stopReason} in=${final.usage.inputTokens} out=${final.usage.outputTokens} tokens]`,
  );
  check("streamed non-empty text", text.trim().length > 0);
  check("reported a stop reason", !!final.stopReason);
  check("reported output token usage", final.usage.outputTokens > 0);
} catch (err) {
  streamErr = err;
  const hint =
    err instanceof Error && /fetch failed|ECONNREFUSED|failed/i.test(err.message)
      ? " — is Ollama running and the model pulled? (`ollama pull " + MODEL.split(":")[0] + "`)"
      : "";
  console.error(`  ERROR: ${err instanceof Error ? err.message : String(err)}${hint}`);
}
check("stream completed without error", !streamErr);

// 3. Tool round-trip — does the model actually emit a parseable tool call? Chat-only
// models (tools:false) are expected not to, so we skip rather than fail them.
const toolCapable = !spec || spec.tools !== false;
if (!toolCapable) {
  console.error(`  skip   tool round-trip — "${MODEL}" is registered chat-only (tools:false)`);
} else if (streamErr) {
  console.error("  skip   tool round-trip — chat stream already failed");
} else {
  const echoTool: ToolDef = {
    name: "echo",
    description: "Echo a string back to the user.",
    inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
  };
  try {
    const ts = getProvider(MODEL).stream(
      [{ role: "user", content: 'Call the echo tool with value "hi". Do not reply with plain text.' }],
      { tools: [echoTool] },
    );
    for await (const ev of ts) void ev; // drain
    const tf = await ts.final;
    const call = tf.toolUses[0];
    console.error(`  tools: stop=${tf.stopReason} toolUses=${tf.toolUses.length}${call ? ` name=${call.name}` : ""}`);
    check("emitted a tool_use", tf.stopReason === "tool_use" && tf.toolUses.length > 0);
    check("called the echo tool by name", call?.name === "echo");
    check("tool input parsed to an object", !!call && typeof call.input === "object" && call.input !== null);
  } catch (err) {
    console.error(`  ERROR (tool round-trip): ${err instanceof Error ? err.message : String(err)}`);
    check("tool round-trip completed without error", false);
  }
}

// 4. Silent-truncation probe — confirm a declared large window (numCtx) took effect.
// A sentinel sits at the very top; the filler pushes past Ollama's ~4k default so a
// model WITHOUT the larger window would truncate it away and fail to recall it.
if (spec?.numCtx && !streamErr) {
  const SENTINEL = "ZX-7741";
  const filler = "The quick brown fox jumps over the lazy dog. ".repeat(800); // ~36k chars ≈ 9k tokens
  const prompt = `REMEMBER THIS CODE: ${SENTINEL}.\n\n${filler}\n\nWhat was the CODE at the very top? Reply with just the code.`;
  try {
    const ps = getProvider(MODEL).stream([{ role: "user", content: prompt }]);
    let out = "";
    for await (const ev of ps) if (ev.type === "text_delta") out += ev.text;
    await ps.final;
    check(`recalled sentinel across ~9k-token prompt (numCtx ${spec.numCtx}, no silent truncation)`, out.includes(SENTINEL));
  } catch (err) {
    console.error(`  ERROR (truncation probe): ${err instanceof Error ? err.message : String(err)}`);
    check("truncation probe completed without error", false);
  }
} else if (!spec?.numCtx) {
  console.error(`  skip   truncation probe — no numCtx declared for "${MODEL}"`);
}

console.error(failures === 0 ? "\nPASS — Ollama path is wired correctly." : `\nFAILED — ${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
