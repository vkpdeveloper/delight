import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export interface SectionProps {
  title: string;
  children: ReactNode;
  /** Actions such as add or more; they show on hover or focus. */
  actions?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
}

/** A collapsible inspector section with a quiet header. */
export function Section({
  title,
  children,
  actions,
  defaultOpen = true,
  className,
}: SectionProps) {
  return (
    <Collapsible.Root
      defaultOpen={defaultOpen}
      className={cn("group/section border-b last:border-b-0", className)}
    >
      <div className="flex h-9 items-center gap-1 pr-2 pl-1">
        <Collapsible.Trigger className="group/trigger flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md px-1 text-left font-medium text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Icon
            icon={ChevronRight}
            className="size-3.5 text-muted-foreground transition-transform duration-150 ease-delight group-data-panel-open/trigger:rotate-90"
          />
          <span className="truncate">{title}</span>
        </Collapsible.Trigger>
        {actions ? (
          <div className="flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover/section:opacity-100">
            {actions}
          </div>
        ) : null}
      </div>
      <Collapsible.Panel className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-200 ease-delight data-ending-style:h-0 data-ending-style:opacity-0 data-starting-style:h-0 data-starting-style:opacity-0">
        <div className="flex flex-col gap-2 px-3 pt-0.5 pb-3">{children}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
