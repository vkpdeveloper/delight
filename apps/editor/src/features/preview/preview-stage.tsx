import type { CollectionId, ModeId, NodeId } from "@delight/protocol";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ArtboardRenderer } from "./artboard-renderer";
import { durations, easings, seconds, useReducedMotion } from "./motion";
import { createPreviewState, type PreviewStateStore } from "./state";
import { effectiveModes } from "./tokens";
import { PreviewToolbar, type ToolbarCollection } from "./toolbar";
import type {
  AssetUrlResolver,
  ModeChoice,
  PreviewConditions,
  PreviewExample,
  PreviewSource,
  StageMode,
  StylesStatus,
  TailwindSourceLoader,
} from "./types";

export interface PreviewStageProps {
  source: PreviewSource;
  /** Controlled mode; leave out to let the stage keep its own. */
  mode?: StageMode;
  defaultMode?: StageMode;
  onModeChange?: (mode: StageMode) => void;
  /** Controlled selection; leave out to let the stage keep its own. */
  selection?: readonly NodeId[];
  onSelectionChange?: (selection: NodeId[]) => void;
  /** Starting preview conditions; the saved artboard is never changed. */
  defaultConditions?: Partial<PreviewConditions>;
  onConditionsChange?: (conditions: PreviewConditions) => void;
  /** Shows the Save as example control and receives saved examples. */
  onSaveExample?: (example: PreviewExample) => void;
  /** Opens Preview in a saved example's state. */
  example?: PreviewExample;
  assetUrl?: AssetUrlResolver;
  loadTailwind?: TailwindSourceLoader;
  className?: string;
}

const NO_OVERRIDES: ModeChoice = {};

interface Session {
  id: number;
  mode: StageMode;
  state: PreviewStateStore;
}

function nextSelection(
  current: readonly NodeId[],
  nodeId: NodeId | null,
  additive: boolean,
): NodeId[] {
  if (nodeId === null) return additive ? [...current] : [];
  if (!additive) return [nodeId];
  return current.includes(nodeId)
    ? current.filter((item) => item !== nodeId)
    : [...current, nodeId];
}

/**
 * The artboard with its Edit and Preview controls. Edit selects layers;
 * Preview runs the design at a chosen width and in chosen modes. Leaving
 * Preview throws its state away, so the next visit starts clean, and nothing
 * here changes the saved artboard: width and modes are preview conditions.
 */
export function PreviewStage({
  source,
  mode: controlledMode,
  defaultMode = "edit",
  onModeChange,
  selection: controlledSelection,
  onSelectionChange,
  defaultConditions,
  onConditionsChange,
  onSaveExample,
  example,
  assetUrl,
  loadTailwind,
  className,
}: PreviewStageProps) {
  const { artboard, library } = source;
  const reducedMotion = useReducedMotion();
  const [ownMode, setOwnMode] = useState<StageMode>(defaultMode);
  const mode = controlledMode ?? ownMode;
  const [ownSelection, setOwnSelection] = useState<NodeId[]>([]);
  const selection = controlledSelection ?? ownSelection;
  const [conditions, setConditions] = useState<PreviewConditions>(() => ({
    width: example?.width ?? defaultConditions?.width ?? artboard.width,
    modes: { ...defaultConditions?.modes, ...example?.modes },
  }));
  const [status, setStatus] = useState<StylesStatus>("loading");
  const [notice, setNotice] = useState("");
  const saved = useRef(0);

  // Each visit to Preview gets a fresh state store; edit has none of its own.
  const [session, setSession] = useState<Session>(() => ({
    id: 0,
    mode,
    state: createPreviewState(mode === "preview" ? example?.state : undefined),
  }));
  if (session.mode !== mode) {
    setSession({
      id: session.id + 1,
      mode,
      state: createPreviewState(
        mode === "preview" && session.id === 0 ? example?.state : undefined,
      ),
    });
  }

  const changeMode = (next: StageMode) => {
    if (next === mode) return;
    if (controlledMode === undefined) setOwnMode(next);
    onModeChange?.(next);
    setNotice(next === "preview" ? "Previewing" : "");
  };

  const select = (nodeId: NodeId | null, additive: boolean) => {
    const next = nextSelection(selection, nodeId, additive);
    if (controlledSelection === undefined) setOwnSelection(next);
    onSelectionChange?.(next);
  };

  const changeConditions = (next: PreviewConditions) => {
    setConditions(next);
    onConditionsChange?.(next);
  };

  const collections = useMemo<ToolbarCollection[]>(
    () =>
      [...library.collections]
        .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
        .map(({ id, name, modes }) => ({
          id,
          name,
          modes: modes.map((item) => ({ id: item.id, name: item.name })),
        })),
    [library.collections],
  );

  // In edit mode the artboard shows exactly as saved.
  const width = mode === "preview" ? conditions.width : artboard.width;
  const overrides = useMemo<ModeChoice>(
    () => (mode === "preview" ? conditions.modes : NO_OVERRIDES),
    [mode, conditions.modes],
  );
  const shownModes = useMemo(
    () => effectiveModes(library, artboard.modes, overrides),
    [library, artboard.modes, overrides],
  );

  const saveExample = onSaveExample
    ? () => {
        saved.current += 1;
        const name = `${artboard.name} example ${saved.current}`;
        onSaveExample({
          name,
          artboardId: artboard.id,
          width: conditions.width,
          modes: { ...shownModes },
          state: session.state.snapshot(),
        });
        setNotice(`Saved ${name}`);
      }
    : undefined;

  // Wide artboards scale down to fit the stage; they never scale up.
  const stageRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState<number | null>(null);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setAvailable(entry.contentRect.width);
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);
  const scale = available && available > 0 ? Math.min(1, available / width) : 1;

  const transition = reducedMotion
    ? { duration: seconds(durations.instant) }
    : { duration: seconds(durations.slow), ease: easings.standard };

  return (
    <section
      aria-label={`${artboard.name} artboard`}
      data-mode={mode}
      className={cn("flex min-w-0 flex-col gap-3", className)}
    >
      <PreviewToolbar
        mode={mode}
        onModeChange={changeMode}
        width={conditions.width}
        savedWidth={artboard.width}
        onWidthChange={(next) =>
          changeConditions({ ...conditions, width: next })
        }
        collections={collections}
        modes={shownModes}
        onModeChoice={(collectionId: CollectionId, modeId: ModeId) =>
          changeConditions({
            ...conditions,
            modes: { ...conditions.modes, [collectionId]: modeId },
          })
        }
        onSaveExample={saveExample}
        notice={notice}
        reducedMotion={reducedMotion}
      />
      <div ref={stageRef} className="min-w-0 overflow-x-hidden">
        <motion.div
          className={cn(
            "relative origin-top-left overflow-hidden rounded-sm hairline-over transition-shadow duration-[180ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none",
            mode === "preview" && "shadow-lg [--hairline:var(--ring)]",
          )}
          initial={false}
          animate={{
            width: width * scale,
            height: artboard.height * scale,
            opacity: status === "loading" ? 0.6 : 1,
          }}
          transition={transition}
        >
          <ArtboardRenderer
            source={source}
            mode={mode}
            width={width}
            modes={overrides}
            selection={selection}
            onSelect={select}
            state={session.state}
            sessionKey={String(session.id)}
            assetUrl={assetUrl}
            loadTailwind={loadTailwind}
            onStylesStatus={setStatus}
            style={{
              transform: scale === 1 ? undefined : `scale(${scale})`,
              transformOrigin: "0 0",
            }}
          />
        </motion.div>
        {status === "failed" ? (
          <p className="mt-2 text-xs text-muted-foreground">
            The design's styles could not load, so it shows without them.
          </p>
        ) : null}
      </div>
    </section>
  );
}
