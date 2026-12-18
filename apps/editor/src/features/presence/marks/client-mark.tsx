// Client marks: the real logo of the tool an agent runs in (Claude Code,
// Codex, Cursor and so on), always shown with or announced as the tool's
// name, so agents from different tools read apart at a glance.

import type { ClientKind } from "@delight/protocol";
import {
  AgentLogo,
  agentBrandLabel,
  agentBrandOf,
} from "@/components/agent-logo";
import { cn } from "@/lib/utils";

export interface ClientMarkProps {
  kind: ClientKind;
  /** The name the client sent, which names tools the kind doesn't cover. */
  clientName?: string;
  /** Show the tool's name beside the logo; otherwise it is screen-reader only. */
  showLabel?: boolean;
  className?: string;
  /** Sizes the logo; 12 px by default. */
  logoClassName?: string;
}

/** A tool's logo, as its app icon, and its name. */
export function ClientMark({
  kind,
  clientName,
  showLabel = true,
  className,
  logoClassName,
}: ClientMarkProps) {
  const brand = agentBrandOf(kind, clientName);
  const label = agentBrandLabel(brand);
  return (
    <span
      className={cn("inline-flex shrink-0 items-center gap-1", className)}
      data-agent-brand={brand}
      data-client-kind={kind}
    >
      <AgentLogo
        name={brand}
        variant="tile"
        className={cn("size-3 rounded-[3px]", logoClassName)}
      />
      {showLabel ? (
        <span className="whitespace-nowrap">{label}</span>
      ) : (
        <span className="sr-only">{label}</span>
      )}
    </span>
  );
}
