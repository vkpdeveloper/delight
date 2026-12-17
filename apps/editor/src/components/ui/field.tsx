import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface FieldProps extends Omit<ComponentProps<"input">, "prefix"> {
  /** Accessible name, such as "Width". */
  label: string;
  /** Short prefix shown in muted text, such as W. */
  prefix?: ReactNode;
  suffix?: ReactNode;
}

/**
 * A 28px field with no border at rest, the field fill and the iris focus
 * ring. Numbers use tabular figures so values don't jump as they change.
 */
export function Field({
  label,
  prefix,
  suffix,
  className,
  ...props
}: FieldProps) {
  return (
    <label
      className={cn(
        "flex h-7 min-w-0 items-center gap-1.5 rounded-md bg-field px-2 text-sm transition-shadow focus-within:ring-2 focus-within:ring-ring hover:ring-1 hover:ring-border focus-within:hover:ring-2",
        className,
      )}
    >
      {prefix ? (
        <span className="w-3 shrink-0 text-center text-2xs text-muted-foreground">
          {prefix}
        </span>
      ) : null}
      <input
        aria-label={label}
        className="h-full min-w-0 flex-1 bg-transparent text-foreground tabular-nums outline-none placeholder:text-faint focus-visible:outline-none"
        {...props}
      />
      {suffix ? (
        <span className="shrink-0 text-2xs text-muted-foreground">
          {suffix}
        </span>
      ) : null}
    </label>
  );
}
