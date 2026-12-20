import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { cn } from "@/lib/utils";

type WithClassName<P> = Omit<P, "className"> & { className?: string };

export function Tabs({
  className,
  ...props
}: WithClassName<BaseTabs.Root.Props>) {
  return (
    <BaseTabs.Root
      className={cn("flex min-h-0 flex-col", className)}
      {...props}
    />
  );
}

/**
 * The segmented control: a 28px track with the active item raised. The
 * raised pill slides between items with the island easing. Items share the
 * track evenly, but never get narrower than their own label and badge.
 */
export function SegmentedList({
  className,
  children,
  ...props
}: WithClassName<BaseTabs.List.Props>) {
  return (
    <BaseTabs.List
      className={cn(
        "relative z-0 grid h-7 shrink-0 auto-cols-[minmax(max-content,1fr)] grid-flow-col rounded-md bg-segment p-0.5",
        className,
      )}
      {...props}
    >
      {children}
      <BaseTabs.Indicator className="absolute inset-y-0.5 left-0 -z-10 w-(--active-tab-width) translate-x-(--active-tab-left) rounded-sm bg-raised shadow-raised transition-[translate,width] duration-220 ease-delight" />
    </BaseTabs.List>
  );
}

export function SegmentedTab({
  className,
  ...props
}: WithClassName<BaseTabs.Tab.Props>) {
  return (
    <BaseTabs.Tab
      className={cn(
        "flex min-w-0 select-none items-center justify-center gap-1.5 rounded-sm px-2 font-medium text-muted-foreground text-sm outline-none transition-colors hover:text-foreground focus-visible:focus-ring data-active:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function TabsPanel({
  className,
  ...props
}: WithClassName<BaseTabs.Panel.Props>) {
  return (
    <BaseTabs.Panel
      className={cn(
        "min-h-0 flex-1 outline-none focus-visible:focus-ring data-hidden:hidden",
        className,
      )}
      {...props}
    />
  );
}
