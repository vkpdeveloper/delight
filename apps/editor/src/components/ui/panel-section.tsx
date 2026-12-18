import { ChevronRight, Search, X } from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/*
 * The side panels share one grid, so every block lines up:
 *
 *   - boxes (row highlights, fields, buttons) sit 8px in from the island
 *     edge (px-2 on the block),
 *   - content starts 12px in, where a 16px gutter holds chevrons and the
 *     current page's check,
 *   - section titles, page names and layer icons start on the next column,
 *     28px in, and layer names follow 6px after their 16px icon.
 *
 * The layer tree indents one gutter (16px) per level, so a child's chevron
 * sits under its parent's icon.
 */

export interface PanelSectionHeaderProps {
  title: string;
  /** Collapsible sections pass `open` and `onOpenChange`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The id of the region the toggle shows and hides. */
  controls?: string;
  /** Quiet text after the title, such as the current page when collapsed. */
  detail?: ReactNode;
  /** Buttons on the right, such as Add. */
  actions?: ReactNode;
  className?: string;
}

/**
 * A 32px section title in the main text color, 13px medium. A collapsible
 * section's chevron sits in the gutter so its title still starts on the
 * title column.
 */
export function PanelSectionHeader({
  title,
  open,
  onOpenChange,
  controls,
  detail,
  actions,
  className,
}: PanelSectionHeaderProps) {
  return (
    <div className={cn("flex h-8 shrink-0 items-center gap-1 px-2", className)}>
      <h2 className="flex min-w-0 flex-1 font-medium text-sm">
        {onOpenChange === undefined ? (
          <span className="truncate pl-5">{title}</span>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={controls}
            onClick={() => onOpenChange(!open)}
            className="group/section flex h-7 min-w-0 flex-1 items-center rounded-md pr-1 pl-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon
              icon={ChevronRight}
              className={cn(
                "text-muted-foreground transition-transform duration-150 ease-delight group-hover/section:text-foreground",
                open && "rotate-90",
              )}
            />
            <span className="shrink-0">{title}</span>
            {detail ? (
              <>
                {/* Keeps the title and detail apart for screen readers. */}
                <span className="sr-only">, </span>
                <span className="ml-2 min-w-0 truncate font-normal text-muted-foreground">
                  {detail}
                </span>
              </>
            ) : null}
          </button>
        )}
      </h2>
      {actions ? (
        <div className="flex shrink-0 items-center">{actions}</div>
      ) : null}
    </div>
  );
}

export interface PanelSearchProps
  extends Omit<ComponentProps<"input">, "type" | "value" | "onChange"> {
  /** Accessible name and placeholder, such as "Find layers". */
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  /** Shows an X that clears the query and calls this. */
  onClose?: () => void;
  inputRef?: Ref<HTMLInputElement>;
}

/**
 * A 28px search field on the panel grid: the glass sits in the gutter and
 * the typed text starts on the title column. Fields have no border at
 * rest, only the field fill, and take the iris ring while focused.
 */
export function PanelSearch({
  label,
  value,
  onValueChange,
  onClose,
  inputRef,
  className,
  ...props
}: PanelSearchProps) {
  return (
    <div
      className={cn(
        "relative flex h-7 min-w-0 items-center rounded-md bg-field transition-shadow focus-within:ring-2 focus-within:ring-ring",
        className,
      )}
    >
      <Icon
        icon={Search}
        className="pointer-events-none absolute left-1 size-3.5 text-muted-foreground"
      />
      <input
        ref={inputRef}
        type="search"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        className={cn(
          "h-full min-w-0 flex-1 bg-transparent pl-5 text-foreground text-sm outline-none placeholder:text-muted-foreground focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden",
          onClose ? "pr-7" : "pr-2",
        )}
        {...props}
      />
      {onClose ? (
        <button
          type="button"
          aria-label="Close search"
          onPointerDown={(event) => event.preventDefault()}
          onClick={onClose}
          className="absolute right-0.5 flex size-6 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Icon icon={X} className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}
