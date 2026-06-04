import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Plain web front-end. A Tauri or Electron shell can wrap this build later
// (Phase 3 app-shell decision is still deferred); nothing here commits to one.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
});
