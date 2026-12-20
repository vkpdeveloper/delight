import { ActivityPanel } from "@/panels/activity-panel";
import { AssetsPanel } from "@/panels/assets-panel";
import { DesignPanel } from "@/panels/inspector/design-panel";
import { IssuesPanel } from "@/panels/issues-panel";
import { LayersPanel } from "@/panels/layers-panel";
import { LibraryPanel } from "@/panels/library-panel";
import { PrototypePanel } from "@/panels/prototype-panel";
import { Presence } from "@/shell/presence";
import {
  type PanelSlotProps,
  type PresenceSlotProps,
  useSlot,
} from "@/shell/slots";

// Each slot shows the feature registered for it, or the shell's stand-in.

export function LayersSlot({ place }: PanelSlotProps) {
  const Feature = useSlot("layers");
  if (Feature) return <Feature place={place} />;
  return <LayersPanel idPrefix={place} />;
}

export function LibrarySlot({ place }: PanelSlotProps) {
  const Feature = useSlot("library");
  if (Feature) return <Feature place={place} />;
  return <LibraryPanel />;
}

export function AssetsSlot({ place }: PanelSlotProps) {
  const Feature = useSlot("assets");
  if (Feature) return <Feature place={place} />;
  return <AssetsPanel />;
}

export function InspectorSlot({ place }: PanelSlotProps) {
  const Feature = useSlot("inspector");
  if (Feature) return <Feature place={place} />;
  return <DesignPanel />;
}

export function PrototypeSlot({ place }: PanelSlotProps) {
  const Feature = useSlot("prototype");
  if (Feature) return <Feature place={place} />;
  return <PrototypePanel />;
}

export function ActivitySlot({ place }: PanelSlotProps) {
  const Feature = useSlot("activity");
  if (Feature) return <Feature place={place} />;
  return <ActivityPanel />;
}

export function IssuesSlot({ place }: PanelSlotProps) {
  const Feature = useSlot("issues");
  if (Feature) return <Feature place={place} />;
  return <IssuesPanel />;
}

export function PresenceSlot({ className }: PresenceSlotProps) {
  const Feature = useSlot("presence");
  if (Feature) return <Feature className={className} />;
  return <Presence className={className} />;
}
