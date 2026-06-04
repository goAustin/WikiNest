/* Model registry + suggested prompts — a UI concern (the model picker, §3.3).
   The provider implementations live behind the core adapter; until 3.3 lands the
   backend always answers with Anthropic, but switching is wired through the picker
   and tagged onto each answer's byline. Adjust the lineup / default here. */

import type { Model, Provider } from "../types";

// mirrors §3.4: Anthropic / OpenAI / Google + an OpenAI-compatible adapter.
export const providers: Provider[] = [
  { id: "anthropic", label: "Anthropic", mono: "A", color: "#c2683f" },
  { id: "openai", label: "OpenAI", mono: "O", color: "#3f7d5a" },
  { id: "google", label: "Google", mono: "G", color: "#3a6ea5" },
  { id: "compatible", label: "OpenAI-compatible", mono: "•", color: "#7a7263" },
];

export const models: Model[] = [
  { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", provider: "anthropic", ctx: "200K context", longContext: true, isDefault: true },
  { id: "claude-opus-4-1", name: "Claude Opus 4.1", provider: "anthropic", ctx: "200K context" },
  { id: "gpt-5", name: "GPT-5", provider: "openai", ctx: "256K context" },
  { id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai", ctx: "128K context" },
  { id: "gemini-2-5-pro", name: "Gemini 2.5 Pro", provider: "google", ctx: "1M context", longContext: true },
  { id: "gemini-2-5-flash", name: "Gemini 2.5 Flash", provider: "google", ctx: "1M context" },
  { id: "local-llama-3-3", name: "Llama 3.3 70B", provider: "compatible", ctx: "Local · Ollama", local: true, endpoint: "http://localhost:11434/v1" },
];

export const defaultModel = "claude-sonnet-4-5";

export const suggested = [
  "Who designed the Analytical Engine?",
  "What did Ada Lovelace contribute?",
];
