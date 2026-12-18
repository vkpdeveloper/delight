import { defineConfig, devices } from "@playwright/test";

/**
 * Browser scale checks (W3-03): pan and zoom on the 100,000-node page, the
 * dense artboard and one huge artboard, a token change seen by thousands of
 * layers, and memory over repeated navigation.
 *
 * Run from the repository root with `bunx playwright test -c perf/browser`.
 * The root config points at `e2e`, so the folder alone finds no tests.
 * Needs the release build and `DELIGHT_DIR` from the RUN block, like the
 * end-to-end checks. Global setup seeds the 100,000-node dataset into a
 * copy of `DELIGHT_DIR` unless `bun perf/browser/seed.ts` already seeded
 * it; results and traces go to `perf-results/<date>-browser-<time>/`.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  // Frame times share the machine with the runtime; one spec at a time.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 20 * 60_000,
  expect: { timeout: 60_000 },
  globalSetup: "./global-setup.ts",
  globalTeardown: "./global-teardown.ts",
  reporter: [["list"]],
  use: {
    trace: "off",
    viewport: { width: 1440, height: 900 },
    actionTimeout: 60_000,
    navigationTimeout: 120_000,
  },
  projects: [
    {
      name: "chrome",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        // biome-ignore lint/suspicious/noUndeclaredEnvVars: read by Playwright, not a turbo task
        channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
        launchOptions: {
          // Let the page run frames as fast as the display allows, and
          // let the specs collect garbage before reading memory.
          args: ["--enable-precise-memory-info", "--js-flags=--expose-gc"],
        },
      },
    },
  ],
});
