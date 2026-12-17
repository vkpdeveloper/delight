import type { ComponentId, Library, Op } from "@delight/protocol";
import { findComponent, instanceInsertOp } from "./insert";
import type { InsertTarget } from "./types";

/** The drag data type for a component dragged out of the library panel. */
export const COMPONENT_DRAG_TYPE = "application/x-delight-component";

/** What a library drag carries: which component and which variant options. */
export interface ComponentDragPayload {
  componentId: ComponentId;
  variants: Record<string, string>;
}

/** The part of `DataTransfer` a drag needs, so tests can pass a plain object. */
export interface DragData {
  setData(format: string, data: string): void;
  getData(format: string): string;
  effectAllowed?: string;
  types?: readonly string[];
}

export function writeComponentDrag(
  data: DragData,
  payload: ComponentDragPayload,
) {
  data.setData(COMPONENT_DRAG_TYPE, JSON.stringify(payload));
  data.setData("text/plain", payload.componentId);
  data.effectAllowed = "copy";
}

/** Whether a drag over an artboard is a library component, before the drop. */
export function isComponentDrag(data: Pick<DragData, "types">): boolean {
  return data.types?.includes(COMPONENT_DRAG_TYPE) ?? false;
}

export function readComponentDrag(
  data: Pick<DragData, "getData">,
): ComponentDragPayload | undefined {
  const raw = data.getData(COMPONENT_DRAG_TYPE);
  if (!raw) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "componentId" in parsed &&
      typeof parsed.componentId === "string"
    ) {
      const variants =
        "variants" in parsed &&
        typeof parsed.variants === "object" &&
        parsed.variants !== null
          ? Object.fromEntries(
              Object.entries(parsed.variants).filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === "string",
              ),
            )
          : {};
      return { componentId: parsed.componentId, variants };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Turns a drop on an artboard into the `insertNodes` op for a linked
 * instance. The canvas calls this with the drop's data and where it landed.
 */
export function componentDropOp(
  library: Library,
  data: Pick<DragData, "getData">,
  target: InsertTarget,
): Op | undefined {
  const payload = readComponentDrag(data);
  if (!payload) {
    return undefined;
  }
  const definition = findComponent(library, payload.componentId);
  if (!definition) {
    return undefined;
  }
  return instanceInsertOp(definition, target, { variants: payload.variants });
}
