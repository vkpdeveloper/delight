// Connect an agent: make a token, then copy one prompt that has the agent add
// Delight to its own MCP settings. Agents know how to add their own MCP
// servers, so there is nothing to pick and no command to run. The agents
// that can do it are shown below the prompt. The token lives only in this
// page's memory, because the server shows it once.

import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Check, Copy, KeyRound, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AgentLogo } from "@/components/agent-logo";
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
import { agentPrompt, SUPPORTED_AGENTS, tokenName } from "./agent-setup";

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
  return readableError(error, "Try again.");
}

/** Copies text, and says so for a moment. */
function useCopy() {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setFailed(false);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
    } catch {
      setCopied(false);
      setFailed(true);
    }
  }, []);
  return { copied, failed, copy };
}

export function ConnectAgentDialog({
  open,
  onOpenChange,
  mcpUrl,
  pair,
  describeError = defaultDescribe,
}: ConnectAgentDialogProps) {
  // One token for this visit, filled in to the prompt. Never stored: the
  // server shows it once.
  const [token, setToken] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { copied, failed, copy } = useCopy();
  const makeButton = useRef<HTMLButtonElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const promptCaption = useId();
  const agentsHeading = useId();

  const ready = token !== null;
  const prompt = agentPrompt({ url: mcpUrl, token });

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

  // Once the token is in, the next thing to do is copy the prompt.
  useEffect(() => {
    if (ready) copyButton.current?.focus();
  }, [ready]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-[min(600px,calc(100vw-24px))]"
        // Start on the next thing to do: making the token, then copying.
        initialFocus={() =>
          (ready ? copyButton.current : makeButton.current) ?? true
        }
      >
        <div className="flex items-start gap-3 px-5 pt-5 pb-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <DialogTitle className="font-semibold text-lg">
              Connect an agent
            </DialogTitle>
            <DialogDescription className="text-sm">
              Make a token, then paste the prompt into your agent. It adds
              Delight to its own settings.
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
                  ? "Token ready. It's in the prompt below until you reload this page."
                  : "Your agent signs in to Delight with a token. Make one to fill in the prompt."}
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

          <figure
            aria-labelledby={promptCaption}
            className="m-0 flex flex-col gap-1.5"
          >
            <div className="flex items-center gap-2">
              <figcaption
                id={promptCaption}
                className="min-w-0 flex-1 text-muted-foreground text-xs"
              >
                Prompt
              </figcaption>
              <Button
                ref={copyButton}
                variant={copied ? "ghost" : "secondary"}
                size="sm"
                disabled={!ready}
                onClick={() => void copy(prompt)}
                className={cn(copied && "text-iris hover:text-iris")}
              >
                <Icon icon={copied ? Check : Copy} />
                {copied ? "Copied" : "Copy prompt"}
              </Button>
            </div>
            <pre
              className={cn(
                "m-0 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md bg-field px-3 py-2.5 font-mono text-2xs text-foreground",
                !ready && "text-muted-foreground",
              )}
            >
              <code>{prompt}</code>
            </pre>
          </figure>

          <section
            aria-labelledby={agentsHeading}
            className="flex flex-col gap-2.5"
          >
            <h3
              id={agentsHeading}
              className="font-normal text-muted-foreground text-xs"
            >
              Works with
            </h3>
            <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-2.5 p-0">
              {SUPPORTED_AGENTS.map((agent) => (
                <li
                  key={agent.logo}
                  className="flex items-center gap-1.5 text-xs"
                >
                  <AgentLogo
                    name={agent.logo}
                    variant="tile"
                    className="size-5"
                  />
                  {agent.label}
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground text-xs">
              Any other agent that can add an MCP server works too.
            </p>
          </section>
        </div>

        <span role="status" className="sr-only">
          {failed
            ? "Couldn't copy. Select the prompt and copy it yourself."
            : copied
              ? "Copied"
              : ""}
        </span>
      </DialogContent>
    </Dialog>
  );
}
