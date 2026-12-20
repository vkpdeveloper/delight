import {
  ALLOWED_TAGS,
  type ComponentDefinition,
  type Node,
  type PropValue,
  type ScalarValue,
} from "@delight/protocol";
import { createElement, type ReactNode, useContext } from "react";
import { cn } from "@/lib/utils";
import { nodeClasses } from "./classes";
import { componentKind, trustedComponent } from "./components";
import {
  type NodeAttributes,
  RenderContext,
  type RenderEnvironment,
} from "./render-context";
import { resolveVariable } from "./tokens";
import { childrenBySlot, type TreeNode } from "./tree";

/** Tags that take no children; a frame never renders as one. */
const VOID_TAGS = new Set(["img", "br", "hr", "input"]);
/** Tags a text node may render as. */
const TEXT_TAGS = new Set([
  "p",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "label",
  "strong",
  "em",
  "small",
  "li",
  "figcaption",
  "th",
  "td",
]);

function useEnvironment(): RenderEnvironment {
  const environment = useContext(RenderContext);
  if (!environment) throw new Error("RenderNode needs a RenderContext.");
  return environment;
}

function stringProp(node: Node, key: string): string | undefined {
  const value = node.props[key];
  return value?.kind === "string" ? value.value : undefined;
}

/** The node's tag if the design names an allowed one. */
function chosenTag(node: Node, fallback: string, allowed?: Set<string>) {
  const tag = stringProp(node, "tag");
  if (!tag || !ALLOWED_TAGS.includes(tag) || VOID_TAGS.has(tag)) {
    return fallback;
  }
  if (allowed && !allowed.has(tag)) return fallback;
  return tag;
}

/** A text value, following a string token in the current modes. */
function textOf(
  value: PropValue | undefined,
  environment: RenderEnvironment,
): string {
  if (!value) return "";
  if (value.kind === "string") return value.value;
  if (value.kind === "token") {
    const resolved = resolveVariable(
      environment.library,
      value.variableId,
      environment.modes,
    );
    return resolved?.kind === "string" ? resolved.value : "";
  }
  return "";
}

/** The attributes that tie a rendered element back to its node. */
export function nodeAttributes(
  node: Node,
  environment: RenderEnvironment,
): NodeAttributes {
  const attributes: NodeAttributes = {
    "data-node-id": node.id,
    "data-name": node.name,
  };
  if (environment.mode === "edit" && environment.selection.has(node.id)) {
    attributes["data-delight-selected"] = "";
  }
  if (environment.mode === "preview" && environment.hotspots?.has(node.id)) {
    attributes["data-prototype-hotspot"] = "";
    if (!reachesFocusOnItsOwn(node, environment)) {
      attributes.tabIndex = 0;
      attributes.role = "button";
    }
  }
  return attributes;
}

/** Component kinds whose renderer draws a control a keyboard can reach. */
const FOCUSABLE_KINDS = new Set(["button", "input", "textarea", "checkbox"]);

/** Whether a layer draws as something a keyboard can already reach. */
function reachesFocusOnItsOwn(
  node: Node,
  environment: RenderEnvironment,
): boolean {
  if (node.kind !== "instance" || !node.instance) return false;
  const componentId = node.instance.componentId;
  const definition = environment.library.components.find(
    (item) => item.id === componentId,
  );
  return definition ? FOCUSABLE_KINDS.has(componentKind(definition)) : false;
}

interface RenderNodeProps {
  item: TreeNode;
  parent?: Node;
}

/** Renders one node and its visible children as real elements. */
export function RenderNode({ item, parent }: RenderNodeProps) {
  const environment = useEnvironment();
  const { node, children } = item;
  const className = cn(
    nodeClasses(node, {
      library: environment.library,
      parent: parent
        ? {
            layout: stringProp(parent, "layout"),
            direction: stringProp(parent, "direction"),
          }
        : undefined,
      hasAbsoluteChild: children.some(
        (child) =>
          child.node.props.position?.kind === "string" &&
          child.node.props.position.value === "absolute",
      ),
    }),
  );
  const attributes = nodeAttributes(node, environment);
  const ariaLabel = stringProp(node, "ariaLabel");
  const rendered = children.map((child) => (
    <RenderNode key={child.node.id} item={child} parent={node} />
  ));

  switch (node.kind) {
    case "text": {
      const tag = chosenTag(node, "p", TEXT_TAGS);
      return createElement(
        tag,
        { ...attributes, className, "aria-label": ariaLabel },
        textOf(node.props.content, environment),
      );
    }
    case "image":
      return (
        <ImageNode
          node={node}
          className={className}
          attributes={attributes}
          environment={environment}
        />
      );
    case "instance":
      return (
        <InstanceNode node={node} className={className}>
          {children}
        </InstanceNode>
      );
    default: {
      const tag = chosenTag(node, "div");
      return createElement(
        tag,
        { ...attributes, className, "aria-label": ariaLabel },
        rendered,
      );
    }
  }
}

interface ImageNodeProps {
  node: Node;
  className: string;
  attributes: NodeAttributes;
  environment: RenderEnvironment;
}

function ImageNode({
  node,
  className,
  attributes,
  environment,
}: ImageNodeProps) {
  const assetId = node.props.assetId;
  const url =
    assetId?.kind === "string"
      ? environment.assetUrl?.(assetId.value)
      : undefined;
  const alt = stringProp(node, "alt") ?? "";
  if (url) {
    return <img {...attributes} className={className} src={url} alt={alt} />;
  }
  return (
    <div
      {...attributes}
      className={cn(
        "bg-[repeating-linear-gradient(45deg,#e5e5e5_0_8px,#f5f5f5_8px_16px)]",
        className,
      )}
    >
      {alt ? <span className="sr-only">{alt}</span> : null}
    </div>
  );
}

/** The classes a linked instance starts from: base, then chosen variants. */
export function definitionClasses(
  definition: ComponentDefinition,
  chosen: Readonly<Record<string, string>>,
): string {
  const parts = [definition.baseClasses];
  for (const axis of definition.variants) {
    const name = chosen[axis.name] ?? axis.defaultOption;
    const option =
      axis.options.find((item) => item.name === name) ??
      axis.options.find((item) => item.name === axis.defaultOption);
    if (option) parts.push(option.classes);
  }
  return cn(parts);
}

/** Declared property defaults with the instance's own values on top. */
export function instanceProps(
  definition: ComponentDefinition,
  values: Readonly<Record<string, ScalarValue>>,
): Record<string, ScalarValue> {
  const props: Record<string, ScalarValue> = {};
  for (const property of definition.properties) {
    if (property.defaultValue !== undefined) {
      props[property.name] = property.defaultValue;
    }
  }
  for (const [name, value] of Object.entries(values)) props[name] = value;
  return props;
}

interface InstanceNodeProps {
  node: Node;
  className: string;
  children: readonly TreeNode[];
}

function InstanceNode({ node, className, children }: InstanceNodeProps) {
  const environment = useEnvironment();
  const attributes = nodeAttributes(node, environment);
  const definition = node.instance
    ? environment.library.components.find(
        (item) => item.id === node.instance?.componentId,
      )
    : undefined;
  if (!node.instance || !definition) {
    return (
      <div
        {...attributes}
        className={cn(
          "rounded-md border border-dashed border-current p-2 text-xs opacity-60",
          className,
        )}
      >
        Missing component
      </div>
    );
  }
  const slots = new Map<string, ReactNode>();
  for (const [slot, items] of childrenBySlot(children)) {
    slots.set(
      slot,
      items.map((child) => (
        <RenderNode key={child.node.id} item={child} parent={node} />
      )),
    );
  }
  const Component = trustedComponent(definition);
  return (
    <Component
      node={node}
      definition={definition}
      className={cn(
        definitionClasses(definition, node.instance.variants),
        className,
      )}
      props={instanceProps(definition, node.instance.props)}
      slots={slots}
      attributes={attributes}
      interactive={environment.mode === "preview"}
    />
  );
}
