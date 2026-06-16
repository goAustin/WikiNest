/* Browser client for the Phase 3.1 Core↔UI API (served by `pnpm serve`, proxied at
   /api in dev). Wire types mirror src/api/types.ts — the one boundary the product
   adds. The mock data layer (data/wiki.ts) is replaced by these calls screen-by-
   screen in the 3.2 wiring step; this module is that seam, ready to consume. */

// ---- wire shapes (kept in sync with src/api/types.ts) ----
/** Engine kinds ("index" | "log" | "source" | "answer" | "plan" | "page") plus the
 *  topic schema's type ids (e.g. "concept", "location") — open since Phase 7. */
export type PageKind = string;
export type PageGroup = "wiki" | "raw";

/** One page type in a topic's schema: id = the singular `**Type:**` word (lowercase),
 *  label = the plural used for sidebar groups / index.md sections. */
export interface TopicType {
  id: string;
  label: string;
  rule: string;
  /** True ⇒ this type's pages are single places that may carry a `**Coords:**` line. */
  coords?: boolean;
}
export interface TopicSummary {
  id: string;
}

export interface PageSummary {
  path: string;
  title: string;
  kind: PageKind;
  group: PageGroup;
}
export interface PageContent extends PageSummary {
  markdown: string;
}
/** A user-defined, display-only grouping that references pages by path (src/api/types.ts). */
export interface Collection {
  id: string;
  name: string;
  color: string;
  members: string[];
}
export interface CollectionsResult {
  collections: Collection[];
}
export interface QuerySource {
  source: string;
  heading: string;
  score: number;
  content: string;
}
export interface QueryResult {
  answer: string;
  grounded: boolean;
  sources: QuerySource[];
  /** Files produced by skill runs during a plan turn (Phase 13). */
  artifacts?: { id: string; name: string }[];
}
export interface MutationResult {
  committed: boolean;
  oid?: string;
  touched: string[];
  terminal: string;
  page?: string;
}
export interface IngestResultDto extends MutationResult {
  rawPath?: string;
  /** Multi-file batch: one path per file. Absent for single-file ingests. */
  rawPaths?: string[];
}
export interface UploadResult {
  path: string;
}
/** Result of renaming a raw/ source (one undoable commit; content untouched). */
export interface RenameSourceResult {
  committed: boolean;
  oid?: string;
  touched: string[];
  /** The source's path after the rename (the old path if nothing changed). */
  path: string;
}
export interface HistoryEntry {
  oid: string;
  subject: string;
  date: string;
  touched: string[];
  /** Net trip-map change on this commit's plan pages (Phase 8) — absent when maps didn't change. */
  maps?: { maps: number; pins: number };
}
export interface ProviderInfo {
  id: string;
  label: string;
  configured: boolean;
  envKey?: string;
  mono: string;
  color: string;
}
export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  ctx: string;
  longContext?: boolean;
  isDefault?: boolean;
  local?: boolean;
  /** False ⇒ chat-only (can't drive the agent loop). Absent ⇒ tool-capable. */
  tools?: boolean;
  ingest?: boolean;
  /** Local models only: false ⇒ not yet downloaded (picker greys it with Download). */
  available?: boolean;
}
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
  model?: string;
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
  context?: ExternalSearchRequest["context"];
  cards: RecommendationCard[];
  model?: string;
}
export interface ExternalFileResult extends IngestResultDto {
  revisePrompt: string;
}

type StreamEvent =
  | { kind: "delta"; text: string }
  | { kind: "event"; event: unknown }
  | { kind: "done"; result: unknown }
  | { kind: "error"; message: string }
  | { kind: "ping" }; // server keep-alive; ignored (falls through to onEvent, which no-ops)

const API = "/api";

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json() as Promise<T>;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    // Surface the server's own error message (`{ error }`) over the bare status line.
    let msg = `${res.status} ${res.statusText}`;
    try {
      const e = (await res.json()) as { error?: string };
      if (e?.error) msg = e.error;
    } catch { /* non-JSON body — keep the status line */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

/**
 * POST `body` and consume the SSE response, dispatching each parsed event to
 * `onEvent`. Resolves with the `done` payload (or rejects on an `error` event).
 */
async function postSse(
  path: string,
  body: unknown,
  onEvent: (e: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<unknown> {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.body) throw new Error("no response stream");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let done: unknown;
  let failure: string | undefined;

  for (;;) {
    const { value, done: finished } = await reader.read();
    if (finished) break;
    buf += decoder.decode(value, { stream: true });
    const frames = buf.split("\n\n");
    buf = frames.pop() ?? ""; // keep the trailing partial frame
    for (const frame of frames) {
      const line = frame.replace(/^data: /, "").trim();
      if (!line) continue;
      const evt = JSON.parse(line) as StreamEvent;
      if (evt.kind === "done") done = evt.result;
      else if (evt.kind === "error") failure = evt.message;
      else onEvent(evt);
    }
  }
  if (failure) throw new Error(failure);
  return done;
}

// ---- the §4 contract ----
// Every vault-scoped call carries a `topic` (the active workspace). Absent ⇒ the
// server's built-in `default` vault, so non-UI callers keep working.

const DEFAULT_TOPIC = "default";

export function listPages(topic: string = DEFAULT_TOPIC): Promise<{ pages: PageSummary[]; types: TopicType[] }> {
  return getJson(`/pages?topic=${encodeURIComponent(topic)}`);
}

export function getPage(path: string, topic: string = DEFAULT_TOPIC): Promise<PageContent> {
  return getJson(`/page?path=${encodeURIComponent(path)}&topic=${encodeURIComponent(topic)}`);
}

/** Server-side topic vaults that already exist in the runtime workspace. */
export function listTopics(): Promise<{ topics: TopicSummary[] }> {
  return getJson("/topics");
}

/** Download URL for a skill-produced artifact (Phase 13) — used as a plain <a href>. */
export function artifactUrl(id: string, topic: string = DEFAULT_TOPIC): string {
  return `${API}/artifact?id=${encodeURIComponent(id)}&topic=${encodeURIComponent(topic)}`;
}

/** Render a plan to a styled .xlsx via the travel-planner builder; resolves with the
 *  artifact id/name to download (through {@link artifactUrl}). */
export function exportPlan(
  spec: unknown,
  filename: string,
  topic: string = DEFAULT_TOPIC,
): Promise<{ id: string; name: string }> {
  return postJson("/export-plan", { spec, filename, topic });
}

/** The model-picker capability snapshot: providers (+ configured), models, default. */
export function getProviders(): Promise<ProvidersResult> {
  return getJson("/providers");
}

/** Read-only OpenCLI capability snapshot for external gap research. */
export function getExternalCapabilities(): Promise<ExternalCapabilitiesResult> {
  return getJson("/external/capabilities");
}

/** Explicit, user-triggered OpenCLI search for a gap. */
export function externalSearch(req: ExternalSearchRequest): Promise<ExternalSearchResponse> {
  return postJson("/external/search", req);
}

/** File selected external research cards through the normal ingest path. */
export function fileExternalResearch(
  req: ExternalFileRequest,
  opts: { onEvent?: (event: unknown) => void; signal?: AbortSignal } = {},
): Promise<ExternalFileResult> {
  return postSse("/external/file", req, (e) => {
    if (e.kind === "event") opts.onEvent?.(e.event);
  }, opts.signal) as Promise<ExternalFileResult>;
}

export function history(page?: string, topic: string = DEFAULT_TOPIC): Promise<{ commits: HistoryEntry[] }> {
  const params = new URLSearchParams({ topic });
  if (page) params.set("page", page);
  return getJson(`/history?${params.toString()}`);
}

/** Undo an operation. Omit `oid` (or pass the newest commit's) to drop the last one in place; an older `oid` is undone as an inverse commit. */
export async function undo(topic: string = DEFAULT_TOPIC, oid?: string): Promise<{ undone: { oid: string; subject: string; touched: string[]; skipped?: string[] } | null }> {
  const res = await fetch(`${API}/undo`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(oid ? { topic, oid } : { topic }),
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

/** One completed prior exchange, sent so a follow-up question carries its context. */
export interface QueryTurn {
  q: string;
  a: string;
}

/** Stream a grounded answer. `onDelta` receives answer text as it arrives. `mode: "plan"` asks for a travel itinerary. */
export function query(
  question: string,
  opts: { model?: string; topic?: string; history?: QueryTurn[]; mode?: "plan"; onDelta?: (text: string) => void; signal?: AbortSignal } = {},
): Promise<QueryResult> {
  return postSse("/query", { question, model: opts.model, topic: opts.topic ?? DEFAULT_TOPIC, history: opts.history, mode: opts.mode }, (e) => {
    if (e.kind === "delta") opts.onDelta?.(e.text);
  }, opts.signal) as Promise<QueryResult>;
}

/**
 * Upload raw file bytes (drag/drop or file picker — the browser can't expose a path)
 * to a server-side temp path. Feed the returned `path` straight to `ingest`.
 */
export async function uploadFile(file: File, signal?: AbortSignal): Promise<UploadResult> {
  const res = await fetch(`${API}/upload?name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    body: file,
    signal,
  });
  if (!res.ok) throw new Error(`upload failed: ${res.status} ${res.statusText}`);
  return res.json() as Promise<UploadResult>;
}

/**
 * Stage multiple files in parallel (one `/api/upload` request each) for a batched
 * ingest. Returns the server-side temp paths in the same order as `files`. A
 * shared `signal` aborts the in-flight uploads (and the ingest that follows),
 * mirroring the single-file path.
 */
export async function uploadFiles(files: File[], signal?: AbortSignal): Promise<string[]> {
  return Promise.all(files.map((f) => uploadFile(f, signal).then((r) => r.path)));
}

/**
 * Ingest one or more sources (local paths or http(s) URLs) as one logical source.
 * A multi-element array treats the parts as a single source (e.g. a long screenshot
 * captured in pieces) — the agent integrates them together. `onEvent` receives
 * agent-loop events.
 */
export function ingest(
  source: string | string[],
  opts: { model?: string; topic?: string; onEvent?: (event: unknown) => void; signal?: AbortSignal } = {},
): Promise<IngestResultDto> {
  const body = Array.isArray(source)
    ? { sources: source, model: opts.model, topic: opts.topic ?? DEFAULT_TOPIC }
    : { source, model: opts.model, topic: opts.topic ?? DEFAULT_TOPIC };
  return postSse("/ingest", body, (e) => {
    if (e.kind === "event") opts.onEvent?.(e.event);
  }, opts.signal) as Promise<IngestResultDto>;
}

/** Rename a raw/ source file (name with or without `.md`). One undoable operation. */
export function renameSource(path: string, name: string, topic: string = DEFAULT_TOPIC): Promise<RenameSourceResult> {
  return postJson("/source/rename", { path, name, topic });
}

/** One user-defined KNOWLEDGE element — becomes a schema type, shown as a sidebar
 *  Knowledge group; the optional rule is the user's "what belongs here" sentence. */
export interface KnowledgeElement {
  label: string;
  rule?: string;
}

/** Provision a new topic's vault with the user's KNOWLEDGE elements (its page-type schema). */
export function createTopic(topic: string, elements: KnowledgeElement[]): Promise<{ types: TopicType[] }> {
  return postJson("/topics", { topic, elements });
}

/**
 * Permanently delete a topic and its entire vault (pages, raw sources, git history and
 * search index). Irreversible. The server refuses to delete the built-in `default` topic.
 */
export function deleteTopic(topic: string): Promise<{ deleted: boolean }> {
  return postJson("/topics/delete", { topic });
}

// ---- collections (user's display-only page groupings) ----

export function listCollections(topic: string = DEFAULT_TOPIC): Promise<CollectionsResult> {
  return getJson(`/collections?topic=${encodeURIComponent(topic)}`);
}

/** Create an empty collection; resolves with the new row (carries its id). */
export function createCollection(name: string, topic: string = DEFAULT_TOPIC): Promise<Collection> {
  return postJson("/collections", { name, topic });
}

export function renameCollection(id: string, name: string, topic: string = DEFAULT_TOPIC): Promise<CollectionsResult> {
  return postJson("/collections/rename", { id, name, topic });
}

export function deleteCollection(id: string, topic: string = DEFAULT_TOPIC): Promise<CollectionsResult> {
  return postJson("/collections/delete", { id, topic });
}

/** Add or remove a page reference in one collection (idempotent). */
export function setCollectionMember(
  id: string,
  path: string,
  op: "add" | "remove",
  topic: string = DEFAULT_TOPIC,
): Promise<CollectionsResult> {
  return postJson("/collections/member", { id, path, op, topic });
}

/** Set a collection's display mark colour. */
export function setCollectionColor(id: string, color: string, topic: string = DEFAULT_TOPIC): Promise<CollectionsResult> {
  return postJson("/collections/color", { id, color, topic });
}

/** Move a collection up (dir<0) or down (dir>0) in the display order. */
export function reorderCollection(id: string, dir: number, topic: string = DEFAULT_TOPIC): Promise<CollectionsResult> {
  return postJson("/collections/reorder", { id, dir, topic });
}

/** The place pages still missing a stored coordinate (empty for topics without geo types). */
export function ungeocoded(topic: string = DEFAULT_TOPIC): Promise<{ places: PageSummary[] }> {
  return getJson(`/ungeocoded?topic=${encodeURIComponent(topic)}`);
}

/** Backfill coordinates onto the topic's ungeocoded place pages — one undoable agent op. */
export function geocodeBackfill(
  opts: { model?: string; topic?: string; onEvent?: (event: unknown) => void; signal?: AbortSignal } = {},
): Promise<MutationResult> {
  return postSse("/geocode", { model: opts.model, topic: opts.topic ?? DEFAULT_TOPIC }, (e) => {
    if (e.kind === "event") opts.onEvent?.(e.event);
  }, opts.signal) as Promise<MutationResult>;
}

/** Persist an approved answer as a wiki page (`mode: "plan"` → a wiki/plans/ Plan page). */
export function fileAnswer(
  question: string,
  answer: string,
  opts: { model?: string; topic?: string; mode?: "plan"; onEvent?: (event: unknown) => void; signal?: AbortSignal } = {},
): Promise<MutationResult> {
  return postSse("/file-answer", { question, answer, model: opts.model, topic: opts.topic ?? DEFAULT_TOPIC, mode: opts.mode }, (e) => {
    if (e.kind === "event") opts.onEvent?.(e.event);
  }, opts.signal) as Promise<MutationResult>;
}
