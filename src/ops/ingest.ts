// Phase 2.2 — ingest. Capture one source into the immutable `raw/` store, then let
// the agent fold it into the wiki (summary + entity/concept pages + index + log) as a
// single committed operation. An "intelligent router" (classifySource) picks the best
// extraction per source type: `.md`/`.txt` read verbatim; PDFs via PyMuPDF (text +
// LOSSLESS embedded images, interleaved); screenshots/images via a vision-model OCR
// pass; everything else (Office/audio/CSV/HTML) + http(s) URLs via markitdown
// (ARCHITECTURE §3.5, src/ingest/convert.ts). Extracted images land under raw/assets/
// (llm-wiki.md attachment convention) and are linked inline.

import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { convertToMarkdown, extractPdf } from "../ingest/convert.js";
import { imageMediaType, ocrImage } from "../ingest/ocrImage.js";
import { assertModelCan, assertModelConfigured } from "../model/validate.js";
import { FileState } from "../agent/fileState.js";
import type { AgentEvent } from "../agent/loop.js";
import { userText } from "../agent/messages.js";
import type { ToolContext } from "../agent/tools/types.js";
import { ensureRepo } from "../git/repo.js";
import { readSchema } from "../api/schema.js";
import { slugify } from "../search/tokenize.js";
import { workspaceRoot } from "../workspace.js";
import { ingestSystemPrompt } from "./prompts.js";
import { runOperation, type OperationResult } from "./runOperation.js";

export interface IngestArgs {
  /** Local path to a `.md`/`.txt` file, or an http(s) URL. */
  source: string;
  workspaceRoot?: string;
  onEvent?: (event: AgentEvent) => void;
  signal: AbortSignal;
  model?: string;
}

export interface IngestResult extends OperationResult {
  /** The `raw/` path the source was captured to (relative to the workspace). */
  rawPath: string;
}

function isUrl(s: string): boolean {
  return /^https?:\/\//i.test(s);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Which extraction method a source gets routed to. */
type Route = "url" | "text" | "pdf" | "image" | "other";

/**
 * Pick the optimal extractor for a source. URL wins first (a remote `.pdf`/`.png` must
 * still be fetched+converted, not read from disk). Then by extension: PDFs and
 * vision-API-supported images (png/jpg/jpeg/webp/gif) get dedicated routes; `.md`/`.txt`
 * are verbatim; everything else (incl. bmp/tiff/svg, which vision APIs reject) →
 * markitdown.
 */
function classifySource(source: string): Route {
  if (isUrl(source)) return "url";
  const ext = extname(source).toLowerCase();
  if (ext === ".md" || ext === ".txt") return "text";
  if (ext === ".pdf") return "pdf";
  if (imageMediaType(source)) return "image";
  return "other";
}

/**
 * Capture the source into `raw/` as immutable markdown, routed by type. PDF/image routes
 * also extract image assets under `raw/assets/<slug>/`. Returns the raw path, the assets
 * path (if any, for atomic cleanup), and the markdown text. Self-cleaning: on any failure
 * it removes its own partial outputs so a failed capture leaves nothing behind.
 */
async function captureSource(
  root: string,
  source: string,
  model: string | undefined,
  signal: AbortSignal,
): Promise<{ rawRel: string; assetsRel?: string; text: string }> {
  await mkdir(join(root, "raw"), { recursive: true });
  const route = classifySource(source);

  // Resolve the destination name + assets slug UP FRONT, so a collision is rejected
  // before any extraction writes image files to disk.
  let filename: string;
  let slug: string | undefined;
  if (route === "url") {
    const url = new URL(source);
    filename = `${slugify(`${url.hostname} ${url.pathname}`)}.md`;
  } else if (route === "text") {
    filename = basename(source);
  } else {
    slug = slugify(basename(source, extname(source)));
    filename = `${slug}.md`;
  }

  const rawRel = join("raw", filename);
  if (await exists(join(root, rawRel))) {
    throw new Error(`A source already exists at ${rawRel}; raw/ is immutable. Remove it first to re-ingest.`);
  }
  const assetsRel = slug && (route === "pdf" || route === "image") ? join("raw", "assets", slug) : undefined;
  if (assetsRel && (await exists(join(root, assetsRel)))) {
    throw new Error(`An assets folder already exists at ${assetsRel}; remove it first to re-ingest.`);
  }

  try {
    let text: string;
    switch (route) {
      case "url":
        text = await convertToMarkdown(source, { signal });
        break;
      case "text":
        // Plain text / markdown need no conversion — read verbatim.
        text = await readFile(source, "utf8");
        break;
      case "pdf": {
        // Lossless embedded images + text, interleaved; images written under assetsRel.
        text = await extractPdf(resolve(source), join(root, assetsRel!), `assets/${slug}`, { signal });
        break;
      }
      case "image": {
        // Validate the model can see BEFORE the (paid) OCR call.
        assertModelConfigured(model);
        assertModelCan(model, "vision");
        const ocr = await ocrImage(resolve(source), { model, signal });
        // Keep the original image viewable: copy it into assets, link it atop the OCR.
        const imgName = basename(source);
        await mkdir(join(root, assetsRel!), { recursive: true });
        await copyFile(resolve(source), join(root, assetsRel!, imgName));
        text = `![](assets/${slug}/${imgName})\n\n${ocr}`;
        break;
      }
      default:
        // Office/audio/CSV/HTML/… (and bmp/tiff/svg) → markitdown.
        text = await convertToMarkdown(resolve(source), { signal });
    }

    await writeFile(join(root, rawRel), text, "utf8");
    return { rawRel, ...(assetsRel ? { assetsRel } : {}), text };
  } catch (err) {
    // Leave nothing behind on a failed capture (the ingest() try/catch wraps only
    // runOperation, so capture-time partials must be cleaned here).
    await rm(join(root, rawRel), { force: true });
    if (assetsRel) await rm(join(root, assetsRel), { recursive: true, force: true });
    throw err;
  }
}

/**
 * Ingest `source` into the wiki as one atomic, reversible operation. The captured
 * `raw/` file is part of that atomicity: it lands in the ingest commit on success, or
 * is removed on rollback / no-op so a failed ingest leaves nothing behind.
 */
export async function ingest(args: IngestArgs): Promise<IngestResult> {
  const root = args.workspaceRoot ?? workspaceRoot();
  const repo = await ensureRepo(root);

  const { rawRel, assetsRel, text } = await captureSource(root, args.source, args.model, args.signal);

  // Remove the captured source (and any extracted image assets) — used on rollback / no-op
  // / unexpected throw to keep ingest atomic, leaving nothing behind.
  const dropCapture = async (): Promise<void> => {
    await rm(join(root, rawRel), { force: true });
    if (assetsRel) await rm(join(root, assetsRel), { recursive: true, force: true });
  };

  const ctx: ToolContext = { root, fileState: new FileState(), writesAllowed: true };
  const seed = userText(
    `A new source has been saved to \`${rawRel}\`. Ingest it into the wiki, following your workflow.\n\n` +
      `--- SOURCE (${rawRel}) ---\n${text}\n--- END SOURCE ---`,
  );

  let result: OperationResult;
  try {
    result = await runOperation({
      repo,
      ctx,
      systemPrompt: ingestSystemPrompt({ types: (await readSchema(root)).types }),
      seedMessages: [seed],
      commitMessage: (written) =>
        `ingest: ${basename(rawRel, extname(rawRel))}\n\n` +
        [rawRel, ...written].map((p) => `- ${p}`).join("\n"),
      onEvent: args.onEvent,
      signal: args.signal,
      model: args.model,
    });
  } catch (err) {
    // Keep ingest atomic even on an unexpected throw — don't leave an orphan source.
    await dropCapture();
    throw err;
  }

  // If nothing was committed (rollback or no-op), don't leave the source behind.
  if (!result.committed) await dropCapture();

  return { ...result, rawPath: rawRel };
}
