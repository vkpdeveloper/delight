// Linked instances drawn as the real components on the canvas. Each
// instance draws with the same trusted renderer Preview uses, inside the
// shadow root the canvas gives it, so neither the editor's styles nor the
// component's reach past it. Every instance shares one Tailwind stylesheet,
// and each set of modes in use has its own token sheet, so a token or theme
// change restyles every instance without drawing any again.

import {
  type CanvasEngine,
  type CanvasNode,
  type CanvasStore,
  type NodeId,
  useCanvasEngine,
  useInstanceRoot,
} from "@delight/canvas";
import {
  type ArtboardId,
  DEFAULT_SLOT,
  type Library,
  type Node,
} from "@delight/protocol";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { trustedComponent } from "@/features/preview/components";
import { instanceProps, nodeAttributes } from "@/features/preview/render";
import {
  RenderContext,
  type RenderEnvironment,
} from "@/features/preview/render-context";
import {
  createPreviewState,
  PreviewStateContext,
  type PreviewStateStore,
} from "@/features/preview/state";
import {
  collectClasses,
  loadBundledTailwind,
  type TailwindCompiler,
  tailwindCompiler,
} from "@/features/preview/tailwind";
import {
  hostTokenCss,
  propertyDefaultsCss,
} from "@/features/preview/thumbnail-css";
import { effectiveModes, tailwindThemeCss } from "@/features/preview/tokens";
import type {
  AssetUrlResolver,
  ModeChoice,
  TailwindSourceLoader,
} from "@/features/preview/types";
import { instanceClassName, instanceDefinition } from "./instance-drawing";
import type { LiveView } from "./session";

const NO_SELECTION: ReadonlySet<NodeId> = new Set();

/** Edit mode keeps no control state: controls show their saved values. */
const SAVED_VALUES: PreviewStateStore = createPreviewState();

/**
 * Rules for every instance's shadow root. The wrapper the renderer draws in
 * takes no box, so the component's root is the one child the instance's
 * element lays out. These are not in a layer, so they win over utilities.
 */
export const INSTANCE_CHROME_CSS = `[data-instance-root] {
  display: contents;
}
`;

function canShareSheets(): boolean {
  return (
    typeof CSSStyleSheet !== "undefined" &&
    typeof CSSStyleSheet.prototype.replaceSync === "function" &&
    typeof ShadowRoot !== "undefined" &&
    "adoptedStyleSheets" in ShadowRoot.prototype
  );
}

/** A stable key for a choice of modes, whatever order its keys come in. */
export function modesKey(modes: ModeChoice): string {
  return Object.keys(modes)
    .sort()
    .map((collection) => `${collection}=${modes[collection]}`)
    .join("&");
}

interface TokenSheet {
  modes: ModeChoice;
  css: string;
  sheet: CSSStyleSheet | undefined;
  /** Roots using these modes, to let go of the sheet once none do. */
  users: number;
}

interface AttachedRoot {
  key: string;
  style: HTMLStyleElement | undefined;
}

/**
 * The stylesheets every instance on the canvas shares: Tailwind for the
 * classes instances use, the project's tokens for each set of modes in use,
 * and the chrome rules. Where the browser can share constructed sheets
 * between shadow roots it does; otherwise each root gets a `<style>` with
 * the same text.
 */
export class InstanceStyles {
  private readonly share = canShareSheets();
  private readonly sheet: CSSStyleSheet | undefined;
  private readonly tokens = new Map<string, TokenSheet>();
  private readonly roots = new Map<ShadowRoot, AttachedRoot>();
  private readonly classes = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private library: Library | undefined;
  private compiler: TailwindCompiler | undefined;
  private tailwindCss = "";
  private scheduled = false;

  constructor() {
    this.sheet = this.share ? new CSSStyleSheet() : undefined;
  }

  /** The shared part of the stylesheet, as roots receive it. */
  get sharedText(): string {
    return [
      propertyDefaultsCss(this.tailwindCss),
      this.tailwindCss,
      INSTANCE_CHROME_CSS,
    ].join("\n");
  }

  /** Every class an instance has drawn with so far. */
  get classNames(): ReadonlySet<string> {
    return this.classes;
  }

  /** Calls `listener` whenever the styles instances draw with change. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Gives a shadow root the shared styles and its artboard's tokens. */
  attach(root: ShadowRoot, modes: ModeChoice): () => void {
    const key = modesKey(modes);
    const tokens = this.tokenSheet(key, modes);
    tokens.users++;
    let style: HTMLStyleElement | undefined;
    if (this.sheet && tokens.sheet) {
      root.adoptedStyleSheets = [this.sheet, tokens.sheet];
    } else {
      style = root.ownerDocument.createElement("style");
      style.setAttribute("data-instance-styles", "");
      style.textContent = `${this.sharedText}\n${tokens.css}`;
      root.prepend(style);
    }
    this.roots.set(root, { key, style });
    return () => {
      if (style) style.remove();
      else root.adoptedStyleSheets = [];
      this.roots.delete(root);
      tokens.users--;
      if (tokens.users <= 0) this.tokens.delete(key);
    };
  }

  /**
   * The project's library, for its tokens and Tailwind theme. A new library
   * can change how every instance draws, so listeners hear of it.
   */
  setLibrary(library: Library): void {
    if (library === this.library) return;
    const first = this.library === undefined;
    this.library = library;
    for (const tokens of this.tokens.values()) {
      const css = hostTokenCss(library, tokens.modes);
      if (css === tokens.css) continue;
      tokens.css = css;
      tokens.sheet?.replaceSync(css);
    }
    if (!first) this.apply();
  }

  setCompiler(compiler: TailwindCompiler | undefined): void {
    this.compiler = compiler;
    this.rebuild();
  }

  /** Adds the classes an instance uses; new ones rebuild Tailwind soon. */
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

  private tokenSheet(key: string, modes: ModeChoice): TokenSheet {
    const existing = this.tokens.get(key);
    if (existing) return existing;
    const css = this.library ? hostTokenCss(this.library, modes) : "";
    let sheet: CSSStyleSheet | undefined;
    if (this.share) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
    }
    const created: TokenSheet = { modes, css, sheet, users: 0 };
    this.tokens.set(key, created);
    return created;
  }

  private rebuild(): void {
    const css = this.compiler ? this.compiler.build(this.classes) : "";
    if (css === this.tailwindCss) return;
    this.tailwindCss = css;
    this.sheet?.replaceSync(this.sharedText);
    this.apply();
  }

  /** Brings fallback `<style>` copies up to date and tells listeners. */
  private apply(): void {
    if (!this.sheet) {
      const shared = this.sharedText;
      for (const attached of this.roots.values()) {
        const tokens = this.tokens.get(attached.key);
        const text = `${shared}\n${tokens?.css ?? ""}`;
        if (attached.style && attached.style.textContent !== text) {
          attached.style.textContent = text;
        }
      }
    }
    for (const listener of this.listeners) listener();
  }
}

/**
 * The shared instance styles for a canvas, kept in step with the project's
 * library and its Tailwind theme.
 */
export function useInstanceStyles(
  library: Library,
  loadTailwind: TailwindSourceLoader = loadBundledTailwind,
): InstanceStyles {
  const [styles] = useState(() => new InstanceStyles());
  useLayoutEffect(() => styles.setLibrary(library), [styles, library]);

  const themeCss = useMemo(() => tailwindThemeCss(library), [library]);
  useEffect(() => {
    let cancelled = false;
    tailwindCompiler(loadTailwind, themeCss).then(
      (compiler) => {
        if (!cancelled) styles.setCompiler(compiler);
      },
      () => {
        // Instances stay unstyled; Preview reports the failure.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [styles, loadTailwind, themeCss]);
  return styles;
}

/** Where instances read the project from: the live session, in the app. */
export interface InstanceSource {
  subscribe(listener: () => void): () => void;
  view(): Pick<LiveView, "artboards" | "nodes" | "library">;
}

/** A value read from the project, re-read whenever it changes. */
function useSourceValue<T>(source: InstanceSource, read: () => T): T {
  return useSyncExternalStore(source.subscribe, read, read);
}

function useEngineMode(engine: CanvasEngine) {
  return useSyncExternalStore(
    engine.subscribeMode,
    engine.getMode,
    engine.getMode,
  );
}

interface ChildLayout {
  /** The slots the visible children fill, sorted. */
  slots: readonly string[];
  /** Whether a child is placed absolutely, so the root positions it. */
  hasAbsoluteChild: boolean;
}

/**
 * What the instance's children ask of its drawing. Each child is watched,
 * so moving one to another slot adds that slot.
 */
function useChildLayout(
  store: CanvasStore,
  children: readonly NodeId[],
): ChildLayout {
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = children.map((id) => store.subscribeNode(id, listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [store, children],
  );
  const read = useCallback(() => {
    const names = new Set<string>();
    let absolute = false;
    for (const id of children) {
      const child = store.getNode(id);
      if (!child) continue;
      if (child.style?.position === "absolute") absolute = true;
      if (!child.hidden) names.add(child.slot ?? DEFAULT_SLOT);
    }
    return `${absolute ? 1 : 0}${[...names].sort().join("\n")}`;
  }, [store, children]);
  const key = useSyncExternalStore(subscribe, read, read);
  return useMemo(
    () => ({
      hasAbsoluteChild: key.startsWith("1"),
      slots: key.length > 1 ? key.slice(1).split("\n") : [],
    }),
    [key],
  );
}

export interface CanvasInstanceProps {
  /** The instance's canvas record. */
  node: CanvasNode;
  source: InstanceSource;
  styles: InstanceStyles;
  assetUrl?: AssetUrlResolver;
}

/**
 * One linked instance, drawn by its trusted renderer in the instance's own
 * shadow root. Its children stay canvas layers and are slotted in.
 */
export function CanvasInstance({
  node,
  source,
  styles,
  assetUrl,
}: CanvasInstanceProps) {
  const engine = useCanvasEngine();
  const root = useInstanceRoot();
  const artboardId = engine.store.artboardOf(node.id) as ArtboardId | undefined;
  const instance = useSourceValue(source, () =>
    artboardId ? source.view().nodes.get(artboardId)?.get(node.id) : undefined,
  );
  const library = useSourceValue(source, () => source.view().library);
  const artboardModes = useSourceValue(source, () =>
    artboardId ? source.view().artboards.get(artboardId)?.modes : undefined,
  );
  const modes = useMemo(
    () => effectiveModes(library, artboardModes ?? {}),
    [library, artboardModes],
  );
  const key = modesKey(modes);
  // The modes are read through their key, so an equal choice keeps the sheet.
  const modesRef = useRef(modes);
  modesRef.current = modes;
  const attachedKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!root) return;
    const detach = styles.attach(root, modesRef.current);
    // Other tokens draw it differently, though no element changed.
    if (attachedKey.current !== null && attachedKey.current !== key) {
      engine.refreshDrawing([node.id]);
    }
    attachedKey.current = key;
    return detach;
  }, [root, styles, key, engine, node.id]);

  const mode = useEngineMode(engine);
  const children = useChildLayout(engine.store, node.children);

  // Whenever the drawing changes, from the project or from the component
  // itself (a dialog opening), its classes are compiled and the canvas
  // measures it again and retakes the artboard's picture.
  const wrapperRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    styles.addClasses(collectClasses(wrapper));
    const Observer =
      wrapper.ownerDocument.defaultView?.MutationObserver ?? MutationObserver;
    const observer = new Observer(() => {
      styles.addClasses(collectClasses(wrapper));
      engine.refreshDrawing([node.id]);
    });
    observer.observe(wrapper, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [styles, engine, node.id]);

  // What people type, tick and open while presenting, started afresh each
  // time, so it never shows on the edit canvas.
  const interactive = mode === "preview";
  const controls = useMemo(
    () => (interactive ? createPreviewState() : SAVED_VALUES),
    [interactive],
  );

  const environment = useMemo<RenderEnvironment>(
    () => ({
      library,
      modes,
      mode: interactive ? "preview" : "edit",
      selection: NO_SELECTION,
      assetUrl,
    }),
    [library, modes, interactive, assetUrl],
  );

  return (
    <div ref={wrapperRef} data-instance-root="">
      <RenderContext.Provider value={environment}>
        <PreviewStateContext.Provider value={controls}>
          {instance ? (
            <InstanceDrawing
              instance={instance}
              environment={environment}
              hasAbsoluteChild={children.hasAbsoluteChild}
              slotNames={children.slots}
            />
          ) : null}
        </PreviewStateContext.Provider>
      </RenderContext.Provider>
    </div>
  );
}

function InstanceDrawing({
  instance,
  environment,
  hasAbsoluteChild,
  slotNames,
}: {
  instance: Node;
  environment: RenderEnvironment;
  hasAbsoluteChild: boolean;
  slotNames: readonly string[];
}) {
  const attributes = nodeAttributes(instance, environment);
  const definition = instanceDefinition(environment.library, instance);
  if (!instance.instance || !definition) {
    return (
      <div
        {...attributes}
        className="rounded-md border border-dashed border-current p-2 text-xs opacity-60"
      >
        Missing component
      </div>
    );
  }
  const slots = new Map<string, ReactNode>();
  for (const name of slotNames) slots.set(name, <slot name={name} />);
  const Component = trustedComponent(definition);
  return (
    <Component
      node={instance}
      definition={definition}
      className={instanceClassName(
        definition,
        instance,
        environment.library,
        hasAbsoluteChild,
      )}
      props={instanceProps(definition, instance.instance.props)}
      slots={slots}
      attributes={attributes}
      interactive={environment.mode === "preview"}
    />
  );
}
