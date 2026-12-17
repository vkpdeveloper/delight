import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";
import { Kbd } from "@/components/ui/kbd";
import { popupMotion, popupSurface } from "@/components/ui/motion";
import { cn } from "@/lib/utils";

export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <BaseTooltip.Provider delay={500} closeDelay={0}>
      {children}
    </BaseTooltip.Provider>
  );
}

export interface TipProps {
  /** The trigger. It must accept a ref and spread props, like Button. */
  children: ReactElement;
  label: ReactNode;
  shortcut?: string;
  side?: "top" | "bottom" | "left" | "right";
  disabled?: boolean;
}

/** A label with its shortcut, shown on hover and keyboard focus. */
export function Tip({
  children,
  label,
  shortcut,
  side = "bottom",
  disabled,
}: TipProps) {
  return (
    <BaseTooltip.Root disabled={disabled}>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={6} className="z-50">
          <BaseTooltip.Popup
            className={cn(
              popupSurface,
              popupMotion,
              "flex items-center gap-2 rounded-md px-2 py-1 text-xs",
            )}
          >
            {label}
            {shortcut ? <Kbd>{shortcut}</Kbd> : null}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
