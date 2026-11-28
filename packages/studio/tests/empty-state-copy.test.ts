/**
 * The copy rules of studio-ui-guidelines.md §11, held across every surface document.
 *
 * Reads `src/surfaces/*.json` as data and imports nothing from `src`. An empty block is a node
 * whose `part` is `empty` or ends in `-empty`; its first sentence is the first static string under
 * it. Copy a module writes into a template is held by that module's own suite instead.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The slice of a surface document this sweep reads. */
interface DocNode {
  tagName?: string;
  textContent?: string;
  attributes?: Record<string, string>;
  $props?: { disabled?: boolean | { $ref: string }; hint?: string | { $ref: string } };
  children?: DocNode[];
  cases?: Record<string, DocNode>;
  map?: DocNode;
}

interface EmptyBlock {
  path: string;
  node: DocNode;
}

const SURFACES = join(import.meta.dir, "..", "src", "surfaces");

/** What an absence reads like: the shape rule 1 forbids as an empty region's opening. */
const ABSENCE = /^(?:No|Nothing)\b|\bthere is nothing\b|\b(?:has|have) no\b/i;

/**
 * Blocks that are results, not empty regions: a filter or search that matched nothing, a remote
 * listing that came back empty, a failure, a verdict. Key: `<file>/<case path>`.
 */
const RESULTS = {
  "add-repo.json/empty-filter/empty": "a filter that matched nothing",
  "library-pane.json/incomplete/empty": "a scan that did not finish, a failure",
  "panel-elements.json/filtered/empty": "a filter that matched nothing",
  "panel-problems.json/false/empty": "the verdict, nothing needs fixing",
  "seo.json/none/empty": "the verdict, nothing to flag",
  "slash-menu.json/true/empty": "a search that matched nothing",
  "target-line.json/true/empty/affected-empty": "a failure to find what a change affects",
} satisfies Record<string, string>;

const isResult = (key: string): boolean => key in RESULTS;

const isEmptyPart = (part: string) => part === "empty" || part.endsWith("-empty");

/** Every node directly under `node`, through `children`, `map` and `$switch` cases. */
function childrenOf(node: DocNode): DocNode[] {
  return [...(node.children ?? []), ...(node.map ? [node.map] : [])];
}

/** The first static sentence under a node, in document order, or `null`. */
function firstSentence(node: DocNode): string | null {
  const text = node.textContent?.trim() ?? "";
  if (text !== "" && !/^\$\{[^}]*\}$/.test(text)) {
    return text;
  }
  for (const child of [...childrenOf(node), ...Object.values(node.cases ?? {})]) {
    const found = firstSentence(child);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** Every empty block in a document, keyed by the `$switch` case path that reaches it. */
function emptyBlocks(root: DocNode): EmptyBlock[] {
  const found: EmptyBlock[] = [];
  const walk = (node: DocNode, trail: string[]) => {
    const part = node.attributes?.["part"] ?? "";
    const here = isEmptyPart(part) ? [...trail, part] : trail;
    if (isEmptyPart(part)) {
      found.push({ node, path: here.join("/") });
    }
    for (const [name, value] of Object.entries(node.cases ?? {})) {
      walk(value, [...here, name]);
    }
    for (const child of childrenOf(node)) {
      walk(child, here);
    }
  };
  walk(root, []);
  return found;
}

/** Controls under a node that disable themselves, each with whether it binds a `hint`. */
function disabledControls(root: DocNode): { tag: string; hinted: boolean }[] {
  const found: { tag: string; hinted: boolean }[] = [];
  const walk = (node: DocNode) => {
    const props = node.$props;
    if (props && "disabled" in props && props["disabled"] !== false) {
      found.push({
        hinted: "hint" in props || "hint" in (node.attributes ?? {}),
        tag: node.tagName ?? "",
      });
    }
    for (const child of [...childrenOf(node), ...Object.values(node.cases ?? {})]) {
      walk(child);
    }
  };
  walk(root);
  return found;
}

function documents(): { file: string; doc: DocNode }[] {
  return readdirSync(SURFACES)
    .filter((name) => name.endsWith(".json"))
    .map((file) => ({
      // SAFETY: the surface documents are JSON authored in this repository; this reads the few
      // Fields `DocNode` names and ignores the rest.
      doc: JSON.parse(readFileSync(join(SURFACES, file), "utf8")) as DocNode,
      file,
    }));
}

/** Empty blocks whose opening sentence is an absence and that are not listed results. */
function violations(file: string, doc: DocNode): string[] {
  return emptyBlocks(doc).flatMap(({ node, path }) => {
    const sentence = firstSentence(node);
    return sentence !== null && ABSENCE.test(sentence) && !isResult(`${file}/${path}`)
      ? [`${file}/${path}: ${sentence}`]
      : [];
  });
}

describe("empty-state copy sweep", () => {
  test("every empty block opens with what the region is for", () => {
    const bad = documents().flatMap(({ doc, file }) => violations(file, doc));
    expect(bad).toEqual([]);
  });

  test("the results list names only blocks that still read as results", () => {
    const seen = new Set<string>();
    for (const { doc, file } of documents()) {
      for (const { node, path } of emptyBlocks(doc)) {
        const sentence = firstSentence(node);
        if (sentence !== null && ABSENCE.test(sentence)) {
          seen.add(`${file}/${path}`);
        }
      }
    }
    expect(Object.keys(RESULTS).filter((key) => !seen.has(key))).toEqual([]);
  });

  test("a control an empty block disables says why", () => {
    const bad = documents().flatMap(({ doc, file }) =>
      emptyBlocks(doc).flatMap(({ node, path }) =>
        disabledControls(node)
          .filter((control) => !control.hinted)
          .map((control) => `${file}/${path}: ${control.tag}`),
      ),
    );
    expect(bad).toEqual([]);
  });

  test("the sweep sees what it is for", () => {
    const noun = {
      attributes: { part: "empty" },
      children: [{ tagName: "p", textContent: "No project loaded" }],
    };
    expect(violations("x.json", noun)).toEqual(["x.json/empty: No project loaded"]);
    const templated = {
      attributes: { part: "empty" },
      children: [{ tagName: "p", textContent: "${state.message}" }],
    };
    expect(violations("x.json", templated)).toEqual([]);
    const silent: DocNode = {
      attributes: { part: "empty" },
      children: [{ $props: { disabled: true }, tagName: "jx-button" }],
    };
    expect(disabledControls(silent)).toEqual([{ hinted: false, tag: "jx-button" }]);
    const hinted = {
      children: [{ $props: { disabled: true, hint: "why" }, tagName: "jx-button" }],
    };
    expect(disabledControls(hinted)).toEqual([{ hinted: true, tag: "jx-button" }]);
  });
});
