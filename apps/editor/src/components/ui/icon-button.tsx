import type { LucideIcon } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface IconButtonProps extends Omit<ButtonProps, "children"> {
  /** Accessible name, also shown in the tooltip. */
  label: string;
  icon: LucideIcon;
  shortcut?: string;
  tooltipSide?: "top" | "bottom" | "left" | "right";
}

/** A 28px ghost button with an icon, a tooltip and a shortcut hint. */
export function IconButton({
  label,
  icon,
  shortcut,
  tooltipSide,
  variant = "ghost",
  size = "icon",
  className,
  ...props
}: IconButtonProps) {
  return (
    <Tip label={label} shortcut={shortcut} side={tooltipSide}>
      <Button
        aria-label={label}
        variant={variant}
        size={size}
        className={cn(
          "text-muted-foreground hover:text-foreground aria-pressed:text-iris",
          className,
        )}
        {...props}
      >
        <Icon icon={icon} />
      </Button>
    </Tip>
  );
}
