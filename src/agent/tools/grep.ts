// task_grep — content search. Read-only, concurrency-safe. Prefers ripgrep
// (`rg`) for speed and shells out to it threaded with the abort signal. If no rg
// binary is on PATH (e.g. it isn't installed), it transparently falls back to a
// built-in line scanner so search still works — at the cost of speed on large
// trees. Set RG_PATH to point at a specific ripgrep binary.

import { spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { resolveInRoot } from "./paths.js";
import type { Tool, ToolContext } from "./types.js";

interface GrepInput {
  pattern: string;
  path?: string;
}

function parse(input: unknown): GrepInput | null {
  if (typeof input !== "object" || input === null) return null;
  const { pattern, path } = input as Record<string, unknown>;
  if (typeof pattern !== "string") return null;
  if (path !== undefined && typeof path !== "string") return null;
  return { pattern, path };
}

const RG_BIN = process.env.RG_PATH ?? "rg";
const IGNORE_DIRS = new Set([".git", "node_modules", "dist", ".cache"]);
const MAX_MATCHES = 200;

interface RgResult {
  stdout: string;
  stderr: string;
  code: number | null;
  notFound: boolean;
}

function runRg(args: string[], cwd: string, signal: AbortSignal): Promise<RgResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(RG_BIN, args, { cwd, signal });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => {
      const notFound = (err as NodeJS.ErrnoException).code === "ENOENT";
      resolvePromise({ stdout, stderr: notFound ? "" : err.message, code: null, notFound });
    });
    child.on("close", (code) => resolvePromise({ stdout, stderr, code, notFound: false }));
  });
}

/** Recursively collect file paths under `absScope`, skipping ignored dirs. */
async function collectFiles(absScope: string, signal: AbortSignal): Promise<string[]> {
  const out: string[] = [];
  const s = await stat(absScope);
  if (s.isFile()) return [absScope];

  const walk = async (dir: string): Promise<void> => {
    if (signal.aborted) return;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (signal.aborted) return;
      // Skip hidden entries to mirror ripgrep's default (which ignores dotfiles).
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name)) continue;
        await walk(join(dir, entry.name));
      } else if (entry.isFile()) {
        out.push(join(dir, entry.name));
      }
    }
  };
  await walk(absScope);
  return out;
}

/** JS fallback: scan files line-by-line for the pattern (rg-style output). */
async function jsGrep(
  pattern: string,
  absScope: string,
  root: string,
  signal: AbortSignal,
): Promise<{ content: string; isError: boolean }> {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch (err) {
    return { content: `Invalid pattern: ${(err as Error).message}`, isError: true };
  }

  const files = await collectFiles(absScope, signal);
  const lines: string[] = [];
  for (const file of files) {
    if (signal.aborted || lines.length >= MAX_MATCHES) break;
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch {
      continue; // unreadable / binary
    }
    if (text.includes("\u0000")) continue; // skip binary files
    const rel = relative(root, file);
    const fileLines = text.split("\n");
    for (let i = 0; i < fileLines.length; i++) {
      if (regex.test(fileLines[i])) {
        lines.push(`${rel}:${i + 1}:${fileLines[i]}`);
        if (lines.length >= MAX_MATCHES) break;
      }
    }
  }

  if (lines.length === 0) {
    return { content: `(no matches for /${pattern}/ in ${relative(root, absScope) || "."})`, isError: false };
  }
  const capped = lines.length >= MAX_MATCHES ? `\n… (truncated at ${MAX_MATCHES} matches)` : "";
  return { content: lines.join("\n") + capped, isError: false };
}

export const grepTool: Tool = {
  name: "task_grep",
  description:
    "Search file contents in the workspace. Returns matching lines prefixed with " +
    "file:line. Provide a regex `pattern` and optionally a `path` (file or directory) to scope it.",
  inputSchema: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Regular expression to search for." },
      path: { type: "string", description: "File or directory to scope the search to (optional; default: whole workspace)." },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  isReadOnly: true,
  isMutating: false,
  getPath: (input) => parse(input)?.path,

  async validateInput(input) {
    return parse(input)
      ? { valid: true }
      : { valid: false, message: "Expected { pattern: string, path?: string }." };
  },

  async checkPermissions() {
    return { behavior: "allow" };
  },

  async call(input: unknown, ctx: ToolContext, signal: AbortSignal) {
    const args = parse(input)!;

    let scopeRel = ".";
    let scopeAbs = resolve(ctx.root);
    if (args.path) {
      try {
        const r = resolveInRoot(ctx.root, args.path);
        scopeRel = r.rel;
        scopeAbs = r.abs;
      } catch (err) {
        return { content: (err as Error).message, isError: true };
      }
    }

    const rgArgs = ["--line-number", "--no-heading", "--color", "never", args.pattern, scopeRel];
    const { stdout, stderr, code, notFound } = await runRg(rgArgs, ctx.root, signal);

    if (notFound) {
      // No ripgrep binary — fall back to the built-in scanner.
      try {
        return await jsGrep(args.pattern, scopeAbs, resolve(ctx.root), signal);
      } catch (err) {
        return { content: `grep failed: ${(err as Error).message}`, isError: true };
      }
    }

    // rg exit codes: 0 = matches, 1 = no matches, 2 = error.
    if (code === 1) {
      return { content: `(no matches for /${args.pattern}/ in ${scopeRel})`, isError: false };
    }
    if (code === 2) {
      return { content: `grep error: ${stderr.trim() || "ripgrep returned an error"}`, isError: true };
    }
    // Cap output to match the JS fallback, so result volume doesn't depend on
    // whether ripgrep is installed and a broad pattern can't flood the context.
    const all = stdout.trimEnd();
    if (!all) return { content: "(no output)", isError: false };
    const rgLines = all.split("\n");
    if (rgLines.length > MAX_MATCHES) {
      return {
        content: `${rgLines.slice(0, MAX_MATCHES).join("\n")}\n… (truncated at ${MAX_MATCHES} matches)`,
        isError: false,
      };
    }
    return { content: all, isError: false };
  },
};
