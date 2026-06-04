// Ingest seam (ARCHITECTURE §3.5): convert one source — local file or http(s) URL — to
// markdown by shelling out to markitdown (`convert.py`) in the project venv. Coarse and
// stateless: path/URL in, markdown string out. The TS core owns all wiki/git/commit logic;
// this module only runs the converter and surfaces failures as thrown errors so a bad
// conversion rolls the ingest back instead of committing an empty/garbage source.

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** The Python converter, shipped next to this module. */
const SCRIPT = join(here, "convert.py");
/** Repo root = two levels up (`src/ingest/` → repo); used to locate the project venv. */
const REPO_ROOT = join(here, "..", "..");
/** Default to the project venv's interpreter (created by `pnpm ingest:setup`); override with PYTHON_BIN. */
const PYTHON_BIN = process.env.PYTHON_BIN ?? join(REPO_ROOT, ".venv", "bin", "python");
/** Hard ceiling so a wedged converter (slow OCR/transcription, hung fetch) can't hang ingest forever. */
const TIMEOUT_MS = 5 * 60_000;

export interface ConvertOptions {
  /** The caller's abort signal (ingest wires SIGINT to it); aborting kills the subprocess. */
  signal: AbortSignal;
}

/**
 * Convert one local path or http(s) URL to markdown via markitdown. Resolves with the
 * markdown text; rejects on a missing interpreter, conversion failure, empty output,
 * timeout, or abort.
 */
export function convertToMarkdown(source: string, opts: ConvertOptions): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(PYTHON_BIN, [SCRIPT, source], {
      signal: opts.signal,
      timeout: TIMEOUT_MS,
    });

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (c: Buffer) => out.push(c));
    child.stderr?.on("data", (c: Buffer) => err.push(c));

    child.on("error", (e: NodeJS.ErrnoException) => {
      if (e.name === "AbortError") {
        reject(new Error(`Conversion of ${source} was cancelled.`));
      } else if (e.code === "ENOENT") {
        reject(
          new Error(
            `Python interpreter not found at "${PYTHON_BIN}" — run \`pnpm ingest:setup\` ` +
              "to create the venv and install markitdown, or set PYTHON_BIN.",
          ),
        );
      } else {
        reject(new Error(`Failed to run the markitdown converter: ${e.message}`));
      }
    });

    child.on("close", (code, sig) => {
      // Multibyte-safe: concatenate raw chunks and decode ONCE — a UTF-8 codepoint can
      // straddle a chunk boundary (common in non-ASCII PDFs/docx), so per-chunk decoding
      // would corrupt it.
      const stdout = Buffer.concat(out).toString("utf8");
      const stderr = Buffer.concat(err).toString("utf8").trim();

      if (code === 0) {
        resolve(stdout);
        return;
      }
      if (child.killed && sig) {
        // Killed by our `timeout` option or by the abort signal.
        reject(new Error(`Conversion of ${source} timed out or was cancelled (${sig}).`));
        return;
      }
      const hint = /No module named ['"]?markitdown|ModuleNotFoundError|not importable/.test(stderr)
        ? " — markitdown not available; run `pnpm ingest:setup`."
        : "";
      reject(new Error(`markitdown failed to convert ${source} (exit ${code}).${hint}\n${stderr}`));
    });
  });
}
