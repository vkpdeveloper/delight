import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { Kbd } from "@/components/ui/kbd";
import { popupMotion, popupSurface } from "@/components/ui/motion";
import { cn } from "@/lib/utils";

type WithClassName<P> = Omit<P, "className"> & { className?: string };

export const Menu = BaseMenu.Root;
export const MenuTrigger = BaseMenu.Trigger;
export const MenuRadioGroup = BaseMenu.RadioGroup;
export const MenuGroup = BaseMenu.Group;

export interface MenuContentProps {
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  className?: string;
}

export function MenuContent({
  children,
  side = "bottom",
  align = "start",
  sideOffset = 6,
  className,
}: MenuContentProps) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        className="z-50 outline-none"
      >
        <BaseMenu.Popup
          className={cn(
            popupSurface,
            popupMotion,
            "max-h-(--available-height) min-w-48 overflow-y-auto p-1",
            className,
          )}
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

const itemClass =
  "flex h-7.5 cursor-default select-none items-center gap-2 rounded-md px-2 text-sm outline-none data-disabled:opacity-50 data-highlighted:bg-accent [&_svg]:text-muted-foreground";

export function MenuItem({
  className,
  children,
  shortcut,
  ...props
}: WithClassName<BaseMenu.Item.Props> & { shortcut?: string }) {
  return (
    <BaseMenu.Item className={cn(itemClass, className)} {...props}>
      {children}
      {shortcut ? <Kbd className="ml-auto pl-1">{shortcut}</Kbd> : null}
    </BaseMenu.Item>
  );
}

/** A menu item that is a real link, so it also opens in a new tab. */
export function MenuLinkItem({
  className,
  children,
  ...props
}: WithClassName<BaseMenu.LinkItem.Props>) {
  return (
    <BaseMenu.LinkItem className={cn(itemClass, className)} {...props}>
      {children}
    </BaseMenu.LinkItem>
  );
}

export function MenuRadioItem({
  className,
  children,
  ...props
}: WithClassName<BaseMenu.RadioItem.Props>) {
  return (
    <BaseMenu.RadioItem className={cn(itemClass, "pr-8", className)} {...props}>
      {children}
      <BaseMenu.RadioItemIndicator className="ml-auto flex data-unchecked:hidden">
        <Icon icon={Check} className="text-iris" />
      </BaseMenu.RadioItemIndicator>
    </BaseMenu.RadioItem>
  );
}

export function MenuCheckboxItem({
  className,
  children,
  ...props
}: WithClassName<BaseMenu.CheckboxItem.Props>) {
  return (
    <BaseMenu.CheckboxItem className={cn(itemClass, className)} {...props}>
      {children}
      <BaseMenu.CheckboxItemIndicator className="ml-auto flex data-unchecked:hidden">
        <Icon icon={Check} className="text-iris" />
      </BaseMenu.CheckboxItemIndicator>
    </BaseMenu.CheckboxItem>
  );
}

export function MenuSeparator() {
  return <BaseMenu.Separator className="my-1 h-px bg-border" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <BaseMenu.GroupLabel className="px-2 pt-1.5 pb-1 text-2xs text-muted-foreground">
      {children}
    </BaseMenu.GroupLabel>
  );
}
