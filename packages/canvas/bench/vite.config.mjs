import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The benchmark and demo page. Served cross-origin isolated so the browser
 * can measure the page's whole memory.
 */

const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

const REPORT_PATH = "/__delight-bench/report";

function printSummary(report) {
  if (!report || report.error) {
    console.log("[bench] failed:", report?.error ?? "no report");
    return;
  }
  console.log(
    `[bench] ${report.mode}: worst p95 ${report.summary.worstP95} ms, ` +
      `${report.summary.phasesMeeting60}/${report.summary.phasesMeasured} phases at 60 fps, ` +
      `agent cursors ${report.agentCheck.pass ? "pass" : "fail"}`,
  );
}

/** Receives the benchmark's result from the page. */
export function reportPlugin(onReport = printSummary) {
  const handler = (req, res, next) => {
    if (req.url !== REPORT_PATH || req.method !== "POST") {
      next();
      return;
    }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      res.statusCode = 204;
      res.end();
      try {
        onReport(JSON.parse(body));
      } catch (error) {
        onReport({ error: String(error) });
      }
    });
  };
  return {
    name: "delight-bench-report",
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

export function createBenchConfig(onReport) {
  return defineConfig({
    root: fileURLToPath(new URL(".", import.meta.url)),
    plugins: [react(), reportPlugin(onReport)],
    build: {
      outDir: fileURLToPath(new URL("../dist", import.meta.url)),
      emptyOutDir: true,
      target: "es2023",
      // Readable function names in the browser's long-frame reports.
      minify: false,
    },
    server: { port: 5199, headers: isolation },
    preview: { port: 5199, headers: isolation },
  });
}

export default createBenchConfig();
