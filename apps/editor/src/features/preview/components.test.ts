import type { ComponentDefinition } from "@delight/protocol";
import { describe, expect, it } from "vitest";
import { componentKind, trustedComponent } from "./components";
import { billingLibrary } from "./fixtures";

function named(name: string, registryItem?: string): ComponentDefinition {
  const button = billingLibrary().components.find(
    (item) => item.name === "Button",
  );
  if (!button) throw new Error("The fixture has no Button.");
  return {
    ...button,
    name,
    source: { ...button.source, registryItem },
  };
}

describe("componentKind", () => {
  it("names a family's root by its registry item", () => {
    expect(componentKind(named("Dialog", "@shadcn/dialog"))).toBe("dialog");
    expect(componentKind(named("ConfirmDialog", "@shadcn/dialog"))).toBe(
      "dialog",
    );
    expect(componentKind(named("Button", "@shadcn/button"))).toBe("button");
  });

  it("gives each part of a family its own kind", () => {
    expect(componentKind(named("DialogTitle", "@shadcn/dialog"))).toBe(
      "dialog-title",
    );
    expect(
      componentKind(named("DropdownMenuItem", "@shadcn/dropdown-menu")),
    ).toBe("dropdown-menu-item");
    expect(trustedComponent(named("DialogTitle", "@shadcn/dialog"))).not.toBe(
      trustedComponent(named("Dialog", "@shadcn/dialog")),
    );
  });

  it("falls back to the name without a registry item", () => {
    expect(componentKind(named("PrimaryButton"))).toBe("primary-button");
    expect(componentKind(named("Textarea"))).toBe("textarea");
  });
});
