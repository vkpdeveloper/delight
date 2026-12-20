// The layer tree's glyphs: the same lucide icons, at the same 16px and
// 1.5 stroke, that the tool dock and the rest of the editor use, so a frame
// in the tree looks like the Frame tool that made it.

import type { NodeKind } from "@delight/protocol";
import {
  AppWindow,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Eye,
  EyeOff,
  Frame,
  Group,
  ImageIcon,
  Lock,
  LockOpen,
  Square,
  Type,
} from "lucide-react";
import { Icon } from "@/components/ui/icon";
import { ComponentGlyph } from "@/shell/glyphs";

export function KindIcon({ kind }: { kind: NodeKind | "artboard" }) {
  switch (kind) {
    case "artboard":
      return <Icon icon={AppWindow} />;
    case "frame":
      return <Icon icon={Frame} />;
    case "group":
      return <Icon icon={Group} />;
    case "text":
      return <Icon icon={Type} />;
    case "shape":
      return <Icon icon={Square} />;
    case "image":
      return <Icon icon={ImageIcon} />;
    case "instance":
      return <ComponentGlyph outline className="shrink-0" />;
  }
}

export function ChevronIcon({ open }: { open: boolean }) {
  return <Icon icon={open ? ChevronDown : ChevronRight} />;
}

export function EyeIcon({ hidden }: { hidden: boolean }) {
  return <Icon icon={hidden ? EyeOff : Eye} />;
}

export function LockIcon({ locked }: { locked: boolean }) {
  return <Icon icon={locked ? Lock : LockOpen} />;
}

export function MoreIcon() {
  return <Icon icon={Ellipsis} />;
}
