/**
 * The control-semantics sweep: every surface document held to the rules of
 * `studio-ui-guidelines.md` §10 that a walk of the JSON can see, and to the Accessible Name row of
 * §14 that rests on the first.
 *
 * `oneName`: a control carries ONE accessible name, so no node sets `title` and `aria-label` to the
 * same value (a screen reader announces it twice), and no `div` or `span` without a `role` carries
 * an `aria-label` (ARIA 1.2 prohibits a name on the generic role).
 *
 * `livePopup`: a control that declares a popup binds its open state (`expanded` on a kit element,
 * `aria-expanded` on a native one), so it says whether the popup is open. A literal never changes.
 *
 * `disabledReason`: a control that can be disabled says why (`hint`, `help`, `requires`,
 * `description` or `title`, by element).
 *
 * Each rule keeps an allowance map in the shape of `NOT_YET_CONVERTED` in
 * `tests/run-reported.test.ts`, checked both ways: a new finding fails, and so does an allowance
 * whose site is fixed.
 *
 * A finding is `<file>#<part>`, or `<file>#<tagName>` when the node has no part. Lit templates are
 * out of this walk's reach and bounded by `LIT_TEMPLATE_AUTHORS` in
 * `scripts/check-lit-conventions.ts`.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SURFACES = join(import.meta.dir, "..", "src", "surfaces");

/** A parsed surface document: JSON, which is all `JSON.parse` of a document can produce. */
type DocValue = string | number | boolean | null | DocValue[] | DocObject;
interface DocObject {
  [key: string]: DocValue;
}

/** Whether a parsed value is an object, as opposed to an array or a scalar. */
function isDocObject(value: DocValue | undefined): value is DocObject {
  // oxlint-disable-next-line deslop/no-runtime-typeof -- the discriminant of parsed JSON is the one runtime check there is.
  return (
    value !== null && value !== undefined && typeof value === "object" && !Array.isArray(value)
  );
}

/**
 * Every element node of a parsed document, depth first, skipping `$description` prose.
 *
 * @yields {DocObject} Each object that names a `tagName`.
 */
function* elements(value: DocValue | undefined): Generator<DocObject> {
  if (Array.isArray(value)) {
    for (const item of value) {
      yield* elements(item);
    }
    return;
  }
  if (!isDocObject(value)) {
    return;
  }
  if ("tagName" in value) {
    yield value;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key !== "$description") {
      yield* elements(child);
    }
  }
}

/** The `oneName` findings of one document's text. */
export function oneNameFindings(file: string, source: string): string[] {
  const found: string[] = [];
  // SAFETY: the file is a surface document, a JSON value.
  const parsed = JSON.parse(source) as DocValue;
  for (const node of elements(parsed)) {
    const attributes = isDocObject(node.attributes) ? node.attributes : {};
    const label = attributes["aria-label"];
    const same =
      label !== undefined &&
      attributes.title !== undefined &&
      JSON.stringify(label) === JSON.stringify(attributes.title);
    const bare =
      label !== undefined &&
      ["div", "span"].includes(String(node.tagName)) &&
      !("role" in attributes);
    if (same || bare) {
      found.push(siteName(file, node, attributes));
    }
  }
  return found;
}

/** The prop each control takes its disabled reason in. */
const REASON_PROP = new Map([
  ["button", "title"],
  ["jx-action-button", "hint"],
  ["jx-button", "hint"],
  ["jx-combobox", "help"],
  ["jx-menu-item", "requires"],
  ["jx-number-field", "hint"],
  ["jx-option", "description"],
  ["jx-select", "help"],
  ["jx-switch", "hint"],
  ["jx-textfield", "help"],
]);

/** The `disabledReason` findings of one document's text: a control refused with no reason. */
export function disabledReasonFindings(file: string, source: string): string[] {
  const found: string[] = [];
  // SAFETY: the file is a surface document, a JSON value.
  const parsed = JSON.parse(source) as DocValue;
  for (const node of elements(parsed)) {
    const prop = REASON_PROP.get(String(node.tagName));
    const props = isDocObject(node.$props) ? node.$props : {};
    const attributes = isDocObject(node.attributes) ? node.attributes : {};
    const read = (name: string) => props[name] ?? attributes[name] ?? node[name];
    const disabled = read("disabled");
    if (prop === undefined || disabled === undefined || disabled === false) {
      continue;
    }
    const reason = read(prop);
    // A hint that only repeats the label says what the control is, not why it is off.
    const repeated = prop === "hint" && JSON.stringify(reason) === JSON.stringify(read("label"));
    if (reason === undefined || repeated) {
      found.push(siteName(file, node, attributes));
    }
  }
  return found;
}

/** `<file>#<part>`, or `<file>#<tagName>` for a node with no part. */
function siteName(file: string, node: DocObject, attributes: DocObject): string {
  const { part } = attributes;
  return `${file}#${part === undefined ? String(node.tagName) : String(part)}`;
}

/** The `livePopup` findings of one document's text: a popup opener that never says it is open. */
export function livePopupFindings(file: string, source: string): string[] {
  const found: string[] = [];
  // SAFETY: the file is a surface document, a JSON value.
  const parsed = JSON.parse(source) as DocValue;
  for (const node of elements(parsed)) {
    // A menu item's submenu is the menu's own to open and report.
    if (node.tagName === "jx-menu-item") {
      continue;
    }
    const props = isDocObject(node.$props) ? node.$props : {};
    const attributes = isDocObject(node.attributes) ? node.attributes : {};
    const kit = "haspopup" in props && isLiteralFlag(props.expanded);
    const native = "aria-haspopup" in attributes && isLiteralFlag(attributes["aria-expanded"]);
    if (kit || native) {
      found.push(siteName(file, node, attributes));
    }
  }
  return found;
}

/** Whether an open flag is missing or written into the document, so it can never change. */
function isLiteralFlag(flag: DocValue | undefined): boolean {
  return (
    flag === undefined || flag === true || flag === false || flag === "true" || flag === "false"
  );
}

const MODAL_OPENER =
  "opens a modal dialog: the page behind is inert while it is open, so there is no state to report";

/** Sites allowed to break `livePopup`, each with its reason. */
const POPUP_ALLOWANCES = {
  "collections-panel.json#new-collection": MODAL_OPENER,
  "collections-panel.json#new-entry": MODAL_OPENER,
  "entry-inspector.json#seo-button": MODAL_OPENER,
  "site-panel.json#add": MODAL_OPENER,
} as const;

/** Sites allowed to break `oneName`, each with its reason. Empty: the rule holds everywhere. */
const NAME_ALLOWANCES: Readonly<Record<string, string>> = {};

/** Every finding of one rule across the live surface documents. */
function liveFindings(rule: typeof oneNameFindings = oneNameFindings): string[] {
  const files = readdirSync(SURFACES).filter((name) => name.endsWith(".json"));
  return files.flatMap((file) => {
    const source = readFileSync(join(SURFACES, file), "utf8");
    return rule(file, source);
  });
}

/** Sites allowed to break `disabledReason`, each with its reason. */
const DISABLED_ALLOWANCES: Readonly<Record<string, string>> = {};

describe("every disabled control says why", () => {
  test("the sweep", () => {
    const fresh = liveFindings(disabledReasonFindings).filter(
      (found) => !(found in DISABLED_ALLOWANCES),
    );
    expect(fresh).toEqual([]);
  });

  test("the disabled allowances list only live findings", () => {
    const live = new Set(liveFindings(disabledReasonFindings));
    expect(Object.keys(DISABLED_ALLOWANCES).filter((found) => !live.has(found))).toEqual([]);
  });

  test("a missing reason or a repeated label is reported, a reason and an enabled control are not", () => {
    const doc = JSON.stringify({
      tagName: "div",
      children: [
        { tagName: "jx-button", attributes: { part: "a" }, $props: { disabled: true } },
        {
          tagName: "jx-action-button",
          attributes: { part: "b" },
          $props: { disabled: true, hint: "Save", label: "Save" },
        },
        {
          tagName: "jx-action-button",
          attributes: { part: "c" },
          $props: { disabled: true, hint: "No edits to save", label: "Save" },
        },
        { tagName: "jx-select", attributes: { part: "d" }, $props: { disabled: true } },
        { tagName: "jx-button", $props: { disabled: false } },
        { tagName: "button", attributes: { disabled: "${a}", title: "why" } },
        { tagName: "input", attributes: { disabled: "${a}" } },
      ],
    });
    expect(disabledReasonFindings("d.json", doc)).toEqual(["d.json#a", "d.json#b", "d.json#d"]);
  });
});

describe("every popup opener binds its open state", () => {
  test("the sweep", () => {
    const fresh = liveFindings(livePopupFindings).filter((found) => !(found in POPUP_ALLOWANCES));
    expect(fresh).toEqual([]);
  });

  test("the popup allowances list only live findings", () => {
    const live = new Set(liveFindings(livePopupFindings));
    expect(Object.keys(POPUP_ALLOWANCES).filter((found) => !live.has(found))).toEqual([]);
  });

  test("an absent or literal open flag is reported, a binding and a menu item are not", () => {
    const doc = JSON.stringify({
      tagName: "div",
      children: [
        { tagName: "jx-action-button", attributes: { part: "a" }, $props: { haspopup: "menu" } },
        {
          tagName: "jx-action-button",
          attributes: { part: "b" },
          $props: { haspopup: "menu", expanded: false },
        },
        {
          tagName: "jx-action-button",
          attributes: { part: "c" },
          $props: { haspopup: "menu", expanded: { $ref: "#/state/open" } },
        },
        { tagName: "button", attributes: { "aria-haspopup": "menu", "aria-expanded": "true" } },
        { tagName: "button", attributes: { "aria-haspopup": "menu", "aria-expanded": "${a}" } },
        { tagName: "jx-menu-item", $props: { haspopup: "menu" } },
      ],
    });
    expect(livePopupFindings("d.json", doc)).toEqual(["d.json#a", "d.json#b", "d.json#button"]);
  });
});

describe("every document gives a control one accessible name", () => {
  test("the sweep", () => {
    const fresh = liveFindings().filter((site) => !(site in NAME_ALLOWANCES));
    expect(fresh).toEqual([]);
  });

  test("the name allowances list only live findings", () => {
    const live = new Set(liveFindings());
    expect(Object.keys(NAME_ALLOWANCES).filter((site) => !live.has(site))).toEqual([]);
  });

  test("a duplicate title and aria-label is reported by part, else by tag", () => {
    const doc = JSON.stringify({
      tagName: "div",
      children: [
        { tagName: "button", attributes: { part: "chip", title: "${a}", "aria-label": "${a}" } },
        { tagName: "button", attributes: { title: "x", "aria-label": "x" } },
        { tagName: "button", attributes: { title: "x", "aria-label": "y" } },
      ],
    });
    expect(oneNameFindings("d.json", doc)).toEqual(["d.json#chip", "d.json#button"]);
  });

  test("a labelled span with no role is reported, and a role clears it", () => {
    const doc = JSON.stringify({
      tagName: "div",
      children: [
        { tagName: "span", attributes: { "aria-label": "n" } },
        { tagName: "span", attributes: { "aria-label": "n", role: "img" } },
        { tagName: "span", $description: { tagName: "b", attributes: { title: "q" } } },
        { tagName: "span", attributes: "bad" },
      ],
    });
    expect(oneNameFindings("d.json", doc)).toEqual(["d.json#span"]);
  });
});
