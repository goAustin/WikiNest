// Phase 13 — the spec-in / file-out skill runner. The v1 host contract for skill
// scripts: accept `--spec <json-file> --out <artifact>` and write ONE file. The
// argv is always built HERE — the model supplies only a skill, a script name, and
// the spec JSON — so there is no model-controlled command line; the trust boundary
// is "scripts you installed", like an npm dependency. Same fixed-subprocess shape
// as the PDF converter (src/ingest/convert.ts).

import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** The project venv's interpreter (created by `pnpm ingest:setup`); override with PYTHON_BIN. */
const PYTHON_BIN = process.env.PYTHON_BIN ?? join(REPO_ROOT, ".venv", "bin", "python");
/** Builders render one file from a ready spec — generous, but a hung script can't wedge a plan turn. */
const TIMEOUT_MS = 60_000;

/**
 * Run one bundled skill script: `PYTHON_BIN <scriptAbs> --spec <tmp> --out <outAbs>`.
 * Resolves when the script exits 0 AND the output file exists; rejects with the
 * script's stderr otherwise. The spec is written to a temp file (cleaned up after)
 * so arbitrarily long JSON never hits argv limits.
 */
export async function runSkillScript(
  scriptAbs: string,
  spec: string,
  outAbs: string,
  signal: AbortSignal,
): Promise<void> {
  const tmp = await mkdtemp(join(tmpdir(), "llm-wiki-skill-"));
  const specPath = join(tmp, "spec.json");
  await writeFile(specPath, spec, "utf8");

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(PYTHON_BIN, [scriptAbs, "--spec", specPath, "--out", outAbs], {
        signal,
        timeout: TIMEOUT_MS,
      });

      const err: Buffer[] = [];
      child.stderr?.on("data", (c: Buffer) => err.push(c));

      child.on("error", (e: NodeJS.ErrnoException) => {
        if (e.name === "AbortError") reject(new Error("Skill run was cancelled."));
        else if (e.code === "ENOENT") {
          reject(
            new Error(
              `Python interpreter not found at "${PYTHON_BIN}" — run \`pnpm ingest:setup\` ` +
                "to create the venv and install the skill deps, or set PYTHON_BIN.",
            ),
          );
        } else reject(new Error(`Failed to run the skill script: ${e.message}`));
      });

      child.on("close", (code, sig) => {
        const stderr = Buffer.concat(err).toString("utf8").trim();
        if (code === 0) return resolve();
        if (child.killed && sig) return reject(new Error(`Skill script timed out or was cancelled (${sig}).`));
        const hint = /No module named|ModuleNotFoundError/.test(stderr)
          ? " — a Python dependency is missing; run `pnpm ingest:setup`."
          : "";
        reject(new Error(`Skill script failed (exit ${code}).${hint}\n${stderr}`));
      });
    });

    // Exit 0 with no file would otherwise surface later as a broken download.
    await stat(outAbs).catch(() => {
      throw new Error("Skill script exited 0 but produced no output file.");
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
