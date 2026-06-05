// Phase 3.1 — thin local transport over the core API (api/core.ts). Node's built-in
// http, no framework (matching the repo's no-framework discipline). JSON for the
// read/undo/history ops; Server-Sent Events for the two streaming ops (query, ingest)
// and for fileAnswer. This is the *only* new structure the §4 boundary adds; the
// contract itself lives in core.ts and could be bound to Tauri/Electron IPC instead.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import * as core from "./core.js";
import type { StreamEvent } from "./types.js";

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

/** Open an SSE stream; returns a writer for `StreamEvent`s and a closer. */
function openSse(res: ServerResponse): { emit: (e: StreamEvent) => void; close: () => void } {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
    "access-control-allow-origin": "*",
  });
  return {
    emit: (e) => res.write(`data: ${JSON.stringify(e)}\n\n`),
    close: () => res.end(),
  };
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

/** Which topic (workspace) a request targets; absent ⇒ the built-in `default` vault. */
function topicOf(v: unknown): string {
  return str(v) ?? "default";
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
  if (method === "GET" && path === "/api/history") {
    const page = str(url.searchParams.get("page"));
    return send(res, 200, { commits: await core.history(topicOf(url.searchParams.get("topic")), page) });
  }
  if (method === "POST" && path === "/api/undo") {
    const body = await readJson(req);
    return send(res, 200, await core.undo(topicOf(body.topic)));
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
    req.on("close", () => controller.abort()); // browser navigated away → stop the model
    const { emit, close } = openSse(res);
    try {
      const result = await core.query(topicOf(body.topic), question, {
        model: str(body.model),
        signal: controller.signal,
        onDelta: (text) => emit({ kind: "delta", text }),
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
    req.on("close", () => controller.abort());
    const { emit, close } = openSse(res);
    try {
      if (path === "/api/ingest") {
        const source = str(body.source);
        if (!source) {
          emit({ kind: "error", message: "missing source" });
          return close();
        }
        const result = await core.ingest(topicOf(body.topic), source, {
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
