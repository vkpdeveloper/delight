import { Popover as BasePopover } from "@base-ui/react/popover";
import type { ReactNode } from "react";
import { popupMotion, popupSurface } from "@/components/ui/motion";
import { cn } from "@/lib/utils";

export const Popover = BasePopover.Root;
export const PopoverTrigger = BasePopover.Trigger;
export const PopoverTitle = BasePopover.Title;
export const PopoverClose = BasePopover.Close;

export interface PopoverContentProps {
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  alignOffset?: number;
  className?: string;
  /** Where focus goes when it opens; see Base UI's `initialFocus`. */
  initialFocus?: BasePopover.Popup.Props["initialFocus"];
  "aria-label"?: string;
}

/** A popover on the raised surface, in a portal so no panel can clip it. */
export function PopoverContent({
  children,
  side = "bottom",
  align = "start",
  sideOffset = 6,
  alignOffset = 0,
  className,
  initialFocus,
  "aria-label": ariaLabel,
}: PopoverContentProps) {
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={8}
        className="z-50 outline-none"
      >
        <BasePopover.Popup
          aria-label={ariaLabel}
          initialFocus={initialFocus}
          className={cn(
            popupSurface,
            popupMotion,
            "scrollbar-quiet max-h-(--available-height) overflow-y-auto",
            className,
          )}
        >
          {children}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}
