// Provider + model registry (ARCHITECTURE §3.4, Phase 3.3). The ONE source of
// truth for "which providers/models exist, how to reach each, and which env var
// holds its key". The UI's model picker is rendered from this (served by
// GET /api/providers), so there is no second list to drift out of sync.
//
// Key insight that keeps this small: DeepSeek, MiniMax, GLM (Zhipu), OpenAI and
// local Ollama all speak the OpenAI `/chat/completions` wire format, so a single
// OpenAI-compatible adapter (model/openai.ts) serves all of them — only the
// baseURL + API-key env var change per provider. Anthropic alone needs its own
// adapter (model/anthropic.ts).
//
// Keys live in a gitignored `.env` (loaded by `dotenv/config` in the scripts);
// one var per provider. A provider with no key set is reported `configured:false`
// so the picker can grey it out instead of failing the request.

export type ProviderKind = "anthropic" | "openai";

export interface ProviderSpec {
  /** Stable id used on the wire and to group models. */
  id: string;
  label: string;
  kind: ProviderKind;
  /** Env var holding the API key. Omit for keyless providers (e.g. local Ollama). */
  envKey?: string;
  /** Base URL for OpenAI-compatible providers; ignored when kind is "anthropic". */
  baseURL?: string;
  /** Display-only badge glyph + color for the picker. */
  mono: string;
  color: string;
}

export interface ModelSpec {
  /** The exact id sent to the provider — must match the vendor's model name. */
  id: string;
  name: string;
  /** ProviderSpec.id this model belongs to. */
  provider: string;
  ctx: string;
  longContext?: boolean;
  isDefault?: boolean;
  local?: boolean;
}

// NOTE: base URLs and model ids below are the vendors' documented defaults at time
// of writing — confirm against each provider's official docs and adjust here (this
// is the only place they live). DeepSeek: https://api-docs.deepseek.com ·
// MiniMax: https://www.minimax.io/platform (international) · GLM/Zhipu:
// https://open.bigmodel.cn · OpenAI: https://platform.openai.com.
export const PROVIDERS: ProviderSpec[] = [
  { id: "anthropic", label: "Anthropic", kind: "anthropic", envKey: "ANTHROPIC_API_KEY", mono: "A", color: "#c2683f" },
  { id: "openai", label: "OpenAI", kind: "openai", envKey: "OPENAI_API_KEY", baseURL: "https://api.openai.com/v1", mono: "O", color: "#3f7d5a" },
  { id: "deepseek", label: "DeepSeek", kind: "openai", envKey: "DEEPSEEK_API_KEY", baseURL: "https://api.deepseek.com", mono: "D", color: "#4f6bed" },
  { id: "minimax", label: "MiniMax", kind: "openai", envKey: "MINIMAX_API_KEY", baseURL: "https://api.minimax.io/v1", mono: "M", color: "#d05fa0" },
  { id: "glm", label: "GLM (Zhipu)", kind: "openai", envKey: "GLM_API_KEY", baseURL: "https://open.bigmodel.cn/api/paas/v4", mono: "Z", color: "#2f7d8a" },
];

export const MODELS: ModelSpec[] = [
  { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", provider: "anthropic", ctx: "200K context", longContext: true, isDefault: true },
  { id: "claude-opus-4-1", name: "Claude Opus 4.1", provider: "anthropic", ctx: "200K context" },
  { id: "gpt-4o", name: "GPT-4o", provider: "openai", ctx: "128K context" },
  { id: "gpt-4o-mini", name: "GPT-4o mini", provider: "openai", ctx: "128K context" },
  { id: "deepseek-chat", name: "DeepSeek-V3", provider: "deepseek", ctx: "64K context" },
  { id: "deepseek-reasoner", name: "DeepSeek-R1", provider: "deepseek", ctx: "64K context" },
  { id: "MiniMax-Text-01", name: "MiniMax-Text-01", provider: "minimax", ctx: "1M context", longContext: true },
  { id: "glm-4.6", name: "GLM-4.6", provider: "glm", ctx: "200K context", longContext: true },
  { id: "glm-4-flash", name: "GLM-4-Flash", provider: "glm", ctx: "128K context" },
];

export const DEFAULT_MODEL: string = MODELS.find((m) => m.isDefault)?.id ?? MODELS[0].id;

export function providerById(id: string): ProviderSpec | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

export function modelById(id: string): ModelSpec | undefined {
  return MODELS.find((m) => m.id === id);
}

/**
 * Pick the provider that owns `model`. An unknown/blank model id falls back to the
 * default model's provider (so the system always resolves to a real adapter); the
 * unknown id still flows through and surfaces as the vendor's own "no such model"
 * error, which is more honest than silently substituting a different model.
 */
export function resolveProvider(model?: string): ProviderSpec {
  const spec = (model ? modelById(model) : undefined) ?? modelById(DEFAULT_MODEL)!;
  return providerById(spec.provider)!;
}

/** The API key for a provider, or undefined if its env var is unset/keyless. */
export function apiKeyFor(spec: ProviderSpec): string | undefined {
  return spec.envKey ? process.env[spec.envKey] : undefined;
}

/** A provider is usable when it needs no key, or its key env var is present. */
export function isConfigured(spec: ProviderSpec): boolean {
  return !spec.envKey || !!process.env[spec.envKey];
}
