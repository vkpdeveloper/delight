// Compiles the Tailwind classes an artboard uses into CSS for its preview
// document, with Tailwind's own compiler, so the preview shows real utility
// classes (including arbitrary values and project tokens) the way an export
// builds them. The compiler runs in the browser and loads nothing from the
// network: its three stylesheets are bundled with the editor.

import { compile } from "tailwindcss";
import type { TailwindSourceLoader, TailwindSources } from "./types";

/** Builds CSS for the classes it is given. */
export interface TailwindCompiler {
  build(classes: Iterable<string>): string;
}

/** The editor's bundled copy of Tailwind's stylesheets, loaded on demand. */
export const loadBundledTailwind: TailwindSourceLoader = async () => {
  const [theme, preflight, utilities] = await Promise.all([
    import("tailwindcss/theme.css?raw"),
    import("tailwindcss/preflight.css?raw"),
    import("tailwindcss/utilities.css?raw"),
  ]);
  return {
    theme: theme.default,
    preflight: preflight.default,
    utilities: utilities.default,
  };
};

const STYLESHEETS: Record<string, keyof TailwindSources> = {
  "tailwindcss/theme.css": "theme",
  "tailwindcss/preflight.css": "preflight",
  "tailwindcss/utilities.css": "utilities",
};

/** The stylesheet the compiler starts from, with the project's theme. */
export function tailwindInput(themeCss: string): string {
  return [
    "@layer theme, base, components, utilities;",
    '@import "tailwindcss/theme.css" layer(theme);',
    '@import "tailwindcss/preflight.css" layer(base);',
    '@import "tailwindcss/utilities.css" layer(utilities);',
    themeCss,
  ].join("\n");
}

/** Creates a compiler for one project theme. */
export async function createTailwindCompiler(
  sources: TailwindSources,
  themeCss: string,
): Promise<TailwindCompiler> {
  const compiler = await compile(tailwindInput(themeCss), {
    base: "/",
    loadStylesheet: async (id: string, base: string) => {
      const name = STYLESHEETS[id];
      if (name === undefined) {
        throw new Error(`The preview cannot import "${id}".`);
      }
      return { path: `virtual:${id}`, base, content: sources[name] };
    },
  });
  return {
    build: (classes) => compiler.build([...classes]),
  };
}

const sourceCache = new WeakMap<
  TailwindSourceLoader,
  Promise<TailwindSources>
>();
const compilerCache = new WeakMap<
  TailwindSourceLoader,
  Map<string, Promise<TailwindCompiler>>
>();

/** At most this many project themes keep a compiler per loader. */
const MAX_COMPILERS = 8;

/**
 * A compiler for this theme, shared by every preview that uses the same
 * loader and theme. A failed load is not cached, so the next preview tries
 * again.
 */
export function tailwindCompiler(
  load: TailwindSourceLoader,
  themeCss: string,
): Promise<TailwindCompiler> {
  let compilers = compilerCache.get(load);
  if (!compilers) {
    compilers = new Map();
    compilerCache.set(load, compilers);
  }
  const cached = compilers.get(themeCss);
  if (cached) return cached;
  let sources = sourceCache.get(load);
  if (!sources) {
    sources = load();
    sourceCache.set(load, sources);
  }
  const created = sources.then((loaded) =>
    createTailwindCompiler(loaded, themeCss),
  );
  const store = compilers;
  store.set(themeCss, created);
  if (store.size > MAX_COMPILERS) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  created.catch(() => {
    store.delete(themeCss);
    sourceCache.delete(load);
  });
  return created;
}

/** Every class used in a document, read from its `class` attributes. */
export function collectClasses(root: ParentNode): Set<string> {
  const classes = new Set<string>();
  for (const element of root.querySelectorAll("[class]")) {
    const value = element.getAttribute("class");
    if (!value) continue;
    for (const name of value.split(/\s+/)) {
      if (name) classes.add(name);
    }
  }
  return classes;
}
