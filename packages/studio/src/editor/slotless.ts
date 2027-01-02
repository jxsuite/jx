/**
 * Where content may go around a component instance that has nowhere to show it.
 *
 * @docs studio/design/elements
 */
import { componentRegistry } from "../files/components";
import { insertBesidePath } from "../canvas/iframe-drop";
import { isString } from "@jxsuite/schema/guards";
import type { JxPath } from "../state";
import type { JxMutableNode } from "@jxsuite/schema/types";

/**
 * Whether a node is an instance of a project component that has no default slot, so anything put
 * inside it is drawn nowhere. An insert lands beside such a node instead. A package component is
 * left alone: its manifest is not read for slots.
 */
export function instanceHoldsNothing(node: JxMutableNode | null | undefined): boolean {
  const tagName = node?.tagName;
  if (!isString(tagName) || !tagName.includes("-")) {
    return false;
  }
  const comp = componentRegistry.find((entry) => entry.tagName === tagName);
  return (
    comp !== undefined &&
    comp.source !== "npm" &&
    !comp.branchSlot &&
    !comp.slots?.some((slot) => !slot.name)
  );
}

/**
 * Where a drop really goes. A component with no default slot draws nothing it is handed, so a drop
 * "into" one, or into something inside one, lands after it, as a click does.
 */
export function redirectDrop(
  doc: JxMutableNode,
  type: string,
  targetPath: JxPath,
): { type: string; path: JxPath } {
  /* `span` is text-level, so only the slotless rule and the void rule can apply. */
  const beside =
    type === "make-child" ? insertBesidePath(doc, targetPath, "span", instanceHoldsNothing) : null;
  return beside?.length ? { path: beside, type: "reorder-below" } : { path: targetPath, type };
}
