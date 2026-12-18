// Starts, stops and kills the release `delight` binary for a drill.

import { closeSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { log, now, sleep } from "./util.ts";

export type ServerOptions = {
  binary: string;
  projectsDir: string;
  dataDir: string;
  port: number;
  /** Folder for this server's logs, one file per start. */
  logDir: string;
  name: string;
};

export class Server {
  readonly url: string;
  private proc: Subprocess | null = null;
  private logFd: number | null = null;
  private starts = 0;
  /** Log file of the current or last start. */
  logPath = "";

  constructor(readonly options: ServerOptions) {
    this.url = `http://127.0.0.1:${options.port}`;
  }

  get pid(): number | undefined {
    return this.proc?.pid;
  }

  get running(): boolean {
    return (
      this.proc !== null && this.proc.exitCode === null && !this.proc.killed
    );
  }

  /** Starts the binary and waits for /health. Returns the start timings. */
  async start(): Promise<{ healthMs: number; spawnedAt: number }> {
    if (this.proc) throw new Error(`${this.options.name}: already started`);
    if (await answers(this.url)) {
      throw new Error(
        `something already answers on ${this.url}; stop it or pass another --port`,
      );
    }
    this.starts += 1;
    this.logPath = join(
      this.options.logDir,
      `${this.options.name}-${this.starts}.log`,
    );
    this.logFd = openSync(this.logPath, "a");
    const spawnedAt = now();
    this.proc = Bun.spawn({
      cmd: [
        this.options.binary,
        "--projects",
        this.options.projectsDir,
        "--data-dir",
        this.options.dataDir,
        "--addr",
        `127.0.0.1:${this.options.port}`,
      ],
      // biome-ignore lint/suspicious/noUndeclaredEnvVars: passed through to the server, not a turbo task
      env: { ...process.env, DELIGHT_LOG: process.env.DELIGHT_LOG ?? "info" },
      stdin: "ignore",
      stdout: this.logFd,
      stderr: this.logFd,
    });
    const deadline = spawnedAt + 60_000;
    while (now() < deadline) {
      if (this.proc.exitCode !== null) {
        const code = this.proc.exitCode;
        this.forget();
        throw new Error(
          `${this.options.name} exited with ${code} while starting:\n${this.tail()}`,
        );
      }
      if (await answers(this.url)) {
        return { healthMs: now() - spawnedAt, spawnedAt };
      }
      await sleep(10);
    }
    await this.kill("SIGKILL");
    throw new Error(
      `${this.options.name} did not answer /health within 60 s:\n${this.tail()}`,
    );
  }

  /** Sends `signal` and waits for the process to end. */
  async kill(signal: "SIGKILL" | "SIGTERM"): Promise<number | null> {
    const proc = this.proc;
    if (!proc) return null;
    proc.kill(signal);
    const code = await proc.exited;
    this.forget();
    return code;
  }

  /** Stops the server cleanly (SIGTERM), so it closes its files. */
  async stop(): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    proc.kill("SIGTERM");
    const stopped = await Promise.race([
      proc.exited.then(() => true),
      sleep(30_000).then(() => false),
    ]);
    if (!stopped) {
      log(`${this.options.name} ignored SIGTERM for 30 s; killing it`);
      proc.kill("SIGKILL");
      await proc.exited;
    }
    this.forget();
  }

  private forget() {
    this.proc = null;
    if (this.logFd !== null) {
      closeSync(this.logFd);
      this.logFd = null;
    }
  }

  /** The last lines of the current log. */
  tail(lines = 30): string {
    try {
      return readFileSync(this.logPath, "utf8")
        .split("\n")
        .slice(-lines)
        .join("\n");
    } catch {
      return "(no log)";
    }
  }
}

export async function answers(url: string): Promise<boolean> {
  try {
    const reply = await fetch(`${url}/health`, {
      signal: AbortSignal.timeout(1000),
    });
    return reply.ok;
  } catch {
    return false;
  }
}

/** A pairing token from the runtime's own API, which trusts this computer. */
export async function pair(url: string, name: string): Promise<string> {
  const reply = await fetch(`${url}/api/agents`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, projects: [] }),
  });
  if (reply.status !== 201 && reply.status !== 200) {
    throw new Error(
      `pairing ${name} failed (${reply.status}): ${await reply.text()}`,
    );
  }
  const body = (await reply.json()) as { token?: string };
  if (!body.token) throw new Error("the pairing answer had no token");
  return body.token;
}
