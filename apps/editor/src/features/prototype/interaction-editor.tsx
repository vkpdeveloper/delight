// The form for one interaction: what people do, what happens, where it
// goes and how it moves. Each pick saves at once; typed fields save on
// Enter or when you leave them, and only when what they say is complete.

import {
  ACTION_KINDS,
  type Action,
  type ActionKind,
  type Interaction,
  isAllowedUrl,
  isDirectional,
  isValidShortcut,
  MAX_DELAY_MS,
  MAX_DURATION_MS,
  MAX_INTENT_CHARS,
  type Node,
  type NodeId,
  type ScalarValue,
  TRIGGER_KINDS,
  type Transition,
  type TriggerKind,
} from "@delight/protocol";
import { ChevronsUpDown } from "lucide-react";
import type { ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import {
  CheckboxField,
  Field,
  fieldClass,
  SelectField,
  TextField,
} from "@/features/inspector/ui/controls";
import { cn } from "@/lib/utils";
import {
  ACTION_LABELS,
  type ActionContext,
  ANIMATION_LABELS,
  actionOf,
  actionTransition,
  defaultValueFor,
  EASING_LABELS,
  EDGE_LABELS,
  instanceTargets,
  overlayDefaultTransition,
  POSITION_LABELS,
  type ScreenGroup,
  type SettableName,
  setTransition,
  settableNames,
  TRIGGER_LABELS,
  takesTransition,
  toggleableNames,
  triggerOf,
} from "./edit";
import { defaultBackdrop, definitionOf, newTransition } from "./model";

export interface InteractionEditorProps {
  interaction: Interaction;
  context: ActionContext;
  /** Screens grouped by page, for the destination picker. */
  groups: readonly ScreenGroup[];
  /** Unique within the page, for field ids. */
  idPrefix: string;
  /** A complete interaction to save. */
  onChange: (next: Interaction) => void;
}

/** A layer and how deep it sits, in the order the layers panel shows. */
interface LayerOption {
  id: NodeId;
  label: string;
}

/** Layers in tree order, indented by depth, for a layer picker. */
export function layerOptions(nodes: readonly Node[]): LayerOption[] {
  const children = new Map<string | undefined, Node[]>();
  const ids = new Set(nodes.map((node) => node.id));
  for (const node of nodes) {
    const parent =
      node.parentId && ids.has(node.parentId) ? node.parentId : undefined;
    const list = children.get(parent) ?? [];
    list.push(node);
    children.set(parent, list);
  }
  for (const list of children.values()) {
    list.sort((a, b) =>
      a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : 1,
    );
  }
  const out: LayerOption[] = [];
  const visit = (parent: string | undefined, depth: number) => {
    for (const node of children.get(parent) ?? []) {
      out.push({
        id: node.id,
        label: `${"\u00a0\u00a0".repeat(depth)}${node.name}`,
      });
      visit(node.id, depth + 1);
    }
  };
  visit(undefined, 0);
  return out;
}

const NONE = "none";

function NativeSelect({
  id,
  label,
  value,
  placeholder,
  children,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  /** Shown, and not pickable, when `value` is not one of the options. */
  placeholder?: string;
  children: ReactNode;
  onChange: (value: string) => void;
}) {
  return (
    <div className="relative min-w-0">
      <select
        id={id}
        aria-label={label}
        value={value}
        className={cn(fieldClass, "appearance-none truncate pr-6")}
        onChange={(event) => {
          if (event.target.value !== "") onChange(event.target.value);
        }}
      >
        {placeholder !== undefined ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {children}
      </select>
      <Icon
        icon={ChevronsUpDown}
        className="pointer-events-none absolute top-1/2 right-1.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}

function wholeMs(text: string, max: number): number | undefined {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return value <= max ? value : undefined;
}

export function InteractionEditor({
  interaction,
  context,
  groups,
  idPrefix,
  onChange,
}: InteractionEditorProps) {
  const { trigger, action } = interaction;
  const id = (part: string) => `${idPrefix}-${part}`;
  const setAction = (next: Action) =>
    onChange({ ...interaction, action: next });

  const triggerChoices = TRIGGER_KINDS.map((kind) => ({
    value: kind,
    label: TRIGGER_LABELS[kind],
  }));
  // Only actions something on this screen can take, and always the current.
  const actionChoices = ACTION_KINDS.filter(
    (kind) => kind === action.kind || actionOf(kind, context) !== undefined,
  ).map((kind) => ({ value: kind, label: ACTION_LABELS[kind] }));

  return (
    <div
      className="flex min-w-0 flex-col gap-2 rounded-md bg-muted/40 p-2"
      data-interaction-editor=""
    >
      <div className="grid min-w-0 grid-cols-2 gap-2">
        <Field label="When" htmlFor={id("trigger")}>
          <SelectField
            id={id("trigger")}
            label="When"
            value={trigger.kind}
            options={triggerChoices}
            onChange={(value) =>
              onChange({
                ...interaction,
                trigger: triggerOf(value as TriggerKind, trigger),
              })
            }
          />
        </Field>
        {trigger.kind === "keyDown" ? (
          <Field label="Key" htmlFor={id("shortcut")}>
            <TextField
              id={id("shortcut")}
              label="Key"
              value={trigger.shortcut}
              mono
              validate={(text) =>
                isValidShortcut(text.trim())
                  ? undefined
                  : "Write a key such as Escape or k, or Mod+K."
              }
              onCommit={(text) =>
                onChange({
                  ...interaction,
                  trigger: { kind: "keyDown", shortcut: text.trim() },
                })
              }
            />
          </Field>
        ) : trigger.kind === "afterDelay" ? (
          <Field label="Wait (ms)" htmlFor={id("delay")}>
            <TextField
              id={id("delay")}
              label="Wait in milliseconds"
              value={String(trigger.delayMs)}
              validate={(text) =>
                wholeMs(text, MAX_DELAY_MS) === undefined
                  ? `A whole number up to ${MAX_DELAY_MS}.`
                  : undefined
              }
              onCommit={(text) => {
                const delayMs = wholeMs(text, MAX_DELAY_MS);
                if (delayMs === undefined) return;
                onChange({
                  ...interaction,
                  trigger: { kind: "afterDelay", delayMs },
                });
              }}
            />
          </Field>
        ) : (
          <div />
        )}
      </div>

      <Field label="Do" htmlFor={id("action")}>
        <SelectField
          id={id("action")}
          label="Do"
          value={action.kind}
          options={actionChoices}
          onChange={(value) => {
            const next = actionOf(value as ActionKind, context, action);
            if (next) setAction(next);
          }}
        />
      </Field>

      <ActionFields
        action={action}
        context={context}
        groups={groups}
        id={id}
        onChange={setAction}
      />

      {takesTransition(action) ? (
        <TransitionFields action={action} id={id} onChange={setAction} />
      ) : null}

      <Field label="Means" htmlFor={id("intent")}>
        <TextField
          id={id("intent")}
          label="What it means"
          value={interaction.intent ?? ""}
          placeholder="Such as: pays for the order"
          validate={(text) =>
            [...text.trim()].length > MAX_INTENT_CHARS
              ? `Keep it to ${MAX_INTENT_CHARS} characters.`
              : undefined
          }
          onCommit={(text) => {
            const intent = text.trim();
            const { intent: _old, ...rest } = interaction;
            onChange(intent === "" ? rest : { ...rest, intent });
          }}
        />
      </Field>
    </div>
  );
}

function ActionFields({
  action,
  context,
  groups,
  id,
  onChange,
}: {
  action: Action;
  context: ActionContext;
  groups: readonly ScreenGroup[];
  id: (part: string) => string;
  onChange: (next: Action) => void;
}) {
  switch (action.kind) {
    case "navigate":
    case "openOverlay":
    case "swapOverlay": {
      const known = groups.some((group) =>
        group.screens.some((screen) => screen.id === action.artboardId),
      );
      return (
        <>
          <Field label="Screen" htmlFor={id("screen")}>
            <NativeSelect
              id={id("screen")}
              label="Screen"
              value={known ? action.artboardId : ""}
              placeholder={known ? undefined : "A missing screen"}
              onChange={(artboardId) => onChange({ ...action, artboardId })}
            >
              {groups.map((group) => (
                <optgroup key={group.pageId} label={group.pageName}>
                  {group.screens.map((screen) => (
                    <option key={screen.id} value={screen.id}>
                      {screen.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </NativeSelect>
          </Field>
          {action.kind === "openOverlay" ? (
            <OverlayFields action={action} id={id} onChange={onChange} />
          ) : null}
        </>
      );
    }
    case "scrollTo":
    case "show":
    case "hide":
    case "toggleVisibility": {
      const options = layerOptions(context.layers);
      const known = options.some((option) => option.id === action.nodeId);
      return (
        <Field label="Layer" htmlFor={id("layer")}>
          <NativeSelect
            id={id("layer")}
            label="Layer"
            value={known ? action.nodeId : ""}
            placeholder={known ? undefined : "A missing layer"}
            onChange={(nodeId) => onChange({ ...action, nodeId })}
          >
            {options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.id === context.node.id
                  ? `${option.label} (this layer)`
                  : option.label}
              </option>
            ))}
          </NativeSelect>
        </Field>
      );
    }
    case "openUrl":
      return (
        <Field label="Address" htmlFor={id("url")}>
          <TextField
            id={id("url")}
            label="Address"
            value={action.url}
            mono
            validate={(text) =>
              isAllowedUrl(text.trim())
                ? undefined
                : "Use a full https://, http://, mailto: or tel: address."
            }
            onCommit={(text) => onChange({ kind: "openUrl", url: text.trim() })}
          />
        </Field>
      );
    case "set":
    case "toggle":
      return (
        <InstanceFields
          action={action}
          context={context}
          id={id}
          onChange={onChange}
        />
      );
    default:
      return null;
  }
}

function OverlayFields({
  action,
  id,
  onChange,
}: {
  action: Extract<Action, { kind: "openOverlay" }>;
  id: (part: string) => string;
  onChange: (next: Action) => void;
}) {
  const positions = (
    Object.keys(POSITION_LABELS) as (keyof typeof POSITION_LABELS)[]
  ).map((value) => ({ value, label: POSITION_LABELS[value] }));
  const backdrop = action.backdrop ?? defaultBackdrop(action.position);
  const closes = action.closeOnOutsideClick ?? true;
  return (
    <>
      <Field label="Place" htmlFor={id("position")}>
        <SelectField
          id={id("position")}
          label="Place"
          value={action.position}
          options={positions}
          onChange={(value) => {
            const position = value as typeof action.position;
            // A left-out backdrop follows the new place's default.
            onChange({ ...action, position });
          }}
        />
      </Field>
      <CheckboxField
        id={id("backdrop")}
        label="Dim the screen behind"
        checked={backdrop}
        onChange={(checked) => {
          const { backdrop: _old, ...rest } = action;
          onChange(
            checked === defaultBackdrop(action.position)
              ? rest
              : { ...rest, backdrop: checked },
          );
        }}
      />
      <CheckboxField
        id={id("outside")}
        label="Close on a click outside"
        checked={closes}
        onChange={(checked) => {
          const { closeOnOutsideClick: _old, ...rest } = action;
          onChange(checked ? rest : { ...rest, closeOnOutsideClick: false });
        }}
      />
    </>
  );
}

function InstanceFields({
  action,
  context,
  id,
  onChange,
}: {
  action: Extract<Action, { kind: "set" | "toggle" }>;
  context: ActionContext;
  id: (part: string) => string;
  onChange: (next: Action) => void;
}) {
  const toggle = action.kind === "toggle";
  const setting = action.kind === "set" ? action : undefined;
  const targetId = action.nodeId ?? context.node.id;
  const candidates = instanceTargets(
    context.layers.some((layer) => layer.id === context.node.id)
      ? context.layers
      : [context.node, ...context.layers],
    context.library,
    toggle,
  );
  const target =
    candidates.find((node) => node.id === targetId) ??
    context.layers.find((node) => node.id === targetId);
  const definition = target ? definitionOf(context.library, target) : undefined;
  const names = toggle
    ? toggleableNames(definition)
    : settableNames(definition);
  const entry = names.find((item) => item.name === action.name);
  const known = candidates.some((node) => node.id === targetId);

  const pickTarget = (nodeId: string) => {
    const node = candidates.find((item) => item.id === nodeId);
    if (!node) return;
    const next = toggle
      ? toggleableNames(definitionOf(context.library, node))
      : settableNames(definitionOf(context.library, node));
    const first = next.find((item) => item.name === action.name) ?? next[0];
    if (!first) return;
    onChange(
      instanceAction(
        action.kind,
        nodeId === context.node.id ? undefined : nodeId,
        first,
        setting && first.name === setting.name ? setting.value : undefined,
      ),
    );
  };

  return (
    <>
      <Field label="Layer" htmlFor={id("target")}>
        <NativeSelect
          id={id("target")}
          label="Layer"
          value={known ? targetId : ""}
          placeholder={known ? undefined : "A missing layer"}
          onChange={pickTarget}
        >
          {candidates.map((node) => (
            <option key={node.id} value={node.id}>
              {node.id === context.node.id
                ? `${node.name} (this layer)`
                : node.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <div className="grid min-w-0 grid-cols-2 gap-2">
        <Field label={toggle ? "Flip" : "Change"} htmlFor={id("name")}>
          <NativeSelect
            id={id("name")}
            label={toggle ? "Flip" : "Change"}
            value={entry ? entry.name : ""}
            placeholder={entry ? undefined : action.name || "Pick one"}
            onChange={(name) => {
              const picked = names.find((item) => item.name === name);
              if (!picked) return;
              onChange(instanceAction(action.kind, action.nodeId, picked));
            }}
          >
            {names.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {setting && entry ? (
          <ValueField
            entry={entry}
            value={setting.value}
            id={id("value")}
            onChange={(value) => onChange({ ...setting, value })}
          />
        ) : (
          <div />
        )}
      </div>
    </>
  );
}

function instanceAction(
  kind: "set" | "toggle",
  nodeId: NodeId | undefined,
  entry: SettableName,
  value?: ScalarValue,
): Action {
  const on = nodeId ? { nodeId } : {};
  if (kind === "toggle") return { kind: "toggle", name: entry.name, ...on };
  return {
    kind: "set",
    name: entry.name,
    value: value ?? defaultValueFor(entry),
    ...on,
  };
}

function ValueField({
  entry,
  value,
  id,
  onChange,
}: {
  entry: SettableName;
  value: ScalarValue;
  id: string;
  onChange: (value: ScalarValue) => void;
}) {
  if (entry.options.length > 0 || entry.type === "boolean") {
    const options =
      entry.type === "boolean" ? ["true", "false"] : entry.options;
    const shown = String(value);
    return (
      <Field label="To" htmlFor={id}>
        <NativeSelect
          id={id}
          label="To"
          value={options.includes(shown) ? shown : ""}
          placeholder={options.includes(shown) ? undefined : shown}
          onChange={(next) =>
            onChange(entry.type === "boolean" ? next === "true" : next)
          }
        >
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </NativeSelect>
      </Field>
    );
  }
  const number = entry.type === "number";
  return (
    <Field label="To" htmlFor={id}>
      <TextField
        id={id}
        label="To"
        value={String(value)}
        validate={(text) =>
          number && !Number.isFinite(Number(text.trim()))
            ? "A number."
            : undefined
        }
        onCommit={(text) => onChange(number ? Number(text.trim()) : text)}
      />
    </Field>
  );
}

function TransitionFields({
  action,
  id,
  onChange,
}: {
  action: Action;
  id: (part: string) => string;
  onChange: (next: Action) => void;
}) {
  const transition = actionTransition(action);
  const fallback = overlayDefaultTransition(action);
  const animations = [
    {
      value: NONE,
      label: fallback
        ? `Default (${ANIMATION_LABELS[fallback.animation].toLowerCase()})`
        : "Instant",
    },
    ...(Object.keys(ANIMATION_LABELS) as Transition["animation"][]).map(
      (value) => ({ value, label: ANIMATION_LABELS[value] }),
    ),
  ];
  const update = (next: Transition | undefined) =>
    onChange(setTransition(action, next));

  return (
    <>
      <div className="grid min-w-0 grid-cols-2 gap-2">
        <Field label="Animation" htmlFor={id("animation")}>
          <SelectField
            id={id("animation")}
            label="Animation"
            value={transition?.animation ?? NONE}
            options={animations}
            onChange={(value) => {
              if (value === NONE) {
                update(undefined);
                return;
              }
              const animation = value as Transition["animation"];
              const fresh = newTransition(animation);
              update(
                transition
                  ? {
                      ...transition,
                      animation,
                      from: isDirectional(animation)
                        ? (transition.from ?? fresh.from)
                        : undefined,
                    }
                  : fresh,
              );
            }}
          />
        </Field>
        {transition && isDirectional(transition.animation) ? (
          <Field label="Direction" htmlFor={id("from")}>
            <SelectField
              id={id("from")}
              label="Direction"
              value={transition.from ?? "right"}
              options={(
                Object.keys(EDGE_LABELS) as NonNullable<Transition["from"]>[]
              ).map((value) => ({ value, label: EDGE_LABELS[value] }))}
              onChange={(value) =>
                update({
                  ...transition,
                  from: value as NonNullable<Transition["from"]>,
                })
              }
            />
          </Field>
        ) : (
          <div />
        )}
      </div>
      {transition ? (
        <div className="grid min-w-0 grid-cols-2 gap-2">
          <Field label="Duration (ms)" htmlFor={id("duration")}>
            <TextField
              id={id("duration")}
              label="Duration in milliseconds"
              value={String(transition.durationMs)}
              validate={(text) =>
                wholeMs(text, MAX_DURATION_MS) === undefined
                  ? `A whole number up to ${MAX_DURATION_MS}.`
                  : undefined
              }
              onCommit={(text) => {
                const durationMs = wholeMs(text, MAX_DURATION_MS);
                if (durationMs !== undefined)
                  update({ ...transition, durationMs });
              }}
            />
          </Field>
          <Field label="Easing" htmlFor={id("easing")}>
            <SelectField
              id={id("easing")}
              label="Easing"
              value={transition.easing}
              options={(
                Object.keys(EASING_LABELS) as Transition["easing"][]
              ).map((value) => ({ value, label: EASING_LABELS[value] }))}
              onChange={(value) =>
                update({ ...transition, easing: value as Transition["easing"] })
              }
            />
          </Field>
        </div>
      ) : null}
    </>
  );
}
