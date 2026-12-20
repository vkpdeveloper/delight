import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import type { ComponentProps, CSSProperties, Ref, UIEventHandler } from "react";
import { cn } from "@/lib/utils";

export interface ScrollAreaProps
  extends Omit<ComponentProps<"div">, "ref" | "className"> {
  /** Classes for the outer box: its size and place in the layout. */
  className?: string;
  /** Classes for the content that scrolls: padding, gaps, flex layout. */
  contentClassName?: string;
  viewportRef?: Ref<HTMLDivElement>;
  onViewportScroll?: UIEventHandler<HTMLDivElement>;
  /** Also scroll sideways. Panels never do, so this is off by default. */
  horizontal?: boolean;
}

/*
 * Native scrollbars take width from the panel and look like the operating
 * system's, not Delight's: on many setups a thick grey track sits beside the
 * content and pushes its right edge in, so a header above the list and the
 * rows below it stop lining up. This scroll area hides the native bar and
 * draws a thin one that floats over the content's right edge. It takes no
 * width, fades in while the area is hovered or scrolling, and fades out
 * again, so content and anything pinned above it share the same edges.
 */
export function ScrollArea({
  className,
  contentClassName,
  viewportRef,
  onViewportScroll,
  horizontal = false,
  children,
  ...props
}: ScrollAreaProps) {
  return (
    <BaseScrollArea.Root
      className={cn("relative flex min-h-0 flex-col", className)}
      {...props}
    >
      <BaseScrollArea.Viewport
        ref={viewportRef}
        onScroll={onViewportScroll}
        className="min-h-0 w-full flex-1 overscroll-contain"
        style={horizontal ? undefined : NO_SIDEWAYS}
      >
        <BaseScrollArea.Content
          className={contentClassName}
          style={horizontal ? undefined : FIT_WIDTH}
        >
          {children}
        </BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <ScrollBar orientation="vertical" />
      {horizontal ? <ScrollBar orientation="horizontal" /> : null}
    </BaseScrollArea.Root>
  );
}

const NO_SIDEWAYS: CSSProperties = { overflowX: "hidden" };
// The content keeps to the panel's width, so long names truncate rather
// than widen it.
const FIT_WIDTH: CSSProperties = { minWidth: 0 };

function ScrollBar({
  orientation,
}: {
  orientation: "vertical" | "horizontal";
}) {
  return (
    <BaseScrollArea.Scrollbar
      orientation={orientation}
      className={cn(
        "z-10 flex touch-none select-none opacity-0 transition-opacity duration-300 ease-out data-hovering:opacity-100 data-scrolling:opacity-100 data-scrolling:duration-75",
        orientation === "vertical"
          ? "my-1 mr-0.5 w-1.5 justify-center"
          : "mx-1 mb-0.5 h-1.5 flex-col justify-center",
      )}
    >
      <BaseScrollArea.Thumb
        className={cn(
          "rounded-full bg-foreground/20 transition-colors duration-150 hover:bg-foreground/35 active:bg-foreground/45",
          orientation === "vertical" ? "w-full" : "h-full",
        )}
      />
    </BaseScrollArea.Scrollbar>
  );
}
