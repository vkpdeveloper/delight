import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronsUpDown } from "lucide-react";
import { Icon } from "@/components/ui/icon";
import { popupMotion, popupSurface } from "@/components/ui/motion";
import { cn } from "@/lib/utils";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

export interface SelectProps<T extends string> {
  label: string;
  value: T;
  options: readonly SelectOption<T>[];
  onValueChange(value: T): void;
  className?: string;
}

/** A 28px select in the field fill, opening a menu-styled list. */
export function Select<T extends string>({
  label,
  value,
  options,
  onValueChange,
  className,
}: SelectProps<T>) {
  return (
    <BaseSelect.Root
      items={options}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next);
      }}
    >
      <BaseSelect.Trigger
        aria-label={label}
        className={cn(
          "flex h-7 min-w-0 select-none items-center gap-1.5 rounded-md bg-field pr-1.5 pl-2 text-left text-sm outline-none transition-shadow hover:ring-1 hover:ring-border focus-visible:ring-2 focus-visible:ring-ring data-popup-open:ring-2 data-popup-open:ring-ring",
          className,
        )}
      >
        <BaseSelect.Value className="min-w-0 flex-1 truncate" />
        <BaseSelect.Icon className="flex text-muted-foreground">
          <Icon icon={ChevronsUpDown} className="size-3.5" />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner
          sideOffset={4}
          alignItemWithTrigger={false}
          className="z-50 outline-none"
        >
          <BaseSelect.Popup
            className={cn(
              popupSurface,
              popupMotion,
              "max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto p-1",
            )}
          >
            <BaseSelect.List>
              {options.map((option) => (
                <BaseSelect.Item
                  key={option.value}
                  value={option.value}
                  className="flex h-7.5 cursor-default select-none items-center gap-2 rounded-md pr-2 pl-2 text-sm outline-none data-highlighted:bg-accent"
                >
                  <BaseSelect.ItemText className="flex-1">
                    {option.label}
                  </BaseSelect.ItemText>
                  <BaseSelect.ItemIndicator className="flex">
                    <Icon icon={Check} className="text-iris" />
                  </BaseSelect.ItemIndicator>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
