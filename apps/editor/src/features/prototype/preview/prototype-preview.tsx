// Preview: the prototype playing full window, on a device, the way people
// will use it. The top bar picks the device, its size and the design's
// modes; the sidebar lists flows and the screens they reach; the footer
// steps through them and restarts. Everything people do on the screens goes
// to the prototype first, and keys it doesn't use are Preview's shortcuts.
//
// The player and the screens it plays are the prototype's own
// (`usePrototypePlayer` and `PrototypeViewport`); this file is the room
// around them.

import type {
  Artboard,
  ArtboardId,
  CollectionId,
  ModeId,
  Page,
  Transition,
} from "@delight/protocol";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  Maximize,
  Minimize,
  PanelLeft,
  RotateCcw,
  RotateCw,
  Settings2,
  Undo2,
  X,
} from "lucide-react";
import { motion } from "motion/react";
import {
  type CSSProperties,
  Fragment,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Kbd } from "@/components/ui/kbd";
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { Select, type SelectOption } from "@/components/ui/select";
import { Tip } from "@/components/ui/tooltip";
import {
  durations,
  easings,
  seconds,
  useReducedMotion,
} from "@/features/preview/motion";
import { effectiveModes } from "@/features/preview/tokens";
import type {
  AssetUrlResolver,
  ModeChoice,
  TailwindSourceLoader,
} from "@/features/preview/types";
import { cn } from "@/lib/utils";
import {
  formatShortcut,
  matchesShortcut,
  type Shortcut,
} from "@/shell/shortcuts";
import { type FlowEntry, flowsOf, hotspotIds } from "../model";
import { canGoBack, currentVisit } from "../player";
import { PrototypeViewport } from "../prototype-viewport";
import {
  type PrototypeSource,
  usePrototypePlayer,
} from "../use-prototype-player";
import { DeviceFrame } from "./device-frame";
import {
  clampSize,
  DEVICES,
  type DeviceChoice,
  MAX_HEIGHT,
  MAX_WIDTH,
  MIN_HEIGHT,
  MIN_WIDTH,
  nextScaleMode,
  SCALE_MODES,
  type ScaleMode,
  stageLayout,
} from "./devices";
import { flowScreens, pageScreens, stepFrom } from "./screens";
import {
  loadSettings,
  type PreviewSettings,
  type StageBackground,
  saveSettings,
} from "./settings";

/** Preview's own keys. The prototype hears every key first. */
export const PREVIEW_KEYS = {
  close: { code: "Escape" },
  next: { code: "ArrowRight", display: "→" },
  nextSpace: { code: "Space" },
  nextN: { code: "KeyN" },
  previous: { code: "ArrowLeft", display: "←" },
  back: { code: "Backspace", display: "⌫" },
  restart: { code: "KeyR" },
  scale: { code: "KeyZ" },
  fullscreen: { code: "KeyF" },
  frame: { code: "KeyD" },
  hints: { code: "KeyH" },
  sidebar: { code: "KeyS" },
  hideUi: { code: "Backslash", mod: true },
  shortcuts: { code: "Slash", shift: true, display: "?" },
  exit: { code: "KeyP", shift: true },
} satisfies Record<string, Shortcut>;

const key = (shortcut: Shortcut) => formatShortcut(shortcut);

/** Screens stepped to with Previous and Next slide in from their side. */
const STEP: Transition = {
  animation: "push",
  from: "right",
  durationMs: 280,
  easing: "easeOut",
};

/** Room kept around the device, and for the bars over the stage. */
const PAD = 32;
const BAR_ROOM = 60;
const SIDEBAR_WIDTH = 264;
/** Below this width the sidebar floats over the stage instead. */
const SIDE_BY_SIDE = 900;

export interface PrototypePreviewProps {
  source: PrototypeSource;
  pages: readonly Page[];
  artboards: readonly Artboard[];
  /** The screen Preview opens on. */
  start: ArtboardId;
  assetUrl?: AssetUrlResolver;
  loadTailwind?: TailwindSourceLoader;
  /** Back to editing. */
  onClose(): void;
  /** Starting settings; by default the ones this browser kept. */
  initialSettings?: PreviewSettings;
  /** Overrides the editor's reduced-motion preference. */
  reducedMotion?: boolean;
}

/** A flow, or the page the preview started on when it isn't one. */
type Journey =
  | { kind: "flow"; flow: FlowEntry }
  | { kind: "page"; pageId: string; start: ArtboardId };

export function PrototypePreview({
  source,
  pages,
  artboards,
  start,
  assetUrl,
  loadTailwind,
  onClose,
  initialSettings,
  reducedMotion,
}: PrototypePreviewProps) {
  const prefersReduced = useReducedMotion();
  const reduced = reducedMotion ?? prefersReduced;
  const [settings, setSettings] = useState<PreviewSettings>(
    () => initialSettings ?? loadSettings(),
  );
  const update = useCallback((patch: Partial<PreviewSettings>) => {
    setSettings((current) => {
      const next = { ...current, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const [first] = useState(start);
  const player = usePrototypePlayer(source, first);
  const { state } = player;
  const showingId = currentVisit(state).artboardId;
  const showing = source.artboard(showingId);

  // ---- flows and screens

  const artboardMap = useMemo(
    () => new Map(artboards.map((item) => [item.id, item])),
    [artboards],
  );
  const flows = useMemo(() => flowsOf(pages, artboards), [pages, artboards]);
  const flowAt = useCallback(
    (id: ArtboardId) => flows.find((flow) => flow.artboardId === id),
    [flows],
  );
  const [journey, setJourney] = useState<Journey>(() => {
    const flow = flowAt(first);
    if (flow) return { kind: "flow", flow };
    return {
      kind: "page",
      pageId: source.artboard(first)?.pageId ?? pages[0]?.id ?? "",
      start: first,
    };
  });
  const journeyStart =
    journey.kind === "flow" ? journey.flow.artboardId : journey.start;
  // A flow renamed or removed while previewing keeps playing as a page.
  useEffect(() => {
    if (journey.kind !== "flow") return;
    const flow = flowAt(journey.flow.artboardId);
    const was = journey.flow;
    if (
      flow &&
      flow.name === was.name &&
      flow.description === was.description &&
      flow.pageId === was.pageId &&
      flow.screenName === was.screenName
    ) {
      return;
    }
    setJourney(
      flow
        ? { kind: "flow", flow }
        : {
            kind: "page",
            pageId: journey.flow.pageId,
            start: journey.flow.artboardId,
          },
    );
  }, [journey, flowAt]);

  const walk = useMemo(() => {
    if (journey.kind === "flow") {
      return flowScreens(
        journey.flow.artboardId,
        (id) => source.nodes(id),
        (id) => source.artboard(id) !== undefined,
      );
    }
    return { screens: pageScreens(artboards, journey.pageId), pending: [] };
  }, [journey, source, artboards]);
  const screens = walk.screens;
  const pendingKey = walk.pending.join(",");
  useEffect(() => {
    if (pendingKey) source.load?.(pendingKey.split(","));
  }, [pendingKey, source]);

  const index = screens.indexOf(showingId);
  const previousId = stepFrom(screens, showingId, -1);
  const nextId = stepFrom(screens, showingId, 1);

  const goStep = useCallback(
    (step: 1 | -1) => {
      const target = stepFrom(
        screens,
        currentVisit(player.getState()).artboardId,
        step,
      );
      if (!target) return;
      player.goTo(target, {
        transition: STEP,
        reverse: step === -1,
        keepStart: true,
      });
    },
    [screens, player],
  );
  const restart = useCallback(() => {
    player.goTo(journeyStart);
  }, [player, journeyStart]);
  const startJourney = useCallback(
    (next: Journey) => {
      setJourney(next);
      player.goTo(next.kind === "flow" ? next.flow.artboardId : next.start);
    },
    [player],
  );
  const jumpTo = useCallback(
    (id: ArtboardId) => {
      const from = screens.indexOf(currentVisit(player.getState()).artboardId);
      const to = screens.indexOf(id);
      player.goTo(id, {
        transition: STEP,
        reverse: from >= 0 && to < from,
        keepStart: true,
      });
    },
    [screens, player],
  );

  const showingNodes = source.nodes(showingId);
  const quiet = useMemo(() => {
    if (!showingNodes) return false;
    if (hotspotIds(showingNodes).size > 0) return false;
    return !showingNodes.some((node) => (node.interactions ?? []).length > 0);
  }, [showingNodes]);

  // ---- modes

  const [overrides, setOverrides] = useState<ModeChoice>({});
  const collections = useMemo(
    () =>
      [...source.library.collections]
        .filter((collection) => collection.modes.length > 1)
        .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0)),
    [source.library.collections],
  );
  const shownModes = useMemo(
    () => effectiveModes(source.library, showing?.modes ?? {}, overrides),
    [source.library, showing?.modes, overrides],
  );

  // ---- the stage

  const rootRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // Measured before the first paint, so the device opens at its size.
    const box = root.getBoundingClientRect();
    if (box.width > 0) setArea({ width: box.width, height: box.height });
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box) setArea({ width: box.width, height: box.height });
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  // A window being resized follows at once; a choice people make glides.
  const resizedAt = useRef(0);
  const lastArea = useRef(area);
  if (
    lastArea.current.width !== area.width ||
    lastArea.current.height !== area.height
  ) {
    lastArea.current = area;
    resizedAt.current = Date.now();
  }

  const [uiHidden, setUiHidden] = useState(false);
  const wide = area.width >= SIDE_BY_SIDE;
  // In a narrow window the sidebar floats over the device, so it opens
  // only when asked and closes once a screen is picked.
  const [narrowSidebar, setNarrowSidebar] = useState(false);
  const sidebarWanted = wide ? settings.sidebar : narrowSidebar;
  const sidebarOpen = sidebarWanted && !uiHidden;
  const sideBySide = sidebarOpen && wide;
  const insets = {
    top: uiHidden ? PAD : BAR_ROOM + PAD / 2,
    bottom: uiHidden ? PAD : BAR_ROOM + PAD / 2,
    left: (sideBySide ? SIDEBAR_WIDTH + 8 : 0) + PAD,
    right: PAD,
  };
  const room = {
    width: Math.max(1, area.width - insets.left - insets.right),
    height: Math.max(1, area.height - insets.top - insets.bottom),
  };
  const [responsiveWidth, setResponsiveWidth] = useState<number | undefined>();
  const layout = stageLayout({
    device: settings.device,
    screen: {
      width: source.artboard(journeyStart)?.width ?? showing?.width ?? 390,
      height: source.artboard(journeyStart)?.height ?? showing?.height ?? 800,
    },
    room,
    scaleMode: settings.scaleMode,
    showFrame: settings.showFrame,
    landscape: settings.landscape,
    responsiveWidth,
  });
  const ready = area.width > 0;
  const shown = {
    width: layout.outer.width * layout.scale,
    height: layout.outer.height * layout.scale,
  };
  const glide =
    reduced || !ready || Date.now() - resizedAt.current < 250
      ? { duration: 0 }
      : { duration: seconds(durations.slow), ease: easings.emphasized };

  // ---- full screen

  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = useCallback(() => {
    // The whole page goes full screen, not only Preview, so menus and
    // tooltips (which open at the page's end) still show.
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
    } else {
      void document.documentElement.requestFullscreen?.().catch(() => {});
    }
  }, []);

  // ---- keys

  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [hiddenHint, setHiddenHint] = useState(false);
  useEffect(() => {
    if (!hiddenHint) return;
    const timer = window.setTimeout(() => setHiddenHint(false), 2400);
    return () => window.clearTimeout(timer);
  }, [hiddenHint]);
  const toggleUi = useCallback(() => {
    setUiHidden((hidden) => {
      setHiddenHint(!hidden);
      return !hidden;
    });
  }, []);

  const toggleSidebar = () => {
    if (wide) update({ sidebar: !settings.sidebar });
    else setNarrowSidebar((open) => !open);
  };
  const toggleSidebarRef = useRef(toggleSidebar);
  toggleSidebarRef.current = toggleSidebar;

  const latest = useRef({ settings, shortcutsOpen });
  latest.current = { settings, shortcutsOpen };
  const onUnhandledKey = useCallback(
    (event: KeyboardEvent) => {
      const is = (shortcut: Shortcut) => matchesShortcut(event, shortcut);
      const now = latest.current;
      let handled = true;
      if (is(PREVIEW_KEYS.close)) {
        if (now.shortcutsOpen) setShortcutsOpen(false);
        else onClose();
      } else if (is(PREVIEW_KEYS.exit)) onClose();
      else if (
        is(PREVIEW_KEYS.next) ||
        is(PREVIEW_KEYS.nextSpace) ||
        is(PREVIEW_KEYS.nextN)
      ) {
        goStep(1);
      } else if (is(PREVIEW_KEYS.previous)) goStep(-1);
      else if (is(PREVIEW_KEYS.back)) player.back();
      else if (is(PREVIEW_KEYS.restart)) restart();
      else if (is(PREVIEW_KEYS.scale)) {
        update({ scaleMode: nextScaleMode(now.settings.scaleMode) });
      } else if (is(PREVIEW_KEYS.fullscreen)) toggleFullscreen();
      else if (is(PREVIEW_KEYS.frame)) {
        update({ showFrame: !now.settings.showFrame });
      } else if (is(PREVIEW_KEYS.hints)) update({ hints: !now.settings.hints });
      else if (is(PREVIEW_KEYS.sidebar)) {
        toggleSidebarRef.current();
      } else if (is(PREVIEW_KEYS.hideUi)) toggleUi();
      else if (is(PREVIEW_KEYS.shortcuts)) setShortcutsOpen((open) => !open);
      else handled = false;
      if (handled) event.preventDefault();
    },
    [onClose, goStep, player, restart, update, toggleFullscreen, toggleUi],
  );

  // The screens take the keyboard as Preview opens, and focus goes back to
  // where it was (the Preview button, say) once Preview closes. The opener
  // is kept once and a pending restore is cancelled on setup, so a replayed
  // effect (StrictMode in development) never pulls focus out of Preview.
  const opener = useRef<HTMLElement | null>(null);
  const restoreFrame = useRef(0);
  useEffect(() => {
    window.cancelAnimationFrame(restoreFrame.current);
    if (!opener.current && document.activeElement instanceof HTMLElement) {
      opener.current = document.activeElement;
    }
    rootRef.current
      ?.querySelector<HTMLElement>("[data-prototype-viewport]")
      ?.focus({ preventScroll: true });
    return () => {
      const before = opener.current;
      if (!before) return;
      restoreFrame.current = window.requestAnimationFrame(() => {
        if (before.isConnected && !before.closest("[inert]")) {
          before.focus({ preventScroll: true });
        }
      });
    };
  }, []);

  // ---- names

  const pageName = (id: string) =>
    pages.find((page) => page.id === id)?.name ?? "Page";
  const journeyName =
    journey.kind === "flow" ? journey.flow.name : pageName(journey.pageId);
  const screenName = showing?.name ?? "A missing screen";

  const background: CSSProperties | undefined =
    settings.background === "light"
      ? { background: "#F1F0EC" }
      : settings.background === "dark"
        ? { background: "#161615" }
        : undefined;

  const chrome = (hidden: boolean): string =>
    cn(
      "transition-[translate,opacity] duration-220 ease-delight motion-reduce:transition-none",
      hidden && "pointer-events-none opacity-0",
    );

  return (
    <motion.section
      ref={rootRef}
      aria-label="Preview"
      data-prototype-preview=""
      data-stage-background={settings.background}
      className="absolute inset-0 z-30 overflow-hidden bg-canvas text-foreground"
      style={background}
      initial={reduced ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={
        reduced
          ? { opacity: 0, transition: { duration: 0 } }
          : {
              opacity: 0,
              transition: {
                duration: seconds(durations.fast),
                ease: easings.exit,
              },
            }
      }
      transition={{ duration: seconds(durations.base), ease: easings.standard }}
    >
      {/* The stage: the device, centred in the room the bars leave. */}
      <div
        ref={stageRef}
        data-preview-stage=""
        className="scrollbar-quiet absolute inset-0 overflow-auto"
      >
        <div
          className="flex items-center justify-center transition-[padding] duration-280 ease-emphasized motion-reduce:transition-none"
          style={{
            minWidth: "100%",
            minHeight: "100%",
            width: shown.width + insets.left + insets.right,
            height: shown.height + insets.top + insets.bottom,
            paddingTop: insets.top,
            paddingRight: insets.right,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left,
          }}
        >
          <motion.div
            className="relative shrink-0"
            initial={false}
            animate={{ width: shown.width, height: shown.height }}
            transition={glide}
          >
            <motion.div
              className="absolute top-0 left-0 origin-top-left"
              style={{ width: layout.outer.width, height: layout.outer.height }}
              initial={reduced ? false : { opacity: 0, y: 8 }}
              animate={{ scale: layout.scale, opacity: ready ? 1 : 0, y: 0 }}
              transition={{
                ...glide,
                opacity: { duration: seconds(durations.base) },
                y: reduced
                  ? { duration: 0 }
                  : {
                      duration: seconds(durations.slow),
                      ease: easings.emphasized,
                    },
              }}
            >
              <DeviceFrame
                frame={layout.frame}
                viewport={layout.viewport}
                title={screenName}
              >
                <PrototypeViewport
                  player={player}
                  source={source}
                  width={layout.viewport.width}
                  height={layout.viewport.height}
                  modes={overrides}
                  assetUrl={assetUrl}
                  loadTailwind={loadTailwind}
                  reducedMotion={reduced}
                  showHotspots={settings.hints}
                  scrolling={layout.touch ? "touch" : "browser"}
                  safeBottom={layout.safeBottom}
                  windowKeys
                  onUnhandledKey={onUnhandledKey}
                />
              </DeviceFrame>
            </motion.div>
            {layout.resizable ? (
              <>
                <ResizeHandle
                  side="left"
                  width={layout.viewport.width}
                  scale={layout.scale}
                  max={Math.floor(room.width / layout.scale)}
                  onWidth={setResponsiveWidth}
                />
                <ResizeHandle
                  side="right"
                  width={layout.viewport.width}
                  scale={layout.scale}
                  max={Math.floor(room.width / layout.scale)}
                  onWidth={setResponsiveWidth}
                />
              </>
            ) : null}
          </motion.div>
        </div>
      </div>

      {/* Top bar */}
      <header
        inert={uiHidden}
        className={cn(
          "absolute inset-x-2 top-2 z-10 flex h-11 min-w-0 items-center gap-1 overflow-hidden rounded-xl bg-island px-1.5 shadow-island inset-ring inset-ring-border",
          chrome(uiHidden),
        )}
        style={{ translate: uiHidden ? "0 -12px" : "0 0" }}
      >
        {/* The buttons never shrink, so nothing slides over them in a
            narrow window; only the title gives way, however long it is. */}
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            label="Close preview"
            icon={X}
            shortcut={key(PREVIEW_KEYS.close)}
            onClick={onClose}
          />
          <IconButton
            label={sidebarWanted ? "Hide flows" : "Show flows"}
            icon={PanelLeft}
            shortcut={key(PREVIEW_KEYS.sidebar)}
            aria-pressed={sidebarWanted}
            onClick={toggleSidebar}
          />
        </div>
        <div className="flex min-w-0 flex-1 items-center">
          <p className="ml-1 hidden min-w-0 items-baseline gap-1.5 truncate text-sm sm:flex">
            <span className="truncate text-muted-foreground">
              {journeyName}
            </span>
            <span aria-hidden="true" className="text-faint">
              /
            </span>
            <span className="truncate font-medium" data-preview-screen-name="">
              {screenName}
            </span>
          </p>
        </div>

        <DevicePicker
          device={settings.device}
          viewport={layout.viewport}
          canRotate={layout.canRotate}
          landscape={settings.landscape}
          onDevice={(device) => {
            if (device.kind === "responsive") setResponsiveWidth(undefined);
            update({ device });
          }}
          onRotate={() => update({ landscape: !settings.landscape })}
        />

        <div className="flex shrink-0 items-center justify-end gap-1 sm:flex-1">
          {collections.length > 0 ? (
            <ModesPicker
              collections={collections}
              modes={shownModes}
              onMode={(collectionId, modeId) =>
                setOverrides((modes) => ({ ...modes, [collectionId]: modeId }))
              }
            />
          ) : null}
          <ScalePicker
            mode={settings.scaleMode}
            scale={layout.scale}
            disabled={layout.resizable}
            onMode={(scaleMode) => update({ scaleMode })}
          />
          <Menu>
            <Tip label="Preview options">
              <MenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Preview options"
                    className="text-muted-foreground hover:text-foreground"
                  />
                }
              >
                <Icon icon={Settings2} />
              </MenuTrigger>
            </Tip>
            <MenuContent align="end" className="w-60">
              <MenuCheckboxItem
                checked={settings.showFrame}
                onCheckedChange={(showFrame) => update({ showFrame })}
              >
                <span className="flex-1">Device frame</span>
                <Kbd>{key(PREVIEW_KEYS.frame)}</Kbd>
              </MenuCheckboxItem>
              <MenuCheckboxItem
                checked={settings.hints}
                onCheckedChange={(hints) => update({ hints })}
              >
                <span className="flex-1">Show hotspots</span>
                <Kbd>{key(PREVIEW_KEYS.hints)}</Kbd>
              </MenuCheckboxItem>
              <MenuSeparator />
              <MenuRadioGroup
                value={settings.background}
                onValueChange={(value) =>
                  update({ background: value as StageBackground })
                }
              >
                {/* A group's label must sit inside its group. */}
                <MenuLabel>Background</MenuLabel>
                <MenuRadioItem value="editor">Same as the editor</MenuRadioItem>
                <MenuRadioItem value="light">Light</MenuRadioItem>
                <MenuRadioItem value="dark">Dark</MenuRadioItem>
              </MenuRadioGroup>
              <MenuSeparator />
              <MenuItem shortcut={key(PREVIEW_KEYS.hideUi)} onClick={toggleUi}>
                Hide controls
              </MenuItem>
              <MenuItem
                shortcut={key(PREVIEW_KEYS.shortcuts)}
                onClick={() => setShortcutsOpen(true)}
              >
                Keyboard shortcuts
              </MenuItem>
            </MenuContent>
          </Menu>
          <IconButton
            label={fullscreen ? "Leave full screen" : "Full screen"}
            icon={fullscreen ? Minimize : Maximize}
            shortcut={key(PREVIEW_KEYS.fullscreen)}
            onClick={toggleFullscreen}
            tooltipSide="left"
            className="hidden sm:inline-flex"
          />
        </div>
      </header>

      {/* Flows and screens */}
      <nav
        aria-label="Flows"
        inert={!sidebarOpen}
        data-preview-sidebar=""
        className={cn(
          "absolute top-15 bottom-2 left-2 z-10 flex flex-col overflow-hidden rounded-xl bg-island shadow-island inset-ring inset-ring-border",
          "transition-[translate,opacity] duration-280 ease-emphasized motion-reduce:transition-none",
          !sidebarOpen && "pointer-events-none opacity-0",
        )}
        style={{
          width: SIDEBAR_WIDTH,
          translate: sidebarOpen ? "0 0" : "-16px 0",
        }}
      >
        <Sidebar
          flows={flows}
          pages={pages}
          journey={journey}
          screens={screens}
          showingId={showingId}
          artboardOf={(id) => artboardMap.get(id) ?? source.artboard(id)}
          startPage={source.artboard(first)?.pageId ?? pages[0]?.id ?? ""}
          firstOnPage={(pageId) =>
            source.artboard(first)?.pageId === pageId
              ? first
              : pageScreens(artboards, pageId)[0]
          }
          onJourney={startJourney}
          onScreen={(id) => {
            jumpTo(id);
            if (!wide) setNarrowSidebar(false);
          }}
        />
      </nav>

      {/* Footer: back, previous and next, restart */}
      <footer
        inert={uiHidden}
        className={cn(
          "absolute bottom-3 left-1/2 z-10 flex h-11 max-w-[calc(100%-1rem)] items-center gap-0.5 rounded-xl bg-island px-1.5 shadow-island inset-ring inset-ring-border",
          chrome(uiHidden),
        )}
        style={{
          translate: `${sideBySide ? `calc(-50% + ${(SIDEBAR_WIDTH + 8) / 2}px)` : "-50%"} ${uiHidden ? "12px" : "0"}`,
        }}
      >
        <IconButton
          label="Go back"
          icon={Undo2}
          shortcut={key(PREVIEW_KEYS.back)}
          disabled={!canGoBack(state)}
          onClick={() => player.back()}
          tooltipSide="top"
        />
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
        <IconButton
          label="Previous screen"
          icon={ChevronLeft}
          shortcut={key(PREVIEW_KEYS.previous)}
          disabled={!previousId}
          onClick={() => goStep(-1)}
          tooltipSide="top"
        />
        <p
          className="flex min-w-0 items-baseline gap-1.5 px-1.5 text-sm"
          aria-live="polite"
          data-preview-position=""
        >
          <span className="sr-only">Showing </span>
          <span className="max-w-48 truncate font-medium">{screenName}</span>
          {index >= 0 && screens.length > 0 ? (
            <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
              {index + 1} of {screens.length}
            </span>
          ) : null}
          {quiet ? (
            <span className="hidden shrink-0 text-muted-foreground text-xs md:inline">
              · Nothing to click here
            </span>
          ) : null}
        </p>
        <IconButton
          label="Next screen"
          icon={ChevronRight}
          shortcut={key(PREVIEW_KEYS.next)}
          disabled={!nextId}
          onClick={() => goStep(1)}
          tooltipSide="top"
        />
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
        <Tip label="Restart" shortcut={key(PREVIEW_KEYS.restart)} side="top">
          <Button variant="ghost" size="sm" onClick={restart}>
            <Icon icon={RotateCcw} />
            Restart
          </Button>
        </Tip>
      </footer>

      {/* With the controls hidden, a quiet way back to them. */}
      {uiHidden ? (
        <div className="absolute top-2 right-2 z-10 flex items-center gap-2">
          {hiddenHint ? (
            <span
              role="status"
              className="rounded-full bg-tip px-3 py-1 text-tip-foreground text-xs shadow-popover"
            >
              Press <Kbd className="mx-0.5">{key(PREVIEW_KEYS.hideUi)}</Kbd> to
              show the controls
            </span>
          ) : null}
          <IconButton
            label="Show controls"
            icon={Eye}
            shortcut={key(PREVIEW_KEYS.hideUi)}
            onClick={toggleUi}
            tooltipSide="left"
            className="bg-island/70 opacity-60 shadow-island hover:opacity-100 focus-visible:opacity-100"
          />
        </div>
      ) : null}

      {shortcutsOpen ? (
        <ShortcutsCard onClose={() => setShortcutsOpen(false)} />
      ) : null}
    </motion.section>
  );
}

// ---- the device picker

const DEVICE_OPTIONS: SelectOption<string>[] = [
  { value: "design", label: "Design size" },
  { value: "responsive", label: "Responsive" },
  { value: "custom", label: "Custom size" },
  ...DEVICES.map((device) => ({
    value: `preset:${device.id}`,
    label: device.name,
  })),
];

function deviceValue(device: DeviceChoice): string {
  return device.kind === "preset" ? `preset:${device.id}` : device.kind;
}

function DevicePicker({
  device,
  viewport,
  canRotate,
  landscape,
  onDevice,
  onRotate,
}: {
  device: DeviceChoice;
  viewport: { width: number; height: number };
  canRotate: boolean;
  landscape: boolean;
  onDevice(device: DeviceChoice): void;
  onRotate(): void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1" data-preview-device="">
      <Select
        label="Device"
        value={deviceValue(device)}
        options={DEVICE_OPTIONS}
        onValueChange={(value) => {
          if (value === "design" || value === "responsive") {
            onDevice({ kind: value });
          } else if (value === "custom") {
            onDevice({
              kind: "custom",
              width: viewport.width,
              height: viewport.height,
            });
          } else onDevice({ kind: "preset", id: value.slice(7) });
        }}
        className="w-28 sm:w-40"
      />
      {device.kind === "custom" ? (
        <span className="flex items-center gap-1 text-muted-foreground text-xs">
          <SizeField
            label="Width"
            value={device.width}
            min={MIN_WIDTH}
            max={MAX_WIDTH}
            onCommit={(width) => onDevice({ ...device, width })}
          />
          <span aria-hidden="true">×</span>
          <SizeField
            label="Height"
            value={device.height}
            min={MIN_HEIGHT}
            max={MAX_HEIGHT}
            onCommit={(height) => onDevice({ ...device, height })}
          />
        </span>
      ) : (
        <span
          className="hidden px-1 text-muted-foreground text-xs tabular-nums md:inline"
          data-preview-size=""
        >
          {Math.round(viewport.width)} × {Math.round(viewport.height)}
        </span>
      )}
      {canRotate ? (
        <IconButton
          label={landscape ? "Turn to portrait" : "Turn to landscape"}
          icon={RotateCw}
          aria-pressed={landscape}
          onClick={onRotate}
        />
      ) : null}
    </div>
  );
}

function SizeField({
  label,
  value,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit(value: number): void;
}) {
  const commit = (raw: string) => {
    const next = clampSize(Number(raw), min, max);
    if (next !== value) onCommit(next);
  };
  return (
    <input
      key={value}
      type="number"
      inputMode="numeric"
      aria-label={`${label} in pixels`}
      min={min}
      max={max}
      defaultValue={value}
      className="h-7 w-16 rounded-md bg-field px-1.5 text-right text-foreground text-xs tabular-nums outline-none hover:inset-ring hover:inset-ring-border focus-visible:focus-ring"
      onBlur={(event) => commit(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit(event.currentTarget.value);
      }}
    />
  );
}

// ---- scale and modes

function ScalePicker({
  mode,
  scale,
  disabled,
  onMode,
}: {
  mode: ScaleMode;
  scale: number;
  disabled: boolean;
  onMode(mode: ScaleMode): void;
}) {
  return (
    <Menu>
      <Tip label="Size on screen" shortcut={key(PREVIEW_KEYS.scale)}>
        <MenuTrigger
          disabled={disabled}
          render={
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Size on screen, ${Math.round(scale * 100)}%`}
              className="gap-1 px-2 text-muted-foreground tabular-nums hover:text-foreground"
            />
          }
        >
          {Math.round(scale * 100)}%
          <Icon icon={ChevronDown} className="size-3.5" />
        </MenuTrigger>
      </Tip>
      <MenuContent align="end">
        <MenuRadioGroup
          value={mode}
          onValueChange={(value) => onMode(value as ScaleMode)}
        >
          {SCALE_MODES.map((item) => (
            <MenuRadioItem key={item.id} value={item.id}>
              {item.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

interface ModeCollection {
  id: CollectionId;
  name: string;
  modes: { id: ModeId; name: string }[];
}

/**
 * The design's modes, such as Light and Dark. One short collection shows
 * as a segmented control; more go in a menu.
 */
function ModesPicker({
  collections,
  modes,
  onMode,
}: {
  collections: readonly ModeCollection[];
  modes: ModeChoice;
  onMode(collectionId: CollectionId, modeId: ModeId): void;
}) {
  const only = collections.length === 1 ? collections[0] : undefined;
  if (only && only.modes.length <= 3) {
    return (
      <fieldset className="hidden items-center gap-0.5 rounded-lg bg-segment p-0.5 md:flex">
        <legend className="sr-only">{only.name}</legend>
        {only.modes.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={modes[only.id] === item.id}
            onClick={() => onMode(only.id, item.id)}
            className="inline-flex h-6 items-center rounded-md px-2 font-medium text-muted-foreground text-xs transition-colors duration-120 ease-delight hover:text-foreground focus-visible:focus-ring aria-pressed:bg-raised aria-pressed:text-foreground aria-pressed:shadow-raised"
          >
            {item.name}
          </button>
        ))}
      </fieldset>
    );
  }
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="gap-1 px-2 text-muted-foreground hover:text-foreground"
          />
        }
      >
        Modes
        <Icon icon={ChevronDown} className="size-3.5" />
      </MenuTrigger>
      <MenuContent align="end">
        {collections.map((collection, index) => (
          <Fragment key={collection.id}>
            {index > 0 ? <MenuSeparator /> : null}
            <MenuRadioGroup
              value={modes[collection.id]}
              onValueChange={(value) => onMode(collection.id, value as ModeId)}
            >
              <MenuLabel>{collection.name}</MenuLabel>
              {collection.modes.map((item) => (
                <MenuRadioItem key={item.id} value={item.id}>
                  {item.name}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </Fragment>
        ))}
      </MenuContent>
    </Menu>
  );
}

// ---- the sidebar

function Sidebar({
  flows,
  pages,
  journey,
  screens,
  showingId,
  artboardOf,
  startPage,
  firstOnPage,
  onJourney,
  onScreen,
}: {
  flows: readonly FlowEntry[];
  pages: readonly Page[];
  journey: Journey;
  screens: readonly ArtboardId[];
  showingId: ArtboardId;
  artboardOf(id: ArtboardId): Artboard | undefined;
  startPage: string;
  firstOnPage(pageId: string): ArtboardId | undefined;
  onJourney(journey: Journey): void;
  onScreen(id: ArtboardId): void;
}) {
  const pageName =
    pages.find((page) => page.id === startPage)?.name ?? "This page";
  const pageStart = firstOnPage(startPage);
  const row =
    "group flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors duration-120 ease-delight hover:bg-accent focus-visible:focus-ring aria-[current=true]:bg-iris-soft aria-[current=true]:text-iris";
  return (
    <div className="scrollbar-quiet flex min-h-0 flex-1 flex-col overflow-y-auto p-1.5">
      <h2 className="px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs">
        Flows
      </h2>
      <ul className="flex flex-col gap-0.5">
        {flows.map((flow) => {
          const current =
            journey.kind === "flow" &&
            journey.flow.artboardId === flow.artboardId;
          return (
            <li key={flow.artboardId}>
              <button
                type="button"
                className={row}
                aria-current={current}
                onClick={() => onJourney({ kind: "flow", flow })}
              >
                <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-current opacity-60" />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-medium">{flow.name}</span>
                  {flow.description ? (
                    <span className="line-clamp-2 text-muted-foreground text-xs group-aria-[current=true]:text-iris">
                      {flow.description}
                    </span>
                  ) : (
                    <span className="truncate text-muted-foreground text-xs group-aria-[current=true]:text-iris">
                      Starts on {flow.screenName}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
        {pageStart ? (
          <li>
            <button
              type="button"
              className={row}
              aria-current={journey.kind === "page"}
              onClick={() =>
                onJourney({ kind: "page", pageId: startPage, start: pageStart })
              }
            >
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full border border-current opacity-60" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium">
                  Every screen on {pageName}
                </span>
                <span className="truncate text-muted-foreground text-xs group-aria-[current=true]:text-iris">
                  In the order they sit on the canvas
                </span>
              </span>
            </button>
          </li>
        ) : null}
      </ul>
      {flows.length === 0 ? (
        <p className="px-2 pt-1 pb-2 text-muted-foreground text-xs">
          No flows yet. Start one from a screen in the Prototype tab, or ask an
          agent to add one.
        </p>
      ) : null}

      <h2 className="mt-2 border-border border-t px-2 pt-3 pb-1 font-medium text-muted-foreground text-xs">
        Screens
      </h2>
      <ol className="flex flex-col gap-0.5" data-preview-screens="">
        {screens.map((id, index) => {
          const artboard = artboardOf(id);
          return (
            <li key={id}>
              <button
                type="button"
                className={cn(row, "items-center")}
                aria-current={id === showingId}
                onClick={() => onScreen(id)}
              >
                <span className="w-5 shrink-0 text-right text-muted-foreground text-xs tabular-nums group-aria-[current=true]:text-iris">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {artboard?.name ?? "A missing screen"}
                </span>
                {artboard ? (
                  <span className="shrink-0 text-muted-foreground text-2xs tabular-nums group-aria-[current=true]:text-iris">
                    {artboard.width}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// ---- Responsive's handles

function ResizeHandle({
  side,
  width,
  scale,
  max,
  onWidth,
}: {
  side: "left" | "right";
  width: number;
  scale: number;
  max: number;
  onWidth(width: number): void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [active, setActive] = useState(false);
  const limit = Math.max(MIN_WIDTH, max);
  const set = (value: number) => onWidth(clampSize(value, MIN_WIDTH, limit));
  const sign = side === "right" ? 1 : -1;
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, width };
    setActive(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    // Both sides move, so the device stays centred: twice the pointer.
    set(start.width + (sign * 2 * (event.clientX - start.x)) / (scale || 1));
  };
  const end = () => {
    drag.current = null;
    setActive(false);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable splitter with a value is the WAI-ARIA window splitter; <hr> can't take focus or keys.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize from the ${side}`}
      aria-valuenow={Math.round(width)}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={limit}
      tabIndex={0}
      data-preview-resize={side}
      className={cn(
        "group absolute top-1/2 z-10 flex h-24 w-4 -translate-y-1/2 cursor-ew-resize touch-none items-center justify-center rounded-md outline-none focus-visible:focus-ring",
        side === "left" ? "-left-5" : "-right-5",
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 100 : 10;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          event.stopPropagation();
          const grow = (event.key === "ArrowRight") === (side === "right");
          set(width + (grow ? step : -step));
        }
      }}
    >
      <span
        className={cn(
          "h-12 w-1 rounded-full bg-muted-foreground/40 transition-colors duration-120 ease-delight group-hover:bg-iris",
          active && "bg-iris",
        )}
      />
      {active ? (
        <span className="absolute bottom-full mb-2 rounded-md bg-tip px-2 py-0.5 text-tip-foreground text-xs tabular-nums shadow-popover">
          {Math.round(width)} px
        </span>
      ) : null}
    </div>
  );
}

// ---- keyboard shortcuts

const SHORTCUT_ROWS: [string, Shortcut[]][] = [
  ["Next screen", [PREVIEW_KEYS.next, PREVIEW_KEYS.nextSpace]],
  ["Previous screen", [PREVIEW_KEYS.previous]],
  ["Go back", [PREVIEW_KEYS.back]],
  ["Restart", [PREVIEW_KEYS.restart]],
  ["Size on screen", [PREVIEW_KEYS.scale]],
  ["Device frame", [PREVIEW_KEYS.frame]],
  ["Show hotspots", [PREVIEW_KEYS.hints]],
  ["Flows", [PREVIEW_KEYS.sidebar]],
  ["Full screen", [PREVIEW_KEYS.fullscreen]],
  ["Hide controls", [PREVIEW_KEYS.hideUi]],
  ["Close preview", [PREVIEW_KEYS.close]],
];

function ShortcutsCard({ onClose }: { onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Preview shortcuts"
      tabIndex={-1}
      className="absolute top-1/2 left-1/2 z-20 w-80 -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-popover p-4 shadow-dialog outline-none inset-ring inset-ring-border"
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "?") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-medium text-sm">Preview shortcuts</h2>
        <IconButton label="Close" icon={X} onClick={onClose} />
      </div>
      <p className="mb-3 text-muted-foreground text-xs">
        The prototype hears every key first. These work when it doesn't use the
        key.
      </p>
      <dl className="flex flex-col gap-1.5 text-sm">
        {SHORTCUT_ROWS.map(([label, keys]) => (
          <div key={label} className="flex items-center justify-between gap-3">
            <dt>{label}</dt>
            <dd className="flex gap-1">
              {keys.map((shortcut) => (
                <Kbd key={shortcut.code}>{key(shortcut)}</Kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
