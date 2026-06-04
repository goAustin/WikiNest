// Phase 2.2 — ingest. Capture one source into the immutable `raw/` store, then let
// the agent fold it into the wiki (summary + entity/concept pages + index + log) as a
// single committed operation. `.md`/`.txt` files are read verbatim; everything else —
// local files (PDF/Office/images/audio/CSV/…) and http(s) URLs — is converted to
// markdown via the markitdown Python seam (ARCHITECTURE §3.5, src/ingest/convert.ts).

import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { convertToMarkdown } from "../ingest/convert.js";
import { FileState } from "../agent/fileState.js";
import type { AgentEvent } from "../agent/loop.js";
import { userText } from "../agent/messages.js";
import type { ToolContext } from "../agent/tools/types.js";
import { ensureRepo } from "../git/repo.js";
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

/** Fetch/copy the source into `raw/` as immutable markdown; return its path + text. */
async function captureSource(
  root: string,
  source: string,
  signal: AbortSignal,
): Promise<{ rawRel: string; text: string }> {
  await mkdir(join(root, "raw"), { recursive: true });

  let filename: string;
  let text: string;

  if (isUrl(source)) {
    text = await convertToMarkdown(source, { signal });
    const url = new URL(source);
    filename = `${slugify(`${url.hostname} ${url.pathname}`)}.md`;
  } else {
    const ext = extname(source).toLowerCase();
    if (ext === ".md" || ext === ".txt") {
      // Plain text / markdown need no conversion — read verbatim (and don't round-trip
      // markdown through a converter).
      text = await readFile(source, "utf8");
      filename = basename(source);
    } else {
      // Any other format (PDF, Office, images, audio, HTML, CSV/JSON/XML, …) → markitdown.
      text = await convertToMarkdown(resolve(source), { signal });
      filename = `${slugify(basename(source, extname(source)))}.md`;
    }
  }

  const rawRel = join("raw", filename);
  if (await exists(join(root, rawRel))) {
    throw new Error(`A source already exists at ${rawRel}; raw/ is immutable. Remove it first to re-ingest.`);
  }
  await writeFile(join(root, rawRel), text, "utf8");
  return { rawRel, text };
}

/**
 * Ingest `source` into the wiki as one atomic, reversible operation. The captured
 * `raw/` file is part of that atomicity: it lands in the ingest commit on success, or
 * is removed on rollback / no-op so a failed ingest leaves nothing behind.
 */
export async function ingest(args: IngestArgs): Promise<IngestResult> {
  const root = args.workspaceRoot ?? workspaceRoot();
  const repo = await ensureRepo(root);

  const { rawRel, text } = await captureSource(root, args.source, args.signal);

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
      systemPrompt: ingestSystemPrompt(),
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
    await rm(join(root, rawRel), { force: true });
    throw err;
  }

  // If nothing was committed (rollback or no-op), don't leave the source behind.
  if (!result.committed) await rm(join(root, rawRel), { force: true });

  return { ...result, rawPath: rawRel };
}
