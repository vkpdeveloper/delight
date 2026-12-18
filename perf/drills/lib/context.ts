// What every drill gets: where things are, and how a drill reports.

import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pair, Server } from "./server.ts";
import { run } from "./util.ts";

export type Context = {
  root: string;
  runDir: string;
  binary: string;
  seedBinary: string;
  /** Each drill gets its own port from here up. */
  port: number;
  stallSeconds: number;
  /** A seeded Atom project every drill copies from. */
  template: string;
};

export type Status = "PASS" | "FAIL" | "NOT RUN";

export type DrillResult = {
  name: string;
  title: string;
  status: Status;
  seconds: number;
  /** One line for the results table. */
  headline: string;
  /** Markdown lines for the drill's section of the summary. */
  details: string[];
  /** Why it failed or was not run; empty when it passed. */
  failures: string[];
};

/** A folder for one drill's files under the run folder. */
export function drillDir(ctx: Context, name: string): string {
  const dir = join(ctx.runDir, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Seeds the template Atom project once per run. */
export function seedTemplate(seedBinary: string, runDir: string): string {
  const dir = join(runDir, "template");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "atom.delight");
  if (!existsSync(file)) run([seedBinary, dir]);
  if (!existsSync(file)) throw new Error(`seed_atom did not write ${file}`);
  return file;
}

/** Copies the template into `projectsDir`. */
export function seedInto(ctx: Context, projectsDir: string): string {
  mkdirSync(projectsDir, { recursive: true });
  const file = join(projectsDir, "atom.delight");
  copyFileSync(ctx.template, file);
  return file;
}

/** A server on its own folders and port, logging into the drill folder. */
export function server(
  ctx: Context,
  dir: string,
  name: string,
  port: number,
  projectsDir = join(dir, "projects"),
): Server {
  const dataDir = join(dir, "state");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(projectsDir, { recursive: true });
  return new Server({
    binary: ctx.binary,
    projectsDir,
    dataDir,
    port,
    logDir: dir,
    name,
  });
}

/** A token for the drill's agents, paired once per data folder. */
export async function token(srv: Server, name: string): Promise<string> {
  return pair(srv.url, name);
}

/**
 * SQLite's full `integrity_check` of a closed `.delight` file: "ok" or the
 * first problems it found.
 */
export function integrity(file: string): string {
  const db = new Database(file);
  try {
    const rows = db.query("PRAGMA integrity_check").all() as Record<
      string,
      string
    >[];
    const lines = rows.map((row) => Object.values(row)[0]);
    return lines.length === 1 && lines[0] === "ok"
      ? "ok"
      : lines.slice(0, 5).join("; ");
  } finally {
    db.close();
  }
}
