// Phase 0 validation script (throwaway): prove we can call a model from code.
// Loads .env, builds the Anthropic provider, sends one prompt (no tools), and
// streams the text reply to stdout.
//
//   pnpm check:model        # requires ANTHROPIC_API_KEY in .env

import "dotenv/config";
import { getProvider } from "../src/model/index.js";

const provider = getProvider("anthropic");

const stream = provider.stream([
  { role: "user", content: "In one short sentence, introduce yourself and name the model you are." },
]);

process.stdout.write("Model: ");
for await (const event of stream) {
  if (event.type === "text_delta") {
    process.stdout.write(event.text);
  }
}
process.stdout.write("\n");

const final = await stream.final;
console.error(
  `[stop=${final.stopReason} in=${final.usage.inputTokens} out=${final.usage.outputTokens} tokens]`,
);
