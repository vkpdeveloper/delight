// Runs the failure drills and writes perf-results/<date>-drills-<time>/summary.md.
// Start it with perf/drills/run.sh, which builds the release binaries first.
//
//   bun perf/drills/drills.ts <all|crash|disk|viewer|start> --root <repo>
//     [--out DIR] [--port PORT] [--stall-seconds N]

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { crash } from "./drills/crash.ts";
import { disk } from "./drills/disk.ts";
import { start } from "./drills/start.ts";
import { viewer } from "./drills/viewer.ts";
import { type Context, type DrillResult, seedTemplate } from "./lib/context.ts";
import { log, now, sh } from "./lib/util.ts";

const DRILLS = ["crash", "disk", "viewer", "start"] as const;
type Drill = (typeof DRILLS)[number];

function usage(): never {
  console.error(
    "usage: drills.ts <all|crash|disk|viewer|start> --root <repo> [--out DIR] [--port PORT] [--stall-seconds N]",
  );
  process.exit(2);
}

const argv = process.argv.slice(2);
const which = argv[0];
if (!which || (which !== "all" && !DRILLS.includes(which as Drill))) usage();
let root = "";
let out = "";
let port = 7450;
let stallSeconds = 25;
for (let i = 1; i < argv.length; i++) {
  const value = argv[i + 1];
  switch (argv[i]) {
    case "--root":
      root = value ?? usage();
      i++;
      break;
    case "--out":
      out = value ?? usage();
      i++;
      break;
    case "--port":
      port = Number(value);
      i++;
      break;
    case "--stall-seconds":
      stallSeconds = Number(value);
      i++;
      break;
    default:
      usage();
  }
}
if (!root || !Number.isInteger(port) || !(stallSeconds >= 5)) usage();
root = resolve(root);

const stamp = new Date().toISOString();
const date = stamp.slice(0, 10);
const time = stamp.slice(11, 19).replaceAll(":", "");
const runDir = resolve(
  out || join(root, "perf-results", `${date}-drills-${time}`),
);
if (existsSync(runDir) && readdirSync(runDir).length > 0) {
  console.error(
    `${runDir} already holds files; pick a new or empty --out folder.`,
  );
  process.exit(2);
}
mkdirSync(runDir, { recursive: true });

const binary = join(root, "target", "release", "delight");
const seedBinary = join(root, "target", "release", "examples", "seed_atom");
for (const file of [binary, seedBinary]) {
  if (!existsSync(file)) {
    console.error(
      `${file} is missing; run perf/drills/run.sh, which builds it.`,
    );
    process.exit(3);
  }
}

function hardware(): Record<string, string> {
  if (process.platform === "darwin") {
    const media = sh(["diskutil", "info", "/"]);
    const name =
      /Device \/ Media Name:\s*(.+)/.exec(media)?.[1]?.trim() ?? "unknown";
    const ssd = /Solid State:\s*Yes/.test(media) ? " (SSD)" : "";
    const df =
      sh(["df", "-h", runDir]).split("\n")[1]?.trim().split(/\s+/) ?? [];
    return {
      chip: `${sh(["sysctl", "-n", "machdep.cpu.brand_string"]) || "unknown"}, ${sh(["sysctl", "-n", "hw.ncpu"]) || "?"} cores`,
      memory: `${Math.round(Number(sh(["sysctl", "-n", "hw.memsize"])) / 1073741824)} GiB`,
      disk: `${name}${ssd}, ${df[3] ?? "?"} free of ${df[1] ?? "?"}`,
      os: `${sh(["sw_vers", "-productName"])} ${sh(["sw_vers", "-productVersion"])} (${sh(["uname", "-m"])})`,
    };
  }
  const cpu =
    /model name\s*:\s*(.+)/.exec(sh(["cat", "/proc/cpuinfo"]))?.[1] ??
    "unknown";
  const mem = /MemTotal:\s*(\d+)/.exec(sh(["cat", "/proc/meminfo"]))?.[1];
  const df = sh(["df", "-h", runDir]).split("\n")[1]?.trim().split(/\s+/) ?? [];
  const os =
    /PRETTY_NAME="?([^"\n]+)/.exec(sh(["cat", "/etc/os-release"]))?.[1] ??
    process.platform;
  return {
    chip: `${cpu}, ${sh(["nproc"]) || "?"} cores`,
    memory: mem ? `${(Number(mem) / 1048576).toFixed(1)} GiB` : "unknown",
    disk: `${df[0] ?? "?"}, ${df[3] ?? "?"} free of ${df[1] ?? "?"}`,
    os: `${os} (${sh(["uname", "-m"])})`,
  };
}

const sha = sh(["git", "-C", root, "rev-parse", "HEAD"]) || "unknown";
const dirty =
  Bun.spawnSync({ cmd: ["git", "-C", root, "diff", "--quiet"] }).exitCode !== 0;
const machine = hardware();

const ctx: Context = {
  root,
  runDir,
  binary,
  seedBinary,
  port,
  stallSeconds,
  template: seedTemplate(seedBinary, runDir),
};

const selected: Drill[] = which === "all" ? [...DRILLS] : [which as Drill];
const results: DrillResult[] = [];
const titles: Record<Drill, string[]> = {
  crash: ["SIGKILL mid-writes, then reconcile receipts"],
  disk: ["Disk full during a checkpoint", "Disk full during an export"],
  viewer: ["Stalled viewer reconnects and matches a fresh read"],
  start: ["Cold start against a warm session"],
};
const started = now();
for (const [index, drill] of selected.entries()) {
  const drillPort = port + index;
  log(`== ${drill}`);
  const drillStart = now();
  try {
    const got =
      drill === "crash"
        ? [await crash(ctx, drillPort)]
        : drill === "disk"
          ? await disk(ctx, drillPort)
          : drill === "viewer"
            ? [await viewer(ctx, drillPort)]
            : [await start(ctx, drillPort)];
    results.push(...got);
    for (const r of got) log(`${r.name}: ${r.status}, ${r.headline}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`${drill}: the drill could not finish: ${message}`);
    for (const [i, title] of titles[drill].entries()) {
      results.push({
        name:
          drill === "disk"
            ? i === 0
              ? "disk-checkpoint"
              : "disk-export"
            : drill,
        title,
        status: "FAIL",
        seconds: (now() - drillStart) / 1000,
        headline: `the drill could not finish: ${message.split("\n")[0]}`,
        details: [
          "- The drill stopped before its checks ran:",
          "",
          "```",
          message,
          "```",
        ],
        failures: [`the drill could not finish: ${message}`],
      });
    }
  }
}

const passed = results.every((r) => r.status === "PASS");
const lines = [
  "# Failure drills",
  "",
  `Result: **${passed ? "every drill passed" : "NOT every drill passed"}** (${results.filter((r) => r.status === "PASS").length} of ${results.length}).`,
  "",
  `- Date: ${stamp.slice(0, 16).replace("T", " ")} UTC; total ${((now() - started) / 1000).toFixed(0)} s`,
  `- Build: \`${sha}\`${dirty ? " (with local changes)" : ""}, release \`delight\` binary`,
  `- Chip: ${machine.chip}`,
  `- Memory: ${machine.memory}`,
  `- Disk: ${machine.disk}`,
  `- OS: ${machine.os}`,
  `- Dataset: the seeded Atom project (3 artboards), grown by each drill as its section says`,
  `- Configuration: one release server per drill on 127.0.0.1, default limits, synchronous=FULL; stall ${stallSeconds} s`,
  "",
  "| Drill | Result | Time | Summary |",
  "| --- | --- | --- | --- |",
  ...results.map(
    (r) =>
      `| ${r.title} | ${r.status} | ${r.seconds.toFixed(0)} s | ${r.headline.replaceAll("|", "/")} |`,
  ),
  "",
];
for (const r of results) {
  lines.push(`## ${r.title}: ${r.status}`, "", ...r.details, "");
  if (r.failures.length > 0) {
    lines.push("Failures:", "", ...r.failures.map((f) => `- ${f}`), "");
  }
}
lines.push(
  `Logs and files for each drill are in \`${relative(root, runDir) || runDir}\`.`,
  "",
);
const summary = lines.join("\n");
writeFileSync(join(runDir, "summary.md"), summary);
writeFileSync(
  join(runDir, "results.json"),
  JSON.stringify({ sha, dirty, machine, results }, null, 2),
);
console.log(`\n${summary}`);
console.log(`Summary written to ${join(runDir, "summary.md")}`);
process.exit(passed ? 0 : 1);
