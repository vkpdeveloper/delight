// The layer actions menu, opened by right-click, Shift+F10, the context menu
// key or a row's More button. Every item names its shortcut.

import { motion, useReducedMotion } from "motion/react";
import { type KeyboardEvent, useEffect, useRef } from "react";
import {
  FloatingPortal,
  pointBox,
  useCloseWithHost,
  useFloatingPosition,
} from "@/components/ui/floating";
import { popupSurface } from "@/components/ui/motion";
import { cn } from "@/lib/utils";
import { durations, easings, seconds } from "./motion";

export interface LayerMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  destructive?: boolean;
  disabled?: boolean;
  run: () => void;
}

export interface LayerMenuProps {
  items: readonly LayerMenuItem[];
  /**
   * Where it opens, in window coordinates: its top-left corner, unless the
   * window has no room there, when it flips up or slides left to fit.
   */
  x: number;
  y: number;
  onClose: () => void;
}

export function LayerMenu({ items, x, y, onClose }: LayerMenuProps) {
  // Rendered into <body>: the Layers island clips what overflows it, and
  // its will-change transform would make it, not the window, the box a
  // fixed menu is placed in.
  const ref = useRef<HTMLDivElement>(null);
  const position = useFloatingPosition(ref, true, () => pointBox(x, y), {
    offset: 0,
  });
  const reduced = useReducedMotion() ?? false;
  // Hiding the panels closes the menu rather than leaving it on screen.
  useCloseWithHost(onClose);

  useEffect(() => {
    ref.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus();
  }, []);

  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (
        !(event.target instanceof Node) ||
        !ref.current?.contains(event.target)
      ) {
        onClose();
      }
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [onClose]);

  const moveFocus = (event: KeyboardEvent<HTMLButtonElement>) => {
    const buttons = Array.from(
      ref.current?.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)",
      ) ?? [],
    );
    const index = buttons.indexOf(event.currentTarget);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      buttons[(index + step + buttons.length) % buttons.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      buttons[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      buttons[buttons.length - 1]?.focus();
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      onClose();
    }
  };

  return (
    <FloatingPortal>
      <motion.div
        ref={ref}
        aria-label="Layer actions"
        className={cn(
          popupSurface,
          "z-50 max-h-[calc(100dvh-16px)] min-w-48 overflow-y-auto p-1 text-sm",
        )}
        style={position.style}
        initial={reduced ? false : { opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{
          duration: seconds(durations.fast),
          ease: easings.standard,
        }}
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={item.disabled}
            onKeyDown={moveFocus}
            onClick={() => {
              item.run();
              onClose();
            }}
            className={`flex h-[30px] w-full items-center gap-6 rounded-md px-2 text-left outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
              item.destructive ? "text-destructive" : ""
            }`}
          >
            <span className="flex-1">{item.label}</span>
            {item.shortcut ? (
              <kbd className="font-sans text-xs text-muted-foreground">
                {item.shortcut}
              </kbd>
            ) : null}
          </button>
        ))}
      </motion.div>
    </FloatingPortal>
  );
}
