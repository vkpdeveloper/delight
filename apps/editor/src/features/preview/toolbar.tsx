import type { CollectionId, ModeId } from "@delight/protocol";
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { durations, easings, seconds } from "./motion";
import type { ModeChoice, StageMode } from "./types";

/** The widths offered with one click: a phone and a laptop. */
export const PREVIEW_WIDTHS = [390, 1440] as const;
export const MIN_PREVIEW_WIDTH = 240;
export const MAX_PREVIEW_WIDTH = 3840;

/** A width people typed, kept within what the preview can lay out. */
export function clampWidth(value: number): number {
  if (!Number.isFinite(value)) return MIN_PREVIEW_WIDTH;
  return Math.min(
    MAX_PREVIEW_WIDTH,
    Math.max(MIN_PREVIEW_WIDTH, Math.round(value)),
  );
}

export interface ToolbarCollection {
  id: CollectionId;
  name: string;
  modes: { id: ModeId; name: string }[];
}

export interface PreviewToolbarProps {
  mode: StageMode;
  onModeChange: (mode: StageMode) => void;
  width: number;
  savedWidth: number;
  onWidthChange: (width: number) => void;
  collections: readonly ToolbarCollection[];
  /** The mode shown per collection. */
  modes: ModeChoice;
  onModeChoice: (collectionId: CollectionId, modeId: ModeId) => void;
  onSaveExample?: () => void;
  /** A short confirmation read out to screen readers too. */
  notice?: string;
  reducedMotion: boolean;
}

const control =
  "inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors duration-[120ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm";

function Segment({
  legend,
  children,
}: {
  legend: string;
  children: ReactNode;
}) {
  return (
    <fieldset className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
      <legend className="sr-only">{legend}</legend>
      {children}
    </fieldset>
  );
}

/** Switches Edit and Preview and sets the preview's width and modes. */
export function PreviewToolbar({
  mode,
  onModeChange,
  width,
  savedWidth,
  onWidthChange,
  collections,
  modes,
  onModeChoice,
  onSaveExample,
  notice,
  reducedMotion,
}: PreviewToolbarProps) {
  const transition = {
    duration: seconds(reducedMotion ? durations.instant : durations.base),
    ease: easings.standard,
  };
  const commit = (value: string) => {
    const next = clampWidth(Number(value));
    if (next !== width) onWidthChange(next);
  };
  const choices = collections.filter((item) => item.modes.length > 1);

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl bg-card p-1.5 text-foreground shadow-sm ring-1 ring-border">
      <Segment legend="Mode">
        {(["edit", "preview"] as const).map((item) => (
          <button
            key={item}
            type="button"
            className={control}
            aria-pressed={mode === item}
            onClick={() => onModeChange(item)}
          >
            {item === "edit" ? "Edit" : "Preview"}
          </button>
        ))}
      </Segment>

      <AnimatePresence initial={false}>
        {mode === "preview" ? (
          <motion.div
            key="preview-controls"
            className="flex flex-wrap items-center gap-2"
            initial={{ opacity: 0, x: reducedMotion ? 0 : -6 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: reducedMotion ? 0 : -6 }}
            transition={transition}
          >
            <Segment legend="Preview width">
              {PREVIEW_WIDTHS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={control}
                  aria-pressed={width === preset}
                  onClick={() => onWidthChange(preset)}
                >
                  {preset} px
                </button>
              ))}
              <button
                type="button"
                className={control}
                aria-pressed={width === savedWidth}
                onClick={() => onWidthChange(savedWidth)}
              >
                Saved
              </button>
              <div className="flex items-center gap-1 px-1 text-xs text-muted-foreground">
                <input
                  key={width}
                  type="number"
                  inputMode="numeric"
                  aria-label="Custom width in pixels"
                  min={MIN_PREVIEW_WIDTH}
                  max={MAX_PREVIEW_WIDTH}
                  step={1}
                  defaultValue={width}
                  className="h-7 w-16 rounded-md bg-card px-1.5 text-right text-xs text-foreground tabular-nums ring-1 ring-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onBlur={(event) => commit(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      commit(event.currentTarget.value);
                    }
                  }}
                />
                <span aria-hidden="true">px</span>
              </div>
            </Segment>

            {choices.map((collection) => (
              <Segment key={collection.id} legend={collection.name}>
                {collection.modes.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={control}
                    aria-pressed={modes[collection.id] === item.id}
                    onClick={() => onModeChoice(collection.id, item.id)}
                  >
                    {item.name}
                  </button>
                ))}
              </Segment>
            ))}

            {onSaveExample ? (
              <button
                type="button"
                className={cn(
                  control,
                  "bg-primary text-primary-foreground hover:text-primary-foreground",
                )}
                onClick={onSaveExample}
              >
                Save as example
              </button>
            ) : null}
          </motion.div>
        ) : null}
      </AnimatePresence>

      <output aria-live="polite" className="px-1 text-xs text-muted-foreground">
        {notice}
      </output>
    </div>
  );
}
