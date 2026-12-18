// Starts, kills and restarts a `delight` server for one spec, on its own
// port and its own copy of the seeded project, so specs never share state.

import { type ChildProcess, spawn } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Playwright runs from the repository root.
const ROOT = process.cwd();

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

export class DelightServer {
  readonly baseUrl: string;
  private child: ChildProcess | null = null;
  private log: string[] = [];

  private constructor(
    readonly port: number,
    readonly projectsDir: string,
    readonly dataDir: string,
    private readonly home: string,
  ) {
    this.baseUrl = `http://127.0.0.1:${port}`;
  }

  /** A server on a fresh copy of `DELIGHT_DIR`, started and healthy. */
  static async start(): Promise<DelightServer> {
    // biome-ignore lint/suspicious/noUndeclaredEnvVars: set by the seed step, not a turbo task
    const seeded = process.env.DELIGHT_DIR;
    if (!seeded) {
      throw new Error(
        "Set DELIGHT_DIR to the folder the seed step wrote (see RUN in the plan).",
      );
    }
    const home = mkdtempSync(join(tmpdir(), "delight-e2e-"));
    const projectsDir = join(home, "projects");
    const dataDir = join(home, "data");
    cpSync(seeded, projectsDir, { recursive: true });
    const server = new DelightServer(
      await freePort(),
      projectsDir,
      dataDir,
      home,
    );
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

  /** Kills the server at once, as a crash would. */
  async kill(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGKILL");
    await exited;
    this.child = null;
  }

  /** Starts the server again on the same port and files. */
  async restart(): Promise<void> {
    await this.kill();
    await this.launch();
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (child && child.exitCode === null) {
      const exited = new Promise((done) => child.once("exit", done));
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      await exited;
      clearTimeout(timer);
    }
    this.child = null;
    rmSync(this.home, { recursive: true, force: true });
  }

  output(): string {
    return this.log.join("");
  }
}
