/**
 * Shared motion classes. Popovers, menus and tooltips grow out of their
 * anchor: they fade in, rise 4px towards it and scale up from 96% around
 * the side they open from, over 150ms, and close in 100ms on the exit
 * curve. Reduced motion makes them instant through the global rule in
 * index.css.
 */
export const popupMotion =
  "origin-(--transform-origin) transition-[opacity,translate,scale] duration-150 ease-delight data-ending-style:duration-100 data-ending-style:ease-exit data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0 data-[side=top]:data-starting-style:translate-y-1 data-[side=bottom]:data-starting-style:-translate-y-1 data-[side=left]:data-starting-style:translate-x-1 data-[side=right]:data-starting-style:-translate-x-1 data-[side=top]:data-ending-style:translate-y-1 data-[side=bottom]:data-ending-style:-translate-y-1";

/** Tooltips arrive a little quicker than menus, since they come and go often. */
export const tipMotion =
  "origin-(--transform-origin) transition-[opacity,translate,scale] duration-120 ease-delight data-ending-style:duration-75 data-instant:duration-0 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:opacity-0 data-[side=top]:data-starting-style:translate-y-0.5 data-[side=bottom]:data-starting-style:-translate-y-0.5";

/**
 * Surfaces that float above the canvas: menus and popovers. A 12px corner,
 * the popover elevation and the one hairline.
 */
export const popupSurface =
  "rounded-xl bg-popover text-popover-foreground shadow-popover inset-ring inset-ring-border outline-none";

/** The tooltip chip: the one inverted surface in the editor. */
export const tipSurface =
  "rounded-md bg-tip text-tip-foreground shadow-popover outline-none";

/**
 * A row in a menu: 30px, with a 6px corner inside the menu's 6px padding,
 * so it follows the menu's 12px corner. Highlighted rows take the hover
 * color (never a solid fill) and their icon darkens from muted.
 * Destructive rows read red, icon included.
 */
export const menuItemClass =
  "group/item flex h-7.5 cursor-default select-none items-center gap-2 whitespace-nowrap rounded-md px-2 text-sm outline-none transition-colors duration-75 data-disabled:opacity-50 data-highlighted:bg-accent [&_svg]:text-muted-foreground data-highlighted:[&_svg]:text-foreground";

export const menuItemDestructiveClass =
  "text-destructive [&_svg]:text-destructive data-highlighted:bg-destructive/10 data-highlighted:[&_svg]:text-destructive";

/** The padding inside a menu, so rows sit 6px from its edge. */
export const menuPadding = "p-1.5";

/**
 * The same row for menus the editor places itself (the layer and page
 * menus), whose rows are plain buttons: hover and keyboard focus light
 * them up instead of Base UI's highlight.
 */
export const floatingMenuItemClass =
  "flex h-7.5 w-full select-none items-center gap-6 rounded-md px-2 text-left text-sm outline-none transition-colors duration-75 hover:bg-accent focus-visible:bg-accent disabled:opacity-50";

export const floatingMenuItemDestructiveClass =
  "text-destructive hover:bg-destructive/10 focus-visible:bg-destructive/10";
