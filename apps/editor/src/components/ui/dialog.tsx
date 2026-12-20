import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";

export const Dialog = BaseDialog.Root;
export const DialogClose = BaseDialog.Close;

/*
 * The editor dims and softens behind a dialog, so the dialog is plainly
 * the one thing to answer. The blur is light: enough to quiet the canvas,
 * not a frosted pane.
 */
const backdrop =
  "fixed inset-0 z-40 bg-scrim backdrop-blur-[2px] transition-opacity duration-200 ease-delight data-ending-style:opacity-0 data-ending-style:duration-150 data-starting-style:opacity-0";

export interface DialogContentProps {
  children: ReactNode;
  className?: string;
  /** Element to focus when the dialog opens. */
  initialFocus?: BaseDialog.Popup.Props["initialFocus"];
}

/**
 * A centred dialog that grows into place: it fades in and scales up from
 * 96% on the emphasized curve, and leaves quicker on the exit curve.
 */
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
          "fixed top-[12vh] left-1/2 z-50 flex max-h-[76vh] w-[min(560px,calc(100vw-24px))] origin-top -translate-x-1/2 flex-col overflow-hidden rounded-2xl bg-popover text-popover-foreground shadow-dialog inset-ring inset-ring-border outline-none transition-[opacity,scale,translate] duration-260 ease-emphasized data-ending-style:translate-y-1 data-ending-style:scale-98 data-ending-style:opacity-0 data-ending-style:duration-150 data-ending-style:ease-exit data-starting-style:translate-y-2 data-starting-style:scale-96 data-starting-style:opacity-0",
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
          "fixed inset-y-2 right-2 z-50 flex w-[min(360px,calc(100vw-16px))] flex-col overflow-hidden rounded-2xl bg-island text-card-foreground shadow-dialog inset-ring inset-ring-border outline-none transition-[opacity,translate] duration-280 ease-emphasized data-ending-style:translate-x-6 data-ending-style:opacity-0 data-ending-style:duration-180 data-ending-style:ease-exit data-starting-style:translate-x-6 data-starting-style:opacity-0",
          className,
        )}
      >
        <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
          <BaseDialog.Title className="font-semibold text-base tracking-tight">
            {title}
          </BaseDialog.Title>
          <BaseDialog.Close
            render={<IconButton label="Close" icon={X} className="ml-auto" />}
          />
        </div>
        {description ? (
          <BaseDialog.Description className="px-4 pt-3 text-muted-foreground text-xs">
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
    <BaseDialog.Title
      className={cn("font-semibold text-lg tracking-tight", className)}
    >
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
      className={cn("text-muted-foreground text-sm", className)}
    >
      {children}
    </BaseDialog.Description>
  );
}
