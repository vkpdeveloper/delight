import { ImageIcon, Shapes, Type } from "lucide-react";
import { Icon } from "@/components/ui/icon";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { AssetSummary } from "@/data/model";
import { useEditor } from "@/shell/context";

const ASSET_ICON = {
  image: ImageIcon,
  font: Type,
  icon: Shapes,
} satisfies Record<AssetSummary["kind"], unknown>;

/** Images, fonts and icons stored in the project file. */
export function AssetsPanel() {
  const { data } = useEditor();

  return (
    <ScrollArea className="h-full">
      <ul className="flex flex-col gap-px px-2 pt-1 pb-2">
        {data.assets.map((asset) => (
          <li
            key={asset.id}
            className="flex h-10 items-center gap-2.5 rounded-md px-2"
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-field text-muted-foreground">
              <Icon icon={ASSET_ICON[asset.kind]} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm">{asset.name}</span>
              <span className="truncate text-2xs text-muted-foreground">
                {asset.detail}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </ScrollArea>
  );
}
