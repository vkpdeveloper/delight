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
    // It waits for the slide to finish: a control focused while still past
    // the window's edge would open its tooltip out there too.
    if (opened && layout === "pane") {
      const before = document.activeElement;
      return afterSlide(element, () => {
        if (document.activeElement !== before) return;
        if (element.contains(document.activeElement)) return;
        element
          .querySelector<HTMLElement>(FOCUSABLE)
          ?.focus({ preventScroll: true });
      });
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
    return undefined;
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

/** The longest transition on an element, in milliseconds. */
function longestTransition(element: HTMLElement): number {
  const { transitionDuration, transitionDelay } = getComputedStyle(element);
  const times = (value: string) =>
    (value || "0s")
      .split(",")
      .map((part) => part.trim())
      .map((part) =>
        part.endsWith("ms")
          ? Number.parseFloat(part)
          : Number.parseFloat(part) * 1000,
      )
      .map((ms) => (Number.isFinite(ms) ? ms : 0));
  const durations = times(transitionDuration);
  const delays = times(transitionDelay);
  return Math.max(
    0,
    ...durations.map((ms, index) => ms + (delays[index % delays.length] ?? 0)),
  );
}

/**
 * Runs once the element's own slide has finished, or straight away when it
 * doesn't move (reduced motion). Returns a cleanup that cancels it.
 */
function afterSlide(element: HTMLElement, run: () => void): () => void {
  const wait = longestTransition(element);
  if (wait === 0) {
    run();
    return () => {};
  }
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    element.removeEventListener("transitionend", onEnd);
    clearTimeout(timer);
    run();
  };
  const onEnd = (event: TransitionEvent) => {
    if (event.target === element && event.propertyName === "translate") {
      finish();
    }
  };
  element.addEventListener("transitionend", onEnd);
  const timer = setTimeout(finish, wait + 50);
  return () => {
    done = true;
    element.removeEventListener("transitionend", onEnd);
    clearTimeout(timer);
  };
}
