// Provider factory. Resolves a model id → the right concrete provider via the
// registry (registry.ts): Anthropic models → AnthropicProvider; everything else
// (OpenAI / DeepSeek / MiniMax / GLM / local) → the one OpenAI-compatible adapter,
// configured with that provider's baseURL + API key. Callers pass the model id and
// stay provider-agnostic.

import { AnthropicProvider } from "./anthropic.js";
import { OpenAICompatibleProvider } from "./openai.js";
import { apiKeyFor, resolveProvider } from "./registry.js";
import type { ModelProvider } from "./types.js";

/** Build the provider that serves `model` (default model when omitted). */
export function getProvider(model?: string): ModelProvider {
  const spec = resolveProvider(model);
  const apiKey = apiKeyFor(spec);

  if (spec.kind === "anthropic") {
    return new AnthropicProvider({ apiKey, ...(model ? { model } : {}) });
  }
  return new OpenAICompatibleProvider({
    apiKey,
    baseURL: spec.baseURL!,
    label: spec.label,
    envKey: spec.envKey,
    ...(model ? { model } : {}),
  });
}

export * from "./types.js";
export * from "./registry.js";
