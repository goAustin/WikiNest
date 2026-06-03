// Minimal provider factory. For now it only knows Anthropic; future providers
// (OpenAI/Google/OpenAI-compatible, ARCHITECTURE §3.4, scheduled for 3.3)
// register here without touching the ModelProvider interface.

import { AnthropicProvider } from "./anthropic.js";
import type { ModelProvider } from "./types.js";

export type ProviderName = "anthropic";

export function getProvider(name: ProviderName = "anthropic"): ModelProvider {
  switch (name) {
    case "anthropic":
      return new AnthropicProvider();
    default: {
      // Exhaustiveness guard — adding a ProviderName without a case is an error.
      const _never: never = name;
      throw new Error(`Unknown model provider: ${String(_never)}`);
    }
  }
}

export * from "./types.js";
