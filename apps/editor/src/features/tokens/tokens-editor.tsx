// The token editor: collections and groups on the left, modes as columns,
// and a drawer for every operation. It reads the library through props and
// changes it only through the write callback.

import type { ModeId, Variable } from "@delight/protocol";
import { ChevronRight } from "lucide-react";
import {
  AnimatePresence,
  LayoutGroup,
  MotionConfig,
  motion,
  useReducedMotion,
} from "motion/react";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useMemo,
  useState,
} from "react";
import { Icon } from "@/components/ui/icon";
import { ScrollArea } from "@/components/ui/scroll-area";
import { listLayoutTransition, tween } from "@/features/library/motion";
import { Badge, Button, Drawer, SearchField } from "@/features/library/ui";
import { useWrite } from "@/features/library/write";
import { cn } from "@/lib/utils";
import {
  groupVariables,
  indexLibrary,
  leafOf,
  matchesQuery,
  modeName,
  tierLabel,
  typeLabel,
} from "./model";
import {
  type DrawerContext,
  drawerTitle,
  TokenDrawerBody,
  type TokenDrawerState,
} from "./token-drawers";
import type { TokensEditorProps } from "./types";
import { ValuePreview } from "./value-editor";

export function TokensEditor(props: TokensEditorProps) {
  return (
    <MotionConfig reducedMotion="user">
      <TokensEditorInner {...props} />
    </MotionConfig>
  );
}

function TokensEditorInner({
  library,
  artboards,
  write,
  findUsages,
  selection = [],
  initialVariableId,
}: TokensEditorProps) {
  const index = useMemo(() => indexLibrary(library), [library]);
  const reduced = useReducedMotion() ?? false;
  const runner = useWrite(write);
  const { clearError } = runner;
  const initial = initialVariableId
    ? index.variables.get(initialVariableId)
    : undefined;
  const [collectionId, setCollectionId] = useState(
    initial?.collectionId ?? library.collections[0]?.id,
  );
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [drawer, setDrawer] = useState<TokenDrawerState | null>(
    initial ? { kind: "details", variableId: initial.id } : null,
  );

  const collection =
    (collectionId ? index.collections.get(collectionId) : undefined) ??
    library.collections[0];
  const searching = query.trim() !== "";
  // A search looks across every collection; otherwise show the chosen one.
  const visible = library.variables.filter((v) =>
    searching ? matchesQuery(v, query) : v.collectionId === collection?.id,
  );
  const groups = groupVariables(visible);

  const toggleGroup = (path: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });

  const close = useCallback(() => {
    setDrawer(null);
    clearError();
  }, [clearError]);
  const open = useCallback(
    (next: TokenDrawerState) => {
      clearError();
      setDrawer(next);
    },
    [clearError],
  );

  const ctx: DrawerContext = {
    index,
    artboards,
    runner,
    findUsages,
    selection,
    done: close,
    open,
  };

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-card text-sm text-card-foreground">
      {/* The editor opens in the left island, so collections sit above the
          tokens rather than beside them, and the table keeps the width. */}
      <nav
        aria-label="Collections"
        className="scrollbar-quiet flex max-h-[40%] shrink-0 flex-col gap-1 overflow-y-auto border-b border-border p-2"
      >
        <h2 className="px-1.5 pb-1 text-xs font-medium text-muted-foreground">
          Collections
        </h2>
        <ul className="flex flex-col gap-0.5">
          {library.collections.map((c) => {
            const count = library.variables.filter(
              (v) => v.collectionId === c.id,
            ).length;
            const current = c.id === collection?.id && !searching;
            return (
              <li key={c.id}>
                <button
                  type="button"
                  aria-current={current ? "true" : undefined}
                  onClick={() => {
                    setCollectionId(c.id);
                    setQuery("");
                  }}
                  className={cn(
                    "flex h-7 w-full items-center justify-between gap-2 rounded-md px-1.5 text-left text-sm hover:bg-accent focus-visible:focus-ring",
                    current && "bg-accent font-medium",
                  )}
                >
                  <span className="truncate">{c.name}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {count}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <Button
          variant="ghost"
          size="xs"
          className="mt-1 self-start"
          onClick={() => open({ kind: "newCollection" })}
        >
          New collection
        </Button>
      </nav>

      <section
        aria-label="Tokens"
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden p-2"
      >
        <header className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto truncate text-sm font-medium">
            {searching ? "Search results" : collection?.name}
          </h2>
          <div className="w-full">
            <SearchField
              label="Search tokens"
              value={query}
              onChange={setQuery}
            />
          </div>
          {collection && !searching ? (
            <>
              <Button
                size="sm"
                onClick={() =>
                  open({ kind: "newMode", collectionId: collection.id })
                }
              >
                Add mode
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  open({ kind: "collection", collectionId: collection.id })
                }
              >
                Collection settings
              </Button>
              <Button
                variant="default"
                size="sm"
                onClick={() =>
                  open({ kind: "create", collectionId: collection.id })
                }
              >
                New token
              </Button>
            </>
          ) : null}
        </header>

        <ScrollArea horizontal className="min-h-0 flex-1">
          {collection === undefined ? (
            <EmptyState>
              No collections yet. Create one to start adding tokens.
            </EmptyState>
          ) : visible.length === 0 ? (
            <EmptyState>
              {searching
                ? `No tokens match "${query.trim()}".`
                : `${collection.name} has no tokens yet.`}
            </EmptyState>
          ) : searching ? (
            <SearchResults
              variables={visible}
              index={index}
              onOpen={(variable) =>
                open({ kind: "details", variableId: variable.id })
              }
            />
          ) : (
            <LayoutGroup>
              <table className="w-full table-fixed border-separate border-spacing-0 text-xs">
                <caption className="sr-only">
                  {collection.name} tokens, one column per mode
                </caption>
                <thead>
                  <tr>
                    <th
                      scope="col"
                      className="sticky top-0 z-[1] w-[38%] bg-card px-1.5 py-1 text-left font-medium text-muted-foreground"
                    >
                      Name
                    </th>
                    {collection.modes.map((mode) => (
                      <th
                        key={mode.id}
                        scope="col"
                        className="sticky top-0 z-[1] bg-card px-1 py-1 text-left font-medium"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            open({
                              kind: "mode",
                              collectionId: collection.id,
                              modeId: mode.id,
                            })
                          }
                          aria-label={`${mode.name}${mode.id === collection.defaultModeId ? ", Default," : ""} mode settings`}
                          className="flex h-6 max-w-full items-center gap-1.5 rounded-md px-1 hover:bg-accent focus-visible:focus-ring"
                        >
                          <span className="truncate">{mode.name}</span>
                          {mode.id === collection.defaultModeId ? (
                            <Badge>Default</Badge>
                          ) : null}
                        </button>
                      </th>
                    ))}
                    <th scope="col" className="sticky top-0 z-[1] w-16 bg-card">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                {groups.map((group) => {
                  const isOpen = !collapsed.has(group.path);
                  return (
                    <tbody key={group.path || "(top)"}>
                      {group.path ? (
                        <tr>
                          <th
                            scope="rowgroup"
                            colSpan={collection.modes.length + 2}
                            className="px-0 pt-2 pb-0.5 text-left"
                          >
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              onClick={() => toggleGroup(group.path)}
                              className="flex h-6 items-center gap-1.5 rounded-md px-1 text-xs font-medium hover:bg-accent focus-visible:focus-ring"
                            >
                              <motion.span
                                aria-hidden="true"
                                className="flex text-muted-foreground"
                                animate={{ rotate: isOpen ? 90 : 0 }}
                                transition={tween(reduced, 120)}
                              >
                                <Icon
                                  icon={ChevronRight}
                                  className="size-3.5"
                                />
                              </motion.span>
                              <span className="font-mono">{group.path}</span>
                              <span className="text-muted-foreground tabular-nums">
                                {group.variables.length}
                              </span>
                            </button>
                          </th>
                        </tr>
                      ) : null}
                      <AnimatePresence initial={false}>
                        {isOpen
                          ? group.variables.map((variable) => (
                              <TokenRow
                                key={variable.id}
                                variable={variable}
                                modes={collection.modes.map((m) => m.id)}
                                index={index}
                                reduced={reduced}
                                onEdit={(modeId) =>
                                  open({
                                    kind: "value",
                                    variableId: variable.id,
                                    modeId,
                                  })
                                }
                                onDetails={() =>
                                  open({
                                    kind: "details",
                                    variableId: variable.id,
                                  })
                                }
                              />
                            ))
                          : null}
                      </AnimatePresence>
                    </tbody>
                  );
                })}
              </table>
            </LayoutGroup>
          )}
        </ScrollArea>
      </section>

      <Drawer
        title={drawer ? drawerTitle(index, drawer) : ""}
        open={drawer !== null}
        onClose={close}
      >
        {drawer ? (
          <Fragment key={JSON.stringify(drawer)}>
            <TokenDrawerBody state={drawer} ctx={ctx} />
          </Fragment>
        ) : null}
      </Drawer>
    </div>
  );
}

function TokenRow({
  variable,
  modes,
  index,
  reduced,
  onEdit,
  onDetails,
}: {
  variable: Variable;
  modes: ModeId[];
  index: ReturnType<typeof indexLibrary>;
  reduced: boolean;
  onEdit: (modeId: ModeId) => void;
  onDetails: () => void;
}) {
  return (
    <motion.tr
      layout="position"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{
        ...listLayoutTransition(reduced),
        opacity: tween(reduced, 120),
      }}
      className="group"
    >
      <th scope="row" className="px-1.5 py-0.5 text-left font-normal">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-mono" title={variable.name}>
            {leafOf(variable.name)}
          </span>
          <span className="sr-only">
            , {tierLabel(variable.tier)}, {typeLabel(variable.type)}
          </span>
        </span>
      </th>
      {modes.map((modeId) => {
        const value = variable.values[modeId];
        return (
          <td key={modeId} className="px-1 py-0.5">
            <button
              type="button"
              onClick={() => onEdit(modeId)}
              aria-label={`Edit ${variable.name} in ${modeName(index, variable.collectionId, modeId)}${value ? "" : ", no value"}`}
              className="flex h-7 w-full min-w-0 items-center rounded-md px-1.5 text-left hover:bg-accent focus-visible:focus-ring"
            >
              <ValuePreview index={index} variable={variable} modeId={modeId} />
            </button>
          </td>
        );
      })}
      <td className="px-1 py-0.5 text-right">
        <Button
          variant="ghost"
          size="xs"
          onClick={onDetails}
          aria-label={`More details and actions for ${variable.name}`}
        >
          More
        </Button>
      </td>
    </motion.tr>
  );
}

function SearchResults({
  variables,
  index,
  onOpen,
}: {
  variables: Variable[];
  index: ReturnType<typeof indexLibrary>;
  onOpen: (variable: Variable) => void;
}) {
  return (
    <ul className="flex flex-col gap-0.5">
      {[...variables]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((variable) => {
          const collection = index.collections.get(variable.collectionId);
          return (
            <li key={variable.id}>
              <button
                type="button"
                onClick={() => onOpen(variable)}
                className="flex h-8 w-full items-center gap-2 rounded-md px-1.5 text-left text-xs hover:bg-accent focus-visible:focus-ring"
              >
                <span className="min-w-0 flex-1 truncate font-mono">
                  {variable.name}
                </span>
                {collection ? (
                  <span className="w-24 shrink-0 truncate">
                    <ValuePreview
                      index={index}
                      variable={variable}
                      modeId={collection.defaultModeId}
                    />
                  </span>
                ) : null}
                <span className="text-muted-foreground">
                  {collection?.name}
                </span>
              </button>
            </li>
          );
        })}
    </ul>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="px-2 py-8 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}
