// The property sections. Each shows the fields that apply to the kinds in
// the selection; the root decides which sections appear.

import { ALLOWED_TAGS } from "@delight/protocol";
import { Blend } from "lucide-react";
import { Icon } from "@/components/ui/icon";
import { readField } from "../model/props";
import { useInspector } from "./context";
import { PropField } from "./prop-field";
import { Section } from "./section";

/** Position, size, sizing mode and rotation. */
export function LayoutSection() {
  const { nodes, breakpoint } = useInspector();
  const widthMode = readField(nodes, "widthMode", breakpoint);
  const heightMode = readField(nodes, "heightMode", breakpoint);
  const fixedWidth =
    widthMode.state !== "same" ||
    widthMode.value?.kind !== "string" ||
    widthMode.value.value === "fixed";
  const fixedHeight =
    heightMode.state !== "same" ||
    heightMode.value?.kind !== "string" ||
    heightMode.value.value === "fixed";
  return (
    <Section title="Layout">
      <PropField base="x" />
      <PropField base="y" />
      <PropField base="widthMode" />
      <PropField base="heightMode" />
      <PropField base="width" placeholder={fixedWidth ? undefined : "Auto"} />
      <PropField base="height" placeholder={fixedHeight ? undefined : "Auto"} />
      <PropField base="minWidth" prefix="Min" min={0} />
      <PropField base="maxWidth" prefix="Max" min={0} />
      <PropField base="minHeight" prefix="Min" min={0} />
      <PropField base="maxHeight" prefix="Max" min={0} />
      <PropField base="rotation" prefix="R" />
      <PropField base="position" />
    </Section>
  );
}

/** Flex or grid layout of a frame's children. */
export function AutoLayoutSection() {
  const { nodes, breakpoint } = useInspector();
  const layout = readField(nodes, "layout", breakpoint);
  const mode =
    layout.state === "same" && layout.value?.kind === "string"
      ? layout.value.value
      : layout.state === "mixed"
        ? "mixed"
        : "none";
  return (
    <Section title="Auto layout">
      <PropField base="layout" label="Type" control="segmented" wide />
      {mode === "flex" ? (
        <>
          <PropField base="direction" control="segmented" />
          <PropField base="wrap" />
          <PropField base="gap" prefix="G" min={0} wide />
        </>
      ) : null}
      {mode === "grid" ? (
        <>
          <PropField base="gridColumns" prefix="C" min={1} />
          <PropField base="gridRows" prefix="R" min={1} />
          <PropField base="columnGap" prefix="G" min={0} />
          <PropField base="rowGap" prefix="G" min={0} />
        </>
      ) : null}
      {mode === "none" ? null : (
        <>
          <PropField base="alignItems" />
          <PropField base="justifyContent" wide />
        </>
      )}
      <PropField base="paddingTop" prefix="T" min={0} />
      <PropField base="paddingRight" prefix="R" min={0} />
      <PropField base="paddingBottom" prefix="B" min={0} />
      <PropField base="paddingLeft" prefix="L" min={0} />
      <PropField base="clip" wide />
    </Section>
  );
}

/** Fill, border, radius, opacity and shadow. */
export function AppearanceSection({ textOnly }: { textOnly: boolean }) {
  return (
    <Section title="Appearance">
      <PropField
        base="opacity"
        prefix={<Icon icon={Blend} className="size-3.5" />}
        percent
        min={0}
        max={100}
        placeholder="100%"
      />
      {textOnly ? null : (
        <>
          <PropField base="radius" min={0} placeholder="0" />
          <PropField base="fill" wide />
          <PropField base="stroke" wide />
          <PropField base="strokeWidth" min={0} placeholder="0" />
          <PropField base="shadow" wide />
        </>
      )}
    </Section>
  );
}

/** A text node's content and type settings. */
export function TextSection() {
  return (
    <Section title="Text">
      <PropField base="content" label="Content" wide />
      <PropField base="textStyle" wide />
      <PropField base="fontFamily" wide />
      <PropField base="fontWeight" step={100} min={100} max={900} />
      <PropField base="fontSize" min={1} />
      <PropField base="lineHeight" step={0.1} min={0} />
      <PropField base="letterSpacing" step={0.01} />
      <PropField base="textAlign" control="segmented" wide />
      <PropField base="textWrap" />
      <PropField base="color" wide />
    </Section>
  );
}

/** An image's asset, fit and crop focus. */
export function ImageSection() {
  const { nodes, library, breakpoint } = useInspector();
  const asset = readField(nodes, "assetId", breakpoint);
  const assets = library.assets
    .filter((entry) => entry.kind === "image")
    .map((entry) => ({ value: entry.id, label: entry.name }));
  const current =
    asset.state === "same" && asset.value?.kind === "string"
      ? asset.value.value
      : undefined;
  const known = assets.some((entry) => entry.value === current);
  return (
    <Section title="Image">
      <PropField
        base="assetId"
        label="Source"
        options={
          known || current === undefined
            ? assets
            : [...assets, { value: current, label: "Missing image" }]
        }
        wide
      />
      <PropField base="objectFit" />
      <PropField base="objectPosition" placeholder="center" />
    </Section>
  );
}

export function ShapeSection() {
  return (
    <Section title="Shape">
      <PropField base="shapeType" label="Type" control="segmented" wide />
    </Section>
  );
}

const TAG_CHOICES = ALLOWED_TAGS.map((tag) => ({ value: tag, label: tag }));

/** The element a node exports as and its accessible text. */
export function AccessibilitySection({ image }: { image: boolean }) {
  return (
    <Section title="Accessibility" defaultOpen={false}>
      <PropField base="tag" options={TAG_CHOICES} />
      <PropField base="ariaLabel" />
      {image ? <PropField base="alt" wide /> : null}
    </Section>
  );
}
