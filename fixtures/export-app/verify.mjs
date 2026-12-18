// Checks that the production build carries the exported screen's styles and
// assets. Run by `bun run build` after `vite build`.
import { readdirSync, readFileSync } from "node:fs";

const assets = new URL("./dist/assets/", import.meta.url);
const files = readdirSync(assets);

let css = "";
for (const name of files) {
  if (name.endsWith(".css")) {
    css += readFileSync(new URL(name, assets), "utf8");
  }
}

const expected = [
  "--primary",
  "--space-6",
  "grid-cols-2",
  "bg-card",
  "muted-foreground",
  "rounded-full",
  "w-fit",
];
const missing = expected.filter((text) => !css.includes(text));

function isLogo(name) {
  return name.startsWith("acme-logo-") && name.endsWith(".svg");
}
if (!files.some(isLogo)) {
  missing.push("the logo asset");
}

if (missing.length > 0) {
  console.error(`The build is missing: ${missing.join(", ")}`);
  process.exit(1);
}
console.log("The build has the exported screen's styles and assets.");
