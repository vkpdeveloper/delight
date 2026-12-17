import { type PointerEvent, useRef } from "react";
import { cn } from "@/lib/utils";

export interface ResizeHandleProps {
  label: string;
  /** Which edge of the island the handle sits on. */
  edge: "left" | "right";
  value: number;
  min: number;
  max: number;
  onChange(value: number): void;
}

/**
 * A splitter on an island's inner edge. Drag it, or focus it and use the
 * arrow keys (Shift for bigger steps, Home and End for the limits).
 */
export function ResizeHandle({
  label,
  edge,
  value,
  min,
  max,
  onChange,
}: ResizeHandleProps) {
  const drag = useRef<{ x: number; start: number } | null>(null);
  const direction = edge === "right" ? 1 : -1;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, start: value };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    onChange(drag.current.start + (event.clientX - drag.current.x) * direction);
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable splitter is a separator with a value; <hr> can't take focus or keys.
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a focusable separator is an interactive widget (WAI-ARIA window splitter).
    <div
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 32 : 8;
        let next: number | null = null;
        if (event.key === "ArrowRight") next = value + step * direction;
        if (event.key === "ArrowLeft") next = value - step * direction;
        if (event.key === "Home") next = min;
        if (event.key === "End") next = max;
        if (next === null) return;
        event.preventDefault();
        onChange(next);
      }}
      className={cn(
        "group/resize absolute inset-y-3 z-10 flex w-2 cursor-col-resize touch-none justify-center outline-none",
        edge === "right" ? "-right-1" : "-left-1",
      )}
    >
      <span className="h-full w-0.5 rounded-full bg-iris opacity-0 transition-opacity group-hover/resize:opacity-60 group-focus-visible/resize:opacity-100 group-active/resize:opacity-100" />
    </div>
  );
}
