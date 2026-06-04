// `pnpm ingest:setup` — provision the Python side of the ingest seam (ARCHITECTURE §3.5).
// Idempotent: creates the project `.venv` if absent, then installs the pinned markitdown
// deps (src/ingest/requirements.txt) into it. The TS converter (src/ingest/convert.ts)
// spawns `.venv/bin/python`; this script populates exactly that interpreter, so install
// and runtime can never diverge. Set PYTHON_BIN to install into your own interpreter
// instead (the venv is then skipped) — matching convert.ts's PYTHON_BIN override.
//
//   pnpm ingest:setup

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const venvDir = join(repoRoot, ".venv");
const isWin = process.platform === "win32";
const venvPython = join(venvDir, isWin ? "Scripts" : "bin", isWin ? "python.exe" : "python");
const requirements = join(repoRoot, "src", "ingest", "requirements.txt");

function run(cmd: string, args: string[]): void {
  process.stderr.write(`  $ ${cmd} ${args.join(" ")}\n`);
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.status !== 0) {
    process.stderr.write(`\nFailed: ${cmd} exited ${r.status ?? r.signal}\n`);
    process.exit(1);
  }
}

const override = process.env.PYTHON_BIN;
let python: string;
if (override) {
  python = override;
  process.stderr.write(`Using PYTHON_BIN=${override} (skipping venv creation).\n`);
} else {
  python = venvPython;
  if (!existsSync(venvPython)) {
    process.stderr.write(`Creating venv at ${venvDir}…\n`);
    run("python3", ["-m", "venv", venvDir]);
  }
}

process.stderr.write("Installing the markitdown converter deps…\n");
run(python, ["-m", "pip", "install", "--quiet", "--upgrade", "pip"]);
run(python, ["-m", "pip", "install", "-r", requirements]);
process.stderr.write("\n✓ Ingest converter ready. Try: pnpm check:ingest\n");
