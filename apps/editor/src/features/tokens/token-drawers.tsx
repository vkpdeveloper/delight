// The drawer bodies of the token editor: one per action. Each builds its ops
// with ./ops, checks them with ./model and sends them through the write
// runner, so every action has the same keyboard route and error display.

import type {
  DryRunReport,
  ModeId,
  Op,
  Variable,
  VariableCollection,
  VariableTier,
  VariableType,
  VariableValue,
} from "@delight/protocol";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  ErrorNotice,
  Notice,
  plural,
  SelectField,
  TextField,
} from "@/features/library/ui";
import type { WriteRunner } from "@/features/library/write";
import { ImpactPreview } from "./impact-preview";
import {
  chainPath,
  copyName,
  cssFollowsName,
  defaultValueFor,
  directDependents,
  formatValue,
  type LibraryIndex,
  leafOf,
  modeName,
  type Parsed,
  planRename,
  referencesTo,
  resolve,
  TIERS,
  tierLabel,
  typeLabel,
  VARIABLE_TYPES,
  validateCssName,
  validateName,
  validateValue,
} from "./model";
import {
  addModeOp,
  bindOp,
  createAliasOp,
  createCollectionOp,
  createVariableOp,
  deleteCollectionOp,
  deleteOp,
  duplicateOp,
  removeModeOp,
  renameCollectionOp,
  renameModeOp,
  renameOp,
  replaceOp,
  setDefaultModeOp,
  setValueOp,
  unbindOp,
} from "./ops";
import type { ArtboardSummary, BindTarget, TokenUsage } from "./types";
import { AliasPicker, ValueEditor } from "./value-editor";

export interface DrawerContext {
  index: LibraryIndex;
  artboards: readonly ArtboardSummary[];
  runner: WriteRunner;
  findUsages: (variableId: string) => Promise<TokenUsage[]>;
  selection: readonly BindTarget[];
  /** Closes the drawer after a successful change. */
  done: () => void;
  /** Opens another drawer for the same variable. */
  open: (next: TokenDrawerState) => void;
}

export type TokenDrawerState =
  | { kind: "details"; variableId: string }
  | { kind: "value"; variableId: string; modeId: ModeId }
  | { kind: "rename"; variableId: string }
  | { kind: "duplicate"; variableId: string }
  | { kind: "alias"; variableId: string }
  | { kind: "bind"; variableId: string }
  | { kind: "usages"; variableId: string }
  | { kind: "replace"; variableId: string }
  | { kind: "delete"; variableId: string }
  | { kind: "create"; collectionId: string }
  | { kind: "newCollection" }
  | { kind: "collection"; collectionId: string }
  | { kind: "newMode"; collectionId: string }
  | { kind: "mode"; collectionId: string; modeId: ModeId };

/** The drawer's title for a state. */
export function drawerTitle(
  index: LibraryIndex,
  state: TokenDrawerState,
): string {
  const name =
    "variableId" in state
      ? (index.variables.get(state.variableId)?.name ?? "Token")
      : "";
  switch (state.kind) {
    case "details":
      return name;
    case "value": {
      const variable = index.variables.get(state.variableId);
      const mode = variable
        ? modeName(index, variable.collectionId, state.modeId)
        : "";
      return `Edit ${name} in ${mode}`;
    }
    case "rename":
      return `Rename ${name}`;
    case "duplicate":
      return `Duplicate ${name}`;
    case "alias":
      return `Create an alias of ${name}`;
    case "bind":
      return `Bind ${name}`;
    case "usages":
      return `Usages of ${name}`;
    case "replace":
      return `Replace ${name}`;
    case "delete":
      return `Delete ${name}`;
    case "create":
      return "New token";
    case "newCollection":
      return "New collection";
    case "collection":
      return `${index.collections.get(state.collectionId)?.name ?? "Collection"} settings`;
    case "newMode":
      return "New mode";
    case "mode":
      return `${modeName(index, state.collectionId, state.modeId)} mode`;
  }
}

export function TokenDrawerBody({
  state,
  ctx,
}: {
  state: TokenDrawerState;
  ctx: DrawerContext;
}) {
  if ("variableId" in state) {
    const variable = ctx.index.variables.get(state.variableId);
    if (!variable) {
      return <Notice tone="info">This token no longer exists.</Notice>;
    }
    switch (state.kind) {
      case "details":
        return <DetailsBody variable={variable} ctx={ctx} />;
      case "value":
        return (
          <ValueBody variable={variable} modeId={state.modeId} ctx={ctx} />
        );
      case "rename":
        return <RenameBody variable={variable} ctx={ctx} />;
      case "duplicate":
        return <DuplicateBody variable={variable} ctx={ctx} />;
      case "alias":
        return <AliasBody variable={variable} ctx={ctx} />;
      case "bind":
        return <BindBody variable={variable} ctx={ctx} />;
      case "usages":
        return <UsagesBody variable={variable} ctx={ctx} />;
      case "replace":
        return <ReplaceBody variable={variable} ctx={ctx} />;
      case "delete":
        return <DeleteBody variable={variable} ctx={ctx} />;
    }
  }
  if (state.kind === "newCollection") {
    return <NewCollectionBody ctx={ctx} />;
  }
  const collection = ctx.index.collections.get(state.collectionId);
  if (!collection) {
    return <Notice tone="info">This collection no longer exists.</Notice>;
  }
  switch (state.kind) {
    case "create":
      return <CreateBody collection={collection} ctx={ctx} />;
    case "collection":
      return <CollectionBody collection={collection} ctx={ctx} />;
    case "newMode":
      return <NewModeBody collection={collection} ctx={ctx} />;
    case "mode":
      return (
        <ModeBody collection={collection} modeId={state.modeId} ctx={ctx} />
      );
  }
}

function Actions({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-end gap-2 pt-1">{children}</div>
  );
}

// ---- Details and the binding chain ----

function DetailsBody({
  variable,
  ctx,
}: {
  variable: Variable;
  ctx: DrawerContext;
}) {
  const { index } = ctx;
  const collection = index.collections.get(variable.collectionId);
  const dependents = directDependents(index, variable.id);
  const [usages, setUsages] = useState<TokenUsage[] | undefined>(undefined);
  const { findUsages } = ctx;
  useEffect(() => {
    let live = true;
    findUsages(variable.id).then(
      (found) => live && setUsages(found),
      () => live && setUsages([]),
    );
    return () => {
      live = false;
    };
  }, [findUsages, variable.id]);
  const actions: {
    kind:
      | "rename"
      | "duplicate"
      | "alias"
      | "bind"
      | "usages"
      | "replace"
      | "delete";
    label: string;
  }[] = [
    { kind: "rename", label: "Rename" },
    { kind: "duplicate", label: "Duplicate" },
    { kind: "alias", label: "Create alias" },
    { kind: "bind", label: "Bind to selection" },
    { kind: "usages", label: "Search usages" },
    { kind: "replace", label: "Replace" },
    { kind: "delete", label: "Delete" },
  ];
  return (
    <>
      <dl className="grid grid-cols-[6rem_1fr] gap-x-2 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Type</dt>
        <dd>{typeLabel(variable.type)}</dd>
        <dt className="text-muted-foreground">Tier</dt>
        <dd>{tierLabel(variable.tier)}</dd>
        <dt className="text-muted-foreground">CSS name</dt>
        <dd className="font-mono">{variable.cssName}</dd>
        <dt className="text-muted-foreground">Collection</dt>
        <dd>{collection?.name}</dd>
      </dl>
      <section
        aria-label="Binding chain"
        className="flex flex-col gap-2 text-xs"
      >
        <h4 className="font-medium">Binding chain</h4>
        <ol className="flex flex-col gap-1.5">
          {(collection?.modes ?? []).map((mode) => {
            const result = resolve(index, variable.id, mode.id);
            const names = result.chain
              .map((step) => step.variable.name)
              .reverse();
            const literal = result.ok
              ? formatValue(index, result.value)
              : undefined;
            const above = dependents
              .filter(
                (d) =>
                  d.modeIds.includes(mode.id) ||
                  d.variable.collectionId !== variable.collectionId,
              )
              .map((d) => d.variable.name);
            return (
              <li key={mode.id} className="flex flex-col gap-0.5">
                <span className="text-muted-foreground">{mode.name}</span>
                <span className="font-mono break-words">
                  {result.ok
                    ? chainPath([
                        literal ?? "",
                        ...names,
                        ...(above.length > 0 ? [above.join(", ")] : []),
                        usages === undefined
                          ? "…"
                          : plural(usages.length, "layer"),
                      ])
                    : `Broken: ${result.path}`}
                </span>
              </li>
            );
          })}
        </ol>
      </section>
      <nav aria-label="Token actions" className="grid grid-cols-2 gap-1.5">
        {actions.map((action) => (
          <Button
            key={action.kind}
            variant={action.kind === "delete" ? "destructive" : "secondary"}
            onClick={() =>
              ctx.open({ kind: action.kind, variableId: variable.id })
            }
          >
            {action.label}
          </Button>
        ))}
      </nav>
    </>
  );
}

// ---- Editing one mode's value, with the impact preview ----

function ValueBody({
  variable,
  modeId,
  ctx,
}: {
  variable: Variable;
  modeId: ModeId;
  ctx: DrawerContext;
}) {
  const { index, runner } = ctx;
  const current = variable.values[modeId];
  const [draft, setDraft] = useState<Parsed<VariableValue>>(
    current
      ? { ok: true, value: current }
      : { ok: false, error: "Enter a value." },
  );
  const [report, setReport] = useState<DryRunReport | undefined>(undefined);
  const problem = draft.ok
    ? validateValue(index, variable, modeId, draft.value)
    : undefined;
  const changed =
    draft.ok && JSON.stringify(draft.value) !== JSON.stringify(current);
  const ops = draft.ok ? [setValueOp(variable.id, modeId, draft.value)] : [];
  const mode = modeName(index, variable.collectionId, modeId);
  const label = `Set ${variable.name} in ${mode}`;

  const preview = async () => {
    const result = await runner.run({ ops, dryRun: true, label });
    if (result) {
      setReport(
        result.dryRun ?? {
          affectedDefinitions: [],
          affectedVariables: [variable.id],
          affectedArtboards: [],
          affectedInstances: 0,
          likelyConflicts: [],
        },
      );
    }
  };
  const apply = async () => {
    const result = await runner.run({ ops, dryRun: false, label });
    if (result) {
      ctx.done();
    }
  };

  return (
    <>
      <ValueEditor
        index={index}
        variable={variable}
        modeId={modeId}
        initial={current ?? defaultValueFor(variable.type)}
        onChange={(next) => {
          setDraft(next);
          setReport(undefined);
          runner.clearError();
        }}
      />
      {problem ? (
        <Notice tone="error" title={problem.message}>
          <p>
            At <span className="font-mono">{problem.path}</span>
          </p>
        </Notice>
      ) : null}
      <ErrorNotice error={runner.error} />
      {report ? (
        <ImpactPreview
          index={index}
          variable={variable}
          modeId={modeId}
          report={report}
          artboards={ctx.artboards}
        />
      ) : null}
      <Actions>
        {report ? (
          <Button
            variant="default"
            disabled={runner.pending || !changed || problem !== undefined}
            onClick={apply}
          >
            Apply change
          </Button>
        ) : (
          <Button
            variant="default"
            disabled={runner.pending || !changed || problem !== undefined}
            onClick={preview}
          >
            Preview impact
          </Button>
        )}
      </Actions>
    </>
  );
}

// ---- Rename, duplicate and alias ----

function RenameBody({
  variable,
  ctx,
}: {
  variable: Variable;
  ctx: DrawerContext;
}) {
  const { index, runner } = ctx;
  const follows = cssFollowsName(variable);
  const [name, setName] = useState(variable.name);
  const [changeCss, setChangeCss] = useState(follows);
  const plan = planRename(variable, name, { changeCssName: changeCss });
  const nameError = validateName(
    index,
    name,
    variable.collectionId,
    variable.id,
  );
  const cssError = plan.cssChanged
    ? validateCssName(index, plan.cssName, variable.id)
    : undefined;
  const unchanged = plan.name === variable.name && !plan.cssChanged;
  const submit = async () => {
    const result = await runner.run({
      ops: [renameOp(variable.id, plan.name, plan.cssName)],
      dryRun: false,
      label: `Rename ${variable.name}`,
    });
    if (result) {
      ctx.done();
    }
  };
  return (
    <>
      <TextField
        label="Name"
        mono
        value={name}
        error={nameError}
        onChange={(event) => setName(event.target.value)}
      />
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={follows ? !changeCss : changeCss}
          onChange={(event) =>
            setChangeCss(follows ? !event.target.checked : event.target.checked)
          }
        />
        {follows ? (
          <span>
            Keep the CSS name{" "}
            <span className="font-mono">{variable.cssName}</span>
          </span>
        ) : (
          <span>
            Also change the CSS name to{" "}
            <span className="font-mono">{plan.derivedCssName}</span>
          </span>
        )}
      </label>
      {plan.cssChanged && !nameError ? (
        <Notice tone="warning" title="The CSS name changes">
          <p>
            <span className="font-mono">{variable.cssName}</span> becomes{" "}
            <span className="font-mono">{plan.cssName}</span>. Code that uses{" "}
            <span className="font-mono">{variable.cssName}</span> needs the new
            name.
          </p>
        </Notice>
      ) : null}
      {cssError ? <Notice tone="error" title={cssError} /> : null}
      <p className="text-xs text-muted-foreground">
        The token keeps its ID, so bindings and aliases stay connected.
      </p>
      <ErrorNotice error={runner.error} />
      <Actions>
        <Button
          variant="default"
          disabled={runner.pending || unchanged || !!nameError || !!cssError}
          onClick={submit}
        >
          Rename
        </Button>
      </Actions>
    </>
  );
}

function DuplicateBody({
  variable,
  ctx,
}: {
  variable: Variable;
  ctx: DrawerContext;
}) {
  const { index, runner } = ctx;
  const [name, setName] = useState(() => copyName(index, variable));
  const error = validateName(index, name, variable.collectionId);
  const submit = async () => {
    const result = await runner.run({
      ops: [duplicateOp(variable.id, name.trim())],
      dryRun: false,
      label: `Duplicate ${variable.name}`,
    });
    if (result) {
      ctx.done();
    }
  };
  return (
    <>
      <TextField
        label="Name of the copy"
        mono
        value={name}
        error={error}
        onChange={(event) => setName(event.target.value)}
      />
      <ErrorNotice error={runner.error} />
      <Actions>
        <Button
          variant="default"
          disabled={runner.pending || !!error}
          onClick={submit}
        >
          Duplicate
        </Button>
      </Actions>
    </>
  );
}

const NEXT_TIER: Record<VariableTier, VariableTier> = {
  primitive: "semantic",
  semantic: "component",
  component: "component",
};

function AliasBody({
  variable,
  ctx,
}: {
  variable: Variable;
  ctx: DrawerContext;
}) {
  const { index, runner } = ctx;
  const collections = index.library.collections;
  const [collectionId, setCollectionId] = useState(variable.collectionId);
  const [tier, setTier] = useState<VariableTier>(NEXT_TIER[variable.tier]);
  const [name, setName] = useState("");
  const collection = index.collections.get(collectionId);
  const error =
    name === "" ? undefined : validateName(index, name, collectionId);
  const submit = async () => {
    if (!collection) {
      return;
    }
    const result = await runner.run({
      ops: [
        createAliasOp({
          source: variable.id,
          collection,
          name: name.trim(),
          type: variable.type,
          tier,
        }),
      ],
      dryRun: false,
      label: `Alias ${variable.name}`,
    });
    if (result) {
      ctx.done();
    }
  };
  return (
    <>
      <p className="text-xs text-muted-foreground">
        The new token points at{" "}
        <span className="font-mono">{variable.name}</span> in every mode.
      </p>
      <TextField
        label="Name"
        mono
        placeholder={`e.g. ${NEXT_TIER[variable.tier] === "semantic" ? "action" : "button"}.${leafOf(variable.name)}`}
        value={name}
        error={error}
        onChange={(event) => setName(event.target.value)}
      />
      <SelectField
        label="Collection"
        value={collectionId}
        options={collections.map((c) => ({ value: c.id, label: c.name }))}
        onChange={(event) => setCollectionId(event.target.value)}
      />
      <SelectField
        label="Tier"
        value={tier}
        options={TIERS.map((t) => ({ value: t.tier, label: t.label }))}
        onChange={(event) => setTier(event.target.value as VariableTier)}
      />
      <ErrorNotice error={runner.error} />
      <Actions>
        <Button
          variant="default"
          disabled={runner.pending || name.trim() === "" || !!error}
          onClick={submit}
        >
          Create alias
        </Button>
      </Actions>
    </>
  );
}

// ---- Bind, usages and replace ----

function BindBody({
  variable,
  ctx,
}: {
  variable: Variable;
  ctx: DrawerContext;
}) {
  const { runner } = ctx;
  const targets = ctx.selection.filter((t) =>
    t.accepts.includes(variable.type),
  );
  const [bound, setBound] = useState<string[]>([]);
  if (targets.length === 0) {
    return (
      <Notice tone="info">
        Select a layer with a {typeLabel(variable.type).toLowerCase()} property
        to bind this token.
      </Notice>
    );
  }
  return (
    <>
      <ul className="flex flex-col gap-1">
        {targets.map((target) => {
          const key = `${target.nodeId}:${target.propKey}`;
          const done = bound.includes(key);
          return (
            <li key={key} className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate">
                {target.nodeName} ›{" "}
                <span className="font-mono">{target.propKey}</span>
              </span>
              <Button
                size="xs"
                disabled={runner.pending || done}
                onClick={async () => {
                  const result = await runner.run({
                    ops: [bindOp(target, variable.id)],
                    dryRun: false,
                    label: `Bind ${variable.name}`,
                  });
                  if (result) {
                    setBound((list) => [...list, key]);
                  }
                }}
              >
                {done ? "Bound" : "Bind"}
              </Button>
            </li>
          );
        })}
      </ul>
      <ErrorNotice error={runner.error} />
    </>
  );
}

function useUsages(ctx: DrawerContext, variable: Variable) {
  const [usages, setUsages] = useState<TokenUsage[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const { findUsages } = ctx;
  useEffect(() => {
    let live = true;
    findUsages(variable.id).then(
      (found) => {
        if (live) {
          setUsages(found);
        }
      },
      () => {
        if (live) {
          setFailed(true);
          setUsages([]);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [findUsages, variable.id]);
  return { usages, setUsages, failed };
}

function UsagesBody({
  variable,
  ctx,
}: {
  variable: Variable;
  ctx: DrawerContext;
}) {
  const { index, runner } = ctx;
  const { usages, setUsages, failed } = useUsages(ctx, variable);
  const dependents = directDependents(index, variable.id);
  return (
    <>
      <section aria-label="Tokens" className="flex flex-col gap-1 text-xs">
        <h4 className="font-medium">{plural(dependents.length, "token")}</h4>
        <ul className="flex flex-col gap-0.5">
          {dependents.map(({ variable: dependent, modeIds }) => (
            <li key={dependent.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono">
                {dependent.name}
              </span>
              <span className="text-muted-foreground">
                {modeIds
                  .map((m) => modeName(index, dependent.collectionId, m))
                  .join(", ")}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="Layers" className="flex flex-col gap-1 text-xs">
        <h4 className="font-medium">
          {usages === undefined
            ? "Searching layers…"
            : plural(usages.length, "layer")}
        </h4>
        {failed ? (
          <Notice tone="error" title="Usages couldn't be loaded." />
        ) : null}
        <ul className="flex flex-col gap-0.5">
          {(usages ?? []).map((usage) => (
            <li
              key={`${usage.nodeId}:${usage.propKey}`}
              className="flex items-center gap-2"
            >
              <span className="min-w-0 flex-1 truncate">
                {usage.artboardName} › {usage.nodeName} ›{" "}
                <span className="font-mono">{usage.propKey}</span>
                {usage.instance ? " (instance)" : ""}
              </span>
              <Button
                size="xs"
                variant="ghost"
                disabled={runner.pending}
                aria-label={`Unbind ${usage.propKey} on ${usage.nodeName}`}
                onClick={async () => {
                  const result = await runner.run({
                    ops: [unbindOp(usage.nodeId, usage.propKey)],
                    dryRun: false,
                    label: `Unbind ${variable.name}`,
                  });
                  if (result) {
                    setUsages((list) =>
                      (list ?? []).filter(
                        (u) =>
                          !(
                            u.nodeId === usage.nodeId &&
                            u.propKey === usage.propKey
                          ),
                      ),
                    );
                  }
                }}
              >
                Unbind
              </Button>
            </li>
          ))}
        </ul>
        <p className="text-muted-foreground">
          Unbinding keeps the layer's current value.
        </p>
      </section>
      <ErrorNotice error={runner.error} />
    </>
  );
}

function ReplaceBody({
  variable,
  ctx,
}: {
  variable: Variable;
  ctx: DrawerContext;
}) {
  const { index, runner } = ctx;
  const [to, setTo] = useState<string | undefined>(undefined);
  const target = to ? index.variables.get(to) : undefined;
  const submit = async () => {
    if (!to) {
      return;
    }
    const result = await runner.run({
      ops: [replaceOp(variable.id, to)],
      dryRun: false,
      label: `Replace ${variable.name}`,
    });
    if (result) {
      ctx.done();
    }
  };
  return (
    <>
      <p className="text-xs text-muted-foreground">
        Moves every binding and alias from{" "}
        <span className="font-mono">{variable.name}</span> to another token.
      </p>
      <AliasPicker
        index={index}
        variable={variable}
        selected={to}
        onSelect={setTo}
        label="Replace with"
      />
      <ErrorNotice error={runner.error} />
      <Actions>
        <Button
          variant="default"
          disabled={runner.pending || !target}
          onClick={submit}
        >
          {target ? `Replace with ${target.name}` : "Replace"}
        </Button>
      </Actions>
    </>
  );
}

// ---- Delete ----

function DeleteBody({
  variable,
  ctx,
}: {
  variable: Variable;
  ctx: DrawerContext;
}) {
  const { index, runner } = ctx;
  const { usages } = useUsages(ctx, variable);
  const [replacement, setReplacement] = useState<string | undefined>(undefined);
  const references = useMemo(
    () => referencesTo(index, variable, usages ?? []),
    [index, variable, usages],
  );
  const referenced =
    references.tokenPaths.length > 0 || references.layerPaths.length > 0;
  const blocked = usages === undefined || (referenced && !replacement);
  const submit = async () => {
    const result = await runner.run({
      ops: [deleteOp(variable.id, referenced ? replacement : undefined)],
      dryRun: false,
      label: `Delete ${variable.name}`,
    });
    if (result) {
      ctx.done();
    }
  };
  return (
    <>
      {usages === undefined ? (
        <p className="text-xs text-muted-foreground">
          Checking where it's used…
        </p>
      ) : referenced ? (
        <>
          <Notice
            tone="error"
            title={`${variable.name} is still in use. Pick a replacement to delete it.`}
          >
            <ul className="flex flex-col gap-0.5 font-mono">
              {[...references.tokenPaths, ...references.layerPaths].map(
                (path) => (
                  <li key={path}>{path}</li>
                ),
              )}
            </ul>
          </Notice>
          <AliasPicker
            index={index}
            variable={variable}
            selected={replacement}
            onSelect={setReplacement}
            label="Replacement"
          />
        </>
      ) : (
        <p className="text-xs">
          Nothing uses <span className="font-mono">{variable.name}</span>.
          Deleting it removes{" "}
          <span className="font-mono">{variable.cssName}</span> from the export.
        </p>
      )}
      <ErrorNotice error={runner.error} />
      <Actions>
        <Button
          variant="destructive"
          disabled={runner.pending || blocked}
          onClick={submit}
        >
          {replacement
            ? `Delete and use ${index.variables.get(replacement)?.name ?? "replacement"}`
            : "Delete token"}
        </Button>
      </Actions>
    </>
  );
}

// ---- Create ----

function CreateBody({
  collection,
  ctx,
}: {
  collection: VariableCollection;
  ctx: DrawerContext;
}) {
  const { index, runner } = ctx;
  const [name, setName] = useState("");
  const [type, setType] = useState<VariableType>("color");
  const [tier, setTier] = useState<VariableTier>("primitive");
  const [value, setValue] = useState<Parsed<VariableValue>>({
    ok: true,
    value: defaultValueFor("color"),
  });
  const error =
    name === "" ? undefined : validateName(index, name, collection.id);
  const draftVariable: Variable = {
    id: "var_newtokendraft",
    collectionId: collection.id,
    name: name || "new.token",
    type,
    tier,
    values: {},
    cssName: "",
    description: "",
    revision: 0,
  };
  const submit = async () => {
    if (!value.ok) {
      return;
    }
    const result = await runner.run({
      ops: [
        createVariableOp({
          collection,
          name: name.trim(),
          type,
          tier,
          value: value.value,
        }),
      ],
      dryRun: false,
      label: `Create ${name.trim()}`,
    });
    if (result) {
      ctx.done();
    }
  };
  return (
    <>
      <TextField
        label="Name"
        mono
        placeholder="e.g. action.primary"
        value={name}
        error={error}
        onChange={(event) => setName(event.target.value)}
      />
      <div className="grid grid-cols-2 gap-2">
        <SelectField
          label="Type"
          value={type}
          options={VARIABLE_TYPES.map((t) => ({
            value: t.type,
            label: t.label,
          }))}
          onChange={(event) => {
            const next = event.target.value as VariableType;
            setType(next);
            setValue({ ok: true, value: defaultValueFor(next) });
          }}
        />
        <SelectField
          label="Tier"
          value={tier}
          options={TIERS.map((t) => ({ value: t.tier, label: t.label }))}
          onChange={(event) => setTier(event.target.value as VariableTier)}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Every mode of {collection.name} starts with this value.
      </p>
      <ValueEditor
        key={type}
        index={index}
        variable={draftVariable}
        modeId={collection.defaultModeId}
        initial={defaultValueFor(type)}
        onChange={setValue}
      />
      <ErrorNotice error={runner.error} />
      <Actions>
        <Button
          variant="default"
          disabled={
            runner.pending || name.trim() === "" || !!error || !value.ok
          }
          onClick={submit}
        >
          Create token
        </Button>
      </Actions>
    </>
  );
}

// ---- Collections and modes ----

function NewCollectionBody({ ctx }: { ctx: DrawerContext }) {
  const { runner } = ctx;
  const [name, setName] = useState("");
  const [mode, setMode] = useState("Default");
  const taken = ctx.index.library.collections.some(
    (c) => c.name.toLowerCase() === name.trim().toLowerCase(),
  );
  const submit = async () => {
    const result = await runner.run({
      ops: [createCollectionOp(name.trim(), mode.trim())],
      dryRun: false,
      label: `Create ${name.trim()}`,
    });
    if (result) {
      ctx.done();
    }
  };
  return (
    <>
      <TextField
        label="Collection name"
        value={name}
        error={taken ? "A collection with this name exists." : undefined}
        onChange={(event) => setName(event.target.value)}
      />
      <TextField
        label="First mode"
        value={mode}
        onChange={(event) => setMode(event.target.value)}
      />
      <ErrorNotice error={runner.error} />
      <Actions>
        <Button
          variant="default"
          disabled={
            runner.pending || name.trim() === "" || mode.trim() === "" || taken
          }
          onClick={submit}
        >
          Create collection
        </Button>
      </Actions>
    </>
  );
}

function CollectionBody({
  collection,
  ctx,
}: {
  collection: VariableCollection;
  ctx: DrawerContext;
}) {
  const { index, runner } = ctx;
  const [name, setName] = useState(collection.name);
  const [confirming, setConfirming] = useState(false);
  const count = index.library.variables.filter(
    (v) => v.collectionId === collection.id,
  ).length;
  const rename = async () => {
    const result = await runner.run({
      ops: [renameCollectionOp(collection.id, name.trim())],
      dryRun: false,
      label: `Rename ${collection.name}`,
    });
    if (result) {
      ctx.done();
    }
  };
  const remove = async () => {
    const result = await runner.run({
      ops: [deleteCollectionOp(collection.id)],
      dryRun: false,
      label: `Delete ${collection.name}`,
    });
    if (result) {
      ctx.done();
    }
  };
  return (
    <>
      <TextField
        label="Collection name"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Actions>
        <Button
          variant="default"
          disabled={
            runner.pending ||
            name.trim() === "" ||
            name.trim() === collection.name
          }
          onClick={rename}
        >
          Rename collection
        </Button>
      </Actions>
      <ErrorNotice error={runner.error} />
      <div className="flex flex-col gap-2 border-t border-border pt-3">
        {confirming ? (
          <Notice
            tone="warning"
            title={`Delete ${collection.name} and its ${plural(count, "token")}?`}
          >
            <p>
              Tokens used elsewhere block the delete until they're replaced.
            </p>
          </Notice>
        ) : null}
        <Actions>
          {confirming ? (
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Keep it
            </Button>
          ) : null}
          <Button
            variant="destructive"
            disabled={runner.pending}
            onClick={confirming ? remove : () => setConfirming(true)}
          >
            {confirming ? "Delete collection" : "Delete collection…"}
          </Button>
        </Actions>
      </div>
    </>
  );
}

function NewModeBody({
  collection,
  ctx,
}: {
  collection: VariableCollection;
  ctx: DrawerContext;
}) {
  const { runner } = ctx;
  const [name, setName] = useState("");
  const taken = collection.modes.some(
    (m) => m.name.toLowerCase() === name.trim().toLowerCase(),
  );
  const defaultName =
    collection.modes.find((m) => m.id === collection.defaultModeId)?.name ?? "";
  const submit = async () => {
    const result = await runner.run({
      ops: [addModeOp(collection.id, name.trim())],
      dryRun: false,
      label: `Add ${name.trim()} mode`,
    });
    if (result) {
      ctx.done();
    }
  };
  return (
    <>
      <TextField
        label="Mode name"
        placeholder="e.g. Dark"
        value={name}
        error={taken ? `${collection.name} already has this mode.` : undefined}
        onChange={(event) => setName(event.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        Every token starts with its {defaultName} value in the new mode.
      </p>
      <ErrorNotice error={runner.error} />
      <Actions>
        <Button
          variant="default"
          disabled={runner.pending || name.trim() === "" || taken}
          onClick={submit}
        >
          Add mode
        </Button>
      </Actions>
    </>
  );
}

function ModeBody({
  collection,
  modeId,
  ctx,
}: {
  collection: VariableCollection;
  modeId: ModeId;
  ctx: DrawerContext;
}) {
  const { runner } = ctx;
  const mode = collection.modes.find((m) => m.id === modeId);
  const [name, setName] = useState(mode?.name ?? "");
  if (!mode) {
    return <Notice tone="info">This mode no longer exists.</Notice>;
  }
  const isDefault = collection.defaultModeId === modeId;
  const send = async (op: Op, label: string) => {
    const result = await runner.run({ ops: [op], dryRun: false, label });
    if (result) {
      ctx.done();
    }
  };
  return (
    <>
      <TextField
        label="Mode name"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Actions>
        <Button
          variant="default"
          disabled={
            runner.pending || name.trim() === "" || name.trim() === mode.name
          }
          onClick={() =>
            send(
              renameModeOp(collection.id, modeId, name.trim()),
              `Rename ${mode.name} mode`,
            )
          }
        >
          Rename mode
        </Button>
      </Actions>
      <div className="flex flex-col gap-2 border-t border-border pt-3 text-xs">
        {isDefault ? (
          <p className="flex items-center gap-2">
            <Badge>Default</Badge> New tokens and artboards start in this mode.
          </p>
        ) : (
          <Actions>
            <Button
              disabled={runner.pending}
              onClick={() =>
                send(
                  setDefaultModeOp(collection.id, modeId),
                  `Make ${mode.name} the default`,
                )
              }
            >
              Make default
            </Button>
          </Actions>
        )}
        <Actions>
          <Button
            variant="destructive"
            disabled={
              runner.pending || isDefault || collection.modes.length < 2
            }
            onClick={() =>
              send(
                removeModeOp(collection.id, modeId),
                `Remove ${mode.name} mode`,
              )
            }
          >
            Remove mode
          </Button>
        </Actions>
        {isDefault ? (
          <p className="text-muted-foreground">
            Make another mode the default before removing this one.
          </p>
        ) : null}
      </div>
      <ErrorNotice error={runner.error} />
    </>
  );
}
