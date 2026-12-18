import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end checks against a real runtime: each spec starts its own
 * `delight` server on a copy of the seeded project in `DELIGHT_DIR`, opens
 * the editor it serves, and drives it alongside an agent over MCP.
 *
 * Needs a release build that embeds the editor (`bunx turbo run build`,
 * then `cargo build --release -p delight-server`) and `DELIGHT_DIR` from
 * the seed step. Uses Playwright's Chromium (`bunx playwright install
 * chromium` once); set `PLAYWRIGHT_CHANNEL=chrome` to use the installed
 * Chrome instead, and `DELIGHT_BIN` to use another server binary.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  // Timing checks share the machine with the runtime; run one at a time.
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    trace: "retain-on-failure",
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: "chrome",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        // biome-ignore lint/suspicious/noUndeclaredEnvVars: read by Playwright, not a turbo task
        channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
      },
    },
  ],
});
