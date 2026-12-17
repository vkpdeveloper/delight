#!/usr/bin/env node
/**
 * Builds the benchmark page, serves it, opens it in the Chrome already on
 * this machine and prints frame times, mounted layers and memory.
 *
 *   bun run bench                  headless Chrome, 100,000 nodes
 *   bun run bench -- --headed      a real window (best on a desktop session)
 *   bun run bench -- --nodes 50000 --strict --no-build
 *
 * --strict exits with an error when a pan or zoom phase misses 60 fps or
 * offscreen DOM isn't released. Set CHROME_PATH to pick a browser.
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
const resultsDir = fileURLToPath(new URL("../bench-results/", import.meta.url));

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

const pad = (value, width) => String(value).padEnd(width);
const padLeft = (value, width) => String(value).padStart(width);
const percent = (share) => `${(share * 100).toFixed(1)}%`;

function printReport(report) {
  const lines = [];
  lines.push("");
  lines.push(
    `Delight canvas benchmark · ${report.page.nodes.toLocaleString("en-US")} nodes · ${report.page.artboards} artboards`,
  );
  lines.push(
    `Viewport ${report.viewport.width}×${report.viewport.height} @${report.viewport.dpr}x · GPU ${report.gpu ?? "unknown"}`,
  );
  lines.push(`Browser ${report.userAgent}`);
  const t = report.timings;
  lines.push(
    `Load: generate ${t.generateMs} ms · store ${t.storeMs} ms · first frame ${t.firstFrameMs} ms · settled ${t.settledMs} ms`,
  );
  lines.push("");
  lines.push(
    `${pad("phase", 16)}${padLeft("frames", 7)}${padLeft("p50", 8)}${padLeft("p95", 8)}${padLeft("p99", 8)}${padLeft("max", 8)}${padLeft(">16.7", 8)}${padLeft(">33", 7)}${padLeft("eng p95", 9)}${padLeft("long", 6)}${padLeft("boards", 8)}${padLeft("nodes", 8)}  60fps`,
  );
  for (const p of report.phases) {
    lines.push(
      `${pad(p.name, 16)}${padLeft(p.frames, 7)}${padLeft(p.p50.toFixed(1), 8)}${padLeft(p.p95.toFixed(1), 8)}${padLeft(p.p99.toFixed(1), 8)}${padLeft(p.max.toFixed(1), 8)}${padLeft(percent(p.slowShare), 8)}${padLeft(percent(p.jankShare), 7)}${padLeft(p.engineWorkP95.toFixed(1), 9)}${padLeft(p.longTasks, 6)}${padLeft(p.mountedArtboardsMax, 8)}${padLeft(p.mountedNodesMax, 8)}  ${p.meets60 === null ? "-" : p.meets60 ? "yes" : "NO"}`,
    );
  }
  const m = report.memory;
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
  lines.push(
    `Result: worst p95 ${report.summary.worstP95} ms · ${report.summary.phasesMeeting60}/${report.summary.phasesMeasured} phases at 60 fps`,
  );
  if (!headed && /swiftshader|software|llvmpipe/i.test(report.gpu ?? "")) {
    lines.push(
      "Note: headless Chrome drew with software rendering here. Run with --headed for numbers that match what a person sees.",
    );
  }
  console.log(lines.join("\n"));
}

function problems(report) {
  const out = [];
  for (const p of report.phases) {
    if (p.meets60 === false)
      out.push(`${p.name}: p95 ${p.p95} ms is over one 60 Hz frame`);
  }
  const m = report.memory;
  if (m.domNodesAfterRelease > m.domNodesAfterLoad * 1.5 + 500) {
    out.push(
      `offscreen DOM not released: ${m.domNodesAfterRelease} elements at the overview, ${m.domNodesAfterLoad} after load`,
    );
  }
  return out;
}

async function main() {
  let resolveReport;
  const reported = new Promise((resolve) => {
    resolveReport = resolve;
  });
  const config = createBenchConfig((report) => resolveReport(report));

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
  const url = `${base}?scenario=bench&auto=1&nodes=${nodes}`;

  const chrome = findChrome();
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
    ...(headed
      ? [`--app=${url}`]
      : ["--headless=new", "--hide-scrollbars", "--mute-audio", url]),
  ];
  console.log(`Opening ${chrome}${headed ? "" : " (headless)"}`);
  console.log(url);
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

  let report;
  try {
    report = await Promise.race([
      reported,
      exited.then((code) => {
        throw new Error(
          `Chrome exited (code ${code}) before the benchmark finished.\n${stderr}`,
        );
      }),
      new Promise((_, reject) => {
        // unref: a finished run must not wait for this timer to exit.
        setTimeout(
          () => reject(new Error(`No result after ${timeoutMs / 1000} s.`)),
          timeoutMs,
        ).unref();
      }),
    ]);
  } finally {
    browser.kill("SIGTERM");
    await server.close();
    setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
  }

  if (report.error) {
    console.error(`The benchmark page failed:\n${report.error}`);
    process.exitCode = 1;
    return;
  }
  printReport(report);
  mkdirSync(resultsDir, { recursive: true });
  const stamp = report.startedAt.replace(/[:.]/g, "-");
  const file = join(resultsDir, `bench-${stamp}.json`);
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(
    join(resultsDir, "latest.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  console.log(`Saved ${file}`);

  const found = problems(report);
  if (found.length > 0) {
    console.log(
      `\n${strict ? "Failed" : "Below target"}:\n- ${found.join("\n- ")}`,
    );
    if (strict) process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
