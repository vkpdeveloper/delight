import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";
import { Kbd } from "@/components/ui/kbd";
import { tipMotion, tipSurface } from "@/components/ui/motion";
import { cn } from "@/lib/utils";

/**
 * The first tooltip waits 400ms; once one is showing, moving to the next
 * control shows its tooltip at once, so running along the dock reads as
 * one continuous label.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <BaseTooltip.Provider delay={400} closeDelay={0} timeout={600}>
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
        <BaseTooltip.Positioner side={side} sideOffset={8} className="z-50">
          <BaseTooltip.Popup
            className={cn(
              tipSurface,
              tipMotion,
              "flex min-h-6.5 max-w-xs items-center gap-1.5 px-2 py-1 font-medium text-xs",
            )}
          >
            {label}
            {shortcut ? (
              <Kbd className="bg-tip-key text-tip-muted inset-ring-0 inset-shadow-none dark:bg-tip-key">
                {shortcut}
              </Kbd>
            ) : null}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
