import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** A shortcut hint, such as ⌘K, in muted 11px text. */
export function Kbd({ className, ...props }: ComponentProps<"kbd">) {
  return (
    <kbd
      className={cn(
        "inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-sm bg-muted px-1 font-sans text-2xs text-muted-foreground tabular-nums",
        className,
      )}
      {...props}
    />
  );
}
