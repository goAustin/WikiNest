import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Plain web front-end. A Tauri or Electron shell can wrap this build later
// (Phase 3 app-shell decision is still deferred); nothing here commits to one.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Dev: forward the Core↔UI API (Phase 3.1) to the local server (`pnpm serve`).
    // SSE (query/ingest) passes through unbuffered. Override target via VITE_API_URL.
    proxy: {
      "/api": {
        target: process.env.VITE_API_URL ?? "http://localhost:8787",
        changeOrigin: true,
      },
    },
  },
});
