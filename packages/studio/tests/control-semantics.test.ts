/**
 * The control-semantics sweep: every surface document held to the rules of
 * `studio-ui-guidelines.md` §10 that a walk of the JSON can see, and to the Accessible Name row of
 * §14 that rests on the first.
 *
 * One rule so far, `oneName`: a control carries ONE accessible name, so no node sets `title` and
 * `aria-label` to the same value (a screen reader announces it twice), and no `div` or `span`
 * without a `role` carries an `aria-label` (ARIA 1.2 prohibits a name on the generic role). Each
 * rule keeps an allowance map in the shape of `NOT_YET_CONVERTED` in `tests/run-reported.test.ts`,
 * checked both ways: a new finding fails, and so does an allowance whose site is fixed.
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
      const { part } = attributes;
      found.push(`${file}#${part === undefined ? String(node.tagName) : String(part)}`);
    }
  }
  return found;
}

/** Sites allowed to break `oneName`, each with its reason. Empty: the rule holds everywhere. */
const NAME_ALLOWANCES: Readonly<Record<string, string>> = {};

/** Every `oneName` finding across the live surface documents. */
function liveFindings(): string[] {
  const files = readdirSync(SURFACES).filter((name) => name.endsWith(".json"));
  return files.flatMap((file) => {
    const source = readFileSync(join(SURFACES, file), "utf8");
    return oneNameFindings(file, source);
  });
}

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
