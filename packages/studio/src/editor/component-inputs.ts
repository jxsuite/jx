/// <reference lib="dom" />
/**
 * What a selection reads from around it, which a component lifted out of it would no longer see.
 *
 * A component inherits nothing from its page but the project's formulas (spec.md §13.4). A plain
 * value in the page's state can still travel: the component declares it, which makes it a prop, and
 * the instance passes the page's value into it. Anything else the selection reads from outside
 * itself refuses the conversion.
 *
 * @docs studio/design/components
 */
import { stateReads } from "@jxsuite/schema/body-analysis";
import {
  isJsonObject,
  isString,
  maskExpressions,
  templateExpressions,
} from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";
import { parseStateRef } from "../ui/state-pointer";
import { ROW_BINDING_RE } from "../utils/edit-display";

export interface ComponentInputs {
  /** Page state names the component can take as props, in the order they were first read. */
  carried: string[];
  /** What it reads and could not take. Any entry here refuses the conversion. */
  blocked: string[];
}

export interface ComponentSurroundings {
  /** The page's own state entries. */
  state: Readonly<Record<string, JsonValue>>;
  /** Project formulas, which a component inherits and so needs nothing passed for. */
  inherited: ReadonlySet<string>;
  /** Whether the selection sits in a repeating list's template. */
  inRepeater: boolean;
}

/** Where a value sits in the selection, which decides how it reads. */
interface Position {
  /** The value is the body of a function. */
  code: boolean;
  /** The value sits in a list of its own, whose item it may read. */
  ownList: boolean;
  /** The value belongs to an event handler. */
  handled: boolean;
  /** The value is a `$props` block, whose `on…` keys are settings and not handlers. */
  props: boolean;
}

const ITEM_POINTER = /^(?:#\/)?\$map(?:\/|$)/;
/** Pointers to something every document has: the browser, the event, a formula's own arguments. */
const GLOBAL_POINTER = /^(?:window#|document#|event#|\$args|\$reduce|#\/\$defs)\//;
/** A page, site or ancestor local in code: `$page.title`, `$label`. The row's `$map` is separate. */
const LOCAL_READ = /(?<![\w$.])\$(?!map\b)[A-Za-z_][\w$]*/g;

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

/** Every `state` entry and `$` local the selection declares for itself. */
function declaredWithin(value: JsonValue, into: Set<string>): Set<string> {
  if (Array.isArray(value)) {
    for (const entry of value) {
      declaredWithin(entry, into);
    }
  } else if (isJsonObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (key === "state" && isJsonObject(entry)) {
        for (const name of Object.keys(entry)) {
          into.add(name);
        }
      } else if (key.startsWith("$")) {
        into.add(key);
      }
      declaredWithin(entry, into);
    }
  }
  return into;
}

/** Sort what `node` reads from around it. */
export function componentInputs(
  node: JsonValue,
  { state, inherited, inRepeater }: ComponentSurroundings,
): ComponentInputs {
  const carried = new Set<string>();
  const blocked = new Set<string>();
  const own = declaredWithin(node, new Set<string>());

  function read(name: string, handled: boolean): void {
    if (own.has(name)) {
      return;
    }
    if (!Object.hasOwn(state, name)) {
      if (!inherited.has(name)) {
        blocked.add(name);
      }
      return;
    }
    // A handler would write the component's own copy, and the page would never hear of it.
    if (handled || name.startsWith("#") || !isPlainValue(state[name] ?? null)) {
      blocked.add(name);
    } else {
      carried.add(name);
    }
  }

  function readCode(code: string, at: Position): void {
    for (const name of stateReads(code, new Set<string>(), true)) {
      read(name, at.handled);
    }
    const masked = maskExpressions(code);
    for (const [local] of masked.matchAll(LOCAL_READ)) {
      if (!own.has(local)) {
        blocked.add(local);
      }
    }
    if (inRepeater && !at.ownList && ROW_BINDING_RE.test(masked)) {
      blocked.add("the list item");
    }
  }

  function readRef(ref: string, at: Position): void {
    const pointer = parseStateRef(ref);
    if (pointer) {
      read(pointer.name, at.handled);
    } else if (ITEM_POINTER.test(ref) && inRepeater && !at.ownList) {
      blocked.add("the list item");
    } else if (!GLOBAL_POINTER.test(ref) && !ITEM_POINTER.test(ref)) {
      // `parent#/name` and a bare `name` read the same scope a state pointer does.
      const [name = ""] = ref.replace(/^parent#\//, "").split("/");
      // A `#/…` pointer into the document and a relative file are neither.
      if (name !== "" && !name.startsWith("#") && !name.startsWith(".")) {
        read(name, at.handled);
      }
    }
  }

  function walk(value: JsonValue, at: Position): void {
    if (isString(value)) {
      if (at.code) {
        readCode(value, at);
      } else {
        for (const { expr } of templateExpressions(value)) {
          readCode(expr, at);
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      if (at.code && value.every((line) => isString(line))) {
        readCode(value.join("\n"), at);
      } else {
        for (const entry of value) {
          walk(entry, at);
        }
      }
      return;
    }
    if (!isJsonObject(value)) {
      return;
    }
    const { $prototype, $ref, $src } = value;
    // A `$ref` to a file names a definition (`$elements`, a `$switch` case), not a value.
    if (isString($ref) && !/\.(?:json|jxn|md)(?:#|$)/.test($ref)) {
      readRef($ref, at);
    }
    if (at.handled && isString($src)) {
      blocked.add("a handler kept in another file");
    }
    const data = isString($prototype) && $prototype !== "Function";
    for (const [key, entry] of Object.entries(value)) {
      walk(entry, {
        code: key === "body" && !data,
        handled: at.handled || (!at.props && /^on[a-z]/.test(key)),
        ownList: at.ownList || key === "map",
        props: key === "$props",
      });
    }
  }

  walk(node, { code: false, handled: false, ownList: false, props: false });
  return { blocked: [...blocked], carried: [...carried] };
}
