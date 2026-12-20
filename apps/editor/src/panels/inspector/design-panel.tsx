import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Plus,
  RotateCcw,
} from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Section } from "@/components/ui/section";
import { Select } from "@/components/ui/select";
import { Tip } from "@/components/ui/tooltip";
import type { ArtboardSummary, LayerNode, ShellData } from "@/data/model";
import { findNode } from "@/data/stand-in";
import { ChangedBy } from "@/panels/inspector/changed-by";
import { useEditor, useEditorState } from "@/shell/context";
import { ComponentGlyph } from "@/shell/glyphs";

/**
 * The Design tab. Its sections follow the selection: geometry and layout
 * for artboards and frames, type for text, and properties, variants and
 * Reset for component instances. Values are stand-ins until the document
 * model is wired up.
 */
export function DesignPanel() {
  const { data } = useEditor();
  const selection = useEditorState((s) => s.selection);

  if (selection.length === 0) return <PageDesign />;
  if (selection.length > 1) {
    return (
      <p className="px-4 py-6 text-center text-muted-foreground text-xs">
        {selection.length} layers selected
      </p>
    );
  }

  const id = selection[0] ?? "";
  const found = findNode(data, id);
  if (!found) return <PageDesign />;

  return (
    <ScrollArea className="h-full">
      <NodeDesign
        key={id}
        data={data}
        node={found.node}
        artboard={found.artboard}
      />
    </ScrollArea>
  );
}

function PageDesign() {
  return (
    <ScrollArea className="h-full">
      <Section title="Page">
        <TokenChip token="canvas" value="#F1F0EC" />
      </Section>
      <p className="px-4 py-6 text-center text-muted-foreground text-xs">
        Select a layer to see its properties.
      </p>
    </ScrollArea>
  );
}

function NodeDesign({
  data,
  node,
  artboard,
}: {
  data: ShellData;
  node: LayerNode;
  artboard: ArtboardSummary;
}) {
  const isBox =
    node.kind === "artboard" || node.kind === "frame" || node.kind === "group";
  const geometry =
    node.kind === "artboard"
      ? artboard
      : { x: 24, y: 24, width: 320, height: node.kind === "text" ? 20 : 120 };

  return (
    <>
      <div className="flex h-10 items-center gap-2 border-b px-3">
        <span className="truncate font-medium text-sm">{node.name}</span>
        {/* A layer named after its kind shows the kind only once. */}
        {node.name.toLowerCase().startsWith(node.kind) ? null : (
          <span className="ml-auto shrink-0 text-2xs text-muted-foreground capitalize">
            {node.kind}
          </span>
        )}
      </div>
      {node.kind === "instance" ? (
        <InstanceSection data={data} node={node} />
      ) : null}
      <Section title="Layout">
        <div className="grid grid-cols-2 gap-2">
          <Field
            label="X position"
            prefix="X"
            defaultValue={geometry.x}
            inputMode="decimal"
          />
          <Field
            label="Y position"
            prefix="Y"
            defaultValue={geometry.y}
            inputMode="decimal"
          />
          <Field
            label="Width"
            prefix="W"
            defaultValue={geometry.width}
            inputMode="decimal"
          />
          <Field
            label="Height"
            prefix="H"
            defaultValue={geometry.height}
            inputMode="decimal"
          />
        </div>
        <SizingRow />
      </Section>
      {isBox ? <AutoLayoutSection /> : null}
      {node.kind === "text" ? <TextSection /> : null}
      <Section title="Appearance">
        <div className="grid grid-cols-2 gap-2">
          <Field
            label="Opacity"
            prefix="%"
            defaultValue={100}
            inputMode="decimal"
          />
          <Field
            label="Corner radius"
            prefix="R"
            defaultValue={isBox ? 12 : 0}
            inputMode="decimal"
          />
        </div>
      </Section>
      <Section
        title="Fill"
        actions={<IconButton label="Add fill" icon={Plus} className="size-6" />}
      >
        <TokenChip
          token={node.kind === "text" ? "foreground" : "surface"}
          value={node.kind === "text" ? "#1C1B19" : "#FFFFFF"}
        />
      </Section>
      <Section
        title="Stroke"
        defaultOpen={false}
        actions={
          <IconButton label="Add stroke" icon={Plus} className="size-6" />
        }
      >
        <TokenChip token="border" value="#E6E4DF" />
      </Section>
      <Section
        title="Effects"
        defaultOpen={false}
        actions={
          <IconButton label="Add effect" icon={Plus} className="size-6" />
        }
      >
        <p className="text-muted-foreground text-xs">No effects.</p>
      </Section>
      <Section title="Export" defaultOpen={false}>
        <Button variant="secondary" className="w-full">
          Export {node.name}
        </Button>
      </Section>
      <ChangedBy data={data} nodeId={node.id} />
    </>
  );
}

const SIZING = [
  { value: "fixed", label: "Fixed" },
  { value: "hug", label: "Fit content" },
  { value: "fill", label: "Fill" },
] as const;

type Sizing = (typeof SIZING)[number]["value"];

function SizingRow() {
  const [width, setWidth] = useState<Sizing>("fixed");
  const [height, setHeight] = useState<Sizing>("hug");
  return (
    <div className="grid grid-cols-2 gap-2">
      <Select<Sizing>
        label="Width sizing"
        value={width}
        options={SIZING}
        onValueChange={(next) => setWidth(next)}
      />
      <Select<Sizing>
        label="Height sizing"
        value={height}
        options={SIZING}
        onValueChange={(next) => setHeight(next)}
      />
    </div>
  );
}

function AutoLayoutSection() {
  const [direction, setDirection] = useState("vertical");
  return (
    <Section title="Auto layout">
      <div className="flex items-center gap-2">
        <ToggleGroup
          aria-label="Direction"
          value={[direction]}
          onValueChange={(value) => {
            if (value[0]) setDirection(value[0]);
          }}
          className="flex h-7 rounded-md bg-segment p-0.5"
        >
          <Tip label="Vertical">
            <Toggle
              value="vertical"
              aria-label="Vertical"
              className="flex w-8 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:focus-ring data-pressed:bg-raised data-pressed:text-foreground data-pressed:shadow-raised"
            >
              <Icon icon={ArrowDown} className="size-3.5" />
            </Toggle>
          </Tip>
          <Tip label="Horizontal">
            <Toggle
              value="horizontal"
              aria-label="Horizontal"
              className="flex w-8 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:focus-ring data-pressed:bg-raised data-pressed:text-foreground data-pressed:shadow-raised"
            >
              <Icon icon={ArrowRight} className="size-3.5" />
            </Toggle>
          </Tip>
        </ToggleGroup>
        <Field
          label="Gap"
          prefix="G"
          defaultValue={16}
          inputMode="decimal"
          className="flex-1"
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field
          label="Horizontal padding"
          prefix="↔"
          defaultValue={24}
          inputMode="decimal"
        />
        <Field
          label="Vertical padding"
          prefix="↕"
          defaultValue={24}
          inputMode="decimal"
        />
      </div>
    </Section>
  );
}

const FONT_WEIGHTS = [
  { value: "400", label: "Regular" },
  { value: "500", label: "Medium" },
  { value: "600", label: "Semibold" },
] as const;

type FontWeight = (typeof FONT_WEIGHTS)[number]["value"];

function TextSection() {
  const [weight, setWeight] = useState<FontWeight>("500");
  return (
    <Section title="Text">
      <TokenChip token="heading-sm" value="Inter 16 / 24" />
      <div className="grid grid-cols-2 gap-2">
        <Select<FontWeight>
          label="Font weight"
          value={weight}
          options={FONT_WEIGHTS}
          onValueChange={(next) => setWeight(next)}
        />
        <Field
          label="Font size"
          prefix="S"
          defaultValue={16}
          inputMode="decimal"
        />
      </div>
    </Section>
  );
}

function InstanceSection({ data, node }: { data: ShellData; node: LayerNode }) {
  const { actions } = useEditor();
  const component = data.components.find((c) => c.id === node.componentId);
  const variants = (component?.variants ?? ["default"]).map((variant) => ({
    value: variant,
    label: variant,
  }));
  const [variant, setVariant] = useState(variants[0]?.value ?? "default");

  return (
    <Section title="Component">
      <div className="flex items-center gap-2">
        <ComponentGlyph outline className="text-iris" />
        <span className="min-w-0 flex-1 truncate text-sm">
          {component?.name ?? "Unknown component"}
        </span>
        <IconButton
          label="Go to main component"
          icon={ArrowUpRight}
          className="size-6"
          onClick={() => actions.showLeft("library")}
        />
      </div>
      <Select
        label="Variant"
        value={variant}
        options={variants}
        onValueChange={setVariant}
      />
      <Field label="Label text" prefix="T" defaultValue={node.name} />
      <Button
        variant="ghost"
        size="xs"
        className="self-start text-muted-foreground"
        onClick={() => setVariant(variants[0]?.value ?? "default")}
      >
        <Icon icon={RotateCcw} className="size-3.5" />
        Reset all overrides
      </Button>
    </Section>
  );
}

/** A token reference: the token's name with its resolved value in mono. */
function TokenChip({ token, value }: { token: string; value: string }) {
  const isColor = value.startsWith("#");
  return (
    <div className="flex h-7 items-center gap-2 rounded-md bg-field px-2 text-sm">
      {isColor ? (
        <span
          className="size-3.5 shrink-0 rounded-sm inset-ring inset-ring-border"
          style={{ backgroundColor: value }}
        />
      ) : null}
      <span className="min-w-0 flex-1 truncate">{token}</span>
      <span className="shrink-0 font-mono text-2xs text-muted-foreground uppercase">
        {value}
      </span>
    </div>
  );
}
