import { type ReactNode, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import type { ShellLayout } from "@/shell/layout";

export interface IslandProps {
  side: "left" | "right";
  /** Landmark name, such as "Layers" or "Inspector". */
  label: string;
  layout: Exclude<ShellLayout, "phone">;
  open: boolean;
  width: number;
  children: ReactNode;
}

const FOCUSABLE =
  'button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

/**
 * A floating island over the canvas. In the full layout it sits beside the
 * canvas; in the narrow agent pane it becomes a drawer, one open at a
 * time. Both slide and fade on the compositor (translate and opacity only)
 * and are inert while hidden, so keyboard focus never lands inside.
 */
export function Island({
  side,
  label,
  layout,
  open,
  width,
  children,
}: IslandProps) {
  const ref = useRef<HTMLElement>(null);
  const wasOpen = useRef(open);

  useEffect(() => {
    const element = ref.current;
    const opened = open && !wasOpen.current;
    const closed = !open && wasOpen.current;
    wasOpen.current = open;
    if (!element) return;

    // A drawer takes focus when it opens, so keyboard users land inside it.
    if (opened && layout === "pane") {
      element.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    }

    // Hiding an island that holds focus hands focus back to its opener, or
    // to the canvas, rather than leaving it nowhere.
    if (closed && element.contains(document.activeElement)) {
      const opener = Array.from(
        document.querySelectorAll<HTMLElement>(
          `[data-drawer-trigger="${side}"]`,
        ),
      ).find((candidate) => !candidate.closest("[inert]"));
      (opener ?? document.getElementById("canvas"))?.focus();
    }
  }, [open, layout, side]);

  return (
    <aside
      ref={ref}
      aria-label={label}
      data-side={side}
      data-open={open ? "" : undefined}
      inert={!open}
      style={{
        width:
          layout === "pane" ? `min(${width}px, calc(100vw - 48px))` : width,
      }}
      className={cn(
        "absolute top-2 bottom-2 flex flex-col overflow-hidden rounded-xl bg-island text-card-foreground ring-1 ring-border will-change-transform transition-[translate,opacity,box-shadow] duration-220 ease-delight",
        side === "left" ? "left-2" : "right-2",
        layout === "pane" ? "z-30 shadow-popover" : "z-20 shadow-island",
        !open &&
          (side === "left"
            ? "pointer-events-none -translate-x-full opacity-0"
            : "pointer-events-none translate-x-full opacity-0"),
      )}
    >
      {children}
    </aside>
  );
}
