// Phase 3.1 — thin local transport over the core API (api/core.ts). Node's built-in
// http, no framework (matching the repo's no-framework discipline). JSON for the
// read/undo/history ops; Server-Sent Events for the two streaming ops (query, ingest)
// and for fileAnswer. This is the *only* new structure the §4 boundary adds; the
// contract itself lives in core.ts and could be bound to Tauri/Electron IPC instead.

import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import * as core from "./core.js";
import { isExternalProvider } from "../external/opencli.js";
import type { ExternalProvider, RecommendationCard, StreamEvent } from "./types.js";

export const DEFAULT_PORT = Number(process.env.API_PORT ?? 8787);

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "content-length": Buffer.byteLength(json),
  });
  res.end(json);
}

// SSE keep-alive cadence. Emitting a periodic REAL `data:` frame (not a bare `:` comment)
// is what lets the server promptly notice a client disconnect during a long no-output
// phase — e.g. ingest's source-capture step, which streams no agent events yet. The dev
// proxy only surfaces a dropped client connection to the upstream when a data frame is
// forwarded onto the dead socket; a comment heartbeat is buffered and never trips it, so
// without this a cancel during "Reading the source" goes unnoticed and the ingest commits.
const SSE_PING_MS = 1000;

/** Open an SSE stream; returns a writer for `StreamEvent`s and a closer. Runs a
 *  keep-alive heartbeat so a disconnect is detected even while no real events flow. */
function openSse(res: ServerResponse): { emit: (e: StreamEvent) => void; close: () => void } {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
    "access-control-allow-origin": "*",
  });
  const emit = (e: StreamEvent): void => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(e)}\n\n`);
  };
  const ping = setInterval(() => emit({ kind: "ping" }), SSE_PING_MS);
  const stop = (): void => clearInterval(ping);
  res.on("close", stop);
  return { emit, close: () => { stop(); res.end(); } };
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

/** Read a raw (binary) request body into a Buffer, capped at `maxBytes`. */
async function readBuffer(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const c of req) {
    total += (c as Buffer).length;
    if (total > maxBytes) throw new Error(`upload exceeds the ${Math.round(maxBytes / 1e6)}MB limit`);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function requestOrigin(req: IncomingMessage): string | undefined {
  const origin = str(req.headers.origin);
  if (origin) return origin;
  const referer = str(req.headers.referer);
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return undefined;
  }
}

/** Which topic (workspace) a request targets; absent ⇒ the built-in `default` vault. */
function topicOf(v: unknown): string {
  return str(v) ?? "default";
}

// Conversation-history bounds: the server is the authoritative cap (the client also
// trims, but only as a courtesy). Answers can be long; questions are short.
const HISTORY_MAX_TURNS = 6;
const HISTORY_MAX_ANSWER_CHARS = 8000;

/** Validate the optional `history` body field; anything malformed ⇒ no history. */
function parseHistory(v: unknown): { q: string; a: string }[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((t) => ({ q: str((t as Record<string, unknown>)?.q), a: str((t as Record<string, unknown>)?.a) }))
    .filter((t): t is { q: string; a: string } => !!t.q && !!t.a)
    .map((t) => ({ q: t.q, a: t.a.slice(0, HISTORY_MAX_ANSWER_CHARS) }))
    .slice(-HISTORY_MAX_TURNS);
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname;
  const method = req.method ?? "GET";

  if (method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
    });
    res.end();
    return;
  }

  // ---- read paths (JSON) ----
  if (method === "GET" && path === "/api/pages") {
    return send(res, 200, await core.listPages(topicOf(url.searchParams.get("topic"))));
  }
  if (method === "GET" && path === "/api/page") {
    const p = str(url.searchParams.get("path"));
    if (!p) return send(res, 400, { error: "missing ?path" });
    const page = await core.getPage(topicOf(url.searchParams.get("topic")), p);
    return page ? send(res, 200, page) : send(res, 404, { error: "not found" });
  }
  if (method === "GET" && path === "/api/providers") {
    return send(res, 200, await core.listProviders());
  }
  if (method === "GET" && path === "/api/external/capabilities") {
    return send(res, 200, await core.externalCapabilities());
  }
  if (method === "POST" && path === "/api/external/search") {
    const body = await readJson(req);
    const provider = str(body.provider);
    const query = str(body.query);
    if (!provider || !query) return send(res, 400, { error: "missing provider or query" });
    if (!isExternalProvider(provider)) return send(res, 400, { error: "unsupported external provider" });
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    try {
      const rawContext = typeof body.context === "object" && body.context ? body.context as Record<string, unknown> : {};
      const context = {
        ...(str(rawContext.pagePath) ? { pagePath: str(rawContext.pagePath) } : {}),
        ...(str(rawContext.heading) ? { heading: str(rawContext.heading) } : {}),
        ...(str(rawContext.gapText) ? { gapText: str(rawContext.gapText) } : {}),
      };
      return send(res, 200, await core.externalSearch({
        topic: topicOf(body.topic),
        provider: provider as ExternalProvider,
        query,
        ...(Object.keys(context).length ? { context } : {}),
        ...(body.limit != null ? { limit: Number(body.limit) } : {}),
      }, { signal: controller.signal, model: str(body.model), refocusUrl: requestOrigin(req) }));
    } catch (err) {
      return send(res, 400, { error: (err as Error).message });
    }
  }
  if (method === "POST" && path === "/api/external/file") {
    const body = await readJson(req);
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    const { emit, close } = openSse(res);
    try {
      const provider = str(body.provider);
      const query = str(body.query);
      if (!provider || !query) {
        emit({ kind: "error", message: "missing provider or query" });
        return close();
      }
      if (!isExternalProvider(provider)) {
        emit({ kind: "error", message: "unsupported external provider" });
        return close();
      }
      const cards = Array.isArray(body.cards) ? body.cards : [];
      if (cards.length === 0) {
        emit({ kind: "error", message: "missing selected cards" });
        return close();
      }
      const rawContext = typeof body.context === "object" && body.context ? body.context as Record<string, unknown> : {};
      const context = {
        ...(str(rawContext.pagePath) ? { pagePath: str(rawContext.pagePath) } : {}),
        ...(str(rawContext.heading) ? { heading: str(rawContext.heading) } : {}),
        ...(str(rawContext.gapText) ? { gapText: str(rawContext.gapText) } : {}),
      };
      const result = await core.fileExternalResearch({
        topic: topicOf(body.topic),
        ...(str(body.topicName) ? { topicName: str(body.topicName) } : {}),
        provider: provider as ExternalProvider,
        query,
        ...(Object.keys(context).length ? { context } : {}),
        cards: cards as RecommendationCard[],
      }, {
        signal: controller.signal,
        model: str(body.model),
        onEvent: (event) => emit({ kind: "event", event }),
      });
      emit({ kind: "done", result });
    } catch (err) {
      emit({ kind: "error", message: (err as Error).message });
    }
    return close();
  }
  if (method === "GET" && path === "/api/ungeocoded") {
    return send(res, 200, await core.ungeocodedPlaces(topicOf(url.searchParams.get("topic"))));
  }
  // Download a skill-produced artifact (Phase 13) — the only binary route. The id is
  // the filename under the vault's artifacts/ dir (validated to one safe segment in
  // core); served as an attachment so the browser saves rather than renders it.
  if (method === "GET" && path === "/api/artifact") {
    const id = str(url.searchParams.get("id"));
    if (!id) return send(res, 400, { error: "missing ?id" });
    const abs = await core.artifactFile(topicOf(url.searchParams.get("topic")), id);
    if (!abs) return send(res, 404, { error: "not found" });
    const bytes = await readFile(abs);
    res.writeHead(200, {
      "content-type": id.endsWith(".xlsx")
        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : "application/octet-stream",
      "content-disposition": `attachment; filename="${id}"`,
      "access-control-allow-origin": "*",
      "content-length": bytes.length,
    });
    res.end(bytes);
    return;
  }

  if (method === "GET" && path === "/api/history") {
    const page = str(url.searchParams.get("page"));
    return send(res, 200, { commits: await core.history(topicOf(url.searchParams.get("topic")), page) });
  }
  if (method === "POST" && path === "/api/undo") {
    const body = await readJson(req);
    const oid = typeof body.oid === "string" && body.oid ? body.oid : undefined;
    return send(res, 200, await core.undo(topicOf(body.topic), oid));
  }

  // ---- collections (user's display-only page groupings; JSON, never streamed) ----
  if (method === "GET" && path === "/api/collections") {
    return send(res, 200, await core.listCollections(topicOf(url.searchParams.get("topic"))));
  }
  if (method === "POST" && path === "/api/collections") {
    const body = await readJson(req);
    const name = str(body.name);
    if (!name) return send(res, 400, { error: "missing name" });
    return send(res, 200, await core.createCollection(topicOf(body.topic), name));
  }
  if (method === "POST" && path === "/api/collections/rename") {
    const body = await readJson(req);
    const id = str(body.id);
    const name = str(body.name);
    if (!id || !name) return send(res, 400, { error: "missing id or name" });
    return send(res, 200, await core.renameCollection(topicOf(body.topic), id, name));
  }
  if (method === "POST" && path === "/api/collections/delete") {
    const body = await readJson(req);
    const id = str(body.id);
    if (!id) return send(res, 400, { error: "missing id" });
    return send(res, 200, await core.deleteCollection(topicOf(body.topic), id));
  }
  if (method === "POST" && path === "/api/collections/member") {
    const body = await readJson(req);
    const id = str(body.id);
    const p = str(body.path);
    const op = str(body.op);
    if (!id || !p) return send(res, 400, { error: "missing id or path" });
    if (op !== "add" && op !== "remove") return send(res, 400, { error: "op must be add|remove" });
    return send(res, 200, await core.setCollectionMember(topicOf(body.topic), id, p, op));
  }
  if (method === "POST" && path === "/api/collections/color") {
    const body = await readJson(req);
    const id = str(body.id);
    const color = str(body.color);
    if (!id || !color) return send(res, 400, { error: "missing id or color" });
    return send(res, 200, await core.setCollectionColor(topicOf(body.topic), id, color));
  }
  if (method === "POST" && path === "/api/collections/reorder") {
    const body = await readJson(req);
    const id = str(body.id);
    const dir = Number(body.dir);
    if (!id || !Number.isFinite(dir) || dir === 0) return send(res, 400, { error: "missing id or dir" });
    return send(res, 200, await core.reorderCollection(topicOf(body.topic), id, dir));
  }

  // ---- topics ----
  if (method === "GET" && path === "/api/topics") {
    return send(res, 200, await core.listTopics());
  }
  // Create: provision the vault eagerly with the user's KNOWLEDGE elements (the
  // page-type groups the sidebar shows).
  if (method === "POST" && path === "/api/topics") {
    const body = await readJson(req);
    const id = str(body.topic);
    if (!id) return send(res, 400, { error: "missing topic" });
    const elements = Array.isArray(body.elements)
      ? (body.elements as { label?: unknown; rule?: unknown }[]).map((e) => {
          const rule = str(e?.rule);
          return { label: str(e?.label) ?? "", ...(rule ? { rule } : {}) };
        })
      : [];
    return send(res, 200, await core.createTopic(id, elements));
  }
  // Delete a whole workspace vault — irreversible; `default` is protected.
  if (method === "POST" && path === "/api/topics/delete") {
    const body = await readJson(req);
    const id = str(body.topic);
    if (!id) return send(res, 400, { error: "missing topic" });
    return send(res, 200, await core.deleteTopic(id));
  }

  // Rename a raw/ source — one undoable commit; references in wiki pages follow.
  if (method === "POST" && path === "/api/source/rename") {
    const body = await readJson(req);
    const p = str(body.path);
    const name = str(body.name);
    if (!p || !name) return send(res, 400, { error: "missing path or name" });
    return send(res, 200, await core.renameSource(topicOf(body.topic), p, name));
  }

  // Render a plan to a styled .xlsx via the travel-planner builder. The client sends
  // the builder spec it derived from the open plan page; the script run here is fixed
  // (not client-chosen), so this is a scoped export, not a general skill-runner. The
  // produced file is fetched back through /api/artifact.
  if (method === "POST" && path === "/api/export-plan") {
    const body = await readJson(req);
    const spec = body.spec;
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      return send(res, 400, { error: "spec must be a JSON object" });
    }
    const filename = str(body.filename) ?? "plan.xlsx";
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    const artifact = await core.exportPlan(topicOf(body.topic), spec as Record<string, unknown>, filename, {
      signal: controller.signal,
    });
    return send(res, 200, artifact);
  }

  // Stage uploaded file bytes (drag/drop or picker) to a temp path, then the client
  // feeds that path to /api/ingest. Filename rides in ?name=; body is the raw bytes.
  if (method === "POST" && path === "/api/upload") {
    const name = str(url.searchParams.get("name")) ?? "upload";
    const bytes = await readBuffer(req, MAX_UPLOAD_BYTES);
    if (!bytes.length) return send(res, 400, { error: "empty upload" });
    return send(res, 200, await core.saveUpload(name, bytes));
  }

  // ---- streaming paths (SSE) ----
  if (method === "POST" && path === "/api/query") {
    const body = await readJson(req);
    const question = str(body.question);
    if (!question) return send(res, 400, { error: "missing question" });
    const controller = new AbortController();
    // Detect a client disconnect (cancel / navigate away) → stop the model. Listen on
    // `res`, NOT `req`: the request body is already fully read above, and Node won't emit
    // 'close' on a consumed request when the connection later drops — only `res` sees it.
    res.on("close", () => controller.abort());
    const { emit, close } = openSse(res);
    try {
      const result = await core.query(topicOf(body.topic), question, {
        model: str(body.model),
        signal: controller.signal,
        history: parseHistory(body.history),
        ...(body.mode === "plan" ? { mode: "plan" as const } : {}),
        onDelta: (text) => emit({ kind: "delta", text }),
      });
      emit({ kind: "done", result });
    } catch (err) {
      emit({ kind: "error", message: (err as Error).message });
    }
    return close();
  }

  // Switch an existing topic's page-type schema — streams the re-categorization
  // agent op (Phase 7). One undoable commit, like ingest / file-answer.
  if (method === "POST" && path === "/api/topics/schema") {
    const body = await readJson(req);
    const template = str(body.template);
    const controller = new AbortController();
    res.on("close", () => controller.abort()); // see /api/query — `res`, not `req`
    const { emit, close } = openSse(res);
    try {
      if (!template) {
        emit({ kind: "error", message: "missing template" });
        return close();
      }
      const result = await core.switchSchema(topicOf(body.topic), template, {
        signal: controller.signal,
        model: str(body.model),
        onEvent: (event) => emit({ kind: "event", event }),
      });
      emit({ kind: "done", result });
    } catch (err) {
      emit({ kind: "error", message: (err as Error).message });
    }
    return close();
  }

  // Backfill coordinates onto the topic's ungeocoded place pages — streams the agent
  // op (Phase 10). One undoable commit, like ingest / file-answer; the page list is
  // recomputed server-side.
  if (method === "POST" && path === "/api/geocode") {
    const body = await readJson(req);
    const controller = new AbortController();
    res.on("close", () => controller.abort()); // see /api/query — `res`, not `req`
    const { emit, close } = openSse(res);
    try {
      const result = await core.geocodePlaces(topicOf(body.topic), {
        signal: controller.signal,
        model: str(body.model),
        onEvent: (event) => emit({ kind: "event", event }),
      });
      emit({ kind: "done", result });
    } catch (err) {
      emit({ kind: "error", message: (err as Error).message });
    }
    return close();
  }

  if (method === "POST" && (path === "/api/ingest" || path === "/api/file-answer")) {
    const body = await readJson(req);
    const controller = new AbortController();
    // Cancel → abort the in-flight op (the server turns it into an atomic rollback).
    // Must be `res`, not `req`: the body is already consumed, so a later client
    // disconnect only surfaces as `res` 'close' (see /api/query above).
    res.on("close", () => controller.abort());
    const { emit, close } = openSse(res);
    try {
      if (path === "/api/ingest") {
        // Accept either a single `source` (back-compat) or `sources: string[]` for a
        // multi-file batch ingested as one logical source.
        let sources: string[];
        if (Array.isArray(body.sources)) {
          sources = (body.sources as unknown[]).map((s) => str(s)).filter((s): s is string => !!s);
        } else {
          sources = [];
        }
        if (sources.length === 0) {
          const single = str(body.source);
          if (!single) {
            emit({ kind: "error", message: "missing source" });
            return close();
          }
          sources = [single];
        }
        const result = await core.ingest(topicOf(body.topic), sources, {
          signal: controller.signal,
          model: str(body.model),
          onEvent: (event) => emit({ kind: "event", event }),
        });
        emit({ kind: "done", result });
      } else {
        const question = str(body.question);
        const answer = str(body.answer);
        if (!question || !answer) {
          emit({ kind: "error", message: "missing question or answer" });
          return close();
        }
        const result = await core.fileAnswer(topicOf(body.topic), question, answer, {
          signal: controller.signal,
          model: str(body.model),
          ...(body.mode === "plan" ? { mode: "plan" as const } : {}),
          onEvent: (event) => emit({ kind: "event", event }),
        });
        emit({ kind: "done", result });
      }
    } catch (err) {
      emit({ kind: "error", message: (err as Error).message });
    }
    return close();
  }

  send(res, 404, { error: `no route for ${method} ${path}` });
}

/** Start the API server. Returns the listening http.Server. */
export function startServer(port: number = DEFAULT_PORT): Promise<Server> {
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) send(res, 500, { error: (err as Error).message });
      else res.end();
    });
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}
