import { execFile } from "node:child_process";
import type {
  ExternalCapabilitiesResult,
  ExternalProvider,
  ExternalProviderCapability,
  ExternalSearchRequest,
  ExternalSearchResponse,
  ExternalSearchResult,
} from "../api/types.js";
import { synthesizeRecommendationCards } from "./synthesis.js";

const OPENCLI_BIN = process.env.OPENCLI_BIN?.trim() || "opencli";
const TIMEOUT_MS = 5_000;
const MAX_OUTPUT = 32_000;
const MAX_RESULTS = 10;
const BACKGROUND_WINDOW_ARGS = ["--window", "background"];
const OPENCLI_INSTALL_GUIDANCE =
  "Install OpenCLI with `npm install -g @jackwener/opencli` (requires Node.js >= 20), install the Browser Bridge extension, run `opencli doctor`, then restart the server.";
const OPENCLI_ENV = {
  ...process.env,
  OPENCLI_WINDOW: "background",
};

const EXTERNAL_PROVIDER_COMMANDS = {
  reddit: { label: "Reddit", command: "reddit" },
  google: { label: "Google", command: "google" },
  xiaohongshu: { label: "Xiaohongshu", command: "xiaohongshu" },
  bilibili: { label: "Bilibili", command: "bilibili" },
} as const satisfies Record<ExternalProvider, { label: string; command: string }>;

export const SUPPORTED_EXTERNAL_PROVIDERS = Object.keys(EXTERNAL_PROVIDER_COMMANDS) as ExternalProvider[];

export function isExternalProvider(provider: string): provider is ExternalProvider {
  return (SUPPORTED_EXTERNAL_PROVIDERS as string[]).includes(provider);
}

function refocusLlmWiki(url: string | undefined): void {
  if (process.platform !== "darwin" || !url) return;
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return;
  }
  const prefix = `${target.origin}/`;
  const script = `
set targetPrefix to ${JSON.stringify(prefix)}
tell application "Google Chrome"
  repeat with w in windows
    set tabIndex to 1
    repeat with t in tabs of w
      if (URL of t) starts with targetPrefix then
        set active tab index of w to tabIndex
        set index of w to 1
        activate
        return
      end if
      set tabIndex to tabIndex + 1
    end repeat
  end repeat
end tell
`;
  execFile("/usr/bin/osascript", ["-e", script], { timeout: 2_000 }, () => {});
}

interface CommandResult {
  ok: boolean;
  missing: boolean;
  stdout: string;
  stderr: string;
  output: string;
  code?: string | number;
}

function runOpenCli(args: string[], opts: { signal?: AbortSignal; timeoutMs?: number; refocusUrl?: string } = {}): Promise<CommandResult> {
  return new Promise((resolve) => {
    const env = { ...OPENCLI_ENV, ...(opts.refocusUrl ? { LLM_WIKI_REFOCUS_URL: opts.refocusUrl } : {}) };
    const child = execFile(OPENCLI_BIN, args, { timeout: opts.timeoutMs ?? TIMEOUT_MS, maxBuffer: MAX_OUTPUT, signal: opts.signal, env }, (err, stdout, stderr) => {
      refocusLlmWiki(opts.refocusUrl);
      const output = `${stdout ?? ""}${stderr ?? ""}`.trim();
      if (!err) {
        resolve({ ok: true, missing: false, stdout: stdout ?? "", stderr: stderr ?? "", output });
        return;
      }
      const e = err as NodeJS.ErrnoException & { code?: string | number; killed?: boolean };
      resolve({ ok: false, missing: e.code === "ENOENT", stdout: stdout ?? "", stderr: stderr ?? "", output: output || e.message, code: e.code });
    });
    if (opts.refocusUrl) {
      for (const delay of [250, 900, 1_800]) {
        const timer = setTimeout(() => refocusLlmWiki(opts.refocusUrl), delay);
        timer.unref?.();
      }
    }
    child.on("spawn", () => refocusLlmWiki(opts.refocusUrl));
  });
}

function shortReason(output: string): string {
  const first = output.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return first ? first.slice(0, 240) : "command unavailable";
}

async function providerCapability(id: ExternalProvider, label: string, args: string[]): Promise<ExternalProviderCapability | null> {
  const result = await runOpenCli(args);
  if (result.missing) return null;
  if (!result.ok) return null;
  return { id, label, available: true };
}

export async function externalCapabilities(): Promise<ExternalCapabilitiesResult> {
  const version = await runOpenCli(["--version"]);
  if (version.missing) {
    return {
      installed: false,
      setupRequired: true,
      providers: [],
      message: `OpenCLI is not installed or not on PATH. ${OPENCLI_INSTALL_GUIDANCE}`,
    };
  }

  const found = await Promise.all(SUPPORTED_EXTERNAL_PROVIDERS.map((id) =>
    providerCapability(id, EXTERNAL_PROVIDER_COMMANDS[id].label, [EXTERNAL_PROVIDER_COMMANDS[id].command, "search", "--help"]),
  ));
  const providers = found.filter((p): p is ExternalProviderCapability => !!p);

  if (providers.length === 0) {
    return {
      installed: true,
      setupRequired: true,
      providers: [],
      message: "OpenCLI is installed, but no supported read-only search providers are available.",
    };
  }

  return {
    installed: true,
    setupRequired: false,
    providers,
    message: "OpenCLI external search is available for this session.",
  };
}

export interface OpenCliCommand {
  kind: "search" | "reddit-read";
  provider: ExternalProvider;
  args: string[];
  limit: number;
}

function assertSafeQuery(query: string): string {
  const q = query.trim();
  if (!q) throw new Error("query is required");
  if (q.length > 300) throw new Error("query is too long");
  if (/[\0\r\n]/.test(q)) throw new Error("query contains control characters");
  if (/[;`<>|]|&&|\|\||\$\(/.test(q)) throw new Error("query contains shell-like control syntax");
  return q;
}

function limitOf(limit: unknown): number {
  if (limit == null) return 5;
  const n = Number(limit);
  if (!Number.isInteger(n) || n < 1) throw new Error("limit must be a positive integer");
  return Math.min(n, MAX_RESULTS);
}

export function buildOpenCliSearchCommand(input: Pick<ExternalSearchRequest, "provider" | "query" | "limit">): OpenCliCommand {
  const query = assertSafeQuery(input.query);
  const limit = limitOf(input.limit);
  if (isExternalProvider(input.provider)) {
    const command = EXTERNAL_PROVIDER_COMMANDS[input.provider].command;
    return { kind: "search", provider: input.provider, limit, args: [command, "search", query, "--limit", String(limit), "-f", "json", ...BACKGROUND_WINDOW_ARGS] };
  }
  throw new Error("unsupported external provider");
}

export function buildOpenCliRedditReadCommand(postUrlOrId: string): OpenCliCommand {
  const target = assertSafeQuery(postUrlOrId);
  return { kind: "reddit-read", provider: "reddit", limit: 1, args: ["reddit", "read", target, "--depth", "2", "-f", "json", ...BACKGROUND_WINDOW_ARGS] };
}

function parseJson(stdout: string): unknown {
  const text = stdout.trim();
  if (!text) return [];
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    throw new Error(`OpenCLI returned non-JSON output: ${(err as Error).message}`);
  }
}

function firstString(...values: unknown[]): string | undefined {
  for (const v of values) if (typeof v === "string" && v.trim()) return v.trim();
  return undefined;
}

function firstNumber(...values: unknown[]): number | undefined {
  for (const v of values) {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function get(obj: Record<string, unknown>, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function asRows(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as Record<string, unknown>;
  for (const key of ["results", "items", "posts", "data", "rows", "children"]) {
    const val = obj[key];
    if (Array.isArray(val)) return val;
  }
  return [raw];
}

function sourceLabel(provider: ExternalProvider, obj: Record<string, unknown>): string | undefined {
  if (provider === "reddit") {
    const subreddit = firstString(obj.subreddit, obj.subreddit_name_prefixed, get(obj, "data.subreddit"));
    return subreddit ? (subreddit.startsWith("r/") ? subreddit : `r/${subreddit}`) : "Reddit";
  }
  return firstString(obj.displayLink, obj.source, obj.site, obj.domain) ?? EXTERNAL_PROVIDER_COMMANDS[provider].label;
}

function normalizeOne(provider: ExternalProvider, raw: unknown): ExternalSearchResult | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const data = (obj.data && typeof obj.data === "object" && !Array.isArray(obj.data)) ? obj.data as Record<string, unknown> : obj;
  const title = firstString(data.title, data.name, data.headline, data.text, data.body);
  const url = firstString(data.url, data.link, data.permalink, data.href, get(data, "post.url"));
  if (!title || !url) return null;
  const created = firstString(data.createdAt, data.created_at, data.publishedAt, data.published_at, data.date, data.timestamp) ??
    (firstNumber(data.created_utc, data.created) ? new Date(firstNumber(data.created_utc, data.created)! * 1000).toISOString() : undefined);
  return {
    provider,
    title,
    url: url.startsWith("/") && provider === "reddit" ? `https://www.reddit.com${url}` : url,
    ...(sourceLabel(provider, data) ? { sourceLabel: sourceLabel(provider, data) } : {}),
    ...(firstString(data.author, data.user, data.username, get(data, "author.name")) ? { author: firstString(data.author, data.user, data.username, get(data, "author.name")) } : {}),
    ...(firstNumber(data.score, data.ups, data.points, data.likes) != null ? { score: firstNumber(data.score, data.ups, data.points, data.likes) } : {}),
    ...(firstNumber(data.comments, data.num_comments, data.comment_count, data.replies) != null ? { comments: firstNumber(data.comments, data.num_comments, data.comment_count, data.replies) } : {}),
    ...(created ? { createdAt: created } : {}),
    ...(firstString(data.snippet, data.description, data.selftext, data.summary, data.content) ? { snippet: firstString(data.snippet, data.description, data.selftext, data.summary, data.content) } : {}),
    raw,
  };
}

export function normalizeOpenCliResults(provider: ExternalProvider, raw: unknown, limit: number = MAX_RESULTS): ExternalSearchResult[] {
  const out: ExternalSearchResult[] = [];
  for (const row of asRows(raw)) {
    const normalized = normalizeOne(provider, row);
    if (normalized) out.push(normalized);
    if (out.length >= limit) break;
  }
  return out;
}

async function runJsonCommand(command: OpenCliCommand, signal?: AbortSignal, refocusUrl?: string): Promise<unknown> {
  const result = await runOpenCli(command.args, { signal, timeoutMs: 15_000, refocusUrl });
  if (result.missing) throw new Error(`OpenCLI is not installed or not on PATH. ${OPENCLI_INSTALL_GUIDANCE}`);
  if (!result.ok) {
    if (result.code === 66) return [];
    throw new Error(`OpenCLI ${command.provider} ${command.kind} failed: ${shortReason(result.output)}`);
  }
  return parseJson(result.stdout);
}

export async function externalSearch(input: ExternalSearchRequest, opts: { signal?: AbortSignal; model?: string; refocusUrl?: string } = {}): Promise<ExternalSearchResponse> {
  const command = buildOpenCliSearchCommand(input);
  const raw = await runJsonCommand(command, opts.signal, opts.refocusUrl);
  const results = normalizeOpenCliResults(command.provider, raw, command.limit);
  try {
    const cards = await synthesizeRecommendationCards(input, results, opts);
    return { results, cards };
  } catch (err) {
    return {
      results,
      cards: [],
      synthesisError: (err as Error).message,
    };
  }
}

export async function externalRedditRead(postUrlOrId: string, opts: { signal?: AbortSignal } = {}): Promise<ExternalSearchResult[]> {
  const command = buildOpenCliRedditReadCommand(postUrlOrId);
  const raw = await runJsonCommand(command, opts.signal);
  return normalizeOpenCliResults("reddit", raw, 1);
}
