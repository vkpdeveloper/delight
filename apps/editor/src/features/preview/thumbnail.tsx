// Small live pictures of components for the library panel. Each thumbnail
// draws one linked instance with the same renderer the preview and artboards
// use, inside its own shadow root so the editor's styles never reach it.
// Every thumbnail shares one stylesheet: Tailwind for the classes the
// thumbnails use, and the project's tokens in the editor's theme, so a token
// change restyles every thumbnail without drawing any of them again.

import type {
  ComponentDefinition,
  Library,
  Node,
  NodeId,
} from "@delight/protocol";
import {
  createContext,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { RenderNode } from "./render";
import { RenderContext, type RenderEnvironment } from "./render-context";
import {
  collectClasses,
  loadBundledTailwind,
  type TailwindCompiler,
  tailwindCompiler,
} from "./tailwind";
import {
  hostTokenCss,
  propertyDefaultsCss,
  THUMBNAIL_CHROME_CSS,
} from "./thumbnail-css";
import { tailwindThemeCss } from "./tokens";
import type { TreeNode } from "./tree";
import type { ModeChoice, TailwindSourceLoader } from "./types";

/** Props a component may show as its visible text. */
const TEXT_PROPS = ["label", "title", "text", "placeholder"] as const;

/** How far outside the panel's view a thumbnail starts drawing. */
const NEAR_VIEW_MARGIN = "240px";

/** Space kept clear around a scaled thumbnail, in pixels. */
const FIT_PADDING = 6;

/** `DropdownMenuItem` as words: `Dropdown menu item`. */
export function humanizeName(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function hasVisibleText(definition: ComponentDefinition): boolean {
  return definition.properties.some(
    (property) =>
      (TEXT_PROPS as readonly string[]).includes(property.name) &&
      typeof property.defaultValue === "string" &&
      property.defaultValue.trim() !== "",
  );
}

function sampleId(definition: ComponentDefinition, suffix: string): NodeId {
  return `n_thumbnail${definition.id.replace(/[^A-Za-z0-9]/g, "")}${suffix}`;
}

/**
 * The instance a thumbnail draws: the component with the chosen variants and
 * its declared defaults. A component that takes children and shows no text
 * of its own gets its name as sample text, so containers have something in
 * them.
 */
export function thumbnailTree(
  definition: ComponentDefinition,
  variants: Readonly<Record<string, string>> = {},
): TreeNode {
  const node: Node = {
    id: sampleId(definition, ""),
    artboardId: "ab_thumbnail0",
    order: "a0",
    kind: "instance",
    name: definition.name,
    visible: true,
    locked: false,
    props: {},
    instance: {
      componentId: definition.id,
      variants: { ...variants },
      props: {},
    },
    lastEditedRevision: 0,
  };
  const takesChildren = definition.slots.some(
    (slot) => slot.name === "children",
  );
  if (!takesChildren || hasVisibleText(definition)) {
    return { node, children: [] };
  }
  const sample: Node = {
    id: sampleId(definition, "text"),
    artboardId: node.artboardId,
    parentId: node.id,
    order: "a0",
    kind: "text",
    name: "Sample text",
    visible: true,
    locked: false,
    props: {
      content: { kind: "string", value: humanizeName(definition.name) },
      tag: { kind: "string", value: "span" },
    },
    slot: "children",
    lastEditedRevision: 0,
  };
  return { node, children: [{ node: sample, children: [] }] };
}

/** A stable key for a variant choice, whatever order its keys come in. */
function variantsKey(variants: Readonly<Record<string, string>>): string {
  return Object.keys(variants)
    .sort()
    .map((axis) => `${axis}=${variants[axis]}`)
    .join("&");
}

function modesKey(modes: ModeChoice): string {
  return Object.keys(modes)
    .sort()
    .map((collection) => `${collection}=${modes[collection]}`)
    .join("&");
}

/**
 * The stylesheet every thumbnail shares. Where the browser can share one
 * constructed sheet between shadow roots it does; otherwise each root gets a
 * `<style>` with the same text.
 */
class ThumbnailStyles {
  private readonly sheet: CSSStyleSheet | undefined;
  private readonly styleElements = new Map<ShadowRoot, HTMLStyleElement>();
  private readonly classes = new Set<string>();
  private compiler: TailwindCompiler | undefined;
  private tailwindCss = "";
  private tokens = "";
  private scheduled = false;
  private disposed = false;

  constructor() {
    this.sheet = canShareSheets() ? new CSSStyleSheet() : undefined;
  }

  /** The full stylesheet text, as roots receive it. */
  get text(): string {
    return [
      propertyDefaultsCss(this.tailwindCss),
      this.tailwindCss,
      this.tokens,
      THUMBNAIL_CHROME_CSS,
    ].join("\n");
  }

  attach(root: ShadowRoot): () => void {
    if (this.sheet) {
      root.adoptedStyleSheets = [this.sheet];
      return () => {
        root.adoptedStyleSheets = [];
      };
    }
    const style = root.ownerDocument.createElement("style");
    style.setAttribute("data-thumbnail-styles", "");
    style.textContent = this.text;
    root.prepend(style);
    this.styleElements.set(root, style);
    return () => {
      style.remove();
      this.styleElements.delete(root);
    };
  }

  setTokens(css: string): void {
    if (css === this.tokens) return;
    this.tokens = css;
    this.apply();
  }

  setCompiler(compiler: TailwindCompiler | undefined): void {
    this.compiler = compiler;
    this.rebuild();
  }

  /** Adds the classes a thumbnail uses; new ones rebuild Tailwind soon. */
  addClasses(classes: Iterable<string>): void {
    let added = false;
    for (const name of classes) {
      if (this.classes.has(name)) continue;
      this.classes.add(name);
      added = true;
    }
    if (!added || this.scheduled || !this.compiler) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.rebuild();
    });
  }

  dispose(): void {
    this.disposed = true;
  }

  private rebuild(): void {
    if (this.disposed) return;
    const css = this.compiler ? this.compiler.build(this.classes) : "";
    if (css === this.tailwindCss) return;
    this.tailwindCss = css;
    this.apply();
  }

  private apply(): void {
    if (this.disposed) return;
    const text = this.text;
    if (this.sheet) {
      this.sheet.replaceSync(text);
      return;
    }
    for (const style of this.styleElements.values()) {
      if (style.textContent !== text) style.textContent = text;
    }
  }
}

function canShareSheets(): boolean {
  return (
    typeof CSSStyleSheet !== "undefined" &&
    typeof CSSStyleSheet.prototype.replaceSync === "function" &&
    typeof ShadowRoot !== "undefined" &&
    "adoptedStyleSheets" in ShadowRoot.prototype
  );
}

interface ThumbnailContextValue {
  library: Library;
  modes: ModeChoice;
  styles: ThumbnailStyles;
}

const ThumbnailContext = createContext<ThumbnailContextValue | null>(null);

export interface ThumbnailProviderProps {
  library: Library;
  /** The mode per collection thumbnails show, such as the editor's theme. */
  modes: ModeChoice;
  loadTailwind?: TailwindSourceLoader;
  children: ReactNode;
}

/** Shares one stylesheet and the project's library with every thumbnail. */
export function ThumbnailProvider({
  library,
  modes,
  loadTailwind = loadBundledTailwind,
  children,
}: ThumbnailProviderProps) {
  const [styles] = useState(() => new ThumbnailStyles());
  useEffect(() => () => styles.dispose(), [styles]);

  const tokens = useMemo(() => hostTokenCss(library, modes), [library, modes]);
  useLayoutEffect(() => styles.setTokens(tokens), [styles, tokens]);

  const themeCss = useMemo(() => tailwindThemeCss(library), [library]);
  useEffect(() => {
    let cancelled = false;
    tailwindCompiler(loadTailwind, themeCss).then(
      (compiler) => {
        if (!cancelled) styles.setCompiler(compiler);
      },
      () => {
        // Thumbnails stay unstyled; the preview reports the failure.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [styles, loadTailwind, themeCss]);

  const value = useMemo(
    () => ({ library, modes, styles }),
    [library, modes, styles],
  );
  return (
    <ThumbnailContext.Provider value={value}>
      {children}
    </ThumbnailContext.Provider>
  );
}

/** True once the element has come near the visible part of its scroller. */
function useNearView(ref: { current: Element | null }): boolean {
  const [near, setNear] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    const element = ref.current;
    if (near || !element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: NEAR_VIEW_MARGIN },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, near]);
  return near;
}

/** Keeps a value until its key changes. */
function useKeyed<T>(key: string, create: () => T): T {
  const cache = useRef<{ key: string; value: T } | null>(null);
  if (cache.current === null || cache.current.key !== key) {
    cache.current = { key, value: create() };
  }
  return cache.current.value;
}

export interface ComponentThumbnailProps {
  definition: ComponentDefinition;
  /** The chosen option per variant axis; missing axes use their default. */
  variants?: Readonly<Record<string, string>>;
  className?: string;
}

/**
 * A live picture of one component, drawn once it scrolls near view. It is
 * decorative: hidden from assistive technology and unreachable by pointer or
 * keyboard, so the controls around it carry the name and the actions.
 */
export const ComponentThumbnail = memo(function ComponentThumbnail({
  definition,
  variants = {},
  className,
}: ComponentThumbnailProps) {
  const context = useContext(ThumbnailContext);
  const hostRef = useRef<HTMLSpanElement>(null);
  const near = useNearView(hostRef);
  const [root, setRoot] = useState<ShadowRoot | null>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!near || !context || !host || root) return;
    setRoot(host.shadowRoot ?? host.attachShadow({ mode: "open" }));
  }, [near, context, root]);

  const styles = context?.styles;
  useLayoutEffect(() => {
    if (!root || !styles) return;
    return styles.attach(root);
  }, [root, styles]);

  const key = [
    definition.id,
    definition.revision,
    variantsKey(variants),
    context ? modesKey(context.modes) : "",
  ].join("|");
  const content = useKeyed(key, () => {
    if (!context) return null;
    const environment: RenderEnvironment = {
      library: { ...context.library, components: [definition] },
      modes: context.modes,
      mode: "edit",
      selection: new Set(),
    };
    return (
      <ThumbnailStage
        tree={thumbnailTree(definition, variants)}
        environment={environment}
        styles={context.styles}
      />
    );
  });

  return (
    <span
      ref={hostRef}
      data-component-thumbnail={definition.id}
      aria-hidden="true"
      inert
      className={cn("relative block overflow-hidden", className)}
    >
      {root && content ? createPortal(content, root) : null}
    </span>
  );
});

interface ThumbnailStageProps {
  tree: TreeNode;
  environment: RenderEnvironment;
  styles: ThumbnailStyles;
}

/** The component at its natural size, scaled down to fit its box. */
function ThumbnailStage({ tree, environment, styles }: ThumbnailStageProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (stage) styles.addClasses(collectClasses(stage));
  });

  useLayoutEffect(() => {
    const box = boxRef.current;
    const stage = stageRef.current;
    if (!box || !stage) return;
    const scaleToFit = () => {
      const { width, height } = contentSize(stage);
      const availableWidth = box.clientWidth - FIT_PADDING * 2;
      const availableHeight = box.clientHeight - FIT_PADDING * 2;
      const scale =
        width > 0 && height > 0 && availableWidth > 0 && availableHeight > 0
          ? Math.min(1, availableWidth / width, availableHeight / height)
          : 1;
      stage.style.setProperty("--thumbnail-scale", String(scale));
    };
    scaleToFit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(scaleToFit);
    observer.observe(box);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={boxRef} data-thumbnail-root="">
      <div ref={stageRef} data-thumbnail-stage="">
        <RenderContext.Provider value={environment}>
          <RenderNode item={tree} />
        </RenderContext.Provider>
      </div>
    </div>
  );
}

/**
 * The size the component itself takes, before scaling: the widest box among
 * the stage's children, looking through `display: contents` wrappers, and
 * the stage's height.
 */
function contentSize(stage: HTMLElement): { width: number; height: number } {
  let width = 0;
  const visit = (parent: Element) => {
    for (const child of parent.children) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.getClientRects().length === 0) {
        visit(child);
        continue;
      }
      width = Math.max(width, child.offsetWidth);
    }
  };
  visit(stage);
  return {
    width: width || stage.offsetWidth,
    height: stage.offsetHeight,
  };
}
