/**
 * The state tokens Studio's surface adapters hand to a surface document (studio-ui-guidelines.md
 * §9.3), named once.
 *
 * A surface branches with `$switch`, which renders the case whose key matches the value and nothing
 * for any other. So most of an adapter's state is a two-token vocabulary: the key of the one case a
 * region has, and a name for "none of them". These are the vocabularies more than one surface
 * shares; a surface whose cases are its own declares its type beside its adapter.
 *
 * @docs extending/ui-kit
 */

/** A region with one case, `shown`, that renders or does not. */
export type Shown = "shown" | "hidden";

/** A collection region: its `listed` case or its `empty` state, both rendered. */
export type Listed = "listed" | "empty";

/** {@link Listed}, plus the `loading` case for a list still being fetched. */
export type LoadableList = Listed | "loading";

/**
 * A master–detail editor's detail column: `editing` an entry, or the `empty` state saying none is
 * chosen.
 */
export type Editing = "editing" | "empty";

/** An ARIA true/false state (`aria-checked`, `aria-selected`, `aria-expanded`, …) as its token. */
export type AriaBoolean = "true" | "false";

/**
 * `shown` when the region should render.
 *
 * @param {boolean} visible - Whether it renders
 * @returns {Shown}
 */
export function shownWhen(visible: boolean): Shown {
  return visible ? "shown" : "hidden";
}

/**
 * `listed` when there is something to list, otherwise the `empty` state.
 *
 * @param {boolean} hasItems - Whether the collection has members
 * @returns {Listed}
 */
export function listedWhen(hasItems: boolean): Listed {
  return hasItems ? "listed" : "empty";
}

/**
 * The ARIA token for a boolean state.
 *
 * @param {boolean} on - The state
 * @returns {AriaBoolean}
 */
export function ariaBoolean(on: boolean): AriaBoolean {
  return on ? "true" : "false";
}
