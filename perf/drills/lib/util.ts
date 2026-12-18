// Small helpers shared by the drills.

import { randomBytes } from "node:crypto";

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export const now = () => performance.now();

export function log(message: string) {
  const time = new Date().toISOString().slice(11, 23);
  console.log(`[${time}] ${message}`);
}

/** Lowercase hex, `bytes * 2` characters. */
export function hex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

/** Letters and digits only, as IDs need after their prefix. */
export function tag(): string {
  return hex(4);
}

export function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function ms(value: number): string {
  if (!Number.isFinite(value)) return "n/a";
  return value >= 1000
    ? `${(value / 1000).toFixed(2)} s`
    : `${value.toFixed(0)} ms`;
}

export function bytes(value: number): string {
  if (!Number.isFinite(value)) return "n/a";
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KiB`;
  return `${value} B`;
}

/** JSON with object keys sorted, so two equal records print the same. */
export function canonical(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Runs a command and returns its trimmed output, or "" when it fails. */
export function sh(cmd: string[]): string {
  try {
    const result = Bun.spawnSync({ cmd, stdout: "pipe", stderr: "pipe" });
    if (result.exitCode !== 0) return "";
    return result.stdout.toString().trim();
  } catch {
    return "";
  }
}

/** Runs a command and throws with its output when it fails. */
export function run(cmd: string[]): string {
  const result = Bun.spawnSync({ cmd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(
      `${cmd.join(" ")} failed (${result.exitCode}): ${result.stderr.toString().trim() || result.stdout.toString().trim()}`,
    );
  }
  return result.stdout.toString().trim();
}

export class DrillFailure extends Error {}

/** A finding that fails the drill, kept with its evidence. */
export function check(condition: boolean, message: string, failures: string[]) {
  if (!condition) failures.push(message);
  return condition;
}
