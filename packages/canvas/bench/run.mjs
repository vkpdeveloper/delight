#!/usr/bin/env node
/**
 * Builds the benchmark page, serves it, opens it in the Chrome already on
 * this machine and prints frame times, mounted layers and memory.
 *
 *   bun run bench                  all three runs, headless, 100,000 nodes
 *   bun run bench -- --headed      a real window (best on a desktop session)
 *   bun run bench -- --mode vsync --nodes 50000 --strict --no-build
 *
 * It runs the page three times by default (--mode all; --mode both is the
 * first two):
 *
 * - vsync: frames are paced by the display, as a person sees them. Reports
 *   the refresh interval, the share of 60 Hz frames dropped and the main
 *   thread's own time per frame. This run decides whether the canvas holds
 *   60 fps.
 * - uncapped: a stress run. Chrome starts with vsync and its frame-rate
 *   limit off and each frame moves the camera one 60 Hz step, so the time
 *   between frames is what a frame costs. Judged by p95 against 16.7 ms.
 *   A stall that follows hundreds of frames a second may be the browser's
 *   drawing queue filling up, which no display asks for.
 * - capped: the same stress run with the page's own frames held to at most
 *   --cap a second (300 by default). A main-thread stall of the uncapped run
 *   is only put down to the drawing queue when the same phase has no such
 *   stall here; a stall here is never excused.
 *
 * --strict exits with an error when a phase misses 60 fps, the agent cursor
 * check fails, offscreen DOM isn't released, or the main thread stalls for
 * over 100 ms, unless it is an uncapped stall that the capped run shows to be
 * the drawing queue. Set CHROME_PATH to pick a browser.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";
import { createBenchConfig } from "./vite.config.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const headed = flag("headed");
const strict = flag("strict");
const skipBuild = flag("no-build");
const nodes = Number(option("nodes", "100000"));
const timeoutMs = Number(option("timeout", "600000"));
const port = Number(option("port", "5199"));
const modeArg = option("mode", "all");
const frameCap = Math.max(1, Number(option("cap", "300")) || 300);
const resultsDir = fileURLToPath(new URL("../bench-results/", import.meta.url));

/** A stall this long on the main thread fails --strict. */
const STALL_MS = 100;
/** Above this frame rate just before a stall, the stall is a stress result. */
const STRESS_FPS = 240;
const UNCAPPED_FLAGS = ["--disable-gpu-vsync", "--disable-frame-rate-limit"];

function modesOf(value) {
  if (value === "all") return ["vsync", "uncapped", "capped"];
  if (value === "both") return ["vsync", "uncapped"];
  if (value === "uncapped" || value === "vsync" || value === "capped")
    return [value];
  throw new Error(
    `--mode must be vsync, uncapped, capped, both or all, not "${value}".`,
  );
}

function findChrome() {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv) {
    if (existsSync(fromEnv)) return fromEnv;
    throw new Error(`CHROME_PATH points to a missing file: ${fromEnv}`);
  }
  const apps = [
    "Google Chrome.app/Contents/MacOS/Google Chrome",
    "Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "Chromium.app/Contents/MacOS/Chromium",
    "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "Brave Browser.app/Contents/MacOS/Brave Browser",
  ];
  for (const base of ["/Applications", join(homedir(), "Applications")]) {
    for (const app of apps) {
      const path = join(base, app);
      if (existsSync(path)) return path;
    }
  }
  const names = [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "microsoft-edge",
  ];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    for (const name of names) {
      const path = join(dir, name);
      if (existsSync(path)) return path;
    }
  }
  throw new Error(
    "No Chrome found. Install Google Chrome or set CHROME_PATH to a Chromium-based browser.",
  );
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pad = (value, width) => String(value).padEnd(width);
const padLeft = (value, width) => String(value).padStart(width);
const percent = (share) => `${(share * 100).toFixed(1)}%`;
const fixed = (value) => (typeof value === "number" ? value.toFixed(1) : "-");
const count = (value) => Number(value).toLocaleString("en-US");
const verdict = (p) => (p.meets60 === null ? "-" : p.meets60 ? "yes" : "NO");

/** The run whose numbers decide the result: the display-paced one. */
function primaryOf(runs) {
  return runs.vsync ?? runs.uncapped ?? runs.capped;
}

const isStall = (h) => h.mainThread && h.intervalMs > STALL_MS;

/**
 * Each main-thread stall of the uncapped run, checked against the capped
 * run. It is excused as a full drawing queue only when it followed hundreds
 * of frames a second and the same phase, with frames held to the cap, has
 * no main-thread stall at all.
 */
function stressStalls(runs) {
  const out = [];
  if (!runs.uncapped) return out;
  for (const p of runs.uncapped.phases) {
    for (const h of p.hitches) {
      if (!isStall(h)) continue;
      const capped = runs.capped?.phases.find((c) => c.name === p.name);
      const again = capped?.hitches.find(isStall) ?? null;
      const verdict = stallVerdict(h, capped, again);
      out.push({ phase: p.name, hitch: h, capped, again, verdict });
    }
  }
  return out;
}

function stallVerdict(hitch, capped, again) {
  if (hitch.fpsBefore <= STRESS_FPS) return "real";
  if (!capped) return "unchecked";
  return again ? "real" : "queue";
}

function stressLine(entry, prefix = "  ") {
  const { phase, hitch, capped, again, verdict } = entry;
  const head = `${prefix}${phase}: ${hitch.intervalMs.toFixed(1)} ms frame, main thread ${fixed(hitch.mainMs)} ms, ${count(hitch.fpsBefore)} fps before`;
  if (verdict === "queue")
    return `${head}. Gone when capped (worst capped frame ${fixed(capped.max)} ms, main max ${fixed(capped.mainMax)} ms at ${capped.fps} fps), so the drawing queue`;
  if (verdict === "unchecked")
    return `${head}. Not checked: no capped run, so it counts as a real stall`;
  if (again)
    return `${head}. Still there when capped: ${again.intervalMs.toFixed(1)} ms frame, main thread ${fixed(again.mainMs)} ms. A real stall`;
  return `${head}. Not after a flood of frames, so a real stall`;
}

function hitchLine(h) {
  return `    at ${count(h.atMs)} ms: ${h.intervalMs.toFixed(1)} ms frame. ${h.cause}`;
}

function printHitches(lines, report) {
  const withHitches = report.phases.filter((p) => p.hitches.length > 0);
  if (withHitches.length === 0) {
    lines.push("  No frame over 25 ms while measuring.");
    return;
  }
  for (const p of withHitches) {
    lines.push(`  ${p.name}`);
    for (const h of p.hitches) lines.push(hitchLine(h));
  }
}

function printStress(lines, report) {
  const name =
    report.mode === "capped"
      ? `Capped stress run, the page's frames held to ${report.frameCap ?? frameCap} a second`
      : "Stress run";
  lines.push("");
  if (report.uncapped) {
    lines.push(
      `${name} with vsync off (${UNCAPPED_FLAGS.join(" ")}), one 60 Hz camera step per frame; an idle frame takes ${report.idleFrameMs} ms`,
    );
  } else {
    lines.push(
      `${name} with vsync off: Chrome still paced frames at ${report.idleFrameMs} ms, so paced phases are judged like the vsync run`,
    );
  }
  lines.push(
    `${pad("phase", 16)}${padLeft("frames", 7)}${padLeft("fps", 6)}${padLeft("p50", 7)}${padLeft("p95", 7)}${padLeft("p99", 7)}${padLeft("max", 8)}${padLeft("main95", 8)}${padLeft("eng95", 7)}${padLeft("boards", 8)}${padLeft("nodes", 8)}  pace   60fps`,
  );
  for (const p of report.phases) {
    lines.push(
      `${pad(p.name, 16)}${padLeft(p.frames, 7)}${padLeft(p.fps, 6)}${padLeft(fixed(p.p50), 7)}${padLeft(fixed(p.p95), 7)}${padLeft(fixed(p.p99), 7)}${padLeft(fixed(p.max), 8)}${padLeft(fixed(p.mainP95), 8)}${padLeft(fixed(p.engineWorkP95), 7)}${padLeft(p.mountedArtboardsMax, 8)}${padLeft(p.mountedNodesMax, 8)}  ${pad(p.paced ? "paced" : "free", 7)}${verdict(p)}`,
    );
  }
}

function printVsync(lines, report) {
  const hz = report.idleFrameMs > 0 ? Math.round(1000 / report.idleFrameMs) : 0;
  lines.push("");
  lines.push(
    `As a person sees it, paced by the display (decides the result): one refresh every ${report.idleFrameMs} ms (about ${hz} Hz)`,
  );
  lines.push(
    `${pad("phase", 16)}${padLeft("frames", 7)}${padLeft("p50", 7)}${padLeft("p95", 7)}${padLeft("max", 8)}${padLeft("dropped", 9)}${padLeft("main50", 8)}${padLeft("main95", 8)}${padLeft("mainmax", 9)}${padLeft("long", 6)}  60fps`,
  );
  for (const p of report.phases) {
    lines.push(
      `${pad(p.name, 16)}${padLeft(p.frames, 7)}${padLeft(fixed(p.p50), 7)}${padLeft(fixed(p.p95), 7)}${padLeft(fixed(p.max), 8)}${padLeft(`${p.dropped} ${percent(p.droppedShare)}`, 9)}${padLeft(fixed(p.mainP50), 8)}${padLeft(fixed(p.mainP95), 8)}${padLeft(fixed(p.mainMax), 9)}${padLeft(p.longTasks, 6)}  ${verdict(p)}`,
    );
  }
}

function printAgentCheck(lines, mode, check) {
  const cursors = check.cursors
    .map((c) => `${c.client || "?"} "${c.name}" in ${c.color}`)
    .join(", ");
  lines.push(
    `  ${pad(`${mode}:`, 10)}${check.pass ? "pass" : "FAIL"}${cursors ? `. ${cursors}` : ""}`,
  );
  for (const problem of check.problems) lines.push(`    ${problem}`);
  if (check.tags.length > 0)
    lines.push(`    tags seen: ${check.tags.slice(0, 4).join(", ")}`);
}

function printReport(runs) {
  const primary = primaryOf(runs);
  const lines = [];
  lines.push("");
  lines.push(
    `Delight canvas benchmark · ${count(primary.page.nodes)} nodes · ${primary.page.artboards} artboards (the agents phase then added ${count(primary.agentsAdded.nodes)} nodes in ${primary.agentsAdded.artboards} artboards)`,
  );
  lines.push(
    `Viewport ${primary.viewport.width}×${primary.viewport.height} @${primary.viewport.dpr}x · GPU ${primary.gpu ?? "unknown"}`,
  );
  lines.push(`Browser ${primary.userAgent}`);
  const t = primary.timings;
  lines.push(
    `Load: generate ${t.generateMs} ms · store ${t.storeMs} ms · first frame ${t.firstFrameMs} ms · settled ${t.settledMs} ms`,
  );
  lines.push(`60 fps means: ${primary.verdictBasis}`);

  if (runs.vsync) printVsync(lines, runs.vsync);
  if (runs.uncapped) printStress(lines, runs.uncapped);
  if (runs.capped) printStress(lines, runs.capped);

  for (const [mode, report] of Object.entries(runs)) {
    lines.push("");
    lines.push(
      `Slow frames (over 25 ms) while measuring, ${mode} run, with causes:`,
    );
    printHitches(lines, report);
  }

  const stalls = stressStalls(runs);
  if (stalls.length > 0) {
    lines.push("");
    lines.push(
      `Main-thread stalls over ${STALL_MS} ms in the uncapped run, checked against the capped run:`,
    );
    for (const entry of stalls) lines.push(stressLine(entry));
  }

  lines.push("");
  lines.push(
    "Warm-up before measuring (first use of fonts, shaders and each kind of content; not counted):",
  );
  for (const [mode, report] of Object.entries(runs)) {
    const w = report.warmup;
    lines.push(
      `  ${pad(`${mode}:`, 10)}${w.frames} frames in ${count(w.durationMs)} ms, slowest ${w.max} ms, ${w.over33} over 33 ms`,
    );
    for (const h of w.hitches) lines.push(hitchLine(h));
  }

  lines.push("");
  lines.push(
    "Agent cursors (two agents, one Codex and one Claude, each with a two-word name under its arrow in its own color):",
  );
  for (const [mode, report] of Object.entries(runs))
    printAgentCheck(lines, mode, report.agentCheck);

  const m = primary.memory;
  lines.push("");
  lines.push(
    `JS heap: ${m.heapMBAfterLoad ?? "?"} MB after load, ${m.heapMBAfterTour ?? "?"} MB after visiting 40 places, ${m.heapMBAfterRelease ?? "?"} MB back at the overview`,
  );
  lines.push(
    `DOM elements: ${m.domNodesAfterLoad} after load, ${m.domNodesAfterTour} after the tour, ${m.domNodesAfterRelease} back at the overview (${m.mountedArtboardsAfterRelease} artboards mounted)`,
  );
  lines.push(
    `Previews: ${m.previews} cached, ${m.previewMB} MB${m.userAgentMB !== null ? ` · whole page ${m.userAgentMB} MB` : ""}`,
  );
  lines.push("");
  for (const [mode, report] of Object.entries(runs)) {
    lines.push(
      `Result, ${mode}: ${report.summary.phasesMeeting60}/${report.summary.phasesMeasured} phases at 60 fps · worst p95 ${report.summary.worstP95} ms`,
    );
  }
  if (!headed && /swiftshader|software|llvmpipe/i.test(primary.gpu ?? "")) {
    lines.push(
      "Note: headless Chrome drew with software rendering here. Run with --headed for numbers that match what a person sees.",
    );
  }
  console.log(lines.join("\n"));
}

function problems(runs) {
  const failed = [];
  const warned = [];
  for (const [mode, report] of Object.entries(runs)) {
    for (const p of report.phases) {
      if (p.meets60 === false) {
        failed.push(
          p.paced
            ? `${mode} ${p.name}: ${percent(p.droppedShare)} of 60 Hz frames dropped, main thread p95 ${p.mainP95} ms`
            : `${mode} ${p.name}: p95 frame cost ${p.p95} ms is over one 60 Hz frame`,
        );
      }
      for (const h of p.hitches) {
        if (h.intervalMs <= STALL_MS) continue;
        // The uncapped run's main-thread stalls are judged below, against
        // the capped run.
        if (mode === "uncapped" && h.mainThread) continue;
        const line = `${mode} ${p.name}: one ${h.intervalMs} ms frame. ${h.cause}`;
        if (h.mainThread) failed.push(line);
        else warned.push(line);
      }
    }
    if (!report.agentCheck.pass) {
      failed.push(
        `${mode} agent cursors: ${report.agentCheck.problems.join("; ")}`,
      );
    }
    const m = report.memory;
    if (m.domNodesAfterRelease > m.domNodesAfterLoad * 1.5 + 500) {
      failed.push(
        `${mode} offscreen DOM not released: ${m.domNodesAfterRelease} elements at the overview, ${m.domNodesAfterLoad} after load`,
      );
    }
  }
  for (const entry of stressStalls(runs)) {
    const line = stressLine(entry, "uncapped ");
    if (entry.verdict === "queue") warned.push(line);
    else failed.push(line);
  }
  return { failed, warned };
}

/** Starts Chrome on the page and waits for its report. */
async function runOnce(chrome, base, mode, waitForReport) {
  const cap = mode === "capped" ? `&cap=${frameCap}` : "";
  const url = `${base}?scenario=bench&auto=1&nodes=${nodes}&mode=${mode}${cap}`;
  const profile = mkdtempSync(join(tmpdir(), "delight-bench-"));
  const chromeArgs = [
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--disable-features=CalculateNativeWinOcclusion,Translate",
    "--enable-precise-memory-info",
    "--js-flags=--expose-gc",
    "--ignore-gpu-blocklist",
    "--window-size=1440,900",
    "--window-position=0,0",
    ...(mode === "vsync" ? [] : UNCAPPED_FLAGS),
    ...(headed
      ? [`--app=${url}`]
      : ["--headless=new", "--hide-scrollbars", "--mute-audio", url]),
  ];
  console.log(
    `\nRun ${mode}: opening ${chrome}${headed ? "" : " (headless)"}\n${url}`,
  );
  const browser = spawn(chrome, chromeArgs, {
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  browser.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  const exited = new Promise((resolve) =>
    browser.on("exit", (code) => resolve(code)),
  );
  let timer = null;
  try {
    return await Promise.race([
      waitForReport,
      exited.then((code) => {
        throw new Error(
          `Chrome exited (code ${code}) before the ${mode} run finished.\n${stderr}`,
        );
      }),
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `No result from the ${mode} run after ${timeoutMs / 1000} s.`,
              ),
            ),
          timeoutMs,
        );
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    browser.kill("SIGTERM");
    const closed = await Promise.race([
      exited.then(() => true),
      sleep(5000).then(() => false),
    ]);
    if (!closed) browser.kill("SIGKILL");
    browser.stderr.destroy();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function main() {
  const modes = modesOf(modeArg);
  let deliver = () => {};
  const config = createBenchConfig((report) => deliver(report));

  if (!skipBuild) {
    console.log("Building the benchmark page…");
    await build({ ...config, configFile: false, logLevel: "warn" });
  }
  const server = await preview({
    ...config,
    configFile: false,
    logLevel: "warn",
    preview: { ...config.preview, port, strictPort: false },
  });
  const base = server.resolvedUrls?.local?.[0] ?? `http://localhost:${port}/`;
  const chrome = findChrome();

  const runs = {};
  try {
    for (const mode of modes) {
      const waitForReport = new Promise((resolve) => {
        deliver = resolve;
      });
      const report = await runOnce(chrome, base, mode, waitForReport);
      if (report.error) {
        console.error(`The ${mode} run failed on the page:\n${report.error}`);
        process.exitCode = 1;
        return;
      }
      runs[mode] = report;
    }
  } finally {
    await server.close();
  }

  printReport(runs);
  mkdirSync(resultsDir, { recursive: true });
  const stamp = primaryOf(runs).startedAt.replace(/[:.]/g, "-");
  const file = join(resultsDir, `bench-${stamp}.json`);
  const json = `${JSON.stringify(runs, null, 2)}\n`;
  writeFileSync(file, json);
  writeFileSync(join(resultsDir, "latest.json"), json);
  console.log(`Saved ${file}`);

  const { failed, warned } = problems(runs);
  if (warned.length > 0) {
    console.log(
      `\nLong frames reported but not failed (off the main thread, or uncapped stalls that the capped run shows to be the drawing queue):\n- ${warned.join("\n- ")}`,
    );
  }
  if (failed.length > 0) {
    console.log(
      `\n${strict ? "Failed" : "Below target"}:\n- ${failed.join("\n- ")}`,
    );
    if (strict) process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => {
    // Nothing should keep the runner alive once the result is printed.
    process.exit(process.exitCode ?? 0);
  });
