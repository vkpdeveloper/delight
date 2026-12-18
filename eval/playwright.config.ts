import { defineConfig, devices } from "@playwright/test";

/**
 * Screenshots of the evaluation run, taken against the server that
 * `eval/scripts/start.sh` started. Run through `eval/scripts/screens.sh`,
 * which sets the run's address, project and output folder.
 */
export default defineConfig({
  testDir: "screens",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 600_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  use: { viewport: { width: 1440, height: 900 } },
  projects: [{ name: "chrome", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
});
