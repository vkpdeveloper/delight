// Connect an agent: pick the agent tool you use, make a token for it, and
// copy one command (or config block) that adds Delight's MCP server to it.
// Under that, one prompt that any agent can follow to set itself up, and the
// raw MCP address. The last tool picked is remembered in this browser; the
// token lives only in this page's memory, because the server shows it once.

import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { Check, Copy, ExternalLink, KeyRound, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";
import {
  AGENT_TOOLS,
  type AgentTool,
  agentPrompt,
  agentSetup,
  agentToolInfo,
  isAgentTool,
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

function defaultDescribe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

function CodeBlock({
  id,
  label,
  code,
  copyLabel,
  ready,
  copier,
  tall = false,
}: {
  id: string;
  label: string;
  code: string;
  copyLabel: string;
  /** False until a token is filled in; copying waits for it. */
  ready: boolean;
  copier: Copier;
  tall?: boolean;
}) {
  const done = copier.copied === id;
  const captionId = useId();
  return (
    <figure aria-labelledby={captionId} className="m-0 flex flex-col gap-1.5">
      <figcaption id={captionId} className="text-muted-foreground text-xs">
        {label}
      </figcaption>
      <div className="relative rounded-md bg-field">
        <pre
          className={cn(
            "overflow-auto whitespace-pre-wrap break-all py-2 pr-10 pl-2.5 font-mono text-2xs text-foreground",
            tall ? "max-h-56" : "max-h-40",
          )}
        >
          <code>{code}</code>
        </pre>
        <IconButton
          label={done ? "Copied" : copyLabel}
          icon={done ? Check : Copy}
          disabled={!ready}
          onClick={() => void copier.copy(id, code)}
          className={cn(
            "absolute top-1 right-1",
            done && "text-iris hover:text-iris",
          )}
        />
      </div>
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
  // Tokens made in this visit, by tool. Never stored: the server shows each
  // one once, and it goes straight into the commands below.
  const [tokens, setTokens] = useState<Partial<Record<AgentTool, string>>>({});
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copier = useCopy();
  const tabList = useRef<HTMLDivElement>(null);

  const info = agentToolInfo(tool);
  const token = tokens[tool] ?? null;
  const input = { url: mcpUrl, token };
  const setup = agentSetup(tool, input);
  const ready = token !== null;

  const choose = (next: unknown) => {
    if (!isAgentTool(next)) return;
    setTool(next);
    setError(null);
    saveAgentTool(next);
  };

  const makeToken = async () => {
    if (pairing) return;
    const forTool = tool;
    setPairing(true);
    setError(null);
    try {
      const made = await pair(agentToolInfo(forTool).pairName);
      setTokens((current) => ({ ...current, [forTool]: made }));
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
        className="w-[min(760px,calc(100vw-24px))]"
        // Start on the picked tool, so the arrow keys move through the tools.
        initialFocus={() =>
          tabList.current?.querySelector<HTMLElement>(
            '[role="tab"][aria-selected="true"]',
          ) ?? true
        }
      >
        <div className="flex items-start gap-3 px-5 pt-5 pb-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <DialogTitle className="font-semibold text-lg">
              Connect an agent
            </DialogTitle>
            <DialogDescription className="text-sm">
              Pick the agent tool you use. Delight makes a token for it and puts
              it in one command you run once.
            </DialogDescription>
          </div>
          <BaseDialog.Close
            render={<IconButton label="Close" icon={X} className="-mr-1" />}
          />
        </div>

        <BaseTabs.Root
          value={tool}
          onValueChange={choose}
          orientation="vertical"
          className="grid min-h-0 flex-1 grid-cols-1 border-border border-t sm:grid-cols-[11rem_minmax(0,1fr)]"
        >
          <BaseTabs.List
            ref={tabList}
            aria-label="Agent tool"
            className="flex flex-wrap gap-1 border-border border-b p-3 sm:flex-col sm:flex-nowrap sm:overflow-y-auto sm:border-r sm:border-b-0"
          >
            {AGENT_TOOLS.map((each) => (
              <BaseTabs.Tab
                key={each.id}
                value={each.id}
                className="flex h-7.5 select-none items-center rounded-md px-2 text-left text-muted-foreground text-sm outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-active:bg-iris-soft data-active:font-medium data-active:text-iris"
              >
                {each.label}
              </BaseTabs.Tab>
            ))}
          </BaseTabs.List>

          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5">
            {AGENT_TOOLS.map((each) => (
              <BaseTabs.Panel
                key={each.id}
                value={each.id}
                className="flex flex-col gap-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-popover"
              >
                {each.id === tool ? (
                  setup.unavailable !== undefined ? (
                    <p className="text-sm">{setup.unavailable}</p>
                  ) : (
                    <>
                      <TokenRow
                        label={info.label}
                        made={ready}
                        pairing={pairing}
                        error={error}
                        onMake={() => void makeToken()}
                      />
                      <p className="text-sm">{setup.intro}</p>
                      {setup.installLink ? (
                        ready ? (
                          <a
                            href={setup.installLink.href}
                            className={cn(
                              buttonVariants({
                                variant: "secondary",
                                size: "md",
                              }),
                              "self-start",
                            )}
                          >
                            <Icon icon={ExternalLink} />
                            {setup.installLink.label}
                          </a>
                        ) : (
                          <Button
                            variant="secondary"
                            size="md"
                            disabled
                            className="self-start"
                          >
                            <Icon icon={ExternalLink} />
                            {setup.installLink.label}
                          </Button>
                        )
                      ) : null}
                      {setup.snippets.map((snippet, index) => (
                        <CodeBlock
                          key={snippet.label}
                          id={`${tool}:${index}`}
                          label={snippet.label}
                          code={snippet.code}
                          copyLabel={snippet.copyLabel}
                          ready={ready}
                          copier={copier}
                        />
                      ))}
                      {setup.note ? (
                        <p className="text-muted-foreground text-xs">
                          {setup.note}
                        </p>
                      ) : null}
                    </>
                  )
                ) : null}
              </BaseTabs.Panel>
            ))}

            {setup.unavailable === undefined ? (
              <section
                aria-labelledby="agent-prompt-title"
                className="flex flex-col gap-2 border-border border-t pt-4"
              >
                <h3
                  id="agent-prompt-title"
                  className="font-medium text-foreground text-sm"
                >
                  Or let the agent set itself up
                </h3>
                <p className="text-muted-foreground text-xs">
                  Paste this prompt into any agent. It adds Delight to its own
                  settings and checks that the tools show up.
                </p>
                <CodeBlock
                  id="prompt"
                  label="Prompt"
                  code={agentPrompt(input)}
                  copyLabel="Copy prompt"
                  ready={ready}
                  copier={copier}
                  tall
                />
              </section>
            ) : null}
          </div>
        </BaseTabs.Root>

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

function TokenRow({
  label,
  made,
  pairing,
  error,
  onMake,
}: {
  label: string;
  made: boolean;
  pairing: boolean;
  error: string | null;
  onMake: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-island p-3 ring-1 ring-border">
      <div className="flex items-center gap-3">
        <Icon
          icon={made ? Check : KeyRound}
          className={made ? "text-iris" : "text-muted-foreground"}
        />
        <p className="min-w-0 flex-1 text-sm">
          {made
            ? `Token made for ${label} and filled in below. Delight shows it only here, so copy it before you close this.`
            : `Delight gives each agent its own token. Make one for ${label} to fill it in below.`}
        </p>
        {made ? null : (
          <Button
            variant="default"
            size="md"
            onClick={onMake}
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
  );
}
