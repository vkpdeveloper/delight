// The viewer the stalled-viewer drill freezes with SIGSTOP: a separate
// process that mirrors artboards over /ws like an editor tab and writes
// what it holds to a file when asked on stdin.
//
//   bun viewer-child.ts <url> <projectId> <artboardId,artboardId,...>
//
// stdin commands, one per line: `dump <path>`, `quit`.

import { renameSync, writeFileSync } from "node:fs";
import { SyncViewer } from "./lib/sync.ts";

const [url, projectId, artboards] = process.argv.slice(2);
if (!url || !projectId || !artboards) {
  console.error("usage: viewer-child.ts <url> <projectId> <artboardId,...>");
  process.exit(2);
}

const viewer = new SyncViewer(
  url,
  projectId,
  artboards.split(","),
  `drill-viewer-${process.pid}`,
  true,
);
viewer.start();
console.log(`viewer ${process.pid} watching ${artboards}`);

for await (const line of console) {
  const [command, path] = line.trim().split(/\s+/, 2);
  if (command === "dump" && path) {
    writeFileSync(`${path}.tmp`, JSON.stringify(viewer.state()));
    renameSync(`${path}.tmp`, path);
  } else if (command === "quit") {
    break;
  }
}
viewer.close();
process.exit(0);
