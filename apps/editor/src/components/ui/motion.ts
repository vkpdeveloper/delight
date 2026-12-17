/**
 * Shared motion classes. Popovers, menus and tooltips fade and rise 4px
 * over 150ms and close in 100ms; reduced motion makes them instant through
 * the global rule in index.css.
 */
export const popupMotion =
  "origin-(--transform-origin) transition-[opacity,translate] duration-150 ease-delight data-ending-style:duration-100 data-starting-style:opacity-0 data-ending-style:opacity-0 data-[side=top]:data-starting-style:translate-y-1 data-[side=bottom]:data-starting-style:-translate-y-1 data-[side=left]:data-starting-style:translate-x-1 data-[side=right]:data-starting-style:-translate-x-1 data-[side=top]:data-ending-style:translate-y-1 data-[side=bottom]:data-ending-style:-translate-y-1";

/** Surfaces that float above the canvas: menus, popovers, tooltips. */
export const popupSurface =
  "rounded-lg bg-popover text-popover-foreground shadow-popover ring-1 ring-border outline-none";
