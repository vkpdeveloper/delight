// Before the browser-scale specs: makes the results folder and makes sure
// DELIGHT_DIR holds the 100,000-node dataset.
//
// If `bun perf/browser/seed.ts` already seeded the RUN server's folder, its
// marker is there and the specs copy that folder. Otherwise this seeds a
// copy of DELIGHT_DIR on a server of its own (the release binary), keeps
// that copy in the system's temp folder for later runs of the same binary,
// and points DELIGHT_DIR at it.

import { type ChildProcess, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DATASET_VERSION } from "./dataset";
import { SEED_MARKER, seed, writeMarker } from "./support/seeding";

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => done(port));
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function stamp(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-browser-${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}`;
}

function markerVersion(dir: string): number | null {
  const path = join(dir, SEED_MARKER);
  if (!existsSync(path)) return null;
  try {
    return (
      (JSON.parse(readFileSync(path, "utf8")) as { version?: number })
        .version ?? null
    );
  } catch {
    return null;
  }
}

async function waitHealthy(child: ChildProcess, url: string): Promise<void> {
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) {
      throw new Error(`The seeding server exited with ${child.exitCode}.`);
    }
    try {
      if ((await fetch(`${url}/health`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(100);
  }
  throw new Error("The seeding server did not become healthy.");
}

async function seedCopy(source: string, binary: string): Promise<string> {
  const info = statSync(binary);
  const key = `v${DATASET_VERSION}-${info.size}-${Math.round(info.mtimeMs)}`;
  const target = join(tmpdir(), `delight-perf-browser-seed-${key}`);
  if (markerVersion(target) === DATASET_VERSION) {
    process.stdout.write(`[perf] reusing the seeded copy in ${target}\n`);
    return target;
  }
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
  const dataDir = `${target}-data`;
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const log: string[] = [];
  const child = spawn(
    binary,
    [
      "serve",
      "--projects",
      target,
      "--data-dir",
      dataDir,
      "--addr",
      `127.0.0.1:${port}`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const keep = (chunk: Buffer) => {
    log.push(chunk.toString());
    if (log.length > 200) log.splice(0, log.length - 200);
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  try {
    await waitHealthy(child, url);
    process.stdout.write(`[perf] seeding a copy of DELIGHT_DIR on ${url}\n`);
    const report = await seed(url);
    writeMarker(target, report);
  } catch (error) {
    throw new Error(
      `Seeding failed: ${error instanceof Error ? error.message : String(error)}\n${log.join("")}`,
    );
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise((done) => child.once("exit", done));
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
      await exited;
      clearTimeout(timer);
    }
  }
  return target;
}

export default async function globalSetup(): Promise<void> {
  // Playwright runs from the repository root.
  const root = process.cwd();
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: a test override
  const resultsOverride = process.env.PERF_RESULTS_DIR;
  const results = resultsOverride ?? resolve(root, "perf-results", stamp());
  mkdirSync(join(results, "traces"), { recursive: true });
  process.env.PERF_RESULTS_DIR = results;

  // biome-ignore lint/suspicious/noUndeclaredEnvVars: set by the RUN block
  const source = process.env.DELIGHT_DIR;
  if (!source) {
    throw new Error(
      "Set DELIGHT_DIR to the folder seed_atom wrote (the RUN block exports it).",
    );
  }
  let seededFrom: string;
  let seeded = source;
  if (markerVersion(source) === DATASET_VERSION) {
    seededFrom = `DELIGHT_DIR, seeded through the RUN server by perf/browser/seed.ts (${source})`;
  } else {
    const binary =
      // biome-ignore lint/suspicious/noUndeclaredEnvVars: a test override
      process.env.DELIGHT_BIN ?? join(root, "target", "release", "delight");
    const copy = await seedCopy(source, binary);
    // DelightServer copies DELIGHT_DIR; the workers inherit this.
    process.env.DELIGHT_DIR = copy;
    seeded = copy;
    seededFrom = `a copy of DELIGHT_DIR seeded by the run's global setup (${copy})`;
  }
  writeFileSync(
    join(results, "seed.json"),
    `${JSON.stringify(
      {
        seededFrom,
        marker: JSON.parse(readFileSync(join(seeded, SEED_MARKER), "utf8")),
      },
      null,
      2,
    )}\n`,
  );
  process.stdout.write(`[perf] results go to ${results}\n`);
}
