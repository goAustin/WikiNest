// `pnpm serve` — run the local Core↔UI API server (Phase 3.1). The UI (ui/, Vite)
// proxies /api here in dev. Shell-agnostic: a future Tauri/Electron build can keep
// this localhost server or bind src/api/core.ts to IPC instead.

import "dotenv/config";
import { DEFAULT_PORT, startServer } from "../src/api/server.js";

async function main(): Promise<void> {
  const server = await startServer(DEFAULT_PORT);
  process.stdout.write(`LLM-Wiki API listening on http://localhost:${DEFAULT_PORT}\n`);
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  process.stderr.write(`\nFatal: ${(err as Error).message}\n`);
  process.exit(1);
});
