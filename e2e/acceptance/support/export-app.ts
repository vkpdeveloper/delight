// Builds a React export in a copy of `fixtures/export-app`, the plain Vite,
// React and Tailwind app that proves an export works in a real codebase,
// and serves the build so the person can use the exported screen.
//
// The copy reuses the fixture's own `node_modules`; install them once with
// `cd fixtures/export-app && bun install` (the Mac Mini commands do).

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, sep } from "node:path";
import type { ExportOutput } from "./agent";
import { ROOT } from "./server";

export const FIXTURE = join(ROOT, "fixtures", "export-app");

/** Where the exported component lives, and the name it exports. */
export function screenModule(out: ExportOutput): {
  file: string;
  name: string;
} {
  const file = out.files.find(
    (f) => f.path.startsWith("src/delight/") && f.path.endsWith(".tsx"),
  );
  if (!file) {
    throw new Error(
      `The export has no screen under src/delight/: ${out.files.map((f) => f.path).join(", ")}`,
    );
  }
  const exported = /export\s+(?:default\s+)?function\s+([A-Z]\w*)/.exec(
    file.contents ?? "",
  );
  const base = file.path.slice("src/delight/".length, -".tsx".length);
  return { file: base, name: exported?.[1] ?? base };
}

function safePath(root: string, relative: string): string {
  const target = normalize(join(root, relative));
  if (!target.startsWith(root + sep)) {
    throw new Error(`The export wants to write outside the app: ${relative}`);
  }
  return target;
}

function run(cwd: string, command: string, args: string[]): void {
  const done = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env },
    timeout: 240_000,
  });
  if (done.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed in ${cwd}:\n${done.stdout}\n${done.stderr}`,
    );
  }
}

export interface BuiltApp {
  dir: string;
  dist: string;
  dispose(): void;
}

/**
 * Writes the export into a fresh copy of the fixture app, then type-checks
 * and builds it. Files that came without contents are downloaded from the
 * server that exported them.
 */
export async function buildExport(
  server: { baseUrl: string },
  out: ExportOutput,
): Promise<BuiltApp> {
  if (!existsSync(join(FIXTURE, "node_modules"))) {
    throw new Error(
      "fixtures/export-app has no node_modules. Run `cd fixtures/export-app && bun install` once.",
    );
  }
  const dir = mkdtempSync(join(tmpdir(), "delight-export-app-"));
  cpSync(FIXTURE, dir, {
    recursive: true,
    filter: (source) => {
      const rel = source.slice(FIXTURE.length);
      return !/^[/\\](node_modules|dist)([/\\]|$)/.test(rel);
    },
  });
  symlinkSync(join(FIXTURE, "node_modules"), join(dir, "node_modules"), "dir");

  for (const file of out.files) {
    const target = safePath(dir, file.path);
    mkdirSync(dirname(target), { recursive: true });
    if (file.contents !== undefined && file.contents !== null) {
      writeFileSync(target, file.contents);
    } else if (file.url) {
      const reply = await fetch(new URL(file.url, server.baseUrl));
      if (!reply.ok) {
        throw new Error(`Couldn't download ${file.path}: ${reply.status}`);
      }
      writeFileSync(target, Buffer.from(await reply.arrayBuffer()));
    } else {
      throw new Error(`${file.path} came with neither contents nor a URL.`);
    }
  }

  const screen = screenModule(out);
  writeFileSync(
    join(dir, "src", "App.tsx"),
    [
      `import { ${screen.name} } from "./delight/${screen.file}";`,
      "",
      "export function App() {",
      `  return <${screen.name} />;`,
      "}",
      "",
    ].join("\n"),
  );

  run(dir, "bun", ["x", "tsc", "--noEmit"]);
  run(dir, "bun", ["x", "vite", "build"]);
  return {
    dir,
    dist: join(dir, "dist"),
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

/** Serves a built app on loopback; returns its address. */
export async function serve(
  dist: string,
): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer(async (request, response) => {
    const path = decodeURIComponent((request.url ?? "/").split("?")[0] ?? "/");
    const file =
      path === "/" || !extname(path) ? join(dist, "index.html") : join(dist, path);
    if (!normalize(file).startsWith(dist)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      response.writeHead(200, {
        "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

/**
 * Every exported file's bytes, by path, downloading from the server that
 * exported them when a file came without its contents.
 */
export async function exportBytes(
  server: { baseUrl: string },
  out: ExportOutput,
): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const file of out.files) {
    if (file.contents !== undefined && file.contents !== null) {
      files.set(file.path, Buffer.from(file.contents));
      continue;
    }
    if (!file.url) {
      throw new Error(`${file.path} came with neither contents nor a URL.`);
    }
    const reply = await fetch(new URL(file.url, server.baseUrl));
    if (!reply.ok) {
      throw new Error(`Couldn't download ${file.path}: ${reply.status}`);
    }
    files.set(file.path, Buffer.from(await reply.arrayBuffer()));
  }
  return files;
}

/** All exported text, downloaded where needed, as one string. */
export async function exportText(
  server: { baseUrl: string },
  out: ExportOutput,
): Promise<string> {
  const files = await exportBytes(server, out);
  return [...files]
    .filter(([path]) => /\.(tsx?|css|json|md|html)$/.test(path))
    .map(([, bytes]) => bytes.toString("utf8"))
    .join("\n");
}
