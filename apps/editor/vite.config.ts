/// <reference types="vitest/config" />
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The runtime `bun run dev` starts next to Vite. In dev the editor at
 * localhost:5173 reaches it through these paths, just as the built editor
 * reaches the runtime that serves it. Set DELIGHT_RUNTIME_URL to use one
 * elsewhere.
 */
const runtime = process.env.DELIGHT_RUNTIME_URL ?? "http://127.0.0.1:7410";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    // The runtime's --dev flag sends people to this address, so keep it fixed.
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": runtime,
      "/auth": runtime,
      "/mcp": runtime,
      "/health": runtime,
      "^/ws(\\?|$)": { target: runtime, ws: true },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
  },
});
