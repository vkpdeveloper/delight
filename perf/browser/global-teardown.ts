// After the browser-scale specs: writes `summary.md` in the results folder
// from the JSON each spec saved. It names the hardware, the dataset, the
// configuration and the exact build, and reports each measure against
// 60 fps. A scene that missed is reported as missed.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { join } from "node:path";
import { describeDataset } from "./dataset";
import type { SceneStats, TabMemory } from "./support/measure";

// biome-ignore lint/suspicious/noExplicitAny: results are read back from JSON
type Any = any;

function run(command: string, args: string[]): string | null {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function read(dir: string, name: string): Any | null {
  const path = join(dir, `${name}.json`);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function hardware(): string[] {
  const lines: string[] = [];
  if (platform() === "darwin") {
    const chip = run("sysctl", ["-n", "machdep.cpu.brand_string"]);
    const model = run("sysctl", ["-n", "hw.model"]);
    const cores = run("sysctl", ["-n", "hw.ncpu"]);
    const os = run("sw_vers", ["-productVersion"]);
    const build = run("sw_vers", ["-buildVersion"]);
    const disk = run("diskutil", ["info", "/"]) ?? "";
    const field = (label: string) =>
      new RegExp(`^\\s*${label}:\\s*(.+)$`, "m")
        .exec(disk)?.[1]
        ?.replace(/\s*\(.*$/, "")
        .trim();
    const size = field("Disk Size") ?? field("Container Total Space");
    const solid = field("Solid State");
    const media =
      [
        field("Device / Media Name"),
        size,
        solid === "Yes" ? "SSD" : solid === "No" ? "not an SSD" : undefined,
      ]
        .filter((part) => part)
        .join(", ") || "unknown";
    lines.push(
      `- **Chip:** ${chip ?? "unknown"} (${cores ?? "?"} cores), ${model ?? ""}`,
    );
    lines.push(`- **Memory:** ${(totalmem() / 1024 ** 3).toFixed(0)} GB`);
    lines.push(`- **Disk:** ${media}`);
    lines.push(`- **OS:** macOS ${os ?? "?"} (${build ?? "?"}), ${arch()}`);
  } else {
    const cpu = cpus()[0]?.model ?? "unknown";
    lines.push(`- **Chip:** ${cpu} (${cpus().length} cores)`);
    lines.push(`- **Memory:** ${(totalmem() / 1024 ** 3).toFixed(0)} GB`);
    const disk = run("df", ["-h", process.cwd()])?.split("\n")[1];
    lines.push(`- **Disk:** ${disk?.replace(/\s+/g, " ") ?? "unknown"}`);
    lines.push(`- **OS:** ${platform()} ${release()}, ${arch()}`);
  }
  return lines;
}

function ms(value: number | null | undefined): string {
  return value === null || value === undefined || Number.isNaN(value)
    ? "n/a"
    : `${value} ms`;
}

function mib(value: number | null | undefined): string {
  return value === null || value === undefined ? "n/a" : `${value} MiB`;
}

function memoryLine(
  label: string,
  memory: TabMemory | null | undefined,
): string {
  if (!memory) return `- **${label}:** not measured`;
  return `- **${label}:** JS heap ${mib(memory.jsHeapUsedMiB)} used of ${mib(
    memory.jsHeapTotalMiB,
  )}, ${memory.domNodes} DOM nodes, renderer ${mib(memory.rendererRssMiB)}, GPU process ${mib(
    memory.gpuRssMiB,
  )}`;
}

function sceneRow(stats: SceneStats): string {
  const verdict = stats.meets60 ? "met" : "**missed**";
  return `| ${stats.scene} | ${stats.description} | ${stats.medianFrameMs} | ${stats.p95FrameMs} | ${stats.longestFrameMs} | ${(
    stats.dropped60Ratio * 100
  ).toFixed(1)}% | ${stats.inputToFrameP95Ms} | ${verdict} |`;
}

/** The huge artboard's line in the result, saying plainly what was not measured. */
function hugeVerdict(huge: Any): string {
  const bar = huge.budgets;
  const mountedLayers = huge.mounted?.full?.canvasNodes ?? 0;
  if (huge.mountAt100Ms === null || mountedLayers === 0) {
    return `- **Huge artboard stays usable:** **missed**: its layers never mounted at ${Math.round(
      (huge.zoom?.full ?? 0) * 100,
    )}%, so selection and pan over it were not measured.`;
  }
  const sel = huge.selection;
  const selection =
    sel.clicks === 0
      ? "selection not measured (no cells in view to click)"
      : `selection ${
          sel.shown === sel.clicks && sel.shownP95Ms <= bar.selectMs
            ? "met"
            : "**missed**"
        } (${sel.shown} of ${sel.clicks} clicks shown, p95 ${ms(sel.shownP95Ms)}, bar ${bar.selectMs} ms)`;
  const panScenes = (huge.scenes as SceneStats[]).filter(
    (s) => s.scene !== "huge-overview-pan",
  );
  const pan =
    panScenes.length === 0
      ? "pan not measured"
      : `pan ${
          panScenes.every((s) => s.inputToFrameP95Ms <= bar.panAnswerP95Ms)
            ? "met"
            : "**missed**"
        } (wheel to frame p95 ${panScenes
          .map((s) => `${s.scene} ${ms(s.inputToFrameP95Ms)}`)
          .join(
            ", ",
          )}, bar ${bar.panAnswerP95Ms} ms, with ${mountedLayers} layers mounted)`;
  return `- **Huge artboard stays usable:** ${selection}; ${pan}. Its frame times are in the table against 60 fps.`;
}

/** A history entry's change counts, in words. */
function changeSummary(summary: Any): string {
  if (typeof summary !== "object" || summary === null) return String(summary);
  const parts = [
    `${summary.created ?? 0} created`,
    `${summary.updated ?? 0} updated`,
    `${summary.deleted ?? 0} deleted`,
  ];
  const lists: [string, unknown][] = [
    ["artboards", summary.artboardIds],
    ["components", summary.componentIds],
    ["variables", summary.variableIds],
  ];
  for (const [label, ids] of lists) {
    if (Array.isArray(ids) && ids.length > 0) {
      parts.push(`${ids.length} ${label}`);
    }
  }
  return parts.join(", ");
}

/** Flags an agent write that took over a second to return. */
function slowWrite(value: number | null | undefined): string {
  return typeof value === "number" && value > 1_000
    ? " (**slow**: over 1 s)"
    : "";
}

export default async function globalTeardown(): Promise<void> {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: set by global setup
  const dir = process.env.PERF_RESULTS_DIR;
  if (!dir || !existsSync(dir)) return;

  const sha = run("git", ["rev-parse", "HEAD"]) ?? "unknown";
  const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "unknown";
  const dirty =
    (run("git", ["status", "--porcelain", "--untracked-files=no"]) ?? "") !==
    "";
  const seed = read(dir, "seed");
  const browser = read(dir, "browser");
  const scale = read(dir, "scale-page");
  const dense = read(dir, "dense-artboard");
  const huge = read(dir, "huge-artboard");
  const token = read(dir, "token-change");
  const memory = read(dir, "memory");
  const dataset = describeDataset() as Any;

  const out: string[] = [];
  out.push(
    "# Browser scale: 100,000-node canvas and dense artboard (W3-03)",
    "",
  );
  out.push(`Run on ${new Date().toISOString()}.`, "");

  // ---- verdict
  const scenes: SceneStats[] = [
    ...((scale?.scenes as SceneStats[]) ?? []),
    ...((dense?.scenes as SceneStats[]) ?? []),
  ];
  const missed = scenes.filter((s) => !s.meets60);
  out.push("## Result", "");
  if (!scale || !dense) {
    out.push(
      "- **Pan and zoom at 60 fps:** not fully measured; a spec did not save its results (see below).",
    );
  } else if (missed.length === 0) {
    out.push(
      `- **Pan and zoom at 60 fps:** met in all ${scenes.length} scenes on the 100,000-node page and the dense artboard (median frame time at most 16.7 ms).`,
    );
  } else {
    out.push(
      `- **Pan and zoom at 60 fps:** missed in ${missed.length} of ${scenes.length} scenes: ${missed
        .map((s) => `${s.scene} (median ${s.medianFrameMs} ms)`)
        .join(", ")}.`,
    );
  }
  if (huge) out.push(hugeVerdict(huge));
  else out.push("- **Huge artboard stays usable:** not measured.");
  if (token) {
    out.push(
      `- **Token change:** ${token.repaint.changedTokenLayers} layers repainted of ${token.view.mountedTokenLayers} mounted (${token.usedBy.layers} on the page use the token, with ${token.usedBy.buttonInstances} Button instances); every layer in view changed ${ms(
        token.repaint.arrivalToAllInViewMs,
      )} after the change arrived. The agent's write took ${ms(
        token.write.roundTripMs,
      )} to return${slowWrite(token.write.roundTripMs)}, and the change reached the editor ${ms(
        token.write.sendToArrivalMs,
      )} after it was sent.`,
    );
  } else {
    out.push("- **Token change:** not measured.");
  }
  if (memory) {
    out.push(
      `- **Retained memory after ${memory.cycles} navigation cycles:** ${memory.retained.heapGrowthMiB} MiB of JS heap (${(
        memory.retained.heapGrowthShare * 100
      ).toFixed(
        1,
      )}%)${memory.retained.flagged ? ", **flagged** (over 20%); reported for review, not a pass or fail bar" : ", under the 20% flag"}.`,
    );
  } else {
    out.push("- **Retained memory:** not measured.");
  }
  out.push("");

  // ---- build and hardware
  out.push("## Build and machine", "");
  out.push(
    `- **Git SHA:** \`${sha}\` on \`${branch}\`${dirty ? " (working tree has changes)" : ""}`,
  );
  out.push(...hardware());
  if (browser) {
    out.push(
      `- **Browser:** Chromium ${browser.version}, ${browser.headless ? "headless" : "headed"}, viewport ${browser.viewport.width} x ${browser.viewport.height} at ${browser.devicePixelRatio}x, idle frame ${browser.idleFrameMs} ms`,
    );
  }
  out.push(
    "- **Configuration:** release `delight` server (one per spec, on a copy of the seeded folder), the editor it embeds, Playwright with one worker, `-c perf/browser`.",
  );
  out.push("");

  // ---- dataset
  out.push("## Dataset", "");
  out.push(
    `- **Scale page:** ${dataset.scalePage.nodes.toLocaleString("en-US")} nodes on ${dataset.scalePage.artboards} artboards: ${dataset.scalePage.screens.count} screens of ${dataset.scalePage.screens.nodesEach} nodes and the dense artboard (${dataset.scalePage.dense.nodes.toLocaleString("en-US")} nodes in ${dataset.scalePage.dense.size}).`,
  );
  out.push(
    `- **Huge artboard:** ${dataset.hugePage.nodes.toLocaleString("en-US")} nodes in ${dataset.hugePage.size}, on its own page.`,
  );
  out.push(
    `- **Token:** \`${dataset.token.id}\`, used by ${dataset.token.buttonInstances.toLocaleString("en-US")} linked Button instances and filled by ${dataset.token.layersFilledWithIt.toLocaleString("en-US")} layers.`,
  );
  out.push(
    `- **Expanded instance count:** ${dataset.token.buttonInstances.toLocaleString("en-US")} Button instances on the scale page, each drawn by the editor as one box; ${(
      dataset.totalNodes as number
    ).toLocaleString("en-US")} nodes added to the Atom project in all.`,
  );
  if (seed) {
    const report = seed.marker?.report;
    out.push(
      `- **Seeded:** ${seed.seededFrom}${report && !report.alreadySeeded ? `, ${report.nodes.toLocaleString("en-US")} nodes in ${report.writes} MCP writes, ${Number(report.seconds).toFixed(0)} s` : ""}.`,
    );
  }
  out.push("");

  // ---- frame times
  out.push("## Pan and zoom", "");
  out.push(
    "Frame times are the gaps between animation frames while a wheel event moves the camera every frame. 60 fps means a median of at most 16.7 ms, judged on the median as reported to 0.1 ms (a 60 Hz display shows a frame every 16.67 ms). Dropped is the share of 60 Hz frames missed. Wheel to frame is from the event to the frame that showed the camera move.",
    "",
  );
  const allScenes: SceneStats[] = [
    ...scenes,
    ...(((huge?.scenes as SceneStats[]) ?? []) as SceneStats[]),
  ];
  if (allScenes.length > 0) {
    out.push(
      "| Scene | What moves | Median (ms) | p95 (ms) | Longest (ms) | Dropped | Wheel to frame p95 (ms) | 60 fps |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
      ...allScenes.map(sceneRow),
      "",
    );
    out.push(
      "Huge artboard scenes are reported against 60 fps for reference; its acceptance is that selection and pan respond.",
      "",
    );
  } else {
    out.push("No scenes were saved.", "");
  }

  // ---- load and mounted layers
  if (scale) {
    const load = scale.load;
    out.push("## Loading the 100,000-node page", "");
    out.push(
      `- **Canvas on the page:** ${ms(load.canvasOnPageMs)} after navigation; first artboard snapshot ${ms(
        load.firstArtboardSnapshotMs,
      )}, first artboard mounted as layers ${
        load.firstArtboardDrawnMs === null ||
        load.firstArtboardDrawnMs === undefined
          ? "not during loading (the page opens zoomed out, where artboards are drawn as pictures on one canvas, not as layers)"
          : ms(load.firstArtboardDrawnMs)
      }, all ${scale.artboards} artboards loaded ${ms(
        load.allArtboardsLoadedMs,
      )}.`,
    );
    out.push(
      `- **Initial interaction delay:** ${ms(load.initialInteractionDelayMs)} from the canvas appearing to the camera first answering a wheel event.`,
    );
    out.push(
      `- **Input while loading:** ${load.inputWhileLoading.answered} of ${load.inputWhileLoading.sent} small pans answered, p50 ${ms(
        load.inputWhileLoading.p50Ms,
      )}, p95 ${ms(load.inputWhileLoading.p95Ms)}, worst ${ms(load.inputWhileLoading.maxMs)}.`,
      "",
    );
  }
  out.push("## Mounted layers", "");
  const mountedRow = (label: string, zoom: number | undefined, m: Any) =>
    m
      ? `| ${label} | ${zoom === undefined ? "" : `${Math.round(zoom * 100)}%`} | ${m.canvasNodes} | ${m.canvasArtboards} | ${m.layerRows} | ${m.domElements} |`
      : null;
  const mountedRows = [
    mountedRow("Scale page, whole page", scale?.zoom.fit, scale?.mounted.fit),
    mountedRow("Scale page, 50%", scale?.zoom.half, scale?.mounted.half),
    mountedRow("Scale page, 100%", scale?.zoom.full, scale?.mounted.full),
    mountedRow("Dense artboard, whole", dense?.zoom.fit, dense?.mounted.fit),
    mountedRow("Dense artboard, 100%", dense?.zoom.full, dense?.mounted.full),
    mountedRow("Huge artboard, whole", huge?.zoom.fit, huge?.mounted.fit),
    mountedRow("Huge artboard, 100%", huge?.zoom.full, huge?.mounted.full),
  ].filter((row): row is string => row !== null);
  if (mountedRows.length > 0) {
    out.push(
      "| View | Zoom | Canvas layers | Artboards | Layer rows | DOM elements |",
      "| --- | --- | --- | --- | --- | --- |",
      ...mountedRows,
      "",
    );
  } else {
    out.push("Not measured.", "");
  }

  // ---- memory
  out.push("## Tab memory", "");
  out.push(memoryLine("100,000-node page loaded", scale?.memory.afterLoad));
  out.push(
    memoryLine("After its pan and zoom scenes", scale?.memory.afterScenes),
  );
  out.push(memoryLine("Dense artboard", dense?.memory));
  out.push(memoryLine("Huge artboard", huge?.memory));
  if (memory) {
    out.push(memoryLine("Navigation, first visit", memory.first));
    for (const cycle of memory.each as Any[]) {
      out.push(
        memoryLine(`Navigation, after cycle ${cycle.cycle}`, cycle.memory),
      );
    }
    out.push(
      `- **Retained after ${memory.cycles} cycles (${(memory.route as string[]).join(" → ")}):** heap ${memory.retained.heapGrowthMiB} MiB, ${memory.retained.domNodeGrowth} DOM nodes, ${memory.retained.listenerGrowth} listeners, renderer ${mib(
        memory.retained.rendererRssGrowthMiB,
      )}.`,
    );
  }
  out.push("Memory is read after a forced garbage collection.", "");

  // ---- huge artboard
  if (huge) {
    out.push("## Huge artboard", "");
    const center = huge.viewCenterAt100;
    out.push(
      `- **At ${Math.round((huge.zoom?.full ?? 0) * 100)}%:** view centered on page point ${center ? `${center.x}, ${center.y}` : "unknown"}; the cells mounted ${
        huge.mountAt100Ms === null || huge.mountAt100Ms === undefined
          ? "**never** (waited 60 s)"
          : `${huge.mountAt100Ms} ms after the zoom settled`
      }; ${huge.mounted?.full?.canvasNodes ?? 0} canvas layers mounted.`,
    );
  }
  if (huge && huge.selection.clicks > 0) {
    out.push(
      `- **Selection:** ${huge.selection.shown} of ${huge.selection.clicks} clicks showed the selection; p50 ${ms(
        huge.selection.shownP50Ms,
      )}, p95 ${ms(huge.selection.shownP95Ms)}, worst ${ms(huge.selection.shownMaxMs)} from pointer down to the frame that showed it.`,
    );
    out.push(
      `- **Layers panel:** marked the row in ${huge.selection.layersPanelMarked} of ${huge.selection.clicks} clicks, p50 ${ms(
        huge.selection.layersPanelP50Ms,
      )}, p95 ${ms(huge.selection.layersPanelP95Ms)}.`,
    );
  } else if (huge) {
    out.push(
      "- **Selection:** not measured; no cells were mounted in view to click.",
    );
  }
  if (huge) out.push("");

  // ---- token change
  if (token) {
    out.push("## Token change", "");
    const outcome = token.write.outcome ?? {};
    out.push(
      `- **Change:** \`${token.token}\` to ${token.to} by an agent over MCP; the write returned in ${ms(
        token.write.roundTripMs,
      )}${slowWrite(token.write.roundTripMs)}${outcome.operationId ? ` (operation ${outcome.operationId})` : ""}, and the change arrived on the editor's socket ${ms(
        token.write.sendToArrivalMs,
      )} after it was sent. The trace around the write is not counted.`,
    );
    const before = token.database.historyBefore?.sequence;
    const after = token.database.historyAfter?.sequence;
    out.push(
      `- **Database writes:** ${before !== undefined && after !== undefined ? `${after - before} history entr${after - before === 1 ? "y" : "ies"}` : "history not read"}${
        token.database.historyAfter?.summary
          ? ` (${changeSummary(token.database.historyAfter.summary)})`
          : ""
      }; project file ${token.database.fileGrowthBytes} bytes and write-ahead log ${token.database.walGrowthBytes} bytes larger.`,
    );
    out.push(
      `- **Subscription traffic:** ${token.subscription.messages} messages, ${token.subscription.bytes} bytes, ${token.subscription.patches} patches, ${token.subscription.artboardSnapshots} artboard snapshots to the editor tab.`,
    );
    out.push(
      `- **In view:** ${token.view.visibleTokenLayers} token layers and ${token.view.visibleInstances} Button instances; ${token.view.mountedTokenLayers} token layers and ${token.view.mountedInstances} instances mounted, of ${token.usedBy.layers} and ${token.usedBy.buttonInstances} on the page.`,
    );
    out.push(
      `- **Repaint:** first layer in view ${ms(token.repaint.arrivalToFirstMs)} and all in view ${ms(
        token.repaint.arrivalToAllInViewMs,
      )} after the change arrived on the socket (${ms(token.repaint.sendToAllInViewMs)} from sending the write).`,
    );
    out.push(
      `- **What the canvas touched:** ${token.repaint.changedTokenLayers} token layers, ${token.repaint.changedOtherLayers} other layers, ${token.repaint.remountedLayers} layers mounted again and ${token.repaint.unmountedLayers} unmounted.`,
      "",
    );
  }

  // ---- diagnostics
  const diagDir = join(dir, "diagnostics");
  const diagnostics = existsSync(diagDir) ? readdirSync(diagDir).sort() : [];
  if (diagnostics.length > 0) {
    out.push("## Diagnostics", "");
    out.push("A spec saved these when a step failed or a check missed:", "");
    for (const file of diagnostics) {
      const report = read(diagDir, file.replace(/\.json$/, ""));
      if (!report) continue;
      const state = report.state ?? {};
      out.push(
        `- **${file.replace(/\.json$/, "")}:** ${report.step}: ${String(report.error).split("\n")[0]}`,
        `  - Page: canvas ${state.canvas ? `${Math.round(state.canvas.width)} x ${Math.round(state.canvas.height)}` : "missing"}, ${state.artboardsMounted ?? "?"} artboards and ${state.nodesMounted ?? "?"} layers mounted; socket ${state.socket ? `${state.socket.messages} messages, ${state.socket.bytes} bytes, ${state.socket.artboardSnapshots} artboard snapshots` : "not seen"}.`,
        `  - Page text: ${JSON.stringify(String(state.bodyText ?? "").slice(0, 160))}`,
        `  - Console: ${(report.console as string[]).slice(-3).join(" | ") || "nothing logged"}`,
        `  - Full details: [diagnostics/${file}](diagnostics/${file})`,
      );
    }
    out.push("");
  }

  // ---- traces
  const traceDir = join(dir, "traces");
  const traces = existsSync(traceDir) ? readdirSync(traceDir).sort() : [];
  out.push("## Traces", "");
  if (traces.length > 0) {
    out.push(
      "Chrome performance traces, gzipped; unzip and load in Chrome's Performance panel.",
      "",
      ...traces.map((name) => `- [traces/${name}](traces/${name})`),
      "",
    );
  } else {
    out.push("No traces were saved.", "");
  }

  const missing = [
    ["scale-page", scale],
    ["dense-artboard", dense],
    ["huge-artboard", huge],
    ["token-change", token],
    ["memory", memory],
  ]
    .filter(([, value]) => value === null)
    .map(([name]) => name);
  if (missing.length > 0) {
    out.push(
      "## Missing",
      "",
      `These specs saved no results, so their measures are not reported: ${missing.join(", ")}.`,
      "",
    );
  }

  writeFileSync(join(dir, "summary.md"), `${out.join("\n")}\n`);
  process.stdout.write(`[perf] summary: ${join(dir, "summary.md")}\n`);
}
