// Phase 3.1 — the Core↔UI API contract (ARCHITECTURE §4). These are the wire
// shapes every operation returns; they are the one legitimate new boundary, not a
// framework. The core stores markdown; the UI renders it — so page payloads carry
// raw `markdown`, and the client owns presentation (the design's Block model).

/**
 * A page's kind: one of the engine kinds ("index" | "log" | "source" | "answer" |
 * "plan" | "page") or a type id from the topic's schema (e.g. "concept", "entity",
 * "location"). Open (`string`) since Phase 7 — each topic vault defines its own
 * page-type taxonomy in `<vault>/schema.json`.
 */
export type PageKind = string;

/**
 * One page type in a topic's schema (Phase 7). The id is the singular word written
 * in a page's `**Type:**` line (lowercase, matched case-insensitively); the label is
 * the plural used for `index.md` sections and sidebar groups; the rule is the agent's
 * one-sentence categorize instruction.
 */
export interface TopicType {
  id: string;
  label: string;
  rule: string;
  /**
   * True when this type's pages are single physical places that may carry a
   * `**Coords:**` line (Phase 9/10). Geo is per-topic: only when some type in the
   * vault's schema declares this does the ingest prompt teach geocoding, and the
   * commit-time validator strips Coords lines from every other type's pages.
   */
  coords?: boolean;
}

/** A topic vault's page-type taxonomy, persisted at `<vault>/schema.json`. */
export interface TopicSchema {
  types: TopicType[];
}

export type PageGroup = "wiki" | "raw";

/**
 * A user-defined Collection: a named, display-only grouping that *references* existing
 * pages by their vault path (never copies or moves them). Persisted per-topic in
 * `<vault>/collections.json`, gitignored, and never read by the LLM — purely the user's
 * own organizing layer over the kind-grouped pages. `members` are workspace-relative
 * page paths; stale ones (a page the agent later merged/renamed) are pruned on read.
 */
export interface Collection {
  id: string; // stable "col-…" id (paths/names can change; this doesn't)
  name: string;
  color: string; // display-only mark colour (hex); auto-assigned on create, user-editable
  members: string[]; // page paths, e.g. "wiki/Apple Inc.md"
}

export interface CollectionsResult {
  collections: Collection[];
}

/** A catalog row for the sidebar / browser (no body). */
export interface PageSummary {
  path: string; // workspace-relative, e.g. "wiki/Ada Lovelace.md"
  title: string;
  kind: PageKind;
  group: PageGroup;
}

/** A single page for display/editing. `null` from getPage means "not found". */
export interface PageContent extends PageSummary {
  markdown: string;
}

/**
 * One source backing a query answer. The BM25 path fills every field (assembled from the
 * ranking); the agentic path supplies only `source` (the page it read) — the rest are optional
 * and the UI null-guards them.
 */
export interface QuerySource {
  source: string; // BM25: "file.md#heading" id · agent: "wiki/Page.md" path
  heading?: string;
  score?: number;
  content?: string; // first ~240 chars of the section (BM25 only)
}

/** One completed prior exchange, sent by the client so follow-ups carry context. */
export interface QueryTurn {
  q: string;
  a: string;
}

export interface QueryResult {
  answer: string;
  /** True when the answer came from the model (vs a refusal / not-indexed short-circuit). */
  grounded: boolean;
  sources: QuerySource[];
  /** Files produced by skill runs during a plan turn (Phase 13). `id` is the download
      key for GET /api/artifact; `name` is the human-facing filename. */
  artifacts?: { id: string; name: string }[];
}

/** Result of a mutating operation (ingest / fileAnswer). */
export interface MutationResult {
  committed: boolean;
  oid?: string;
  touched: string[];
  /** How the agent loop terminated; "end_turn" is success. */
  terminal: string;
  /** Best-guess primary page to navigate to (the new/updated wiki page). */
  page?: string;
}

export interface IngestResultDto extends MutationResult {
  /** The raw/ path the (first) source was captured to. Present even on rollback report. */
  rawPath?: string;
  /** All raw/ paths the source was captured to — one per file in a multi-file batch
   *  (Phase: Importer batch). Singular ingests omit this; read `rawPath` for them. */
  rawPaths?: string[];
}

/** Result of renaming a `raw/` source (one undoable commit; content untouched). */
export interface RenameSourceResult {
  /** False only for a same-name no-op. */
  committed: boolean;
  oid?: string;
  touched: string[];
  /** The source's path after the rename (the old path if nothing changed). */
  path: string;
}

/** Result of staging uploaded file bytes to a server-side temp path for ingest. */
export interface UploadResult {
  /** Absolute path of the staged file; feed it straight to `ingest`. */
  path: string;
}

export interface UndoResult {
  /** null when there was nothing to undo (only the baseline remains). */
  undone: {
    oid: string;
    subject: string;
    touched: string[];
    /** Older-operation undo only: files left alone because a later operation changed them. */
    skipped?: string[];
  } | null;
}

export interface HistoryEntry {
  oid: string;
  subject: string;
  date: string; // ISO
  touched: string[];
  /**
   * Phase 8 — net change to renderable trip maps across this commit's plan pages.
   * Present only when a touched `wiki/plans/` page's map fences changed; `maps`/`pins`
   * are deltas (may be negative, and net to zero when a pin was moved or retitled
   * in place).
   */
  maps?: { maps: number; pins: number };
}

/** A selectable provider, with whether its API key is configured server-side. */
export interface ProviderInfo {
  id: string;
  label: string;
  /** Whether the provider's API key env var is set (false → picker greys it out). */
  configured: boolean;
  /** The env var that supplies the key (so the UI can tell the user what to set). */
  envKey?: string;
  /** Display-only badge glyph + color. */
  mono: string;
  color: string;
}

/** A selectable model, grouped under its provider. */
export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  ctx: string;
  longContext?: boolean;
  isDefault?: boolean;
  local?: boolean;
  /** False when the model can't drive tools (chat-only). Absent ⇒ tool-capable. */
  tools?: boolean;
  /** True when offered in the Importer's curated model selector. */
  ingest?: boolean;
  /**
   * For local models only: whether the model is downloaded and ready to select right
   * now (the local daemon is up AND this model is pulled). False ⇒ the picker greys it
   * with a Download affordance. Absent for hosted models (governed by provider key).
   */
  available?: boolean;
}

/** Capability snapshot for the model picker (GET /api/providers). */
export interface ProvidersResult {
  providers: ProviderInfo[];
  models: ModelInfo[];
  defaultModel: string;
}

export type ExternalProvider = "reddit" | "google" | "xiaohongshu" | "bilibili";

export interface ExternalProviderCapability {
  id: ExternalProvider;
  label: string;
  available: boolean;
  reason?: string;
}

export interface ExternalCapabilitiesResult {
  installed: boolean;
  setupRequired: boolean;
  providers: ExternalProviderCapability[];
  message: string;
  doctor?: {
    ok: boolean;
    output?: string;
  };
}

export interface ExternalSearchRequest {
  topic: string;
  provider: ExternalProvider;
  query: string;
  context?: {
    pagePath?: string;
    heading?: string;
    gapText?: string;
  };
  limit?: number;
}

export interface ExternalSearchResult {
  provider: ExternalProvider;
  title: string;
  url: string;
  sourceLabel?: string;
  author?: string;
  score?: number;
  comments?: number;
  createdAt?: string;
  snippet?: string;
  raw: unknown;
}

export interface RecommendationCard {
  id: string;
  title: string;
  fit: string;
  evidence: string;
  confidence: "low" | "medium" | "high";
  caveats: string[];
  sources: ExternalSearchResult[];
}

export interface ExternalSearchResponse {
  results: ExternalSearchResult[];
  cards: RecommendationCard[];
  synthesisError?: string;
}

export interface ExternalFileRequest {
  /** Vault id to mutate. */
  topic: string;
  /** User-facing topic name for transcripts and follow-up prompts. */
  topicName?: string;
  provider: ExternalProvider;
  query: string;
  context?: {
    pagePath?: string;
    heading?: string;
    gapText?: string;
  };
  cards: RecommendationCard[];
}

export interface ExternalFileResult extends IngestResultDto {
  revisePrompt: string;
}

/** SSE event envelopes for the streaming operations. */
export type StreamEvent =
  | { kind: "delta"; text: string } // query: a chunk of streamed answer
  | { kind: "event"; event: unknown } // ingest/file: an agent loop event
  | { kind: "done"; result: unknown } // terminal payload (QueryResult | MutationResult)
  | { kind: "error"; message: string }
  | { kind: "ping" }; // keep-alive; carries no data, clients ignore it (see openSse)
