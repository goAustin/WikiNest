// Headless E2E for the gap research OpenCLI launch path. It uses the real API/UI
// with a stub OpenCLI binary so the test is deterministic and key-free.

import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

let failures = 0;
function check(label: string, cond: boolean): void {
  process.stdout.write(`${cond ? "  ok  " : "FAIL  "}${label}\n`);
  if (!cond) failures++;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("could not allocate a port"));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForHttp(url: string, label: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await fetch(url);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error(`${label} did not come up at ${url}`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

interface OpenCliLogEntry {
  args: string[];
  envWindow?: string;
  refocusUrl?: string;
}

function parseOpenCliLogEntry(line: string): OpenCliLogEntry {
  const raw = JSON.parse(line) as unknown;
  if (Array.isArray(raw)) return { args: raw };
  if (raw && typeof raw === "object" && Array.isArray((raw as { args?: unknown }).args)) {
    const envWindow = (raw as { envWindow?: unknown }).envWindow;
    const refocusUrl = (raw as { refocusUrl?: unknown }).refocusUrl;
    return {
      args: (raw as { args: string[] }).args,
      ...(typeof envWindow === "string" ? { envWindow } : {}),
      ...(typeof refocusUrl === "string" ? { refocusUrl } : {}),
    };
  }
  throw new Error("invalid OpenCLI log entry");
}

async function loggedEntries(logPath: string): Promise<OpenCliLogEntry[]> {
  try {
    const lines = (await readFile(logPath, "utf8")).trim().split(/\r?\n/).filter(Boolean);
    return lines.map(parseOpenCliLogEntry);
  } catch {
    return [];
  }
}

async function waitForLoggedArgs(logPath: string, pred: (entry: OpenCliLogEntry) => boolean, timeoutMs = 10_000): Promise<OpenCliLogEntry | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      for (const entry of await loggedEntries(logPath)) if (pred(entry)) return entry;
    } catch {
      // The stub creates the log on first invocation.
    }
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function main(): Promise<void> {
  const tmp = await mkdtemp(join(tmpdir(), "llm-wiki-gap-e2e-"));
  const ws = join(tmp, "workspace");
  const stubPath = join(tmp, "opencli-stub.mjs");
  const logPath = join(tmp, "opencli-args.jsonl");
  const apiPort = await freePort();
  const uiPort = await freePort();
  const uiUrl = `http://localhost:${uiPort}`;

  await writeFile(stubPath, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(process.env.OPENCLI_ARGS_LOG, JSON.stringify({ args, envWindow: process.env.OPENCLI_WINDOW, refocusUrl: process.env.LLM_WIKI_REFOCUS_URL }) + "\\n");
if (args[0] === "--version") {
  process.stdout.write("opencli-stub 1.0.0\\n");
  process.exit(0);
}
if (args[0] === "doctor" || args.includes("--help")) process.exit(0);
if (args[0] === "reddit" && args[1] === "search") {
  process.stdout.write("[]\\n");
  process.exit(0);
}
if (args[0] === "google" && args[1] === "search") {
  process.stdout.write("[]\\n");
  process.exit(0);
}
process.stderr.write("unexpected opencli args: " + args.join(" ") + "\\n");
process.exit(1);
`, "utf8");
  await chmod(stubPath, 0o755);

  const vault = join(ws, "topics", "default");
  await cp(join(REPO, "seed"), vault, { recursive: true });
  await writeFile(
    join(vault, "wiki", "index.md"),
    "# Gap Research E2E\n\n- [[plans/Jongno Dinner Plan]]\n",
    "utf8",
  );
  await mkdir(join(vault, "wiki", "plans"), { recursive: true });
  await writeFile(
    join(vault, "wiki", "plans", "Jongno Dinner Plan.md"),
    "# Jongno Dinner Plan\n\n## Day 1 - Jongno\n\n> **Gap:** No dinner venue recorded for Day 1 in Jongno\n",
    "utf8",
  );

  process.env.WIKI_WORKSPACE = ws;
  process.env.API_PORT = String(apiPort);
  process.env.OPENCLI_BIN = stubPath;
  process.env.OPENCLI_ARGS_LOG = logPath;
  process.env.OPENCLI_WINDOW = "foreground";
  process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "test-anthropic-key";
  process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-openai-key";

  let server: { close: () => void } | undefined;
  let vite: ChildProcess | undefined;
  let browser: Browser | undefined;

  try {
    const { startServer } = await import("../src/api/server.js");
    server = await startServer(apiPort);

    vite = spawn(join(REPO, "ui", "node_modules", ".bin", "vite"), ["--port", String(uiPort), "--strictPort"], {
      cwd: join(REPO, "ui"),
      env: { ...process.env, VITE_API_URL: `http://localhost:${apiPort}` },
      stdio: "ignore",
    });
    await waitForHttp(uiUrl, "Vite dev server");

    browser = await chromium.launch({ headless: true });
    const page: Page = await browser.newPage();
    const consoleErrors: string[] = [];
    page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));

    await page.goto(uiUrl);
    await page.getByRole("button", { name: /Jongno Dinner Plan/i }).click();
    await page.getByRole("button", { name: /Research this gap/i }).click();
    await page.getByText("Research LLM").waitFor();
    const researchModelLabel = page.locator(".gap-model-head b");
    check("gap research displays the active research model", (await researchModelLabel.textContent()) === "Claude Sonnet 4.6");
    await page.getByRole("button", { name: /GPT-4o mini/i }).click();
    check("gap research switches LLMs in one click", (await researchModelLabel.textContent()) === "GPT-4o mini");
    await page.getByLabel("Search query").fill("Ikseon-dong dinner");
    await page.getByRole("button", { name: /Enable external search/i }).waitFor();
    await page.waitForTimeout(500);
    check("research click waits for consent before launching OpenCLI", (await loggedEntries(logPath)).length === 0);
    await page.getByRole("button", { name: /Enable external search/i }).click();
    await page.getByRole("button", { name: /Reddit/i }).waitFor();
    await page.getByRole("button", { name: /Xiaohongshu/i }).waitFor();
    await page.getByRole("button", { name: /Bilibili/i }).waitFor();
    await page.waitForTimeout(500);
    const capabilityEntries = await loggedEntries(logPath);
    check("gap research shows new OpenCLI providers", await page.getByRole("button", { name: /Xiaohongshu/i }).isVisible() && await page.getByRole("button", { name: /Bilibili/i }).isVisible());
    check("enable external search does not run OpenCLI doctor", capabilityEntries.every((entry) => entry.args[0] !== "doctor"));
    check("enable external search only checks non-browser OpenCLI metadata", capabilityEntries.length > 0 && capabilityEntries.every((entry) => entry.args[0] === "--version" || entry.args.includes("--help")));
    await page.getByRole("button", { name: /Reddit/i }).click();

    const search = await waitForLoggedArgs(logPath, (entry) => entry.args[0] === "reddit" && entry.args[1] === "search" && !entry.args.includes("--help"));
    check("gap research launches OpenCLI reddit search", !!search);
    check("gap research sends the edited query", search?.args[2] === "Ikseon-dong dinner");
    check("OpenCLI search passes a background browser window flag", !!search && search.args.slice(-2).join(" ") === "--window background");
    check("OpenCLI search forces the background window environment", search?.envWindow === "background");
    check("OpenCLI search receives the LLM-Wiki refocus URL", search?.refocusUrl === uiUrl);
    check("no console errors during the gap research run", consoleErrors.length === 0);
    if (consoleErrors.length) consoleErrors.forEach((e) => process.stdout.write(`      console: ${e}\n`));
  } finally {
    await browser?.close();
    vite?.kill("SIGTERM");
    server?.close();
    await rm(tmp, { recursive: true, force: true });
  }

  process.stdout.write(`\n${failures === 0 ? "Gap research E2E passed." : `${failures} step(s) FAILED.`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
