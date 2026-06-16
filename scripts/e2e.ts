// `pnpm e2e` — headless end-to-end test of the full stack, no Claude-in-Chrome
// extension required. This is the automated counterpart to the manual 5-step smoke
// test (memory: phase-3-status-and-e2e): it drives the *real* React UI in a headless
// Chromium against a live API server and a real model, exercising the same flow a
// person would: Add source → ask → File into wiki → hover preview → History/Undo.
//
// Unlike `pnpm check:api` (deterministic, key-free, boundary-only), this proves the
// product works through the browser DOM and the model round-trip. It therefore needs
// a real key (ANTHROPIC_API_KEY in .env — the default Anthropic provider) and is not
// CI-able as-is; it's a one-command local acceptance check.
//
// Isolation: a throwaway temp workspace seeded from seed/ (never the real workspace/),
// the API on a private port, and Vite dev on a private port proxying to it. Everything
// is torn down on exit.

import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const API_PORT = 8788; // private — avoids a dev `pnpm serve` on 8787
const UI_PORT = 5273; //  private — avoids a dev `cd ui && pnpm dev` on 5173
const UI_URL = `http://localhost:${UI_PORT}`;
const HEADED = process.argv.includes("--headed");
const MODEL_TIMEOUT = 120_000; // real model round-trips are slow; be generous

let failures = 0;
function check(label: string, cond: boolean): void {
  process.stdout.write(`${cond ? "  ok  " : "FAIL  "}${label}\n`);
  if (!cond) failures++;
}

/** Poll `url` until it answers (any HTTP status) or the deadline passes. */
async function waitForHttp(url: string, label: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await fetch(url);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error(`${label} did not come up at ${url} within ${timeoutMs}ms`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

/** Wait until `pred(count)` holds for the `.side-item` count (sidebar-driven asserts). */
async function waitForSideItems(page: Page, pred: (n: number) => boolean, timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const n = await page.locator(".side-item").count();
    if (pred(n)) return n;
    if (Date.now() > deadline) return n;
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function main(): Promise<void> {
  if (!process.env.ANTHROPIC_API_KEY) {
    process.stderr.write(
      "\nANTHROPIC_API_KEY is not set. This E2E drives the real default model.\n" +
        "Add it to a gitignored .env (see .env.example) and re-run `pnpm e2e`.\n",
    );
    process.exit(2);
  }

  // --- throwaway, seeded workspace (never the real one) ---
  const ws = await mkdtemp(join(tmpdir(), "wikinest-e2e-"));
  process.env.WIKI_WORKSPACE = ws;
  process.env.API_PORT = String(API_PORT);

  // A small local source to ingest in step 1 — the vault starts as the empty skeleton,
  // so this note is what the later steps query and link. A local .md path is one of the
  // core's supported inputs (no network needed). WIKI_WORKSPACE is the topics
  // *container*; the default topic's vault is provisioned at `ws/topics/default` on
  // first use.
  const srcDir = await mkdtemp(join(tmpdir(), "wikinest-e2e-src-"));
  const notePath = join(srcDir, "note.md");
  await writeFile(
    notePath,
    "# Note on Ada Lovelace\n\nAda Lovelace is often described as the first computer programmer for her work on the Analytical Engine.\n",
    "utf8",
  );

  let server: { close: () => void } | undefined;
  let vite: ChildProcess | undefined;
  let browser: Browser | undefined;

  try {
    // --- start the API server on the seeded temp workspace ---
    const { startServer } = await import("../src/api/server.js");
    server = await startServer(API_PORT);
    process.stdout.write(`API on :${API_PORT} (workspace ${ws})\n`);

    // --- start Vite dev for the real UI, proxying /api to our test server ---
    vite = spawn(join(REPO, "ui", "node_modules", ".bin", "vite"), ["--port", String(UI_PORT), "--strictPort"], {
      cwd: join(REPO, "ui"),
      env: { ...process.env, VITE_API_URL: `http://localhost:${API_PORT}` },
      stdio: "ignore",
    });
    await waitForHttp(UI_URL, "Vite dev server");
    process.stdout.write(`UI on ${UI_URL}\n\n`);

    // --- drive the real DOM ---
    browser = await chromium.launch({ headless: !HEADED });
    const page: Page = await browser.newPage();
    const consoleErrors: string[] = [];
    page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));

    await page.goto(UI_URL);
    try {
      await page.waitForSelector(".side-item", { timeout: 15_000 });
    } catch (e) {
      const probe = await page.evaluate(async () => {
        try {
          const r = await fetch("/api/pages");
          return `GET /api/pages -> ${r.status}; body: ${(await r.text()).slice(0, 200)}`;
        } catch (err) {
          return `fetch /api/pages threw: ${String(err)}`;
        }
      });
      process.stderr.write(`\n[diag] ${probe}\n[diag] console: ${JSON.stringify(consoleErrors)}\n`);
      throw e;
    }
    const baselinePages = await page.locator(".side-item").count();
    check("app loads with the skeleton catalog (index page)", baselinePages > 0);

    // 1) Add source — ingest a local file; modal reaches "done" with touched pages.
    // The vault starts as the empty skeleton (no demo pages), so ingest comes first
    // and gives every later step something to query, link, and undo.
    await page.click(".foot-btn.primary"); // sidebar "Add source"
    await page.waitForSelector(".modal .dropzone");
    await page.fill(".modal .chat-input input", notePath);
    await page.press(".modal .chat-input input", "Enter");
    await page.waitForSelector(".touched-item", { timeout: MODEL_TIMEOUT });
    const touched = await page.locator(".touched-item").count();
    check("ingest integrates the source and reports touched pages", touched > 0);
    await page.click(".modal .btn.primary"); // Done
    await page.waitForSelector(".modal", { state: "detached" });
    const afterIngest = await waitForSideItems(page, (n) => n > baselinePages, 15_000);
    check("ingested pages appear in the sidebar", afterIngest > baselinePages);

    // 2) Ask — streamed, grounded answer with a Sources list, grounded in the pages
    // the ingest just created.
    await page.fill(".askbar input", "Why is Ada Lovelace described as the first computer programmer?");
    await page.press(".askbar input", "Enter");
    await page.waitForSelector(".sources-box", { timeout: MODEL_TIMEOUT });
    const answer = (await page.locator(".a-block .a-text").first().innerText()).trim();
    check("query streams a non-empty grounded answer", answer.length > 0);
    check("answer shows a Sources list", await page.locator(".sources-head").isVisible());
    check("answer offers the File-into-wiki action", await page.locator(".btn-file").isVisible());

    // 3) File into wiki — the action completes and reports a coherent outcome.
    // Filing is model-judged: it either commits a new page ("Filed into wiki") or, if
    // the answer adds nothing the wiki doesn't already cover, legitimately no-ops
    // ("Not filed …") — both are correct per the op's contract. Only a hard error
    // ("Filing failed …") is a real failure.
    const beforeFile = await page.locator(".side-item").count();
    await page.click(".btn-file");
    await page.waitForSelector(".toast", { timeout: MODEL_TIMEOUT });
    const fileToast = (await page.locator(".toast").innerText()).trim();
    const filedNew = /filed into wiki/i.test(fileToast);
    const legitNoop = /not filed/i.test(fileToast);
    check("filing completes without error", filedNew || legitNoop);
    process.stdout.write(`      filing: "${fileToast}"\n`);
    if (filedNew) {
      const afterFile = await waitForSideItems(page, (n) => n > beforeFile, MODEL_TIMEOUT);
      check("filed answer appears as a new sidebar page", afterFile > beforeFile);
    }
    await page.waitForSelector(".toast", { state: "detached", timeout: 6_000 }).catch(() => {});

    // 4) Hover a wikilink — preview card appears. Done BEFORE undo, while the
    // ingested pages and their links still exist (the skeleton index has none).
    const home = page.locator(".side-group .side-item").first();
    await home.click();
    await page.waitForSelector(".wlink, .idx-card", { timeout: 15_000 });
    await page.locator(".wlink, .idx-card").first().hover();
    await page.waitForSelector(".preview", { timeout: 5_000 });
    check("hovering a wikilink shows a preview card", await page.locator(".preview .pv-title").isVisible());

    // 5) History → Undo — revert every committed op (newest first) back to baseline.
    let undos = 0;
    for (let i = 0; i < 6; i++) {
      if ((await page.locator(".side-item").count()) <= baselinePages) break;
      await page.locator('[title="History & undo"]').first().click();
      await page.waitForSelector(".hist-item");
      const undoBtn = page.locator(".hist-undo");
      if (!(await undoBtn.count())) {
        await page.keyboard.press("Escape");
        break;
      }
      await undoBtn.first().click();
      await page.waitForSelector(".toast", { timeout: MODEL_TIMEOUT });
      if (/reverted/i.test(await page.locator(".toast").innerText())) undos++;
      await page.waitForSelector(".toast", { state: "detached", timeout: 6_000 }).catch(() => {});
    }
    check("undo reverts the committed operations", undos >= 1);
    const afterUndo = await waitForSideItems(page, (n) => n === baselinePages, 15_000);
    check("undo restores the baseline page count", afterUndo === baselinePages);

    check("no console errors during the run", consoleErrors.length === 0);
    if (consoleErrors.length) consoleErrors.forEach((e) => process.stdout.write(`      console: ${e}\n`));
  } finally {
    await browser?.close();
    vite?.kill("SIGTERM");
    server?.close();
    await rm(ws, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }

  process.stdout.write(`\n${failures === 0 ? "E2E passed — all steps green." : `${failures} step(s) FAILED.`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
