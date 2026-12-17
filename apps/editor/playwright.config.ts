import { defineConfig, devices } from "@playwright/test";

const port = 4317;

/**
 * Browser checks for the editor shell: layouts at real widths, both
 * editor themes, reduced motion and an axe accessibility scan. They use
 * the Google Chrome already installed on the machine, so nothing extra
 * needs downloading; set PLAYWRIGHT_CHANNEL to use another browser.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chrome",
      use: {
        ...devices["Desktop Chrome"],
        channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
      },
    },
  ],
  webServer: {
    command: `bunx vite --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
  },
});
