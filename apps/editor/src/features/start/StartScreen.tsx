// The projects home: every project as a card with a live picture of its
// cover artboard, who changed it last and when, in Recent and All projects
// views with search, sort and a grid or list layout. New project, opening,
// renaming, duplicating, exporting a copy, closing, locating a moved file and
// removing a recent all start here. A file saved by a newer version shows why
// it can't be opened, and nothing is sent that would write to it. Connect an
// agent opens a dialog with the setup command for each agent tool.

import type { ProjectSummary } from "@delight/protocol";
import {
  ArrowDownUp,
  Clock,
  Folder,
  LayoutGrid,
  LayoutList,
  Moon,
  Plug,
  Plus,
  Search,
  SearchX,
  Sun,
  X,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Kbd } from "@/components/ui/kbd";
import {
  Menu,
  MenuContent,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tip, TooltipProvider } from "@/components/ui/tooltip";
import { createDrawQueue } from "@/features/preview";
import { readableError } from "@/lib/readable-error";
import { cn } from "@/lib/utils";
import { installFrameProbe } from "@/motion";
import type { Theme } from "@/shell/editor-store";
import { DelightMark } from "@/shell/glyphs";
import { applyTheme, initialTheme, saveTheme } from "@/shell/preferences";
import { formatShortcut, isMac } from "@/shell/shortcuts";
import { ConnectAgentDialog } from "./connect-agent-dialog";
import { createCoverCache } from "./cover-cache";
import { LocateDialog, NewProjectDialog, RenameDialog } from "./dialogs";
import {
  type HomeLayout,
  initialLayout,
  initialSort,
  saveLayout,
  saveSort,
} from "./home-preferences";
import {
  canOpen,
  filterRows,
  type HomeSort,
  type HomeView,
  homeRows,
  locateCandidates,
  nextProjectName,
  SORT_LABELS,
  type StartRow,
  sortRows,
  statusMessage,
} from "./model";
import { type CardActions, ProjectCollection } from "./project-collection";
import { CoverContext, type CoverContextValue } from "./project-cover";
import type { StartOverview, StartScreenProps } from "./types";

/** How often the list is read again while the page is in view. */
export const REFRESH_MS = 20_000;

type DialogState =
  | { kind: "new" }
  | { kind: "rename"; row: StartRow }
  | { kind: "locate"; row: StartRow }
  | null;

const VIEW_TITLES: Record<HomeView, string> = {
  recent: "Recent",
  all: "All projects",
};

function followLink(project: ProjectSummary) {
  window.location.assign(project.link);
}

function followDownload(url: string) {
  window.location.assign(url);
}

/** A sentence about a failure, without the ids or paths a server sends. */
function message(error: unknown): string {
  return readableError(error);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The folder path joined with a file name, with the folder's separator. */
function filePath(dir: string, fileName: string): string {
  const separator = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.endsWith(separator)
    ? `${dir}${fileName}`
    : `${dir}${separator}${fileName}`;
}

export function StartScreen({
  api,
  onOpenProject = followLink,
  onDownload = followDownload,
}: StartScreenProps) {
  const [overview, setOverview] = useState<StartOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [now, setNow] = useState(() => new Date());
  const [view, setView] = useState<HomeView | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<HomeSort>(initialSort);
  const [layout, setLayout] = useState<HomeLayout>(initialLayout);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [agentOpen, setAgentOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    installFrameProbe();
  }, []);

  const covers = useMemo<CoverContextValue>(
    () => ({
      cache: api.cover ? createCoverCache(api.cover.bind(api)) : null,
      queue: createDrawQueue(2),
      contentUrl: api.contentUrl?.bind(api),
    }),
    [api],
  );

  const refresh = useCallback(async () => {
    try {
      const next = await api.overview();
      setOverview(next);
      setNow(new Date());
      setLoadError(null);
      // Start in Recent once there is something there, else in All.
      setView(
        (current) => current ?? (next.recents.length > 0 ? "recent" : "all"),
      );
    } catch (error) {
      setLoadError(
        readableError(error, "Delight couldn't list your projects. Try again."),
      );
    }
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Read the list again when the page comes back into view, and now and
  // then while it is in view, so edits made elsewhere show on the cards.
  useEffect(() => {
    const visible = () => document.visibilityState !== "hidden";
    const again = () => {
      if (visible()) void refresh();
    };
    const timer = window.setInterval(again, REFRESH_MS);
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [refresh]);

  // N starts a new project, as the button's hint says, whenever the list
  // has loaded, nothing is running and no dialog or menu is open.
  const canStartNew =
    overview !== null && busy === null && dialog === null && !agentOpen;
  const canStartNewRef = useRef(canStartNew);
  canStartNewRef.current = canStartNew;

  // ⌘K or Ctrl+K, and / outside a field, go to search.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT");
      const mod = isMac() ? event.metaKey : event.ctrlKey;
      if (
        (mod && event.key.toLowerCase() === "k") ||
        (event.key === "/" && !typing)
      ) {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      const plain =
        !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      const inPopup =
        target instanceof Element &&
        target.closest('[role="menu"],[role="dialog"],[role="alertdialog"]') !==
          null;
      if (
        plain &&
        !typing &&
        !inPopup &&
        !event.repeat &&
        event.key.toLowerCase() === "n" &&
        canStartNewRef.current
      ) {
        event.preventDefault();
        setDialog({ kind: "new" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Runs one action at a time, shows its error, then refreshes the list. */
  const run = useCallback(
    async (key: string, action: () => Promise<void>) => {
      setBusy(key);
      setNotice(null);
      try {
        await action();
      } catch (error) {
        setNotice(message(error));
      } finally {
        setBusy(null);
        await refresh();
      }
    },
    [refresh],
  );

  const ref = (row: StartRow) => ({
    projectId: row.projectId ?? "",
    fileName: row.fileName,
  });

  const actions: CardActions = {
    open(row) {
      if (busy !== null) return;
      if (!canOpen(row.status)) {
        setNotice(statusMessage(row) ?? "This file can't be opened.");
        return;
      }
      void run(`open:${row.key}`, async () => {
        onOpenProject(await api.open(row.fileName));
      });
    },
    rename(row) {
      setDialog({ kind: "rename", row });
    },
    duplicate(row) {
      void run(`duplicate:${row.key}`, async () => {
        await api.duplicate(row.fileName);
      });
    },
    exportCopy(row) {
      void run(`export:${row.key}`, async () => {
        const copy = await api.exportCopy(ref(row));
        onDownload(copy.download);
      });
    },
    close(row) {
      void run(`close:${row.key}`, async () => {
        await api.close(row.projectId ?? "");
      });
    },
    locate(row) {
      setDialog({ kind: "locate", row });
      // Scan the folder again, so a file moved back in since the list
      // loaded shows up as a choice.
      void refresh();
    },
    forget(row) {
      void run(`forget:${row.key}`, () => api.forget(row.fileName));
    },
    copyPath(row) {
      if (overview === null) return;
      const path = filePath(overview.projectsDir, row.fileName);
      // The path goes to the clipboard, not the page. Only when the
      // browser won't copy does the notice spell it out.
      void copyText(path).then((done) =>
        setNotice(
          done
            ? `Copied the file path for “${row.name}”.`
            : `“${row.name}” is saved at ${path}`,
        ),
      );
    },
  };

  const chooseTheme = (next: Theme) => {
    setTheme(next);
    saveTheme(next);
    applyTheme(next);
  };

  const chooseLayout = (next: HomeLayout) => {
    setLayout(next);
    saveLayout(next);
  };

  const chooseSort = (next: HomeSort) => {
    setSort(next);
    saveSort(next);
  };

  const lists = useMemo(
    () => (overview ? homeRows(overview) : null),
    [overview],
  );
  const shownView: HomeView = view ?? "recent";
  const searching = query.trim().length > 0;
  const shown = useMemo(() => {
    if (lists === null) return [];
    if (!searching) return sortRows(lists[shownView], sort);
    // A search looks through every project, and recents whose file moved.
    const inFolder = new Set(lists.all.map((row) => row.fileName));
    const pool = [
      ...lists.all,
      ...lists.recent.filter((row) => !inFolder.has(row.fileName)),
    ];
    return sortRows(filterRows(pool, query), sort);
  }, [lists, shownView, searching, query, sort]);

  const title = searching ? "Search" : VIEW_TITLES[shownView];
  const mod = formatShortcut({ code: "KeyK", mod: true });

  return (
    <TooltipProvider>
      <CoverContext.Provider value={covers}>
        <ScrollArea
          className="h-dvh bg-canvas"
          contentClassName="grid min-h-dvh grid-cols-1 bg-canvas text-foreground md:grid-cols-[15rem_minmax(0,1fr)] md:grid-rows-[1fr_auto]"
        >
          {/* The sidebar's surface: the search and views stay at the top of
              the screen and the agent card at its bottom as the page scrolls. */}
          <div
            aria-hidden="true"
            className="hidden border-border border-r bg-island md:col-start-1 md:row-span-2 md:row-start-1 md:block"
          />
          <aside
            aria-label="Projects home"
            className="flex flex-col gap-3 border-border border-b bg-island p-3 md:sticky md:top-0 md:col-start-1 md:row-span-2 md:row-start-1 md:self-start md:border-b-0 md:bg-transparent"
          >
            <div className="flex h-8 items-center gap-2 px-1">
              <DelightMark />
              <span className="font-semibold text-sm">Delight</span>
            </div>
            <label className="flex h-8 items-center gap-2 rounded-md bg-field px-2 text-sm transition-shadow hover:inset-ring hover:inset-ring-border has-[input:focus]:focus-ring">
              <Icon icon={Search} className="text-muted-foreground" />
              <input
                ref={searchRef}
                type="search"
                aria-label="Search projects"
                placeholder="Search projects"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query !== "") {
                    event.preventDefault();
                    setQuery("");
                  }
                }}
                className="h-full min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
              />
              {query !== "" ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery("");
                    searchRef.current?.focus();
                  }}
                  className="-mr-1 inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
                >
                  <Icon icon={X} />
                </button>
              ) : (
                <Kbd aria-hidden="true">{mod}</Kbd>
              )}
            </label>
            <nav aria-label="Project views">
              <ul className="flex gap-1 md:flex-col">
                {(["recent", "all"] as const).map((each) => (
                  <li key={each} className="flex-1 md:flex-none">
                    <button
                      type="button"
                      aria-current={
                        !searching && shownView === each ? "page" : undefined
                      }
                      onClick={() => {
                        setView(each);
                        setQuery("");
                      }}
                      className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-muted-foreground text-sm outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:focus-ring aria-[current=page]:bg-iris-soft aria-[current=page]:font-medium aria-[current=page]:text-iris"
                    >
                      <Icon icon={each === "recent" ? Clock : Folder} />
                      <span className="flex-1">{VIEW_TITLES[each]}</span>
                      {lists ? (
                        <span className="text-xs tabular-nums">
                          {lists[each].length}
                        </span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
          </aside>

          <main
            className="flex min-w-0 flex-col gap-5 px-4 py-5 md:col-start-2 md:row-span-2 md:row-start-1 md:px-8 md:py-7"
            aria-busy={overview === null && loadError === null}
          >
            <header className="flex flex-wrap items-center gap-3">
              <div className="flex min-w-0 flex-auto items-baseline gap-2">
                <h1 className="truncate font-semibold text-xl tracking-tight">
                  {title}
                </h1>
                {/* The sidebar already counts each view; a search's count
                    is the one number shown only here. */}
                {lists && searching ? (
                  <span className="shrink-0 whitespace-nowrap text-muted-foreground text-sm tabular-nums">
                    {shown.length === 1
                      ? "1 project"
                      : `${shown.length} projects`}
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-1">
                <Menu>
                  <MenuTrigger
                    aria-label={`Sort by ${SORT_LABELS[sort].toLowerCase()}`}
                    className={cn(
                      buttonVariants({ variant: "ghost", size: "md" }),
                      "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon icon={ArrowDownUp} />
                    <span className="hidden sm:inline">
                      {SORT_LABELS[sort]}
                    </span>
                  </MenuTrigger>
                  <MenuContent align="end">
                    <MenuRadioGroup
                      value={sort}
                      onValueChange={(value: HomeSort) => chooseSort(value)}
                    >
                      <MenuLabel>Sort by</MenuLabel>
                      {(Object.keys(SORT_LABELS) as HomeSort[]).map((each) => (
                        <MenuRadioItem key={each} value={each}>
                          {SORT_LABELS[each]}
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                  </MenuContent>
                </Menu>
                <fieldset
                  aria-label="Layout"
                  className="m-0 flex min-w-0 items-center gap-0.5 rounded-md border-0 bg-segment p-0.5"
                >
                  <IconButton
                    label="Grid"
                    icon={LayoutGrid}
                    aria-pressed={layout === "grid"}
                    onClick={() => chooseLayout("grid")}
                    className="size-7 aria-pressed:bg-raised aria-pressed:text-foreground aria-pressed:shadow-raised"
                  />
                  <IconButton
                    label="List"
                    icon={LayoutList}
                    aria-pressed={layout === "list"}
                    onClick={() => chooseLayout("list")}
                    className="size-7 aria-pressed:bg-raised aria-pressed:text-foreground aria-pressed:shadow-raised"
                  />
                </fieldset>
              </div>
              {lists !== null &&
              lists.all.length === 0 &&
              lists.recent.length === 0 ? null : (
                <Tip label="New project" shortcut="N">
                  <Button
                    variant="default"
                    size="md"
                    aria-keyshortcuts="N"
                    onClick={() => setDialog({ kind: "new" })}
                    disabled={overview === null || busy !== null}
                  >
                    <Icon icon={Plus} />
                    New project
                  </Button>
                </Tip>
              )}
            </header>

            {loadError !== null ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 rounded-lg bg-destructive/10 p-3 text-sm"
              >
                <span>{loadError}</span>
                <Button variant="secondary" onClick={() => void refresh()}>
                  Try again
                </Button>
              </div>
            ) : null}

            {notice !== null ? (
              <div
                role="status"
                className="flex items-start justify-between gap-3 rounded-lg bg-island p-3 text-sm inset-ring inset-ring-border"
              >
                <span className="min-w-0 break-words">{notice}</span>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setNotice(null)}
                >
                  Dismiss
                </Button>
              </div>
            ) : null}

            {lists === null && loadError === null ? <Loading /> : null}

            {lists !== null ? (
              shown.length > 0 ? (
                <ProjectCollection
                  // A new view is a new list: it starts at its first card.
                  key={searching ? "search" : shownView}
                  rows={shown}
                  layout={layout}
                  now={now}
                  busy={busy !== null}
                  label={
                    searching
                      ? "Search results"
                      : shownView === "recent"
                        ? "Recent projects"
                        : "All projects"
                  }
                  actions={actions}
                />
              ) : searching ? (
                <Empty
                  icon={<Icon icon={SearchX} className="size-6" />}
                  title={`No projects match “${query.trim()}”`}
                  body="Try another name, or the name of who edited it last."
                  action={
                    <Button
                      variant="secondary"
                      size="md"
                      onClick={() => setQuery("")}
                    >
                      Clear search
                    </Button>
                  }
                />
              ) : lists.all.length === 0 && lists.recent.length === 0 ? (
                <Empty
                  icon={<DelightMark className="size-8" />}
                  title="Make your first project"
                  body="Create a project to start designing. Agents you connect can work in it with you."
                  action={
                    <Button
                      variant="default"
                      size="lg"
                      onClick={() => setDialog({ kind: "new" })}
                      disabled={busy !== null}
                    >
                      <Icon icon={Plus} />
                      New project
                    </Button>
                  }
                />
              ) : shownView === "recent" ? (
                <Empty
                  icon={<Icon icon={Clock} className="size-6" />}
                  title="Nothing opened yet"
                  body="Projects you open show up here, newest first."
                  action={
                    <Button
                      variant="secondary"
                      size="md"
                      onClick={() => setView("all")}
                    >
                      See all projects
                    </Button>
                  }
                />
              ) : (
                <Empty
                  icon={<Icon icon={Folder} className="size-6" />}
                  title="No projects yet"
                  body="Press New project to start one."
                />
              )
            ) : null}
          </main>

          {overview ? (
            <footer className="flex flex-col gap-3 border-border border-t bg-island p-3 text-xs md:sticky md:bottom-0 md:col-start-1 md:row-start-2 md:self-end md:border-t-0 md:border-r">
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  aria-labelledby="connect-agent"
                  aria-describedby="connect-agent-description"
                  onClick={() => setAgentOpen(true)}
                  className="flex items-start gap-2 rounded-lg bg-canvas p-2 text-left outline-none inset-ring inset-ring-border transition-colors hover:bg-accent focus-visible:focus-ring"
                >
                  <Icon icon={Plug} className="text-muted-foreground" />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span
                      id="connect-agent"
                      className="font-medium text-foreground text-xs"
                    >
                      Connect an agent
                    </span>
                    <span
                      id="connect-agent-description"
                      className="text-muted-foreground"
                    >
                      Make a token and give your agent one prompt.
                    </span>
                  </span>
                </button>
                <div className="flex h-8 items-center justify-between gap-2 pl-2">
                  <span id="home-theme" className="text-muted-foreground">
                    Theme
                  </span>
                  <fieldset
                    aria-labelledby="home-theme"
                    className="m-0 flex min-w-0 items-center gap-0.5 rounded-md border-0 bg-segment p-0.5"
                  >
                    <IconButton
                      label="Light theme"
                      icon={Sun}
                      tooltipSide="top"
                      aria-pressed={theme === "light"}
                      onClick={() => chooseTheme("light")}
                      className="size-7 aria-pressed:bg-raised aria-pressed:text-foreground aria-pressed:shadow-raised"
                    />
                    <IconButton
                      label="Dark theme"
                      icon={Moon}
                      tooltipSide="top"
                      aria-pressed={theme === "dark"}
                      onClick={() => chooseTheme("dark")}
                      className="size-7 aria-pressed:bg-raised aria-pressed:text-foreground aria-pressed:shadow-raised"
                    />
                  </fieldset>
                </div>
              </div>
            </footer>
          ) : null}
        </ScrollArea>

        {overview ? (
          <ConnectAgentDialog
            open={agentOpen}
            onOpenChange={setAgentOpen}
            mcpUrl={overview.mcpUrl}
            pair={(name) => api.pairAgent(name).then((paired) => paired.token)}
            describeError={(error) => readableError(error, "Try again.")}
          />
        ) : null}
        <NewProjectDialog
          open={dialog?.kind === "new"}
          suggested={nextProjectName(overview)}
          busy={busy !== null}
          onCancel={() => setDialog(null)}
          onCreate={(name, starter) => {
            setDialog(null);
            void run("new", async () => {
              onOpenProject(await api.create(name, starter));
            });
          }}
        />
        <RenameDialog
          row={dialog?.kind === "rename" ? dialog.row : null}
          busy={busy !== null}
          onCancel={() => setDialog(null)}
          onRename={(row, name) => {
            setDialog(null);
            void run(`rename:${row.key}`, async () => {
              await api.rename(ref(row), name);
            });
          }}
        />
        <LocateDialog
          row={dialog?.kind === "locate" ? dialog.row : null}
          candidates={
            dialog?.kind === "locate" && overview
              ? locateCandidates(overview, dialog.row)
              : []
          }
          onCancel={() => setDialog(null)}
          onLocate={(row, file) => {
            setDialog(null);
            void run(`locate:${row.key}`, () =>
              api.locate(row.fileName, file.fileName),
            );
          }}
        />
      </CoverContext.Provider>
    </TooltipProvider>
  );
}

function Loading() {
  return (
    <div>
      <p className="sr-only">Loading projects…</p>
      <div
        aria-hidden="true"
        className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-4"
      >
        {[0, 1, 2, 3].map((each) => (
          <div
            key={each}
            className="flex flex-col rounded-2xl bg-island p-1.5 inset-ring inset-ring-border"
          >
            <div className="aspect-[16/10] animate-shimmer rounded-lg bg-skeleton" />
            <div className="flex flex-col gap-2 px-1.5 pt-3 pb-2">
              <div className="h-3 w-2/3 animate-shimmer rounded-sm bg-skeleton" />
              <div className="h-2.5 w-1/3 animate-shimmer rounded-sm bg-skeleton" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Empty({
  icon,
  title,
  body,
  action,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="flex animate-rise-in flex-col items-center gap-3 rounded-xl px-6 py-16 text-center"
    >
      <div className="flex size-14 items-center justify-center rounded-2xl bg-island text-muted-foreground shadow-island inset-ring inset-ring-border">
        {icon}
      </div>
      <h2 className="max-w-md font-semibold text-2xl tracking-tight text-balance">
        {title}
      </h2>
      <p className="max-w-md text-muted-foreground text-sm text-balance">
        {body}
      </p>
      {action}
    </section>
  );
}
