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
  /**
   * Whether this model can drive the agent loop (tool calls). Absent ⇒ capable
   * (`tools !== false`) — every hosted model supports tools, so only local models
   * whose tool-calling is unreliable need an explicit `tools: false`. The two
   * mutating ops (ingest/file-answer) refuse a non-tool model; see runOperation.ts.
   */
  tools?: boolean;
  /**
   * Desired context window, for local (Ollama) models that otherwise default to
   * ~4k and silently truncate. The authoritative way to set this is a Modelfile
   * (`PARAMETER num_ctx`); this is forwarded in the request body too as a harmless
   * belt-and-suspenders (ignored by providers that don't accept it).
   */
  numCtx?: number;
  /**
   * Offered in the Importer's own model selector (the agentic ingest / file-answer
   * ops), a curated subset of the full lineup. Keep to tool-capable models suited to
   * multi-step ingest. The chat/query picker still shows every model; only the
   * importer filters to `ingest:true`. Any `ingest:true` model MUST also be
   * `vision:true` — the importer routes screenshots/images through a vision OCR pass.
   */
  ingest?: boolean;
  /**
   * Whether this model accepts image input. The importer's image/OCR route requires
   * it (runOperation/captureSource refuse a non-vision model for an image source).
   * Absent ⇒ text-only.
   */
  vision?: boolean;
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
  // International platform (platform.minimax.io). Pay-as-you-go "API Keys" (sk-api-…)
  // auth here; Token-Plan "Subscription Keys" (sk-cp-…) do NOT — they 401 on this host
  // and only work against the China platform (api.minimaxi.com). Verified live 2026-06-11.
  { id: "minimax", label: "MiniMax", kind: "openai", envKey: "MINIMAX_API_KEY", baseURL: "https://api.minimax.io/v1", mono: "M", color: "#d05fa0" },
  { id: "glm", label: "GLM (Zhipu)", kind: "openai", envKey: "GLM_API_KEY", baseURL: "https://open.bigmodel.cn/api/paas/v4", mono: "Z", color: "#2f7d8a" },
  // Local Ollama: keyless (no envKey), so it reports configured:true whenever the
  // daemon is up. Default port 11434; the `/v1` suffix is Ollama's OpenAI-compatible
  // endpoint. Override the host with OLLAMA_BASE_URL if you run it elsewhere.
  { id: "ollama", label: "Ollama (local)", kind: "openai", baseURL: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434/v1", mono: "L", color: "#7c6cd0" },
];

export const MODELS: ModelSpec[] = [
  { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", provider: "anthropic", ctx: "200K context", longContext: true, isDefault: true, vision: true },
  { id: "claude-opus-4-1", name: "Claude Opus 4.1", provider: "anthropic", ctx: "200K context", vision: true },
  { id: "gpt-4o", name: "GPT-4o", provider: "openai", ctx: "128K context", vision: true },
  { id: "gpt-4o-mini", name: "GPT-4o mini", provider: "openai", ctx: "128K context", vision: true },
  // Cost-effective, tool- AND vision-capable — the OpenAI option offered in the Importer (§ingest).
  { id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai", ctx: "400K context", longContext: true, ingest: true, vision: true },
  // DeepSeek chat/reasoner are text-only — no vision route.
  { id: "deepseek-chat", name: "DeepSeek-V3", provider: "deepseek", ctx: "64K context" },
  { id: "deepseek-reasoner", name: "DeepSeek-R1", provider: "deepseek", ctx: "64K context" },
  // MiniMax M3 — native function calling, vision, 1M context — the other Importer option.
  { id: "MiniMax-M3", name: "MiniMax M3", provider: "minimax", ctx: "1M context", longContext: true, ingest: true, vision: true },
  { id: "glm-4.6", name: "GLM-4.6", provider: "glm", ctx: "200K context", longContext: true },
  { id: "glm-4-flash", name: "GLM-4-Flash", provider: "glm", ctx: "128K context" },
  // Local model served by Ollama, for chat/Q&A only. `id` must match the Ollama tag
  // exactly (`ollama list`). tools:false routes the agentic ops (ingest/file-answer)
  // away from it — local tool-calling was too slow/weak for real use, so those default
  // to the cloud model. To run ingest locally too, register a tool-capable local model
  // with tools:true + numCtx — see docs/ollama-local-models.md.
  { id: "gemma4:latest", name: "Gemma 4 (local chat)", provider: "ollama", ctx: "8K context", local: true, tools: false },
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

/** How long to wait for a keyless local provider (e.g. Ollama) to answer a
 *  reachability probe before treating it as offline. */
const PROBE_TIMEOUT_MS = 1500;

/** A keyless local provider's live state: is the daemon up, and which models are pulled. */
export interface LocalProbe {
  /** The daemon answered (e.g. Ollama is installed and running). */
  reachable: boolean;
  /** Model ids currently pulled and ready to serve (empty when unreachable). */
  ids: Set<string>;
}

/**
 * Probe a keyless local provider (Ollama) via its OpenAI-compatible `/models`
 * endpoint with a short timeout. A key is the readiness signal for hosted providers,
 * but a local one can't be judged that way — an absent daemon is just a refused
 * connection, and an installed-but-empty daemon serves no models. So we report both
 * "is it up" and "which models are downloaded", letting the picker grey a specific
 * not-yet-pulled model with a Download affordance. Network-only — never reads any
 * shell or env config file.
 */
export async function probeLocal(spec: ProviderSpec): Promise<LocalProbe> {
  const offline: LocalProbe = { reachable: false, ids: new Set() };
  if (!spec.baseURL) return offline;
  const url = `${spec.baseURL.replace(/\/$/, "")}/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return offline;
    const body = (await res.json()) as { data?: Array<{ id?: unknown }> };
    const ids = new Set(
      (body.data ?? []).map((m) => m.id).filter((x): x is string => typeof x === "string"),
    );
    return { reachable: true, ids };
  } catch {
    return offline; // connection refused / DNS / timeout ⇒ not running
  } finally {
    clearTimeout(timer);
  }
}
