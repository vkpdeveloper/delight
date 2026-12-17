import {
  AppWindow,
  Circle,
  Frame,
  Group,
  ImageIcon,
  Minus,
  Square,
  Type,
} from "lucide-react";
import { Icon } from "@/components/ui/icon";
import type { NodeKind } from "@/data/model";
import { ComponentGlyph } from "@/shell/glyphs";

/** One glyph per layer kind, so the type reads at a glance. */
export function LayerIcon({
  kind,
  className,
}: {
  kind: NodeKind;
  className?: string;
}) {
  switch (kind) {
    case "component":
      return <ComponentGlyph className={className} />;
    case "instance":
      return <ComponentGlyph outline className={className} />;
    case "artboard":
      return <Icon icon={AppWindow} className={className} />;
    case "frame":
      return <Icon icon={Frame} className={className} />;
    case "group":
      return <Icon icon={Group} className={className} />;
    case "text":
      return <Icon icon={Type} className={className} />;
    case "image":
      return <Icon icon={ImageIcon} className={className} />;
    case "ellipse":
      return <Icon icon={Circle} className={className} />;
    case "line":
      return <Icon icon={Minus} className={className} />;
    default:
      return <Icon icon={Square} className={className} />;
  }
}
