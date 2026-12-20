import { AppWindow, MousePointerClick } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Kbd } from "@/components/ui/kbd";
import type { CanvasInsets, EditorTool } from "@/shell/canvas-contract";
import { TOOLS } from "@/shell/commands";
import { formatShortcut } from "@/shell/shortcuts";

export interface EmptyPageHintProps {
  /** The canvas edges the chrome covers; the hint centres in what's left. */
  insets: CanvasInsets;
  tool: EditorTool;
  onChooseArtboard: () => void;
}

/**
 * What an empty page shows in the middle of the canvas: what to do first,
 * and one button that picks the artboard tool. Once that tool is picked,
 * the hint says where to click. It never covers the canvas: only the card
 * takes the pointer, and it goes away with the first artboard.
 */
export function EmptyPageHint({
  insets,
  tool,
  onChooseArtboard,
}: EmptyPageHintProps) {
  const placing = tool === "artboard";
  const artboard = TOOLS.find((each) => each.tool === "artboard");
  const key = artboard ? formatShortcut(artboard.shortcut) : undefined;
  return (
    <div
      data-empty-page-hint=""
      className="pointer-events-none absolute inset-0 grid place-items-center"
      style={{
        paddingTop: insets.top,
        paddingRight: insets.right,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
      }}
    >
      <section
        aria-label="Empty page"
        className="pointer-events-auto flex w-[min(340px,calc(100%-32px))] animate-rise-in flex-col items-center gap-2 rounded-2xl bg-island/90 px-6 py-6 text-center shadow-island inset-ring inset-ring-border [animation-delay:120ms]"
      >
        <div className="mb-1 flex size-11 items-center justify-center rounded-xl bg-iris-soft text-iris">
          <Icon
            icon={placing ? MousePointerClick : AppWindow}
            className="size-5"
          />
        </div>
        <h2 className="font-semibold text-base tracking-tight">
          {placing ? "Click to place an artboard" : "This page is empty"}
        </h2>
        <p className="text-muted-foreground text-sm text-balance">
          {placing
            ? "Click anywhere on the canvas and a 1280 by 800 artboard lands there."
            : "Add an artboard to start designing, or ask a connected agent to build one here."}
        </p>
        {placing ? null : (
          <div className="mt-2 flex items-center gap-3">
            <Button size="md" onClick={onChooseArtboard}>
              Add an artboard
            </Button>
            {key ? (
              <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
                or press <Kbd>{key}</Kbd>
              </span>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
