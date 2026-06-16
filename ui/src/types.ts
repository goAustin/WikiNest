/* Shared types for the WikiNest client.
   Mirrors the shape of the mock data; when the 3.1 Core↔UI API lands, the
   data layer is what gets swapped — these types are the contract the UI reads. */

export type InlinePart =
  | string
  | { strong: string }
  | { link: string; text: string }
  | { href: string; text: string } // external http(s) link, e.g. a map pin from a source
  | { cite: string };

export type InlineContent = string | InlinePart[];

/** Callout tone (Phase 6): tip = warm highlight, warn = time-sensitive, gap = missing knowledge. */
export type FlagTone = "tip" | "warn" | "gap";

export type ExternalProvider = "reddit" | "google" | "xiaohongshu" | "bilibili";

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

export interface ExternalSearchResponse {
  results: ExternalSearchResult[];
  cards: RecommendationCard[];
  synthesisError?: string;
}

/** Provider-less draft built by the gap action; capability/consent picks provider later. */
export type GapResearchDraft = Omit<ExternalSearchRequest, "provider"> & { provider?: ExternalProvider };

export interface GapActivation {
  id: string;
  text: string;
  heading?: string;
}

/** One stop on a trip map (Phase 8). x/y are fractions of the canvas (0–1), schematic
    not geodetic; kind tints the pin: stay = base/hotel, trip = day-trip stop.
    Phase 9: lat/lng (copied from a page's `**Coords:**` line) take precedence — the
    renderer projects them, so positions become data-derived instead of judged. */
export interface TripMapPin {
  n: number;
  x: number;
  y: number;
  lat?: number;
  lng?: number;
  kind?: "stay" | "trip";
  title: string;
  day?: string;
  sub?: string;
}

/** One map (= one geographic cluster of stops) in a plan's `maps` block. */
export interface TripMapData {
  region: string;
  note?: string;
  seed?: number;
  pins: TripMapPin[];
}

export type Block =
  | { t: "lead"; c: InlineContent }
  | { t: "h2"; c: string }
  | { t: "p"; c: InlineContent }
  | { t: "list"; c: InlineContent[] }
  | { t: "flag"; title: string; tone?: FlagTone; c: InlinePart[]; gap?: GapActivation }
  | { t: "table"; head: InlinePart[][]; rows: InlinePart[][][] }
  | { t: "maps"; gap?: string; maps: TripMapData[] }
  | { t: "related"; c: { link: string; text: string }[] }
  | { t: "cards"; c: { to: string; title: string; note: string }[] };

export interface PageMeta {
  sources?: number;
  pages?: number;
  updated?: string;
  from?: string[];
}

export interface Page {
  kind: "index" | "concept" | "entity" | "answer";
  title: string;
  path: string;
  meta?: PageMeta;
  body: Block[];
}

export interface Source {
  kind: "source";
  title: string;
  sourceType: string;
  added: string;
  path: string;
  summary: string;
}

export type Entry = Page | Source;

export interface AnswerSource {
  path: string;
  heading: string;
  title: string;
}

export interface Answer {
  grounded: boolean;
  answer: InlinePart[];
  sources: AnswerSource[];
  fileTitle?: string;
}

export interface Provider {
  id: string;
  label: string;
  mono: string;
  color: string;
  /** Whether the server has this provider's API key (false → picker greys it out). */
  configured?: boolean;
  /** Env var the user must set to enable this provider. */
  envKey?: string;
}

export interface Model {
  id: string;
  name: string;
  provider: string;
  ctx: string;
  longContext?: boolean;
  isDefault?: boolean;
  local?: boolean;
  /** False ⇒ chat-only (can't drive the agent loop, so can't file/ingest). Absent ⇒ tool-capable. */
  tools?: boolean;
  /** True when offered in the Importer's curated model selector. */
  ingest?: boolean;
  /** Local models only: false ⇒ not yet downloaded (picker greys it with a Download tag). */
  available?: boolean;
}

export interface HistEntry {
  /** Commit id — the undo target (any entry can be undone, not just the newest). */
  oid: string;
  op: string;
  when: string;
  files: string;
  /** Trip-map change summary, e.g. "+2 maps · +7 pins" (Phase 8) — absent when maps didn't change. */
  maps?: string;
}

/** One query exchange in the chat thread, populated live as its answer streams. */
export interface Turn {
  /** Stable per-session id — streaming updates target the turn by id, not by question text. */
  id: number;
  q: string;
  /** "plan" = a travel-itinerary turn: agent-routed, block-rendered, filed as a Plan page. */
  mode?: "plan";
  modelName: string;
  /** Answer rendered as inline parts (re-parsed from the accumulating text). */
  parts: InlinePart[];
  /** Raw answer text — what gets passed verbatim to fileAnswer. */
  answerText: string;
  sources: { source: string; heading: string; score: number; content: string }[];
  grounded: boolean;
  done: boolean;
  /** True while the answer is being persisted (the agent loop is running). */
  filing: boolean;
  filed: boolean;
  /** Where the filed page landed (e.g. "wiki/plans/Seoul.md") — drives the
      post-filing "Add to collection" chips on plan turns. */
  filedPage?: string;
  /** Files produced by skill runs (Phase 13), resolved to download URLs. */
  artifacts?: { name: string; url: string }[];
  /** Plan turns only (Phase 10): how many place pages lack stored coordinates —
      drives the "geocode them" banner; absent/0 hides it. */
  ungeocoded?: number;
  /** True while the geocode-backfill op is running. */
  geocoding?: boolean;
  error?: string;
}

/** Lightweight page descriptor for the hover-preview card. */
export interface PreviewEntry {
  kind: string;
  title: string;
  path: string;
  summary?: string;
}

export interface ToastState {
  msg: string;
  action?: string;
  target?: string;
}

/** Render context threaded through the reading + chat panes. */
export interface Ctx {
  nav: (path: string) => void;
  preview: (target: string, el: HTMLElement | null) => void;
  previewEnd: () => void;
  /** Reassigned per-render by Reader/ChatPane to scope citation numbering. */
  citeNum: (path: string) => number | string;
  gapResearch?: {
    topic: string;
    pagePath?: string;
    onActivate: (draft: GapResearchDraft) => void;
    review?: {
      draft: GapResearchDraft | null;
      consent: boolean;
      caps: ExternalCapabilitiesResult | null;
      loading: boolean;
      error: string;
      searching: ExternalProvider | null;
      filing: boolean;
      filingProgress: number;
      filingLabel: string;
      provider: ExternalProvider | null;
      activeModel: string;
      models: Model[];
      providers: Provider[];
      cards: RecommendationCard[];
      selectedIds: Set<string>;
      expandedIds: Set<string>;
      onQueryChange: (query: string) => void;
      onModelChange: (id: string) => void;
      onModelDownload: (model: Model, reachable: boolean) => void;
      onConsent: () => void;
      onSearch: (provider: ExternalProvider) => void;
      onToggleSelected: (id: string) => void;
      onToggleEvidence: (id: string) => void;
      onFileSelected: () => void;
      onRevisePlan?: () => void;
      onDismiss: () => void;
    };
  };
}
