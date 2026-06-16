// Phase 3.1 — the Core↔UI API, transport-agnostic. Each function wraps the working
// core (ops + search + git) and returns a documented shape (api/types.ts). This
// module IS the §4 boundary; the HTTP server (api/server.ts) is just one transport
// over it — a Tauri/Electron shell could call these functions directly instead.
//
// Discipline preserved from the core: query is read-only; ingest/fileAnswer are the
// only mutators and each is one reversible commit; raw/ is immutable; the BM25 index
// is rebuilt by the ops themselves (and by undo here) so reads never see stale state.

import type { Dirent } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import type { AgentEvent } from "../agent/loop.js";
import { runAgentQuery } from "../agent/queryAgent.js";
import { ensureRepo, history as gitHistory, readFileAt, undoCommit, undoLast } from "../git/repo.js";
import { ingest as ingestOp } from "../ops/ingest.js";
import { fileAnswer as fileAnswerOp } from "../ops/fileAnswer.js";
import { geocodePlaces as geocodeOp } from "../ops/geocode.js";
import { hasValidCoords } from "../ops/coords.js";
import { renameSource as renameSourceOp } from "../ops/renameSource.js";
import { loadSkills, type ArtifactRef } from "../skills/registry.js";
import { runSkillScript } from "../skills/run.js";
import { artifactId } from "../agent/tools/skillRun.js";
import { KbIndex } from "../search/bm25.js";
import { runQuery, CANNOT_CONFIRM_MESSAGE, NOT_INDEXED_MESSAGE } from "../search/query.js";
import { rebuildIndex } from "../search/reindex.js";
import { DEFAULT_TOPIC, deleteTopicVault, ensureTopicVault, listTopicVaultIds } from "../workspace.js";
import { DEFAULT_MODEL, MODELS, modelById, PROVIDERS, probeLocal, type LocalProbe } from "../model/registry.js";
import { COLLECTION_COLORS, newCollectionId, readCollections, writeCollections } from "./collections.js";
import { readSchema, templateById, typesFromElements, writeSchema, type KnowledgeElement } from "./schema.js";
import { recategorize as recategorizeOp } from "../ops/recategorize.js";
import { externalCapabilities as openCliCapabilities, externalSearch as openCliSearch } from "../external/opencli.js";
import { revisePromptForExternalResearch, writeExternalResearchTranscript } from "../external/writeback.js";
import type {
  Collection,
  CollectionsResult,
  ExternalCapabilitiesResult,
  ExternalFileRequest,
  ExternalFileResult,
  ExternalSearchRequest,
  ExternalSearchResponse,
  HistoryEntry,
  IngestResultDto,
  MutationResult,
  PageContent,
  PageGroup,
  PageKind,
  PageSummary,
  ProvidersResult,
  QueryResult,
  QuerySource,
  QueryTurn,
  RenameSourceResult,
  TopicType,
  UndoResult,
  UploadResult,
} from "./types.js";

const MD = /\.md$/i;

/** Server-side topic vaults that already exist in the runtime workspace. */
export async function listTopics(): Promise<{ topics: { id: string }[] }> {
  return { topics: (await listTopicVaultIds()).map((id) => ({ id })) };
}

/** First `# Heading` text, else the filename without extension. */
function titleOf(rel: string, markdown: string): string {
  const m = markdown.match(/^#\s+(.+?)\s*$/m);
  if (m) return m[1].trim();
  const base = rel.split("/").pop() ?? rel;
  return base.replace(MD, "");
}

/** Classify a page from its path + body, against the topic's schema types (Phase 7). */
function classify(rel: string, markdown: string, typeIds: ReadonlySet<string>): { kind: PageKind; group: PageGroup } {
  const group: PageGroup = rel.startsWith("raw/") ? "raw" : "wiki";
  if (rel === "wiki/index.md") return { kind: "index", group };
  if (rel === "wiki/log.md") return { kind: "log", group };
  if (group === "raw") return { kind: "source", group };
  if (rel.startsWith("wiki/answers/")) return { kind: "answer", group };
  if (rel.startsWith("wiki/plans/")) return { kind: "plan", group };
  // The schema records page type as a `**Type:** Entity (…)` line in the body.
  const t = markdown.match(/^\*\*Type:\*\*\s*(\w+)/m)?.[1]?.toLowerCase();
  if (t && typeIds.has(t)) return { kind: t, group };
  if (t === "plan") return { kind: "plan", group }; // engine kind — a filed plan outside plans/
  return { kind: "page", group };
}

/** Recursively collect workspace-relative `.md` paths under `dir`. */
async function walkMarkdown(base: string, dir: string, out: string[]): Promise<void> {
  let entries: Dirent[];
  try {
    entries = (await readdir(join(base, dir), { withFileTypes: true })) as Dirent[];
  } catch {
    return; // directory absent (e.g. empty raw/) — nothing to list
  }
  for (const e of entries) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) await walkMarkdown(base, rel, out);
    else if (MD.test(e.name)) out.push(rel.split(sep).join("/"));
  }
}

/**
 * Catalog of every wiki page and raw source, for the browser, plus the topic's
 * schema types (the sidebar's knowledge groups derive from them). Reads no model.
 */
export async function listPages(topicId: string = DEFAULT_TOPIC): Promise<{ pages: PageSummary[]; types: TopicType[] }> {
  const dir = await ensureTopicVault(topicId);
  const { types } = await readSchema(dir);
  const typeIds = new Set(types.map((t) => t.id));
  const rels: string[] = [];
  await walkMarkdown(dir, "wiki", rels);
  await walkMarkdown(dir, "raw", rels);

  const pages: PageSummary[] = [];
  for (const rel of rels.sort()) {
    const markdown = await readFile(join(dir, rel), "utf8");
    const { kind, group } = classify(rel, markdown, typeIds);
    pages.push({ path: rel, title: titleOf(rel, markdown), kind, group });
  }
  return { pages, types };
}

/** A single page's content, or `null` if it does not exist / escapes the vault. */
export async function getPage(topicId: string, path: string): Promise<PageContent | null> {
  const dir = await ensureTopicVault(topicId);
  // Contain the read to the vault; reject traversal.
  const abs = join(dir, path);
  if (relative(dir, abs).startsWith("..")) return null;
  if (!MD.test(path)) return null;
  try {
    if (!(await stat(abs)).isFile()) return null;
  } catch {
    return null;
  }
  const markdown = await readFile(abs, "utf8");
  const { types } = await readSchema(dir);
  const { kind, group } = classify(path, markdown, new Set(types.map((t) => t.id)));
  return { path, title: titleOf(path, markdown), kind, group, markdown };
}

/**
 * The model picker's capability snapshot: every provider with whether its API key
 * is set (read from the server's env), the model lineup, and the default. Read-only;
 * never exposes the key values themselves.
 */
export async function listProviders(): Promise<ProvidersResult> {
  // Probe each keyless local provider (Ollama) once — is it up, and which models are
  // pulled — in parallel, so the picker isn't held up. Hosted providers report from
  // key presence alone (no network call → no false negatives on a slow link).
  const probes = new Map<string, LocalProbe>();
  await Promise.all(
    PROVIDERS.filter((p) => !p.envKey && p.baseURL).map(async (p) => {
      probes.set(p.id, await probeLocal(p));
    }),
  );

  const providers = PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    configured: p.envKey ? !!process.env[p.envKey] : (probes.get(p.id)?.reachable ?? false),
    ...(p.envKey ? { envKey: p.envKey } : {}),
    mono: p.mono,
    color: p.color,
  }));

  // Per-model availability for local models: ready only when the daemon is up AND the
  // model is downloaded. Hosted models leave `available` absent.
  const models = MODELS.map((m) =>
    m.local ? { ...m, available: probes.get(m.provider)?.ids.has(m.id) ?? false } : m,
  );

  return { providers, models, defaultModel: DEFAULT_MODEL };
}

/** Read-only OpenCLI capability snapshot for Phase 15 external gap research. */
export function externalCapabilities(): Promise<ExternalCapabilitiesResult> {
  return openCliCapabilities();
}

/** Read-only external search through the fixed OpenCLI allowlist. */
export function externalSearch(req: ExternalSearchRequest, opts: { signal?: AbortSignal; model?: string; refocusUrl?: string } = {}): Promise<ExternalSearchResponse> {
  return openCliSearch(req, opts);
}

/** File selected external recommendation cards through the normal ingest path. */
export async function fileExternalResearch(
  req: ExternalFileRequest,
  opts: IngestOpts,
): Promise<ExternalFileResult> {
  const staged = await writeExternalResearchTranscript(req);
  try {
    const result = await ingest(req.topic, [staged.path], opts);
    return {
      ...result,
      revisePrompt: revisePromptForExternalResearch(req),
    };
  } finally {
    await rm(dirname(staged.path), { recursive: true, force: true });
  }
}

/** Load the persisted BM25 index, rebuilding it on demand if absent. */
async function loadIndex(dir: string): Promise<KbIndex> {
  const indexPath = join(dir, ".kb", "index.json");
  const loaded = await KbIndex.load(indexPath);
  if (loaded) return loaded;
  await rebuildIndex(dir); // first run / not yet indexed — build so the UI never errors
  return (await KbIndex.load(indexPath)) ?? new KbIndex();
}

export interface QueryOpts {
  onDelta?: (text: string) => void;
  model?: string;
  signal?: AbortSignal;
  /** Prior completed exchanges in this conversation (oldest first). */
  history?: QueryTurn[];
  /** "plan" asks for a travel itinerary (Phase 6); always agent-routed, still read-only. */
  mode?: "plan";
}

const QUERY_TOP_K = 3; // matches runQuery's default top-k

/** Whole-word, case-insensitive: does the question name any of the user's collections? */
function mentionsCollection(question: string, names: string[]): boolean {
  return names.some((name) => {
    const esc = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return esc.length > 0 && new RegExp(`\\b${esc}\\b`, "i").test(question);
  });
}

/** The pages an agentic answer read, as query sources (skip the orientation/log files). */
function agentSources(readPaths: string[]): QuerySource[] {
  const seen = new Set<string>();
  const out: QuerySource[] = [];
  for (const p of readPaths) {
    if (!p.startsWith("wiki/") || p === "wiki/index.md" || p === "wiki/log.md" || seen.has(p)) continue;
    seen.add(p);
    out.push({ source: p });
  }
  return out;
}

/**
 * Answer `question` from the wiki. Read-only: never mutates the vault. Routes between the fast
 * BM25 path and the tool-using agent: a question that names a collection, carries conversation
 * history (a follow-up), or that BM25 can't match at all — goes to the agent (which can resolve
 * collections, follow links, and see the prior turns), but only if the model can use tools.
 * `grounded` is false for the BM25 short-circuits (not-indexed / refusal) and for an empty
 * agentic answer.
 */
export async function query(topicId: string, question: string, opts: QueryOpts = {}): Promise<QueryResult> {
  const dir = await ensureTopicVault(topicId);
  const index = await loadIndex(dir);

  // Empty index → keep the BM25 "not indexed" guidance (the agent has nothing to read either).
  if (index.sections.length > 0) {
    const history = opts.history ?? [];
    const names = (await readCollections(dir)).map((c) => c.name);
    const toolCapable = modelById(opts.model ?? DEFAULT_MODEL)?.tools !== false;
    // A follow-up (history present) always goes to the agent: BM25 retrieval is keyed on
    // the literal question text, so an elliptical follow-up ("compare them") can't be
    // served by it, and only the agent gets the seeded transcript. Plan mode is also
    // always agentic — an itinerary needs multi-page traversal, not one BM25 prompt.
    const goAgent =
      toolCapable &&
      (opts.mode === "plan" ||
        history.length > 0 ||
        mentionsCollection(question, names) ||
        index.search(question, QUERY_TOP_K).length === 0);

    if (goAgent) {
      const { answer, readPaths, artifacts } = await runAgentQuery(dir, question, {
        onDelta: opts.onDelta,
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(opts.mode ? { mode: opts.mode } : {}),
        collections: names,
        history,
      });
      const sources = agentSources(readPaths);
      return {
        answer,
        grounded: answer.trim() !== "" && sources.length > 0,
        sources,
        ...(artifacts.length ? { artifacts } : {}),
      };
    }
  }

  const { answer, sources } = await runQuery(index, question, {
    onDelta: opts.onDelta,
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const grounded = answer !== CANNOT_CONFIRM_MESSAGE && answer !== NOT_INDEXED_MESSAGE;
  return { answer, grounded, sources };
}

/**
 * Resolve a skill-produced download (Phase 13) to its absolute path. The id is the
 * filename under the vault's `artifacts/` dir; anything that isn't a single safe
 * path segment, or doesn't exist as a file, resolves to null — the route 404s.
 */
export async function artifactFile(topicId: string, id: string): Promise<string | null> {
  if (!id || /[/\\]/.test(id) || id.startsWith(".")) return null;
  const abs = join(await ensureTopicVault(topicId), "artifacts", id);
  try {
    return (await stat(abs)).isFile() ? abs : null;
  } catch {
    return null;
  }
}

/**
 * Render a plan to a styled .xlsx by running the travel-planner skill's bundled
 * builder (build_itinerary.py) on a caller-supplied spec, and return its download
 * id/name (under the vault's artifacts/ dir, like a plan-turn artifact). The script
 * name is fixed here — never caller-controlled — so this stays a purpose-scoped
 * export, not a general skill-runner. Throws if the skill isn't installed or the
 * builder fails (e.g. the Python venv is missing).
 */
export async function exportPlan(
  topicId: string,
  spec: Record<string, unknown>,
  filename: string,
  opts: { signal?: AbortSignal } = {},
): Promise<ArtifactRef> {
  const skill = (await loadSkills()).find((s) => s.name === "travel-planner");
  if (!skill) throw new Error("The travel-planner skill is not installed.");
  const scriptAbs = join(skill.dir, "scripts", "build_itinerary.py");

  const name = filename.replace(/[/\\]/g, "").trim() || "plan.xlsx";
  const id = artifactId(name);
  const outDir = join(await ensureTopicVault(topicId), "artifacts");
  await mkdir(outDir, { recursive: true });
  await runSkillScript(scriptAbs, JSON.stringify(spec), join(outDir, id), opts.signal ?? new AbortController().signal);
  return { id, name };
}

/** The new/updated wiki page worth navigating to after a mutation. */
function primaryPage(touched: string[]): string | undefined {
  const content = touched.filter((p) => p.startsWith("wiki/") && p !== "wiki/index.md" && p !== "wiki/log.md");
  // A filed artifact (plans/, answers/) beats a backlinked neighbor — touched is
  // alphabetical, so the subdirectory page would otherwise sort behind its backlinks.
  return content.find((p) => p.startsWith("wiki/plans/") || p.startsWith("wiki/answers/")) ?? content[0];
}

/**
 * Stage uploaded file bytes to a temp path so the normal `ingest` path can convert
 * them. Browsers can't hand the server a filesystem path, so dropped/chosen files
 * arrive as raw bytes; we write them to a unique temp dir (preserving the original
 * basename so `raw/` is named sensibly) and return that path. The file lives in the OS
 * temp dir — ephemeral staging, not the vault. Reject path-traversal in the name.
 */
export async function saveUpload(filename: string, bytes: Buffer): Promise<UploadResult> {
  const safe = basename(filename ?? "").replace(/[/\\]/g, "").trim() || "upload";
  const dir = await mkdtemp(join(tmpdir(), "wikinest-upload-"));
  const abs = join(dir, safe);
  await writeFile(abs, bytes);
  return { path: abs };
}

export interface IngestOpts {
  onEvent?: (event: AgentEvent) => void;
  signal: AbortSignal;
  model?: string;
}

/**
 * Ingest one or more local paths or http(s) URLs as one reversible operation. A
 * multi-element array is one logical source split across N files (e.g. a long
 * screenshot captured in parts); the agent sees them together and integrates
 * them as a single source.
 */
export async function ingest(topicId: string, sources: string[], opts: IngestOpts): Promise<IngestResultDto> {
  const workspaceRoot = await ensureTopicVault(topicId);
  const r = await ingestOp({ sources, workspaceRoot, onEvent: opts.onEvent, signal: opts.signal, model: opts.model });
  return {
    committed: r.committed,
    oid: r.oid,
    touched: r.touched,
    terminal: r.terminal,
    rawPath: r.rawPaths[0],
    rawPaths: r.rawPaths,
    page: primaryPage(r.touched),
  };
}

export interface FileAnswerOpts {
  onEvent?: (event: AgentEvent) => void;
  signal: AbortSignal;
  model?: string;
  /** "plan" persists the answer as a `wiki/plans/` itinerary page (Phase 6). */
  mode?: "plan";
}

/** Persist an approved answer as a durable, linked page (reuses the ingest write path). */
export async function fileAnswer(
  topicId: string,
  question: string,
  answer: string,
  opts: FileAnswerOpts,
): Promise<MutationResult> {
  const workspaceRoot = await ensureTopicVault(topicId);
  const r = await fileAnswerOp({
    question,
    answer,
    workspaceRoot,
    onEvent: opts.onEvent,
    signal: opts.signal,
    model: opts.model,
    ...(opts.mode ? { mode: opts.mode } : {}),
  });
  return {
    committed: r.committed,
    oid: r.oid,
    touched: r.touched,
    terminal: r.terminal,
    page: primaryPage(r.touched),
  };
}

/**
 * Phase 10 — the place pages still missing a stored coordinate: pages whose schema
 * type declares `coords: true` but that carry no valid `**Coords:**` line. Empty for
 * vaults whose schema has no geo types (geo is a per-topic opt-in). This is what the
 * plan pane's "geocode" affordance counts; the backfill op below works through it.
 */
export async function ungeocodedPlaces(topicId: string): Promise<{ places: PageSummary[] }> {
  const dir = await ensureTopicVault(topicId);
  const { types } = await readSchema(dir);
  const coordIds = new Set(types.filter((t) => t.coords).map((t) => t.id));
  if (coordIds.size === 0) return { places: [] };

  const rels: string[] = [];
  await walkMarkdown(dir, "wiki", rels);
  const typeIds = new Set(types.map((t) => t.id));
  const places: PageSummary[] = [];
  for (const rel of rels.sort()) {
    const markdown = await readFile(join(dir, rel), "utf8");
    const { kind, group } = classify(rel, markdown, typeIds);
    if (!coordIds.has(kind) || hasValidCoords(markdown)) continue;
    places.push({ path: rel, title: titleOf(rel, markdown), kind, group });
  }
  return { places };
}

/**
 * Backfill coordinates onto every ungeocoded place page — one reversible agent
 * operation (the lazy half of Phase 9's ingest-time geocoding). The page list is
 * recomputed server-side so a stale client can't re-geocode pages that already
 * gained coords. `committed: false` with `terminal: "end_turn"` means the model
 * wasn't confident of any location (a legitimate no-op).
 */
export async function geocodePlaces(topicId: string, opts: IngestOpts): Promise<MutationResult> {
  const workspaceRoot = await ensureTopicVault(topicId);
  const { places } = await ungeocodedPlaces(topicId);
  const r = await geocodeOp({
    paths: places.map((p) => p.path),
    workspaceRoot,
    onEvent: opts.onEvent,
    signal: opts.signal,
    model: opts.model,
  });
  return { committed: r.committed, oid: r.oid, touched: r.touched, terminal: r.terminal, page: primaryPage(r.touched) };
}

/**
 * Rename a `raw/` source file — one undoable commit that moves the file and rewrites
 * old-path references in wiki pages (the source's content and assets are untouched).
 * Collection members pointing at the old path follow it (display-only metadata, kept
 * outside the commit like every collections.json edit).
 */
export async function renameSource(topicId: string, path: string, name: string): Promise<RenameSourceResult> {
  const dir = await ensureTopicVault(topicId);
  const r = await renameSourceOp({ workspaceRoot: dir, path, name });
  if (r.committed) {
    const collections = await readCollections(dir);
    let moved = false;
    for (const c of collections) {
      const i = c.members.indexOf(path);
      if (i !== -1) {
        c.members[i] = r.path;
        moved = true;
      }
    }
    if (moved) await writeCollections(dir, collections);
  }
  return r;
}

/**
 * Revert an operation (git-backed) and refresh the search index. Without `oid` (or
 * when it's the newest commit) the last operation is reset away; an older `oid` is
 * undone as an inverse commit that leaves files later operations changed alone.
 */
export async function undo(topicId: string = DEFAULT_TOPIC, oid?: string): Promise<UndoResult> {
  const repo = await ensureRepo(await ensureTopicVault(topicId));
  const undone = oid ? await undoCommit(repo, oid) : await undoLast(repo);
  if (undone && undone.touched.length > 0) await rebuildIndex(repo.dir); // keep queries consistent with the reverted tree
  return { undone };
}

/**
 * Phase 8 — count the renderable maps/pins in a page's ```map fences. Mirrors the UI
 * parser's validity rules (a map needs a region + ≥1 titled pin; malformed JSON renders
 * nothing), so history reports what the user actually sees. `raw` is the concatenated
 * fence payloads — comparing it across commits detects in-place edits (a moved pin)
 * that the counts alone would miss.
 */
const MAP_FENCE_RE = /```maps?[^\S\n]*\n([\s\S]*?)\n```/g;
function mapStats(md: string): { maps: number; pins: number; raw: string } {
  let maps = 0;
  let pins = 0;
  const raws: string[] = [];
  MAP_FENCE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MAP_FENCE_RE.exec(md))) {
    raws.push(m[1]);
    try {
      const parsed = JSON.parse(m[1]) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as { maps?: unknown })?.maps)
          ? ((parsed as { maps: unknown[] }).maps)
          : [parsed];
      for (const entry of arr) {
        const e = entry as { region?: unknown; pins?: unknown };
        if (!e || typeof e.region !== "string" || !Array.isArray(e.pins)) continue;
        const valid = e.pins.filter((p) => p && typeof (p as { title?: unknown }).title === "string");
        if (valid.length === 0) continue;
        maps += 1;
        pins += valid.length;
      }
    } catch {
      /* malformed fence renders nothing — counts as zero */
    }
  }
  return { maps, pins, raw: raws.join("\n\0\n") };
}

/** Operation history — whole-vault, or scoped to a single page. Newest first. */
export async function history(topicId: string, page?: string): Promise<HistoryEntry[]> {
  const repo = await ensureRepo(await ensureTopicVault(topicId));
  const commits = await gitHistory(repo, page);

  // Phase 8: itemize map edits on plan pages, so "what the agent changed" includes
  // the maps ("+2 maps · +7 pins"), not just which files were touched.
  const out: HistoryEntry[] = [];
  for (const c of commits) {
    const entry: HistoryEntry = { oid: c.oid, subject: c.subject, date: c.date, touched: c.touched };
    let before = { maps: 0, pins: 0, raw: "" };
    let after = { maps: 0, pins: 0, raw: "" };
    for (const path of c.touched) {
      if (!path.startsWith("wiki/plans/") || !path.endsWith(".md")) continue;
      const now = (await readFileAt(repo, c.oid, path)) ?? "";
      const was = c.parent ? ((await readFileAt(repo, c.parent, path)) ?? "") : "";
      if (!now.includes("```map") && !was.includes("```map")) continue;
      const a = mapStats(now);
      const b = mapStats(was);
      after = { maps: after.maps + a.maps, pins: after.pins + a.pins, raw: after.raw + a.raw };
      before = { maps: before.maps + b.maps, pins: before.pins + b.pins, raw: before.raw + b.raw };
    }
    if (after.raw !== before.raw) entry.maps = { maps: after.maps - before.maps, pins: after.pins - before.pins };
    out.push(entry);
  }
  return out;
}

/**
 * Permanently delete a topic and its whole vault (pages, raw sources, git history and
 * search index). Irreversible — there's no undo across this, unlike the per-operation
 * mutators. The built-in `default` topic can't be deleted (enforced in workspace.ts).
 */
export async function deleteTopic(topicId: string): Promise<{ deleted: boolean }> {
  await deleteTopicVault(topicId);
  return { deleted: true };
}

/**
 * Provision a topic's vault eagerly with the user's KNOWLEDGE elements — each becomes
 * a schema type (a sidebar Knowledge group); empty/absent ⇒ the default knowledge
 * taxonomy. An already-established vault (its git repo exists) keeps its schema
 * untouched — changing an existing topic's taxonomy is `switchSchema`, which
 * re-categorizes.
 */
export async function createTopic(topicId: string, elements: KnowledgeElement[] = []): Promise<{ types: TopicType[] }> {
  const dir = await ensureTopicVault(topicId);
  try {
    if ((await stat(join(dir, ".git"))).isDirectory()) return { types: (await readSchema(dir)).types };
  } catch {
    /* no repo yet — a fresh vault; the defined schema goes into its baseline */
  }
  const types = typesFromElements(elements) ?? templateById(undefined).types;
  await writeSchema(dir, { types });
  await ensureRepo(dir); // bake schema.json into the vault's baseline commit
  return { types };
}

export interface SwitchSchemaOpts {
  onEvent?: (event: AgentEvent) => void;
  signal: AbortSignal;
  model?: string;
}

/**
 * Switch an existing topic to a different template and re-categorize its pages —
 * one agent pass that re-types every knowledge page and rebuilds index.md, landing
 * with schema.json in a single undoable commit (the doc's one-time re-categorization).
 */
export async function switchSchema(topicId: string, template: string, opts: SwitchSchemaOpts): Promise<MutationResult> {
  const workspaceRoot = await ensureTopicVault(topicId);
  const r = await recategorizeOp({
    types: templateById(template).types,
    workspaceRoot,
    onEvent: opts.onEvent,
    signal: opts.signal,
    model: opts.model,
  });
  return { committed: r.committed, oid: r.oid, touched: r.touched, terminal: r.terminal };
}

// ---- Collections — the user's display-only page groupings (types.ts `Collection`) ----
// Persisted per-topic in `<vault>/collections.json`, gitignored (src/git/repo.ts) so they
// never enter operation history or undo. They REFERENCE pages by path; the pages, their
// `kind`, and the LLM's view of the vault are untouched. Storage is read-modify-write —
// fine for a single local user. A missing/corrupt file reads as empty (purely additive).

/**
 * The topic's collections, with members pruned to pages that still exist (a page the
 * agent later merged/renamed leaves a dead path — dropped on read, not auto-rerouted).
 * Pruning is display-only; the stored file is left as-is until the next edit rewrites it.
 */
export async function listCollections(topicId: string = DEFAULT_TOPIC): Promise<CollectionsResult> {
  const dir = await ensureTopicVault(topicId);
  const collections = await readCollections(dir);
  const { pages } = await listPages(topicId);
  const live = new Set(pages.map((p) => p.path));
  return { collections: collections.map((c) => ({ ...c, members: c.members.filter((m) => live.has(m)) })) };
}

/** Create an empty collection; returns the new row (the UI needs its id to add members). */
export async function createCollection(topicId: string, name: string): Promise<Collection> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("collection name is required");
  const dir = await ensureTopicVault(topicId);
  const collections = await readCollections(dir);
  const used = new Set(collections.map((c) => c.color));
  const color = COLLECTION_COLORS.find((h) => !used.has(h)) || COLLECTION_COLORS[collections.length % COLLECTION_COLORS.length];
  const created: Collection = { id: newCollectionId(), name: trimmed, color, members: [] };
  collections.push(created);
  await writeCollections(dir, collections);
  return created;
}

/** Set a collection's display mark colour (no-op if the id is unknown). */
export async function setCollectionColor(topicId: string, id: string, color: string): Promise<CollectionsResult> {
  const dir = await ensureTopicVault(topicId);
  const collections = await readCollections(dir);
  const col = collections.find((c) => c.id === id);
  if (col) col.color = color;
  await writeCollections(dir, collections);
  return listCollections(topicId);
}

/** Move a collection one slot up (dir<0) or down (dir>0) in the display order. */
export async function reorderCollection(topicId: string, id: string, dir: number): Promise<CollectionsResult> {
  const vault = await ensureTopicVault(topicId);
  const collections = await readCollections(vault);
  const i = collections.findIndex((c) => c.id === id);
  const j = i + (dir < 0 ? -1 : 1);
  if (i !== -1 && j >= 0 && j < collections.length) {
    [collections[i], collections[j]] = [collections[j], collections[i]];
    await writeCollections(vault, collections);
  }
  return listCollections(topicId);
}

/** Rename a collection (no-op if the id is unknown). Returns the refreshed listing. */
export async function renameCollection(topicId: string, id: string, name: string): Promise<CollectionsResult> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("collection name is required");
  const dir = await ensureTopicVault(topicId);
  const collections = await readCollections(dir);
  const col = collections.find((c) => c.id === id);
  if (col) col.name = trimmed;
  await writeCollections(dir, collections);
  return listCollections(topicId);
}

/** Delete a collection (the referenced pages are untouched). Returns the refreshed listing. */
export async function deleteCollection(topicId: string, id: string): Promise<CollectionsResult> {
  const dir = await ensureTopicVault(topicId);
  const collections = (await readCollections(dir)).filter((c) => c.id !== id);
  await writeCollections(dir, collections);
  return listCollections(topicId);
}

/** Add/remove a page reference in one collection (idempotent). Returns the refreshed listing. */
export async function setCollectionMember(
  topicId: string,
  id: string,
  path: string,
  op: "add" | "remove",
): Promise<CollectionsResult> {
  const dir = await ensureTopicVault(topicId);
  const collections = await readCollections(dir);
  const col = collections.find((c) => c.id === id);
  if (col) {
    const has = col.members.includes(path);
    if (op === "add" && !has) col.members.push(path);
    else if (op === "remove" && has) col.members = col.members.filter((m) => m !== path);
  }
  await writeCollections(dir, collections);
  return listCollections(topicId);
}
