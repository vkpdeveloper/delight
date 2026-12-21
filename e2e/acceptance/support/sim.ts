// Runs `delight-agent-sim`, the scriptable MCP client, against a server.
// Each simulated agent connects with its own client name and version,
// declares a model and reasoning effort, adds one linked Button under a
// parent layer, then relabels it once per write ("Label 1", "Label 2"...).
// Build it with `cargo build --release -p delight-agent-sim`, or set
// `DELIGHT_AGENT_SIM` to another binary.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NodeRecord } from "./agent";
import { ROOT } from "./server";

export interface SimAgent {
  client: string;
  clientVersion: string;
  model: string;
  reasoningEffort: string;
  clientKind?: string;
  artboard: string;
  parent: string;
}

export interface SimScript {
  name: string;
  project: string;
  /** Relabels per agent after its Button is in. */
  maxWrites: number;
  durationSecs?: number;
  pauseMs?: number;
  agents: SimAgent[];
}

export interface SimReport {
  name: string;
  writers: number;
  committed: number;
  retries: number;
  failures: number;
}

function quoted(value: string): string {
  return JSON.stringify(value);
}

/** The script in agent-sim's TOML format. */
export function toToml(script: SimScript): string {
  const lines = [
    `name = ${quoted(script.name)}`,
    `project = ${quoted(script.project)}`,
    `duration_secs = ${script.durationSecs ?? 60}`,
    `max_writes = ${script.maxWrites}`,
    `pause_ms = ${script.pauseMs ?? 50}`,
  ];
  for (const agent of script.agents) {
    lines.push(
      "",
      "[[agents]]",
      `client_name = ${quoted(agent.client)}`,
      `client_version = ${quoted(agent.clientVersion)}`,
      `model = ${quoted(agent.model)}`,
      `reasoning_effort = ${quoted(agent.reasoningEffort)}`,
      `artboard = ${quoted(agent.artboard)}`,
      `parent = ${quoted(agent.parent)}`,
    );
    if (agent.clientKind) {
      lines.push(`client_kind = ${quoted(agent.clientKind)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function command(): { binary: string; prefix: string[] } {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: a test override, not a turbo task
  const override = process.env.DELIGHT_AGENT_SIM;
  if (override) return { binary: override, prefix: [] };
  const built = join(ROOT, "target", "release", "delight-agent-sim");
  if (existsSync(built)) return { binary: built, prefix: [] };
  return {
    binary: "cargo",
    prefix: ["run", "--release", "-q", "-p", "delight-agent-sim", "--"],
  };
}

/** Runs the script to the end and returns agent-sim's report. */
export async function runSim(
  server: { baseUrl: string },
  script: SimScript,
): Promise<{ report: SimReport; output: string }> {
  const dir = mkdtempSync(join(tmpdir(), "delight-sim-"));
  const path = join(dir, "script.toml");
  writeFileSync(path, toToml(script));
  const { binary, prefix } = command();
  try {
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        binary,
        [...prefix, path, "--url", server.baseUrl, "--json"],
        { stdio: ["ignore", "pipe", "pipe"], cwd: ROOT },
      );
      const chunks: string[] = [];
      child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
      child.stderr?.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
      child.once("error", reject);
      child.once("exit", (code) => {
        const text = chunks.join("");
        if (code === 0) resolve(text);
        else reject(new Error(`agent-sim exited with ${code}:\n${text}`));
      });
    });
    const line = output
      .trim()
      .split("\n")
      .reverse()
      .find((text) => text.trim().startsWith("{"));
    if (!line) throw new Error(`agent-sim printed no report:\n${output}`);
    return { report: JSON.parse(line) as SimReport, output };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The Buttons agent-sim added, by agent index (`n_sim00…`, `n_sim01…`). */
export function simButtons(nodes: NodeRecord[]): NodeRecord[] {
  return nodes
    .filter((node) => node.id.startsWith("n_sim"))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** The label a simulated Button ends on after `maxWrites` relabels. */
export function finalLabel(maxWrites: number): string {
  return maxWrites > 0 ? `Label ${maxWrites}` : "Start";
}
