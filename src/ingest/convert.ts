// Ingest seam (ARCHITECTURE §3.5): convert one source — local file or http(s) URL — to
// markdown by shelling out to markitdown (`convert.py`) in the project venv. Coarse and
// stateless: path/URL in, markdown string out. The TS core owns all wiki/git/commit logic;
// this module only runs the converter and surfaces failures as thrown errors so a bad
// conversion rolls the ingest back instead of committing an empty/garbage source.

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** The markitdown converter, shipped next to this module. */
const SCRIPT = join(here, "convert.py");
/** The PyMuPDF PDF extractor (text + lossless embedded images), next to this module. */
const PDF_SCRIPT = join(here, "pdf_extract.py");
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
 * Run a Python converter subprocess that writes markdown to stdout, and resolve with
 * that text. Rejects on a missing interpreter, conversion failure (non-zero exit),
 * empty output, timeout, or abort. Shared by the markitdown and PyMuPDF routes — only
 * the script + args and the human-facing `label` differ.
 */
function runPython(args: string[], source: string, label: string, opts: ConvertOptions): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(PYTHON_BIN, args, { signal: opts.signal, timeout: TIMEOUT_MS });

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
              "to create the venv and install the converter deps, or set PYTHON_BIN.",
          ),
        );
      } else {
        reject(new Error(`Failed to run the ${label} converter: ${e.message}`));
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
      const hint = /No module named|ModuleNotFoundError|not importable/.test(stderr)
        ? ` — ${label} not available; run \`pnpm ingest:setup\`.`
        : "";
      reject(new Error(`${label} failed to convert ${source} (exit ${code}).${hint}\n${stderr}`));
    });
  });
}

/**
 * Convert one local path or http(s) URL to markdown via markitdown. Resolves with the
 * markdown text; rejects on a missing interpreter, conversion failure, empty output,
 * timeout, or abort.
 */
export function convertToMarkdown(source: string, opts: ConvertOptions): Promise<string> {
  return runPython([SCRIPT, source], source, "markitdown", opts);
}

/**
 * Extract a PDF to markdown via PyMuPDF: text interleaved with lossless embedded images.
 * Image files are written under `assetsDir`; the returned markdown links them with
 * `linkPrefix` (a POSIX path relative to the `.md` in raw/, e.g. `assets/<slug>`).
 * Rejects on a scanned/text-less PDF (no extractable text), failure, timeout, or abort.
 */
export function extractPdf(
  source: string,
  assetsDir: string,
  linkPrefix: string,
  opts: ConvertOptions,
): Promise<string> {
  return runPython([PDF_SCRIPT, source, assetsDir, linkPrefix], source, "PyMuPDF", opts);
}
