// Connect an agent: one prompt that has the agent add Delight to its own MCP
// settings. Where the token goes, the prompt has a Make token link; pressing
// it makes the token and puts it there. Copy prompt makes the token too when
// there isn't one yet. The agents that can set themselves up are shown below
// the prompt. The token lives only in this page's memory, because the server
// shows it once.

import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Check, Copy, X } from "lucide-react";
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
import { ScrollArea } from "@/components/ui/scroll-area";
import { readableError } from "@/lib/readable-error";
import { cn } from "@/lib/utils";
import {
  agentPrompt,
  agentPromptParts,
  SUPPORTED_AGENTS,
  tokenName,
} from "./agent-setup";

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

/** Thrown when there's no token to copy; the token's own error says why. */
class NoToken extends Error {}

/**
 * Puts text on the clipboard. Text that is still coming (the prompt waits
 * for its token) goes through a ClipboardItem, which keeps the press that
 * asked for it, so Safari allows the copy once the text arrives.
 */
async function writeClipboard(text: string | Promise<string>): Promise<void> {
  const clipboard = navigator.clipboard;
  if (typeof text !== "string") {
    if (typeof ClipboardItem !== "undefined" && clipboard.write) {
      const blob = text.then(
        (value) => new Blob([value], { type: "text/plain" }),
      );
      try {
        await clipboard.write([new ClipboardItem({ "text/plain": blob })]);
        return;
      } catch (failure) {
        if (failure instanceof NoToken) throw failure;
        // Some browsers take no pending text; try plain text below.
      }
    }
    text = await text;
  }
  await clipboard.writeText(text);
}

/** Copies text, and says so for a moment. */
function useCopy() {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback(async (text: string | Promise<string>) => {
    setFailed(false);
    try {
      await writeClipboard(text);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
    } catch (failure) {
      setCopied(false);
      // Without a token the token's error says what went wrong.
      if (!(failure instanceof NoToken)) setFailed(true);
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
  const tokenLink = useRef<HTMLButtonElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const pending = useRef<Promise<string | null> | null>(null);
  // Set when the Make token link is pressed, so the focus can move on once
  // the link gives way to the token.
  const focusCopyNext = useRef(false);
  const promptCaption = useId();
  const agentsHeading = useId();

  const ready = token !== null;
  const { before, after } = agentPromptParts(mcpUrl);

  /** Makes the token once, however many presses ask for it. */
  const makeToken = (): Promise<string | null> => {
    if (token !== null) return Promise.resolve(token);
    if (pending.current) return pending.current;
    setPairing(true);
    setError(null);
    const made = pair(tokenName(new Date()))
      .then((value) => {
        setToken(value);
        return value;
      })
      .catch((failure: unknown) => {
        setError(describeError(failure));
        return null;
      })
      .finally(() => {
        pending.current = null;
        setPairing(false);
      });
    pending.current = made;
    return made;
  };

  const copyPrompt = () => {
    if (token !== null) {
      void copy(agentPrompt(mcpUrl, token));
      return;
    }
    void copy(
      makeToken().then((value) => {
        if (value === null) throw new NoToken();
        return agentPrompt(mcpUrl, value);
      }),
    );
  };

  // The link goes once the token is in, so the next thing to do, copying
  // the prompt, takes the focus.
  useEffect(() => {
    if (ready && focusCopyNext.current) {
      focusCopyNext.current = false;
      copyButton.current?.focus();
    }
  }, [ready]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-[min(600px,calc(100vw-24px))]"
        // Start on the next thing to do: making the token, then copying.
        initialFocus={() =>
          (ready ? copyButton.current : tokenLink.current) ?? true
        }
      >
        <div className="flex items-start gap-3 px-5 pt-5 pb-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <DialogTitle className="font-semibold text-lg">
              Connect an agent
            </DialogTitle>
            <DialogDescription className="text-sm">
              Paste this prompt into your agent. It adds Delight to its own
              settings.
            </DialogDescription>
          </div>
          <BaseDialog.Close
            render={<IconButton label="Close" icon={X} className="-mr-1" />}
          />
        </div>

        <ScrollArea
          className="min-h-0 flex-1"
          contentClassName="flex flex-col gap-5 px-5 pb-5"
        >
          <figure
            aria-labelledby={promptCaption}
            className="m-0 flex flex-col gap-1.5"
          >
            <div className="flex items-center gap-2">
              {/* The Copy prompt button names it on screen already. */}
              <figcaption id={promptCaption} className="sr-only">
                Prompt
              </figcaption>
              <Button
                ref={copyButton}
                variant={copied ? "ghost" : "secondary"}
                size="sm"
                onClick={copyPrompt}
                className={cn("ml-auto", copied && "text-iris hover:text-iris")}
              >
                <Icon icon={copied ? Check : Copy} />
                {copied ? "Copied" : "Copy prompt"}
              </Button>
            </div>
            <ScrollArea className="max-h-72 rounded-md bg-field">
              <pre className="m-0 whitespace-pre-wrap break-words px-3 py-2.5 font-mono text-2xs text-foreground">
                <code>
                  {before}
                  {ready ? (
                    <span
                      data-token=""
                      className="break-all rounded-sm bg-iris-soft px-1 py-px text-iris"
                    >
                      {token}
                    </span>
                  ) : (
                    <button
                      ref={tokenLink}
                      type="button"
                      onClick={() => {
                        focusCopyNext.current = true;
                        void makeToken();
                      }}
                      aria-disabled={pairing || undefined}
                      className="cursor-pointer rounded-sm bg-iris-soft px-1 py-px font-medium text-iris underline decoration-iris/40 underline-offset-2 outline-none transition-colors hover:decoration-iris focus-visible:focus-ring aria-disabled:cursor-progress aria-disabled:no-underline"
                    >
                      {pairing ? "Making token…" : "Make token"}
                    </button>
                  )}
                  {after}
                </code>
              </pre>
            </ScrollArea>
            {error !== null ? (
              <p role="alert" className="text-destructive text-xs">
                Delight couldn't make a token. {error}
              </p>
            ) : failed ? (
              <p className="text-destructive text-xs">
                Couldn't copy. Select the prompt and copy it yourself.
              </p>
            ) : ready ? (
              <p className="text-muted-foreground text-xs">
                Delight shows this token only once. It stays here until you
                reload the page.
              </p>
            ) : null}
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
        </ScrollArea>

        <span role="status" className="sr-only">
          {failed
            ? "Couldn't copy. Select the prompt and copy it yourself."
            : copied
              ? "Copied"
              : pairing
                ? "Making token"
                : ""}
        </span>
      </DialogContent>
    </Dialog>
  );
}
