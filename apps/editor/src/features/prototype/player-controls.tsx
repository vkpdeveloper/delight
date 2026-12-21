// The controls a preview puts next to a running prototype: Back, Restart,
// the screen that shows, and the flows to start from.

import type { ArtboardId } from "@delight/protocol";
import { ArrowLeft, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Select, type SelectOption } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { FlowEntry } from "./model";
import { canGoBack } from "./player";
import type { PrototypePlayer } from "./use-prototype-player";

export interface PlayerControlsProps {
  player: PrototypePlayer;
  /** The showing screen's name. */
  screenName: string;
  flows: readonly FlowEntry[];
  /** Where "Selected screen" starts: the artboard in focus. */
  selectedScreen?: ArtboardId;
  className?: string;
}

/** The value the flow picker uses for "start from the selected screen". */
const SELECTED = "";

export function PlayerControls({
  player,
  screenName,
  flows,
  selectedScreen,
  className,
}: PlayerControlsProps) {
  const { state } = player;
  const startFlow = flows.find((flow) => flow.artboardId === state.start);
  const options: SelectOption<string>[] = [
    ...(selectedScreen ? [{ value: SELECTED, label: "Selected screen" }] : []),
    ...flows.map((flow) => ({ value: flow.artboardId, label: flow.name })),
  ];
  const value = startFlow?.artboardId ?? SELECTED;
  const showFlows =
    flows.length > 0 && options.some((option) => option.value === value);

  return (
    <div
      className={cn("flex min-w-0 flex-wrap items-center gap-1.5", className)}
      data-prototype-controls=""
    >
      <Button
        variant="ghost"
        size="sm"
        onClick={() => player.back()}
        disabled={!canGoBack(state)}
      >
        <Icon icon={ArrowLeft} />
        Back
      </Button>
      <Button variant="ghost" size="sm" onClick={() => player.restart()}>
        <Icon icon={RotateCcw} />
        Restart
      </Button>
      <p
        className="min-w-0 flex-1 truncate px-1 text-muted-foreground text-xs"
        aria-live="polite"
      >
        <span className="sr-only">Showing </span>
        <span className="font-medium text-foreground">{screenName}</span>
      </p>
      {showFlows ? (
        <Select
          label="Flow"
          value={value}
          options={options}
          onValueChange={(next) => {
            if (next === SELECTED) {
              if (selectedScreen) player.goTo(selectedScreen);
              return;
            }
            const flow = flows.find((item) => item.artboardId === next);
            if (flow) player.goTo(flow.artboardId);
          }}
          className="w-44"
        />
      ) : null}
    </div>
  );
}
