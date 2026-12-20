import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * A shortcut hint, such as ⌘K: muted 11px text on a small keycap, with a
 * hairline and a slightly heavier bottom edge so it reads as a key.
 */
export function Kbd({ className, ...props }: ComponentProps<"kbd">) {
  return (
    <kbd
      className={cn(
        "inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-sm bg-raised px-1 font-sans font-medium dark:bg-muted text-2xs text-muted-foreground tabular-nums inset-ring inset-ring-border inset-shadow-key",
        className,
      )}
      {...props}
    />
  );
}
