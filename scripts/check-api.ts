// `pnpm check:api` — deterministic validation of the Phase 3.1 Core↔UI boundary.
// Mirrors scripts/check-git.ts: no test framework, no model/API key, a throwaway
// temp workspace. Proves every §4 operation is callable *across the HTTP transport*
// and returns the documented shape. The model-backed ops (query/ingest/fileAnswer)
// are validated at the boundary via their input-validation contract — the model
// round-trip itself is exercised manually / through the UI, not here (keeps this
// check deterministic and key-free, like check-git).

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failures = 0;
function check(label: string, cond: boolean): void {
  process.stdout.write(`${cond ? "  ok  " : "FAIL  "}${label}\n`);
  if (!cond) failures++;
}

/** Read an SSE response body fully into its parsed `data:` events. */
async function readSse(res: Response): Promise<Array<Record<string, unknown>>> {
  const text = await res.text();
  return text
    .split("\n\n")
    .map((b) => b.replace(/^data: /, "").trim())
    .filter(Boolean)
    .map((d) => JSON.parse(d) as Record<string, unknown>);
}

async function main(): Promise<void> {
  const ws = await mkdtemp(join(tmpdir(), "wikinest-api-"));
  process.env.WIKI_WORKSPACE = ws;
  process.env.OPENCLI_BIN = join(ws, "missing-opencli");

  // Import after WIKI_WORKSPACE is set so the server resolves the temp vault.
  const { startServer } = await import("../src/api/server.js");
  const port = 8799;
  const base = `http://localhost:${port}`;
  const server = await startServer(port);

  try {
    // --- listPages: catalog with correct classification ---
    // First call provisions the skeleton vault; then drop in a typed page so the
    // schema-driven classification is exercised (the skeleton ships no content pages).
    await fetch(`${base}/api/pages`);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(ws, "topics", "default", "wiki", "Ada Lovelace.md"), "# Ada Lovelace\n\n**Type:** Entity\n\nWrote the first published algorithm.\n", "utf8");
    const pagesRes = await fetch(`${base}/api/pages`);
    const { pages } = (await pagesRes.json()) as { pages: Array<Record<string, string>> };
    check("GET /api/pages → 200", pagesRes.status === 200);
    check("listPages returns a non-empty array", Array.isArray(pages) && pages.length > 0);
    const index = pages.find((p) => p.path === "wiki/index.md");
    check('index.md classified kind="index"', index?.kind === "index");
    const ada = pages.find((p) => p.path === "wiki/Ada Lovelace.md");
    check('"Ada Lovelace" classified kind="entity"', ada?.kind === "entity");
    check("pages carry a derived title", ada?.title === "Ada Lovelace");

    // --- topics: existing server vaults are discoverable by the UI ---
    const topicsRes = await fetch(`${base}/api/topics`);
    const topics = (await topicsRes.json()) as { topics: Array<Record<string, string>> };
    check("GET /api/topics → 200", topicsRes.status === 200);
    check("listTopics includes default vault", topics.topics.some((t) => t.id === "default"));

    // --- getPage: content + traversal containment ---
    const pageRes = await fetch(`${base}/api/page?path=${encodeURIComponent("wiki/index.md")}`);
    const page = (await pageRes.json()) as Record<string, unknown>;
    check("GET /api/page → 200", pageRes.status === 200);
    check("getPage returns markdown", typeof page.markdown === "string" && (page.markdown as string).includes("# Index"));
    check('getPage title = "Index"', page.title === "Index");
    const missingRes = await fetch(`${base}/api/page?path=${encodeURIComponent("wiki/nope.md")}`);
    check("getPage missing → 404", missingRes.status === 404);
    const escapeRes = await fetch(`${base}/api/page?path=${encodeURIComponent("../../etc/passwd")}`);
    check("getPage traversal → 404 (vault-contained)", escapeRes.status === 404);
    const noParamRes = await fetch(`${base}/api/page`);
    check("getPage no ?path → 400", noParamRes.status === 400);

    // --- external capabilities: missing OpenCLI is setup guidance, not a crash ---
    const externalRes = await fetch(`${base}/api/external/capabilities`);
    const external = (await externalRes.json()) as Record<string, unknown>;
    check("GET /api/external/capabilities → 200", externalRes.status === 200);
    check("missing OpenCLI returns setupRequired", external.installed === false && external.setupRequired === true);
    check("missing OpenCLI returns no providers", Array.isArray(external.providers) && external.providers.length === 0);
    check("missing OpenCLI returns npm setup guidance", String(external.message).includes("npm install -g @jackwener/opencli"));
    const externalFileBad = await fetch(`${base}/api/external/file`, {
      method: "POST",
      body: JSON.stringify({ provider: "reddit", query: "Jongno dinner" }),
    });
    const externalFileEvents = await readSse(externalFileBad);
    check(
      "POST /api/external/file missing cards → SSE error event",
      externalFileEvents.some((e) => e.kind === "error" && /cards/i.test(String(e.message))),
    );

    // --- history: baseline commit exists, documented shape ---
    const histRes = await fetch(`${base}/api/history`);
    const { commits } = (await histRes.json()) as { commits: Array<Record<string, unknown>> };
    check("GET /api/history → 200", histRes.status === 200);
    check("history has ≥1 commit (baseline)", commits.length >= 1);
    const c0 = commits[0];
    check(
      "history entry shape {oid,subject,date,touched[]}",
      typeof c0?.oid === "string" &&
        typeof c0?.subject === "string" &&
        typeof c0?.date === "string" &&
        Array.isArray(c0?.touched),
    );

    // --- undo: nothing to undo on a fresh baseline ---
    const undoRes = await fetch(`${base}/api/undo`, { method: "POST" });
    const undo = (await undoRes.json()) as { undone: unknown };
    check("POST /api/undo → 200", undoRes.status === 200);
    check("undo on baseline → { undone: null }", undo.undone === null);

    // --- query: input-validation contract (no model round-trip) ---
    const qBad = await fetch(`${base}/api/query`, { method: "POST", body: JSON.stringify({}) });
    check("POST /api/query missing question → 400", qBad.status === 400);

    // --- ingest / fileAnswer: SSE error envelope on bad input ---
    const ingBad = await fetch(`${base}/api/ingest`, { method: "POST", body: JSON.stringify({}) });
    const ingEvents = await readSse(ingBad);
    check(
      "POST /api/ingest missing source → SSE error event",
      ingEvents.some((e) => e.kind === "error" && /source/i.test(String(e.message))),
    );
    const fileBad = await fetch(`${base}/api/file-answer`, { method: "POST", body: JSON.stringify({ question: "q" }) });
    const fileEvents = await readSse(fileBad);
    check(
      "POST /api/file-answer missing answer → SSE error event",
      fileEvents.some((e) => e.kind === "error"),
    );

    // --- unknown route ---
    const nope = await fetch(`${base}/api/nope`);
    check("unknown route → 404", nope.status === 404);
  } finally {
    server.close();
    await rm(ws, { recursive: true, force: true });
  }

  process.stdout.write(`\n${failures === 0 ? "All boundary checks passed." : `${failures} check(s) FAILED.`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
