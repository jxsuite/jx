/**
 * Every kit document, held to the kit contract (specs/ui.md §3.2): valid against the schema, clean
 * under the overlay lint, a `part` on every internal node, no raw colour in a style, and every icon
 * a stylebook page names actually shipped. Three more clauses of §3.2 are held here: an element
 * takes its name as props and never as `aria-*`, its slots come from the one table, and the events
 * it dispatches bubble, are not composed and are declared in `emits`.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { splitSelectorList } from "@jxsuite/runtime/css";
import { validateDocument } from "@jxsuite/schema";
import { moduleScripts } from "@jxsuite/schema/document-scripts";
import { parseNativeDocument } from "@jxsuite/schema/jxn";
import { findPopoverDefects } from "@jxsuite/schema/overlays";
import { findA11yDefects } from "@jxsuite/schema/a11y";
import {
  getNestedStyle,
  isJsonObject,
  isNodeObject,
  isNonNullObject,
  isRef,
  isString,
} from "@jxsuite/schema/guards";
import type {
  JsonObject,
  JsonValue,
  JxDocument,
  JxElement,
  JxStateDefinition,
  JxStyle,
} from "@jxsuite/schema/types";

import { documents } from "../src/documents.ts";
import { themeCSS, themeTokens } from "../src/theme.ts";
import { ICON_NAMES } from "../src/icons.ts";
import type { IconList } from "../src/icons-build.ts";
import { STYLEBOOK_PAGES, stylebookPage } from "./stylebook-page.ts";

const root = resolve(import.meta.dir, "..");
const stylebook: Record<string, JxDocument> = Object.fromEntries(
  STYLEBOOK_PAGES.map((name) => [name, stylebookPage(name)]),
);
/* SAFETY: icons/list.json is the committed allow-list scripts/build-icons.ts reads as this same
   IconList, a map of icon name to weight array; only its keys are read here, and
   icons-build.test.ts holds the weights it names to ICON_WEIGHTS. */
const list = JSON.parse(readFileSync(resolve(root, "icons/list.json"), "utf8")) as IconList;

/**
 * A kit document or stylebook page as the JSON tree it was read from, for the walkers below that
 * visit every key rather than the ones the document interfaces name.
 *
 * @param {JxDocument} doc - A `components/*.jxn` import or a parsed stylebook page
 * @returns {JsonObject} The same object
 */
function jsonOf(doc: JxDocument): JsonObject {
  if (!isJsonObject(doc)) {
    throw new TypeError(`${doc.tagName}: a Jx document is a JSON object`);
  }
  return doc;
}

/**
 * The `parameters` a state entry declares, when it is an object that declares any.
 *
 * @param {JxStateDefinition} entry - One `state` entry
 * @returns {JsonValue | undefined} Its `parameters`, or undefined
 */
function parametersOf(entry: JxStateDefinition): JsonValue | undefined {
  return isJsonObject(entry) ? entry["parameters"] : undefined;
}

/**
 * The icon names a stylebook page lists in `state.names`, refusing a list that holds anything but
 * names rather than letting it pass unread.
 *
 * @param {JxDocument} page - A stylebook page
 * @returns {string[]} The names, empty when the page lists none
 */
function namesOf(page: JxDocument): string[] {
  const declared = page.state?.["names"];
  if (declared === undefined) {
    return [];
  }
  if (!Array.isArray(declared) || !declared.every((name) => isString(name))) {
    throw new TypeError(`${page.tagName}: state.names is not a list of icon names`);
  }
  return declared;
}

/**
 * `src/documents.ts` IS a hand-maintained second list, and this is what keeps it in step.
 *
 * `check-icons.ts` retired its Spectrum rule 2 — "a registered element the registry never imports"
 * — on the stated ground that the kit has no such seam, because `registerUi()` defines each tag
 * from the document itself. That is half true: there is no tag/class split any more, but a
 * component whose JSON is never IMPORTED here is silently not a kit element at all. It ships in the
 * repository, passes every per-document check below, and does not exist at runtime — the same class
 * of failure the old rule caught, one seam further along, so it gets the same treatment.
 */
describe("every authored component is a registered document", () => {
  test("components/*.jxn and documents name the same tags", () => {
    const authored = readdirSync(resolve(root, "components"))
      .filter((name) => name.endsWith(".jxn"))
      .map((name) => name.replace(/\.jxn$/, ""))
      .toSorted();
    expect(Object.keys(documents).toSorted()).toEqual(authored);
    /* And each key is the tag the document declares, so the map cannot file one under another's
       name — the second half of the seam, and the half a key list alone would not see. */
    for (const [tag, doc] of Object.entries(documents)) {
      expect(doc.tagName, tag).toBe(tag);
    }
  });
});

/**
 * Every element node below the root, depth-first.
 *
 * @yields {[string, JxElement]} A label for messages, and the node
 */
function* internalNodes(node: JxElement, path = "root"): Generator<[string, JxElement]> {
  const kids = Array.isArray(node.children) ? node.children : [];
  for (const [i, child] of kids.entries()) {
    if (!isNodeObject(child)) {
      continue;
    }
    const label = `${path}.children[${i}]`;
    if (isString(child.tagName)) {
      yield [label, child];
    }
    yield* internalNodes(child, label);
    const mapped = child["map"];
    if (isNodeObject(mapped)) {
      yield [`${label}.map`, mapped];
      yield* internalNodes(mapped, `${label}.map`);
    }
    // A `$switch` container's branches are real rendered nodes and were invisible here: every one
    // Of jx-textfield's controls lives in one, so the part, token and icon rules below were only
    // Ever checked against the containers.
    for (const [key, branch] of Object.entries(child.cases ?? {})) {
      const many = Array.isArray(branch);
      for (const [branchIndex, entry] of (many ? branch : [branch]).entries()) {
        if (!isNodeObject(entry)) {
          continue;
        }
        const caseLabel = `${label}.cases.${key}${many ? `[${branchIndex}]` : ""}`;
        if (isString(entry.tagName)) {
          yield [caseLabel, entry];
        }
        yield* internalNodes(entry, caseLabel);
      }
    }
  }
}

/**
 * Every string value in a style object, nested selectors and at-rules included.
 *
 * @yields {string} One declaration value
 */
function* styleValues(style: JxStyle | JxStyle[string]): Generator<string> {
  if (!isNonNullObject(style)) {
    return;
  }
  for (const value of Object.values(style)) {
    if (isString(value)) {
      yield value;
    } else {
      yield* styleValues(value);
    }
  }
}

/**
 * The state keys a document binds to an `on*` key, anywhere in its tree.
 *
 * @param node - The document or subtree.
 * @returns {Set<string>} The state key names, without their pointer prefix.
 */
function handlerKeys(node: JsonValue, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) {
      handlerKeys(item, out);
    }
    return out;
  }
  if (!isJsonObject(node)) {
    return out;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith("on") && isRef(value)) {
      out.add(value.$ref.split("/").pop() ?? "");
    }
    handlerKeys(value, out);
  }
  return out;
}

const HEX = /#[0-9a-f]{3,8}\b/i;

/**
 * The slot vocabulary: ui.md §3.2's slot table. A new named slot joins that table and this set in
 * the same change.
 */
const SLOT_NAMES = new Set([
  "icon",
  "status",
  "actions",
  "heading",
  "description",
  "value",
  "end",
  "submenu",
  "help",
  "action",
  "tokens",
]);

/** The name props §3.2 says an element takes in place of an `aria-*` attribute. */
const NAME_PROPS = ["label", "labelledby", "describedby"] as const;

/**
 * Every `dispatchEvent` node in a function body, wherever it nests.
 *
 * @param node - A function body or any subtree of one.
 * @yields {JsonObject} One node carrying a string `dispatchEvent`
 */
function* dispatchNodes(node: JsonValue): Generator<JsonObject> {
  if (Array.isArray(node)) {
    for (const item of node) {
      yield* dispatchNodes(item);
    }
    return;
  }
  if (!isJsonObject(node)) {
    return;
  }
  if (isString(node["dispatchEvent"])) {
    yield node;
  }
  for (const value of Object.values(node)) {
    yield* dispatchNodes(value);
  }
}

describe("kit documents", () => {
  for (const [tag, doc] of Object.entries(documents)) {
    describe(tag, () => {
      test("is a valid custom-element document", async () => {
        expect(doc.tagName).toBe(tag);
        expect(tag).toContain("-");
        const result = await validateDocument(jsonOf(doc));
        expect(result.errors).toBeNull();
        expect(result.valid).toBe(true);
      });

      test("passes the overlay lint", () => {
        expect(findPopoverDefects(doc)).toEqual([]);
      });

      test("passes the accessibility lint", () => {
        expect(findA11yDefects(doc)).toEqual([]);
      });

      test("names every internal node with a part", () => {
        for (const [label, node] of internalNodes(doc)) {
          /* Except a `<slot>`, which leaves NO NODE once its content is distributed (spec.md
             §16.6). A `part` there names nothing at runtime, so requiring one would require every
             element to carry a provably dead attribute — and worse, would make a reader think the
             slot is addressable. Its CONTAINER is what a rule keys on. */
          if (node.tagName === "slot") {
            expect(node.attributes?.part, `${label} <slot> must NOT carry a part`).toBeUndefined();
            continue;
          }
          expect(node.attributes?.part, `${label} <${node.tagName}>`).toBeString();
        }
      });

      test("styles with tokens, never a raw colour", () => {
        const nodes: [string, JxElement][] = [["root", doc], ...internalNodes(doc)];
        for (const [label, node] of nodes) {
          for (const value of styleValues(node.style)) {
            expect(HEX.test(value), `${label}: ${value}`).toBe(false);
          }
        }
      });

      test("a part that is hidden by a binding says what hidden means to it", () => {
        /* The UA's `[hidden] { display: none }` loses to any authored `display`, so a part that is
           both bound to `hidden` and given a display of its own needs a `[hidden]` rule, or it
           never hides — the chevron on every context-menu row, verified in Chrome.

           Three things this gate used to miss, each of which is how a document escapes it rather
           than how it fails. It read `node.hidden` only, so a part bound through
           `attributes.hidden` — the only spelling available inside a `$map` row — was invisible to
           it: `jx-select` has six such parts and the gate saw none of them. It looked up
           `& > [part="X"]` by exact key, so a part styled as a DESCENDANT rather than a child was
           invisible too. And it compared the whole key, so a rule written as a selector LIST —
           three parts hidden by one rule, which is the compact and correct way to write it — was
           invisible a third time. Each blind spot passes silently, which is the shape the `[hidden]`
           defect itself has. */
        const style = doc.style ?? {};
        /* Every selector member in the block, mapped to the declarations written for it. A key is
           a selector LIST, so it is split before anything is looked up. */
        const members = new Map<string, JxStyle>();
        for (const key of Object.keys(style)) {
          const block = getNestedStyle(style, key);
          if (!block) {
            continue;
          }
          for (const member of splitSelectorList(key)) {
            const at = members.get(member) ?? {};
            Object.assign(at, block);
            members.set(member, at);
          }
        }
        /** Declarations for a member selecting `part`, `combinator` being `""` or `"[hidden]"`. */
        const forPart = (part: string, suffix: string) => {
          const wanted = `[part="${part}"]${suffix}`;
          const hit = [...members].find(([member]) => {
            const rest = member.startsWith("&") ? member.slice(1).trimStart() : member;
            return (rest.startsWith(">") ? rest.slice(1).trimStart() : rest) === wanted;
          });
          return hit?.[1];
        };
        for (const [label, node] of internalNodes(doc)) {
          const part = node.attributes?.part;
          const bound = node.hidden !== undefined || node.attributes?.hidden !== undefined;
          if (!bound || !isString(part)) {
            continue;
          }
          const rule = forPart(part, "");
          if (rule && "display" in rule) {
            expect(
              forPart(part, "[hidden]")?.["display"],
              `${label} <${node.tagName} part=${part}> declares a display and binds hidden, so it needs a [hidden] rule`,
            ).toBe("none");
          }
        }
      });

      test("every element says what hidden means to it", () => {
        /* EVERY element, not only one that declares a display. The runtime now writes
           `display: block` into the element's OWN RULE when its base block declares none
           (spec.md §9.6), and an author declaration beats the UA's `[hidden] { display: none }`
           at any specificity — so an element gets a box it cannot hide either way, and which one
           it is makes no difference.

           This gate used to be written `if ("display" in style)`, which made it SELF-DISABLING:
           deleting an element's base display did not redden it, it silenced it. The one check
           that touched the base display was the one check its absence turned off. */
        const hiddenRule = getNestedStyle(doc.style, "&[hidden]");
        expect(
          hiddenRule?.["display"],
          `${doc.tagName} needs "&[hidden]": { "display": "none" }`,
        ).toBe("none");
      });

      test("names only glyphs the kit ships", () => {
        // The stylebook gate below reads a page's `state.names`; nothing read an icon name inside
        // A COMPONENT until this. A typo there renders an empty 16x16 box with every gate green,
        // Which is how `jx-textfield`'s clear button nearly shipped one.
        for (const [label, node] of internalNodes(doc)) {
          if (node.tagName !== "jx-icon") {
            continue;
          }
          const props = node.$props ?? {};
          const name = props["name"] ?? node.attributes?.["name"];
          if (!isString(name) || name.includes("${")) {
            continue;
          }
          expect(ICON_NAMES, `${label} <jx-icon name="${name}">`).toContain(name);
        }
      });

      test("no event handler declares parameters", () => {
        /* A `$prototype: "Function"` WITH `parameters` is a callable the `call` operator invokes
           with positional arguments; WITHOUT them it is an event handler receiving the scope and
           the event. Bound to an `on*` key, the parameterised form is handed the scope as its
           first argument, so `$args/event` — and `event#/…` — resolve to undefined and the
           handler silently does nothing. Measured: a click through the parameterised form wrote
           "undefined" where the plain form wrote "click". No lint sees it and the page looks
           right until someone presses the control. */
        const bound = handlerKeys(jsonOf(doc));
        for (const [key, entry] of Object.entries(doc.state ?? {})) {
          if (!bound.has(key)) {
            continue;
          }
          const params = parametersOf(entry);
          expect(params, `state.${key} is bound to an on* key`).toBeUndefined();
        }
      });

      test("takes its name as props, never as aria-* attributes, and reads every one it declares", () => {
        for (const [key, entry] of Object.entries(doc.state ?? {})) {
          expect(key.startsWith("aria-"), `state.${key}`).toBe(false);
          const attribute = isJsonObject(entry) ? entry["attribute"] : undefined;
          expect(isString(attribute) && attribute.startsWith("aria-"), `state.${key}`).toBe(false);
        }
        for (const key of NAME_PROPS) {
          if (!(key in (doc.state ?? {}))) {
            continue;
          }
          const { [key]: _declared, ...rest } = doc.state ?? {};
          const text = JSON.stringify({ ...doc, state: rest });
          const read = new RegExp(String.raw`\bstate\.${key}\b|#/state/${key}\b`);
          expect(read.test(text), `${doc.tagName} declares ${key} and never reads it`).toBe(true);
        }
      });

      test("names its slots only from ui.md §3.2's table", () => {
        for (const [label, node] of internalNodes(doc)) {
          if (node.tagName !== "slot") {
            continue;
          }
          const name = node.attributes?.name;
          if (name === undefined) {
            continue;
          }
          expect(
            isString(name) && SLOT_NAMES.has(name),
            `${doc.tagName} ${label} <slot name=${String(name)}>`,
          ).toBe(true);
        }
      });

      test("dispatches every event bubbling, uncomposed and declared", () => {
        for (const [key, entry] of Object.entries(doc.state ?? {})) {
          if (!isJsonObject(entry) || entry["$prototype"] !== "Function") {
            continue;
          }
          const emitted = Array.isArray(entry["emits"])
            ? entry["emits"].map((one) => (isJsonObject(one) ? one["name"] : undefined))
            : [];
          for (const node of dispatchNodes(entry["body"] ?? null)) {
            const where = `${doc.tagName} state.${key} dispatches ${String(node["dispatchEvent"])}`;
            expect(node["bubbles"], `${where} with bubbles`).toBe(true);
            expect(node["composed"], `${where} uncomposed`).toBeUndefined();
            expect(emitted, `${where} and declares it in emits`).toContain(node["dispatchEvent"]);
          }
        }
      });

      test("documents every prop", () => {
        for (const [key, entry] of Object.entries(doc.state ?? {})) {
          if (isJsonObject(entry) && "default" in entry) {
            expect(entry["description"], key).toBeString();
          }
        }
      });
    });
  }
});

describe("the kit ships no CSS class", () => {
  /* The rule, in the project owner's words: "HTML and CSS are entirely eclipsed and contained
     within the Jx schema." Every declaration lives in the `style` object of the definition that
     owns the box it paints (ui.md §3.1), so a `class` attribute is a rule reached by name from
     somewhere else — which is the shape that has nowhere to live. The kit carried nine of them and
     now carries none; this is what keeps it there.

     The one legal reason for a class is a platform or third-party contract the schema does not
     own. There is no such case in the kit today, so the allowance is empty rather than notional:
     an entry has to be added deliberately, with its owner named. */
  const PLATFORM_CLASSES: readonly string[] = [];

  /**
   * Every `class` a document writes, however it is spelled.
   *
   * @param node - The document or subtree.
   * @yields {[string, string]} A label for messages, and the class value.
   */
  function* classAttributes(node: JsonValue, path = "root"): Generator<[string, string]> {
    if (Array.isArray(node)) {
      for (const [i, item] of node.entries()) {
        yield* classAttributes(item, `${path}[${i}]`);
      }
      return;
    }
    if (!isJsonObject(node)) {
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      // `className` is the DOM property spelling; `class` the attribute one. Both are a class.
      if ((key === "class" || key === "className") && isString(value)) {
        yield [`${path}.${key}`, value];
      }
      yield* classAttributes(value, `${path}.${key}`);
    }
  }

  for (const [tag, doc] of Object.entries(documents)) {
    test(`${tag} writes no class`, () => {
      for (const [where, value] of classAttributes(jsonOf(doc))) {
        for (const name of value.split(/\s+/).filter(Boolean)) {
          expect(PLATFORM_CLASSES, `${where}: ${name}`).toContain(name);
        }
      }
    });
  }

  for (const [name, page] of Object.entries(stylebook)) {
    test(`${name} writes no class`, () => {
      for (const [where, value] of classAttributes(jsonOf(page))) {
        for (const cls of value.split(/\s+/).filter(Boolean)) {
          expect(PLATFORM_CLASSES, `${where}: ${cls}`).toContain(cls);
        }
      }
    });
  }

  test("and the theme sheet declares none either", () => {
    expect([...themeCSS().matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1])).toEqual([]);
  });
});

describe("the kit keeps its principles (ui.md §2)", () => {
  /* Two of the five principles are statements about the kit's OWN sources rather than about what
     a document renders, so nothing above them holds either one: a definition could opt into a
     shadow root, or a sidecar could reach into another element and write an attribute, and every
     per-document check would still pass. Principle 2's anchoring and the light-DOM host are
     statements about the kit's own sources too, which is why they live here. These are what make
     §2 a claim with evidence. */

  /**
   * Every key path in a document, so a `$shadow` anywhere — root, child, nested definition — is
   * found rather than only one at the top.
   *
   * @param node - The document or subtree.
   * @yields {string} The path of each `$shadow` key.
   */
  function* shadowKeys(node: JsonValue, path = "root"): Generator<string> {
    if (Array.isArray(node)) {
      for (const [i, item] of node.entries()) {
        yield* shadowKeys(item, `${path}[${i}]`);
      }
      return;
    }
    if (!isJsonObject(node)) {
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "$shadow") {
        yield `${path}.${key}`;
      }
      yield* shadowKeys(value, `${path}.${key}`);
    }
  }

  for (const [tag, doc] of Object.entries(documents)) {
    test(`${tag} is light DOM`, () => {
      /* Principle 2: every relationship the kit is built on is an id reference, and none of them
         crosses a shadow boundary. `$shadow` stays a per-element opt-in taken on evidence of a
         leak, and there has been none. */
      expect([...shadowKeys(jsonOf(doc))]).toEqual([]);
    });
  }

  /**
   * Every entry under a `style` object, however deeply nested, so a nested selector or at-rule
   * cannot hide a key. `$`-prefixed keys are prose and skipped.
   *
   * @param node - The document or subtree.
   * @yields {[string, string, unknown]} The path, key and value of each style entry.
   */
  function* styleEntries(node: JsonValue, path = "root"): Generator<[string, string, JsonValue]> {
    if (Array.isArray(node)) {
      for (const [i, item] of node.entries()) {
        yield* styleEntries(item, `${path}[${i}]`);
      }
      return;
    }
    if (!isJsonObject(node)) {
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "style" && isJsonObject(value)) {
        yield* descend(value, `${path}.style`);
      }
      yield* styleEntries(value, `${path}.${key}`);
    }
  }

  function* descend(node: JsonObject, path: string): Generator<[string, string, JsonValue]> {
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith("$")) {
        continue;
      }
      yield [path, key, value];
      if (isJsonObject(value)) {
        yield* descend(value, `${path}.${key}`);
      }
    }
  }

  const OWN_ANCHOR_KEYS = new Set([
    "anchorName",
    "anchor-name",
    "positionAnchor",
    "position-anchor",
  ]);
  const ANCHOR_FN = /(?<![\w-])anchor\(/;

  const ownAnchors = (doc: JsonValue) =>
    [...styleEntries(doc)].filter(
      ([, key, value]) => OWN_ANCHOR_KEYS.has(key) || ANCHOR_FN.test(String(value)),
    );
  const hostKeys = (doc: JsonValue) =>
    [...styleEntries(doc)].filter(([, key]) => key.includes(":host"));

  test("the style scan reaches nested selectors, at-rules and internal nodes", () => {
    const probe = {
      tagName: "jx-probe",
      style: { '& [part="a"]': { "@media (width > 1px)": { anchorName: "--a" } } },
      children: [
        { tagName: "span", attributes: { part: "b" }, style: { ":host": { color: "red" } } },
      ],
    };
    expect(ownAnchors(probe).map(([, key]) => key)).toEqual(["anchorName"]);
    expect(hostKeys(probe).map(([, key]) => key)).toEqual([":host"]);
    expect(
      ownAnchors({ style: { width: "anchor-size(width)", $description: "anchor-name" } }),
    ).toEqual([]);
    expect(ownAnchors({ style: { top: "anchor(bottom)" } })).toHaveLength(1);
  });

  for (const [tag, doc] of Object.entries(documents)) {
    test(`${tag} leaves anchoring to the platform's implicit anchor`, () => {
      expect(ownAnchors(jsonOf(doc))).toEqual([]);
    });
    test(`${tag} writes no :host`, () => {
      expect(hostKeys(jsonOf(doc))).toEqual([]);
    });
  }

  /**
   * The DOM writes a behaviour sidecar may not make. Each is a member access or call whose presence
   * in a sidecar means the element's markup is being decided somewhere other than its document.
   * Declared props on another kit element (`row.tabIndex`, `swatch.checked`) are not in this list
   * on purpose: writing a prop the element declares is the sanctioned way a container roves its
   * members (§5.1), and it is the ATTRIBUTE spelling that would leak into the host as well.
   */
  const FORBIDDEN_WRITES = [
    "setAttribute(",
    "removeAttribute(",
    "toggleAttribute(",
    "classList",
    "className",
    "innerHTML",
    "outerHTML",
    "insertAdjacentHTML(",
    "insertAdjacentElement(",
    "appendChild(",
    "insertBefore(",
    "replaceChildren(",
    "replaceWith(",
    "createElement(",
    ".style.",
    ".style[",
    "dataset.",
  ] as const;

  /** A source file with its comments and string literals blanked, so prose cannot trip the scan. */
  function codeOnly(source: string): string {
    return source
      .replaceAll(/\/\*[\s\S]*?\*\//g, "")
      .replaceAll(/(^|[^:])\/\/[^\n]*/g, "$1")
      .replaceAll(/`(?:\\.|[^`\\])*`/g, "``")
      .replaceAll(/"(?:\\.|[^"\\\n])*"/g, '""')
      .replaceAll(/'(?:\\.|[^'\\\n])*'/g, "''");
  }

  const behaviorsDir = resolve(root, "src/behaviors");
  const componentsDir = resolve(root, "components");
  /** Every behaviour the kit has: the shared modules, and the scripts elements carry themselves. */
  const behaviorCode = new Map<string, string>();
  for (const name of readdirSync(behaviorsDir).filter((file) => file.endsWith(".ts"))) {
    behaviorCode.set(`behaviors/${name}`, readFileSync(resolve(behaviorsDir, name), "utf8"));
  }
  for (const name of readdirSync(componentsDir).filter((file) => file.endsWith(".jxn"))) {
    const path = resolve(componentsDir, name);
    const script = moduleScripts(parseNativeDocument(readFileSync(path, "utf8"), path)).client;
    if (script !== undefined) {
      behaviorCode.set(`components/${name}`, script);
    }
  }

  test("the scan reads the elements that carry their own script", () => {
    expect([...behaviorCode.keys()].filter((name) => name.endsWith(".jxn"))).toHaveLength(9);
  });

  for (const [name, source] of behaviorCode) {
    test(`${name} writes no attribute, class, style or markup`, () => {
      /* Principle 5: a sidecar may focus, measure, and call an element's own `showPopover`,
         `showModal`, `close`, `scrollIntoView` and `setPointerCapture`. Everything an element LOOKS
         like is its document's. */
      const code = codeOnly(source);
      const found = FORBIDDEN_WRITES.filter((needle) => code.includes(needle));
      expect(found).toEqual([]);
    });

    test(`${name} dispatches nothing composed`, () => {
      /* §3.2: the kit has no shadow root for an event to leave, so a custom event is bubbling and
         uncomposed everywhere. */
      const code = codeOnly(source);
      expect(/\bcomposed\s*:/.test(code)).toBe(false);
    });
  }

  test("the slot table and the kit agree", () => {
    /* A retired name cannot linger in the table: the set of named slots the documents use is the
       set the table lists. */
    const used = new Set<string>();
    for (const doc of Object.values(documents)) {
      for (const [, node] of internalNodes(doc)) {
        const name = node.attributes?.name;
        if (node.tagName === "slot" && isString(name)) {
          used.add(name);
        }
      }
    }
    expect([...used].toSorted()).toEqual([...SLOT_NAMES].toSorted());
  });
});

describe("the kit keeps a visible focus (WCAG 2.2 SC 2.4.7)", () => {
  /* Every element that renders a focusable control of its own draws a focus ring on it. The ring
     is `--jx-focus-ring` on a `:focus-visible` rule — one token, so a theme moves every ring at
     once and no element is left drawing the platform's default, which a dark theme can lose. A
     document that renders only kit elements (a toast over kit buttons) delegates, and one whose
     host is focused programmatically alone (a menu at tabindex -1) is not a stop a reader tabs to. */
  const FOCUSABLE = new Set(["a", "button", "input", "select", "summary", "textarea"]);

  /** Whether a document renders, with its own markup, something a reader can tab to. */
  function rendersFocusable(node: JsonValue | undefined): boolean {
    if (Array.isArray(node)) {
      return node.some((item) => rendersFocusable(item));
    }
    if (!isJsonObject(node)) {
      return false;
    }
    const { attributes, tagName } = node;
    const tabindex = String((isJsonObject(attributes) ? attributes["tabindex"] : undefined) ?? "");
    if (tabindex !== "" && tabindex !== "-1") {
      return true;
    }
    if (isString(tagName) && FOCUSABLE.has(tagName) && tabindex !== "-1") {
      return true;
    }
    return Object.entries(node)
      .filter(([key]) => key !== "style")
      .some(([, value]) => rendersFocusable(value));
  }

  for (const [tag, doc] of Object.entries(documents)) {
    if (!rendersFocusable(jsonOf(doc)["children"])) {
      continue;
    }
    test(`${tag} declares a :focus-visible rule for the control it renders`, () => {
      const rule = JSON.stringify(doc.style ?? {});
      expect(rule, `${tag} renders a focusable control and no :focus-visible rule`).toContain(
        ":focus-visible",
      );
      expect(rule, `${tag}'s focus ring is not the kit's token`).toContain("--jx-focus-ring");
    });
  }
});

describe("the kit's targets are at least 24px at every density (WCAG 2.2 SC 2.5.8)", () => {
  /* Target Size (Minimum) asks 24×24 CSS px of a pointer target, and the kit has ONE number that
     decides the height of every control: `--jx-control-h`, which every button, field, row, tab and
     swatch draws as its `minHeight` or `blockSize`. Compact density used to re-declare it at 20px,
     which put every compact row under the criterion and left ui.md §11 unable to claim it (#309).
     So the token is gated like the focus ring is: the root value and every `[data-density]`
     re-declaration must be a pixel length of at least 24. A density that omits the token inherits
     the root's, which the same loop checks. An element's own `size="sm"` draws 4px under the token
     and is gated by HIT area below: the criterion measures the region that accepts the pointer,
     and a `::before` inset past the box is that region (#324). */
  const MINIMUM = 24;
  /* Each density block by its key; a scalar under a density key reads as an empty block, so it
     inherits the root's token exactly as a block that omits it does. */
  const densities = Object.keys(themeTokens).flatMap((key) =>
    key.startsWith("&[data-density=")
      ? [[key, getNestedStyle(themeTokens, key) ?? {}] as const]
      : [],
  );

  test("the theme declares the compact and comfortable densities", () => {
    expect(densities.map(([key]) => key).toSorted()).toEqual([
      '&[data-density="comfortable"]',
      '&[data-density="compact"]',
    ]);
  });

  for (const [label, block] of [[":root", themeTokens], ...densities] as const) {
    test(`${label} draws --jx-control-h at ${MINIMUM}px or more`, () => {
      const declared = String(block["--jx-control-h"] ?? themeTokens["--jx-control-h"]);
      const px = /^(\d+(?:\.\d+)?)px$/.exec(declared);
      expect(px, `${label}: --jx-control-h is "${declared}", not a pixel length`).not.toBeNull();
      expect(Number(px![1]), `${label}: --jx-control-h is ${declared}`).toBeGreaterThanOrEqual(
        MINIMUM,
      );
    });
  }

  /**
   * The `sm` branches that size a NATIVE input or select through a custom property on the host,
   * where the technique below cannot reach: a replaced element renders no pseudo-element, so the
   * field's own box stays 4px under the token and ui.md §11 names it as the criterion's non-claim.
   * A tag here whose `sm` rule no longer shrinks anything fails, so the list cannot go stale; a tag
   * NOT here whose `sm` rule shrinks a control fails unless the control carries its hit area.
   */
  const REPLACED = new Set(["jx-combobox", "jx-number-field", "jx-select", "jx-textfield"]);

  /** A `calc(var(--jx-control-h) - Npx)`, as the number of pixels it takes off the token. */
  const shrinkOf = (value: JxStyle[string]): number | null => {
    const m = /^calc\(var\(--jx-control-h\) - (\d+)px\)$/.exec(String(value));
    return m ? Number(m[1]) : null;
  };

  /** `-Npx`, as N; an inset that is not one negative pixel length on every side is no hit area. */
  const outsetOf = (value: JxStyle[string]): number | null => {
    const m = /^-(\d+)px$/.exec(String(value));
    return m ? Number(m[1]) : null;
  };

  /**
   * The pixel width of a rule's `border` (or `borderWidth`), 0 when it declares none or `0`. An
   * absolutely positioned pseudo-element is offset from its containing block's PADDING edge, so on
   * a control that draws a border the outset owes the border width before it reaches past the drawn
   * box at all: jx-button's `inset: -2px` was a 22px hit area over its 1px border, and this gate
   * said 24 for it, because it measured from the border box. Read, not assumed, so a control that
   * grows a border without moving its inset fails here with the number that broke.
   */
  const borderWidthOf = (rule: JxStyle | undefined): number | null => {
    const declared = rule?.["borderWidth"] ?? rule?.["border"];
    if (declared === undefined) {
      return 0;
    }
    const m = /^(\d+)px\b|^0$/.exec(String(declared));
    return m ? Number(m[1] ?? 0) : null;
  };

  /* Every `sm` rule that takes pixels off the token is a shrink of the box under it, and a shrunk
     box owes the difference back as a `::before` outset, so the hit area is the token, which the
     loop above holds at the floor. A document whose `sm` rules shrink nothing (jx-swatch resizes
     its chip, jx-switch its track, jx-action-group overrides a member's inset) registers no test:
     a test that asserts nothing would read as a claim. The rules are gathered at collection time
     for the same reason the loop above is: the sheet is data, and a test per document names the
     document that broke. */
  const shrinking = Object.entries(documents).flatMap(([tag, doc]) => {
    const style = doc.style ?? {};
    const smRules = Object.keys(style)
      .filter((key) => key.includes('[data-size="sm"]'))
      .map((key) => {
        const declarations = getNestedStyle(style, key) ?? {};
        const taken = Object.values(declarations)
          .map((value) => shrinkOf(value))
          .filter((n): n is number => n !== null);
        return { key, declarations, taken };
      })
      .filter(({ taken }) => taken.length > 0);
    return smRules.length > 0 || REPLACED.has(tag) ? [{ tag, style, smRules }] : [];
  });

  for (const { tag, style, smRules } of shrinking) {
    test(`${tag}'s sm size accepts the pointer over ${MINIMUM}px at every density`, () => {
      /* The check is per declaration so a second shrink hidden beside the first cannot ride on
         its pseudo-element. */
      let shrinks = 0;
      for (const { key, declarations, taken } of smRules) {
        shrinks += taken.length;
        if (REPLACED.has(tag)) {
          continue;
        }
        expect(key, `${tag}: an sm shrink of something other than the control`).toContain(
          '[part="control"]',
        );
        const before = getNestedStyle(declarations, "::before");
        expect(before, `${tag}: ${key} shrinks the control and carries no ::before`).toBeDefined();
        expect(before!["content"], `${tag}: ${key}::before generates no box`).toBe('""');
        expect(before!["position"], `${tag}: ${key}::before is in the layout`).toBe("absolute");
        const outset = outsetOf(before!["inset"]);
        expect(
          outset,
          `${tag}: ${key}::before has inset ${String(before!["inset"])}`,
        ).not.toBeNull();
        /* An absolutely positioned pseudo-element measures against its nearest POSITIONED
           ancestor, so an inset on a static control would extend the host or whatever stands
           above it, not the control; the shrunk control must be `position: relative` itself, in
           the sm rule or already in the base control rule (jx-action-button's is, for its badge). */
        const controlRule = getNestedStyle(style, key.replace(/^&\[data-size="sm"\]/, "&"));
        expect(
          [declarations["position"], controlRule?.["position"]],
          `${tag}: ${key} carries a hit area on a control that is not position: relative`,
        ).toContain("relative");
        /* An outset that reaches past the box is still a box, and an absolutely positioned one
           counts toward the SCROLLABLE overflow of the nearest ancestor whose `overflow` is not
           `visible` though nothing paints it: uncontained, every shrunk control touching a
           scroller's edge draws a phantom scrollbar (jx-action-button's did, in Preferences ·
           Keyboard). `contain: layout` keeps it local, and it is the ONLY value that does so
           without taking the hit area away: `content` and `strict` both include PAINT containment,
           which clips a box to its padding edge, and the clipped part is exactly the reach past
           the drawn box this loop just measured — probed in Chrome, `elementFromPoint` 1px outside
           an `sm` action button hit the parent under either value, and `strict` adds size
           containment on top, which collapsed the control from 22px to 20px. This gate used to
           accept all three, so a future element could have passed it with no target at all. */
        const contain = String(declarations["contain"] ?? controlRule?.["contain"] ?? "");
        expect(
          contain,
          `${tag}: ${key} extends its hit area past the box without contain: layout, so a scrolling ancestor counts it as scrollable overflow`,
        ).toMatch(/\blayout\b/);
        expect(
          contain,
          `${tag}: ${key} contains paint, which clips the hit area it just declared to the padding edge`,
        ).not.toMatch(/\b(paint|content|strict)\b/);
        /* The sm rule's own border if it declares one, else the base control rule's: the border
           the shrunk box actually draws, which the outset is measured from the inside of. */
        const border = borderWidthOf(
          "border" in declarations || "borderWidth" in declarations ? declarations : controlRule,
        );
        expect(border, `${tag}: ${key} draws a border this gate cannot read`).not.toBeNull();
        const reach = outset! - border!;
        for (const shrink of taken) {
          for (const [label, base] of [[":root", themeTokens], ...densities] as const) {
            const token = Number(
              /^(\d+)px$/.exec(String(base["--jx-control-h"] ?? themeTokens["--jx-control-h"]))![1],
            );
            const hit = token - shrink + 2 * reach;
            expect(
              hit,
              `${tag} at ${label}: ${token - shrink}px drawn, ${hit}px hit (inset -${outset}px past a ${border}px border)`,
            ).toBeGreaterThanOrEqual(MINIMUM);
          }
        }
      }
      if (REPLACED.has(tag)) {
        expect(
          shrinks,
          `${tag} is listed as a replaced-element field and shrinks nothing`,
        ).toBeGreaterThan(0);
      }
    });
  }
});

describe("stylebook pages", () => {
  for (const [name, page] of Object.entries(stylebook)) {
    test(`${name} passes the overlay and accessibility lints`, () => {
      expect(findPopoverDefects(page)).toEqual([]);
      expect(findA11yDefects(page)).toEqual([]);
    });
  }

  test("exist for every element", () => {
    for (const tag of Object.keys(documents)) {
      expect(Object.keys(stylebook), tag).toContain(`${tag}.jxn`);
    }
  });

  for (const [name, page] of Object.entries(stylebook)) {
    test(`${name} is valid, lint-clean, and references only shipped elements and icons`, async () => {
      const result = await validateDocument(jsonOf(page));
      expect(result.errors).toBeNull();
      expect(result.valid).toBe(true);
      expect(findPopoverDefects(page)).toEqual([]);
      for (const entry of page.$elements ?? []) {
        if (isRef(entry)) {
          const tag = entry.$ref.replace(/^.*\//, "").replace(/\.jxn$/, "");
          expect(Object.keys(documents), entry.$ref).toContain(tag);
        }
      }
      for (const iconName of namesOf(page)) {
        expect(ICON_NAMES, iconName).toContain(iconName);
        expect(Object.keys(list), iconName).toContain(iconName);
      }
    });
  }

  for (const [name, page] of Object.entries(stylebook)) {
    test(`${name} binds no parameterised body to an event`, () => {
      const bound = handlerKeys(jsonOf(page));
      for (const [key, entry] of Object.entries(page.state ?? {})) {
        if (!bound.has(key)) {
          continue;
        }
        expect(parametersOf(entry), `state.${key}`).toBeUndefined();
      }
    });
  }

  test("the icon gallery shows every shipped glyph", () => {
    const names = namesOf(stylebook["jx-icon.jxn"]!);
    expect(names.toSorted()).toEqual([...ICON_NAMES]);
  });
});
