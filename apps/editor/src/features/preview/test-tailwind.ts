// Reads Tailwind's stylesheets from the installed package, for tests. The
// editor itself loads the bundled copies (`loadBundledTailwind`).

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { TailwindSourceLoader } from "./types";

const require = createRequire(import.meta.url);

function read(id: string): Promise<string> {
  return readFile(require.resolve(id), "utf8");
}

export const loadTailwindFromDisk: TailwindSourceLoader = async () => {
  const [theme, preflight, utilities] = await Promise.all([
    read("tailwindcss/theme.css"),
    read("tailwindcss/preflight.css"),
    read("tailwindcss/utilities.css"),
  ]);
  return { theme, preflight, utilities };
};
