/// <reference lib="dom" />
/**
 * What a selection reads from its page, which a component lifted out of it would no longer see.
 *
 * A plain value in the page's state can travel: the component declares it, which makes it a prop,
 * and the instance passes the page's value into it. A function, a computed value, a data source and
 * a repeating list's item cannot travel that way, so a selection reading one is not converted.
 *
 * @docs studio/design/components
 */
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";
import { parseStateRef } from "../ui/state-pointer";

export interface ComponentInputs {
  /** Page state names the component can take as props, in the order they were first read. */
  carried: string[];
  /** What it reads and could not take. Any entry here refuses the conversion. */
  blocked: string[];
}

const ITEM_POINTER = /^(?:#\/)?\$map(?:\/|$)/;
const TEMPLATE = /\$\{[^}]*\}/g;
const STATE_READ = /\bstate\.([$A-Z_a-z][$\w]*)/g;
const ITEM_READ = /(?<![.\w])(?:\$map|item|index)\b/;

/** Whether a state entry is a value written as it stands, so a component can declare it too. */
function isPlainValue(value: JsonValue): boolean {
  if (isString(value)) {
    return !value.includes("${");
  }
  if (Array.isArray(value)) {
    return value.every((entry) => isPlainValue(entry));
  }
  if (!isJsonObject(value)) {
    return true;
  }
  return Object.entries(value).every(
    ([key, entry]) => !key.startsWith("$") && key !== "timing" && isPlainValue(entry),
  );
}

/**
 * Sort what `node` reads from its page.
 *
 * @param node - The selected element.
 * @param state - The page's own state entries.
 * @param inRepeater - Whether the selection sits in a repeating list's template.
 */
export function componentInputs(
  node: JsonValue,
  state: Readonly<Record<string, JsonValue>>,
  inRepeater: boolean,
): ComponentInputs {
  const carried = new Set<string>();
  const blocked = new Set<string>();

  function read(name: string, handled: boolean): void {
    // A name the page does not declare is not the page's to give.
    if (!Object.hasOwn(state, name)) {
      return;
    }
    // A handler would write the component's own copy, and the page would never hear of it.
    if (handled || name.startsWith("#") || !isPlainValue(state[name] ?? null)) {
      blocked.add(name);
    } else {
      carried.add(name);
    }
  }

  function walk(value: JsonValue, ownList: boolean, handled: boolean): void {
    const readsItem = inRepeater && !ownList;
    if (isString(value)) {
      for (const [template] of value.matchAll(TEMPLATE)) {
        for (const [, name] of template.matchAll(STATE_READ)) {
          read(name ?? "", handled);
        }
        if (readsItem && ITEM_READ.test(template)) {
          blocked.add("the list item");
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        walk(entry, ownList, handled);
      }
      return;
    }
    if (!isJsonObject(value)) {
      return;
    }
    const { $ref } = value;
    if (isString($ref)) {
      const name = parseStateRef($ref)?.name;
      if (name !== undefined) {
        read(name, handled);
      } else if (readsItem && ITEM_POINTER.test($ref)) {
        blocked.add("the list item");
      }
    }
    for (const [key, entry] of Object.entries(value)) {
      walk(entry, ownList || key === "map", handled || key.startsWith("on"));
    }
  }

  walk(node, false, false);
  return { blocked: [...blocked], carried: [...carried] };
}
