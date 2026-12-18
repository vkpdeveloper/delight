// Connect an agent: make one token, pick your agent from a row of tiles, and
// copy the one command that adds Delight's MCP server to it. "Other agents"
// gives a prompt any agent can follow instead. The last agent picked is
// remembered in this browser; the token lives only in this page's memory,
// because the server shows it once.

import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { Check, Copy, KeyRound, MessageSquareText, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  AgentLogo,
  type AgentLogoName,
} from "@/components/agent-logo/agent-logo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { readableError } from "@/lib/readable-error";
import { cn } from "@/lib/utils";
import {
  AGENT_TOOLS,
  type AgentTool,
  agentSetup,
  isAgentTool,
  type SetupCommand,
  tokenName,
} from "./agent-setup";
import { initialAgentTool, saveAgentTool } from "./home-preferences";

export interface ConnectAgentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The MCP address, as the server reports it. */
  mcpUrl: string;
  /** Pairs an agent under this name and returns its token. */
  pair: (name: string) => Promise<string>;
  /** Turns a failure into a sentence. */
  describeError?: (error: unknown) => string;
}

const COPIED_MS = 2000;

const LOGOS: Record<Exclude<AgentTool, "other">, AgentLogoName> = {
  claudeCode: "claudeCode",
  codex: "codex",
  cursor: "cursor",
  copilot: "copilot",
  antigravity: "antigravity",
  claudeDesktop: "claude",
  opencode: "opencode",
  junie: "junie",
};

function defaultDescribe(error: unknown): string {
  return readableError(error, "Try again.");
}

/** Copies text and remembers which button did it, for a moment. */
function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setFailed(false);
      setCopied(key);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(null), COPIED_MS);
    } catch {
      setCopied(null);
      setFailed(true);
    }
  }, []);
  return { copied, failed, copy };
}

type Copier = ReturnType<typeof useCopy>;

function ToolLogo({ tool }: { tool: AgentTool }) {
  if (tool === "other") {
    return <Icon icon={MessageSquareText} className="size-6" />;
  }
  return <AgentLogo name={LOGOS[tool]} className="size-6" />;
}

function CommandBlock({
  id,
  command,
  ready,
  copier,
  tall,
}: {
  id: string;
  command: SetupCommand;
  /** False until a token is filled in; copying waits for it. */
  ready: boolean;
  copier: Copier;
  tall: boolean;
}) {
  const done = copier.copied === id;
  const captionId = useId();
  return (
    <figure aria-labelledby={captionId} className="m-0 flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <figcaption
          id={captionId}
          className="min-w-0 flex-1 text-muted-foreground text-xs"
        >
          {command.label}
        </figcaption>
        <Button
          variant={done ? "ghost" : "secondary"}
          size="sm"
          disabled={!ready}
          onClick={() => void copier.copy(id, command.code)}
          className={cn(done && "text-iris hover:text-iris")}
        >
          <Icon icon={done ? Check : Copy} />
          {done ? "Copied" : command.copyLabel}
        </Button>
      </div>
      <pre
        className={cn(
          "m-0 overflow-auto whitespace-pre-wrap break-all rounded-md bg-field px-3 py-2.5 font-mono text-2xs text-foreground",
          tall ? "max-h-56" : "max-h-36",
          !ready && "text-muted-foreground",
        )}
      >
        <code>{command.code}</code>
      </pre>
    </figure>
  );
}

export function ConnectAgentDialog({
  open,
  onOpenChange,
  mcpUrl,
  pair,
  describeError = defaultDescribe,
}: ConnectAgentDialogProps) {
  const [tool, setTool] = useState<AgentTool>(initialAgentTool);
  // One token for this visit, filled in to every command. Never stored: the
  // server shows it once.
  const [token, setToken] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copier = useCopy();
  const makeButton = useRef<HTMLButtonElement>(null);
  const tileList = useRef<HTMLDivElement>(null);

  const setup = agentSetup(tool, { url: mcpUrl, token });
  const ready = token !== null;

  const choose = (next: unknown) => {
    if (!isAgentTool(next)) return;
    setTool(next);
    saveAgentTool(next);
  };

  const makeToken = async () => {
    if (pairing) return;
    setPairing(true);
    setError(null);
    try {
      setToken(await pair(tokenName(new Date())));
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setPairing(false);
    }
  };

  const copiedSomething = copier.copied !== null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-[min(800px,calc(100vw-24px))]"
        // Start on the next thing to do: making the token, then the agent.
        initialFocus={() =>
          (ready
            ? tileList.current?.querySelector<HTMLElement>(
                '[role="tab"][aria-selected="true"]',
              )
            : makeButton.current) ?? true
        }
      >
        <div className="flex items-start gap-3 px-5 pt-5 pb-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <DialogTitle className="font-semibold text-lg">
              Connect an agent
            </DialogTitle>
            <DialogDescription className="text-sm">
              Make a token, pick your agent, and run one command.
            </DialogDescription>
          </div>
          <BaseDialog.Close
            render={<IconButton label="Close" icon={X} className="-mr-1" />}
          />
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 pb-5">
          <div className="flex flex-col gap-2 rounded-lg bg-island p-3 ring-1 ring-border">
            <div className="flex items-center gap-3">
              <Icon
                icon={ready ? Check : KeyRound}
                className={ready ? "text-iris" : "text-muted-foreground"}
              />
              <p className="min-w-0 flex-1 text-sm">
                {ready
                  ? "Token ready. It's in every command below until you reload this page."
                  : "Your agent signs in to Delight with a token. Make one to fill in the commands."}
              </p>
              {ready ? null : (
                <Button
                  ref={makeButton}
                  variant="default"
                  size="md"
                  onClick={() => void makeToken()}
                  disabled={pairing}
                >
                  {pairing ? "Making token…" : "Make token"}
                </Button>
              )}
            </div>
            {error !== null ? (
              <p role="alert" className="text-destructive text-xs">
                Delight couldn't make a token. {error}
              </p>
            ) : null}
          </div>

          <BaseTabs.Root
            value={tool}
            onValueChange={choose}
            className="flex flex-col gap-4"
          >
            <BaseTabs.List
              ref={tileList}
              aria-label="Agent"
              className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-9"
            >
              {AGENT_TOOLS.map((each) => (
                <BaseTabs.Tab
                  key={each.id}
                  value={each.id}
                  className="flex min-h-19 select-none flex-col items-center justify-center gap-2 rounded-lg bg-canvas px-1 py-3 text-center text-foreground text-xs outline-none ring-1 ring-border transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-active:bg-iris-soft data-active:font-medium data-active:text-iris data-active:ring-2 data-active:ring-iris"
                >
                  <ToolLogo tool={each.id} />
                  <span className="leading-tight">{each.label}</span>
                </BaseTabs.Tab>
              ))}
            </BaseTabs.List>

            {AGENT_TOOLS.map((each) => (
              <BaseTabs.Panel
                key={each.id}
                value={each.id}
                className="flex flex-col gap-3 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-popover"
              >
                {each.id === tool ? (
                  <>
                    <p className="text-sm">{setup.intro}</p>
                    {setup.commands.map((command, index) => (
                      <CommandBlock
                        key={command.label}
                        id={`${tool}:${index}`}
                        command={command}
                        ready={ready}
                        copier={copier}
                        tall={tool === "other"}
                      />
                    ))}
                    {setup.note ? (
                      <p className="text-muted-foreground text-xs">
                        {setup.note}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </BaseTabs.Panel>
            ))}
          </BaseTabs.Root>
        </div>

        <div className="flex items-center gap-2 border-border border-t px-5 py-2.5 text-xs">
          <span className="shrink-0 text-muted-foreground">MCP address</span>
          <code className="min-w-0 flex-1 truncate font-mono text-2xs">
            {mcpUrl}
          </code>
          <IconButton
            label={copier.copied === "address" ? "Copied" : "Copy MCP address"}
            icon={copier.copied === "address" ? Check : Copy}
            tooltipSide="top"
            onClick={() => void copier.copy("address", mcpUrl)}
            className={cn(
              copier.copied === "address" && "text-iris hover:text-iris",
            )}
          />
        </div>
        <span role="status" className="sr-only">
          {copier.failed
            ? "Couldn't copy. Select the text and copy it yourself."
            : copiedSomething
              ? "Copied"
              : ""}
        </span>
      </DialogContent>
    </Dialog>
  );
}
