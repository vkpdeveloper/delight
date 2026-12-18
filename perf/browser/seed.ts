// Seeds the browser-scale dataset (`dataset.ts`) into the Atom project of a
// running server, through MCP, the way an agent would build it.
//
//   bun perf/browser/seed.ts                       # the RUN server on 7410
//   bun perf/browser/seed.ts --url http://127.0.0.1:7411
//
// With DELIGHT_DIR set (RUN exports it) it leaves a marker there, so the
// Playwright run copies that seeded folder instead of seeding again.

import { seed, writeMarker } from "./support/seeding";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf("--url");
  const url = at >= 0 ? args[at + 1] : "http://127.0.0.1:7410";
  if (!url) throw new Error("--url needs an address.");
  const report = await seed(url.replace(/\/$/, ""));
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: exported by RUN
  const dir = process.env.DELIGHT_DIR;
  if (dir) {
    writeMarker(dir, report);
    process.stdout.write(`[seed] marked ${dir} as seeded\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
