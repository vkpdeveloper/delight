import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";

export const Dialog = BaseDialog.Root;
export const DialogClose = BaseDialog.Close;

const backdrop =
  "fixed inset-0 z-40 bg-foreground/10 transition-opacity duration-150 ease-delight data-ending-style:opacity-0 data-starting-style:opacity-0 dark:bg-black/40";

export interface DialogContentProps {
  children: ReactNode;
  className?: string;
  /** Element to focus when the dialog opens. */
  initialFocus?: BaseDialog.Popup.Props["initialFocus"];
}

/** A centred dialog that fades and rises 4px. */
export function DialogContent({
  children,
  className,
  initialFocus,
}: DialogContentProps) {
  return (
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className={backdrop} />
      <BaseDialog.Popup
        initialFocus={initialFocus}
        className={cn(
          "fixed top-[12vh] left-1/2 z-50 flex max-h-[76vh] w-[min(560px,calc(100vw-24px))] -translate-x-1/2 flex-col overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-popover ring-1 ring-border outline-none transition-[opacity,translate] duration-150 ease-delight data-ending-style:translate-y-1 data-ending-style:opacity-0 data-starting-style:translate-y-1 data-starting-style:opacity-0",
          className,
        )}
      >
        {children}
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  );
}

export interface SheetContentProps {
  children: ReactNode;
  title: string;
  description?: string;
  className?: string;
}

/** A side sheet that slides in from the right edge. */
export function SheetContent({
  children,
  title,
  description,
  className,
}: SheetContentProps) {
  return (
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className={backdrop} />
      <BaseDialog.Popup
        className={cn(
          "fixed inset-y-2 right-2 z-50 flex w-[min(360px,calc(100vw-16px))] flex-col overflow-hidden rounded-xl bg-island text-card-foreground shadow-popover ring-1 ring-border outline-none transition-[opacity,translate] duration-220 ease-delight data-ending-style:translate-x-4 data-ending-style:opacity-0 data-starting-style:translate-x-4 data-starting-style:opacity-0",
          className,
        )}
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
          <BaseDialog.Title className="font-medium text-sm">
            {title}
          </BaseDialog.Title>
          <BaseDialog.Close
            render={<IconButton label="Close" icon={X} className="ml-auto" />}
          />
        </div>
        {description ? (
          <BaseDialog.Description className="px-3 pt-3 text-muted-foreground text-xs">
            {description}
          </BaseDialog.Description>
        ) : null}
        {children}
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  );
}

export function DialogTitle({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <BaseDialog.Title className={cn("font-medium text-sm", className)}>
      {children}
    </BaseDialog.Title>
  );
}

export function DialogDescription({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <BaseDialog.Description
      className={cn("text-muted-foreground text-xs", className)}
    >
      {children}
    </BaseDialog.Description>
  );
}
