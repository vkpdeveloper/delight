// A `delight` release binary for one acceptance spec. Unlike the shared
// helper, it can start on any folder (a clean one, or a second instance on
// another port and directory), stop gracefully without deleting its files,
// and start again on the same files.

import { type ChildProcess, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Playwright runs from the repository root.
export const ROOT = process.cwd();

/** The seeded Atom project's file name (crates/runtime/src/seed.rs). */
export const ATOM_FILE = "atom.delight";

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

export function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** The folder the seed step wrote (RUN in the plan). */
export function seededDir(): string {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: set by the seed step, not a turbo task
  const seeded = process.env.DELIGHT_DIR;
  if (!seeded) {
    throw new Error(
      "Set DELIGHT_DIR to the folder the seed step wrote (see RUN in the plan).",
    );
  }
  return seeded;
}

export interface StartOptions {
  /** Projects to copy in. Defaults to `DELIGHT_DIR`; `null` starts empty. */
  from?: string | null;
  /** A name for the run's folder, to tell two instances apart in logs. */
  label?: string;
}

export class Instance {
  readonly baseUrl: string;
  private child: ChildProcess | null = null;
  private log: string[] = [];

  private constructor(
    readonly port: number,
    readonly home: string,
    readonly projectsDir: string,
    readonly dataDir: string,
  ) {
    this.baseUrl = `http://127.0.0.1:${port}`;
  }

  /** A server on its own port, home, projects folder and data folder. */
  static async start(options: StartOptions = {}): Promise<Instance> {
    const home = mkdtempSync(
      join(tmpdir(), `delight-acceptance-${options.label ?? "a"}-`),
    );
    const projectsDir = join(home, "projects");
    const dataDir = join(home, "data");
    const from = options.from === undefined ? seededDir() : options.from;
    if (from === null) mkdirSync(projectsDir, { recursive: true });
    else cpSync(from, projectsDir, { recursive: true });
    const server = new Instance(await freePort(), home, projectsDir, dataDir);
    await server.launch();
    return server;
  }

  private binary(): string {
    // biome-ignore lint/suspicious/noUndeclaredEnvVars: a test override, not a turbo task
    const override = process.env.DELIGHT_BIN;
    return override ?? join(ROOT, "target", "release", "delight");
  }

  private async launch(): Promise<void> {
    this.child = spawn(
      this.binary(),
      [
        "serve",
        "--projects",
        this.projectsDir,
        "--data-dir",
        this.dataDir,
        "--addr",
        `127.0.0.1:${this.port}`,
      ],
      { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env } },
    );
    const keep = (chunk: Buffer) => {
      this.log.push(chunk.toString());
      if (this.log.length > 400) this.log.splice(0, this.log.length - 400);
    };
    this.child.stdout?.on("data", keep);
    this.child.stderr?.on("data", keep);
    await this.waitHealthy();
  }

  private async waitHealthy(timeoutMs = 20_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (this.child?.exitCode !== null && this.child?.exitCode !== undefined) {
        throw new Error(
          `delight exited with ${this.child.exitCode}:\n${this.log.join("")}`,
        );
      }
      try {
        const reply = await fetch(`${this.baseUrl}/health`);
        if (reply.ok) return;
      } catch {
        // Not listening yet.
      }
      await sleep(100);
    }
    throw new Error(`delight did not become healthy:\n${this.log.join("")}`);
  }

  /** Kills the server at once, as a crash would. Files stay. */
  async kill(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGKILL");
    await exited;
    this.child = null;
  }

  /** Stops the server the way closing it does. Files stay. */
  async halt(): Promise<void> {
    const child = this.child;
    if (child && child.exitCode === null) {
      const exited = new Promise((done) => child.once("exit", done));
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      await exited;
      clearTimeout(timer);
    }
    this.child = null;
  }

  /** Starts the server again on the same port and files, after a crash. */
  async restart(): Promise<void> {
    await this.kill();
    await this.launch();
  }

  /** Starts the server again after `halt`. */
  async resume(): Promise<void> {
    await this.launch();
  }

  /** Stops the server and deletes its folders. */
  async stop(): Promise<void> {
    await this.halt();
    rmSync(this.home, { recursive: true, force: true });
  }

  output(): string {
    return this.log.join("");
  }
}
