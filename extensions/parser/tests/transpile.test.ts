/**
 * Unit tests for extensions/parser/src/transpile.ts — Jx Markdown transpiler.
 *
 * Covers all exported functions, every mdast node kind in JX_TAG_MAP, directive attribute routing
 * (custom vs standard elements), phrasing unwrap, and the null/edge paths of mdastNodeToJx.
 */
import { describe, expect, test } from "bun:test";

import { buildStyleRules } from "@jxsuite/runtime/css";
import { isNodeObject } from "@jxsuite/schema/guards";
import type { JxElement } from "@jxsuite/schema/types";
import type { MdastNode } from "../src/types";
import {
  applyStyleKeyMapping,
  assignHeadingIds,
  collapseDotPaths,
  collapseStylePaths,
  convertChildren,
  expandDotPaths,
  expandStylePaths,
  htmlToJx,
  isJxMarkdown,
  jxKey,
  mdKey,
  mdastNodeToJx,
  slugifyHeading,
  transpileJxMarkdown,
} from "../src/transpile";
import { serializeJxMarkdown } from "../src/serialize";

/** The single element a conversion produced; text, a fragment or nothing fails the test. */
function elementFrom(result: ReturnType<typeof mdastNodeToJx> | undefined): JxElement {
  if (!isNodeObject(result)) {
    throw new Error(`Expected one element, got ${JSON.stringify(result)}`);
  }
  return result;
}

/** The element at `index` of a children slot; a string, a repeater or a missing entry fails. */
function elementAt(children: JxElement["children"], index: number): JxElement {
  return elementFrom(Array.isArray(children) ? children[index] : undefined);
}

// ─── jxKey / mdKey ──────────────────────────────────────────────────────────

describe("jxKey", () => {
  test("prefixes reserved keywords with $", () => {
    expect(jxKey("prototype")).toBe("$prototype");
    expect(jxKey("ref")).toBe("$ref");
    expect(jxKey("component")).toBe("$component");
    expect(jxKey("props")).toBe("$props");
    expect(jxKey("switch")).toBe("$switch");
    expect(jxKey("elements")).toBe("$elements");
  });

  test("maps -- annotation keys to $ keys", () => {
    expect(jxKey("--title")).toBe("$title");
    expect(jxKey("--description")).toBe("$description");
  });

  test("passes through unknown -- keys", () => {
    expect(jxKey("--dark")).toBe("--dark");
  });

  test("passes through ordinary keys", () => {
    expect(jxKey("style")).toBe("style");
    expect(jxKey("href")).toBe("href");
  });
});

describe("mdKey", () => {
  test("strips $ from reserved keywords", () => {
    expect(mdKey("$prototype")).toBe("prototype");
    expect(mdKey("$ref")).toBe("ref");
    expect(mdKey("$component")).toBe("component");
    expect(mdKey("$props")).toBe("props");
    expect(mdKey("$switch")).toBe("switch");
    expect(mdKey("$elements")).toBe("elements");
  });

  test("maps annotation $ keys to -- keys", () => {
    expect(mdKey("$title")).toBe("--title");
    expect(mdKey("$description")).toBe("--description");
  });

  test("passes through non-reserved $ keys and plain keys", () => {
    expect(mdKey("$schema")).toBe("$schema");
    expect(mdKey("className")).toBe("className");
  });
});

// ─── expandDotPaths / collapseDotPaths ──────────────────────────────────────

describe("expandDotPaths", () => {
  test("keeps flat keys, applying jxKey", () => {
    expect(expandDotPaths({ href: "/x", ref: "#/a" })).toEqual({
      $ref: "#/a",
      href: "/x",
    });
  });

  test("expands dot paths into nested objects", () => {
    expect(expandDotPaths({ "style.color": "red", "style.font.size": "12px" })).toEqual({
      style: { color: "red", font: { size: "12px" } },
    });
  });

  test("applies jxKey to every path segment", () => {
    expect(expandDotPaths({ "props.title": "Hi" })).toEqual({ $props: { title: "Hi" } });
    expect(expandDotPaths({ "children.prototype": "Array" })).toEqual({
      children: { $prototype: "Array" },
    });
  });

  test("replaces a scalar intermediate with an object when a deeper path follows", () => {
    expect(expandDotPaths({ a: "scalar", "a.b": "1" })).toEqual({ a: { b: "1" } });
  });

  test("returns empty object for empty input", () => {
    expect(expandDotPaths({})).toEqual({});
  });
});

describe("collapseDotPaths", () => {
  test("flattens nested objects to dot paths", () => {
    expect(collapseDotPaths({ style: { color: "red", font: { size: "12px" } } })).toEqual({
      "style.color": "red",
      "style.font.size": "12px",
    });
  });

  test("stringifies non-object leaf values", () => {
    expect(collapseDotPaths({ count: 3, flag: true, label: "x" })).toEqual({
      count: "3",
      flag: "true",
      label: "x",
    });
  });

  test("treats arrays as leaves (stringified)", () => {
    expect(collapseDotPaths({ list: [1, 2] })).toEqual({ list: "1,2" });
  });

  test("is the inverse of expandDotPaths for string maps", () => {
    const flat = { "style.color": "red", title: "x" };
    // ExpandDotPaths applies jxKey, which leaves these keys untouched
    expect(collapseDotPaths(expandDotPaths(flat))).toEqual(flat);
  });
});

// ─── style key mapping ──────────────────────────────────────────────────────

describe("applyStyleKeyMapping", () => {
  test("prefixes known pseudo-class names with :", () => {
    expect(applyStyleKeyMapping({ hover: { color: "red" } })).toEqual({
      ":hover": { color: "red" },
    });
    expect(applyStyleKeyMapping({ "first-child": { color: "x" } })).toEqual({
      ":first-child": { color: "x" },
    });
  });

  test("prefixes -- keys with @", () => {
    expect(applyStyleKeyMapping({ "--dark": { color: "white" } })).toEqual({
      "@--dark": { color: "white" },
    });
  });

  test("leaves plain CSS properties untouched", () => {
    expect(applyStyleKeyMapping({ color: "blue", display: "flex" })).toEqual({
      color: "blue",
      display: "flex",
    });
  });
});

describe("expandStylePaths", () => {
  test("expands dot paths and applies style key mapping at the top level", () => {
    expect(expandStylePaths({ "hover.color": "red", color: "blue" })).toEqual({
      ":hover": { color: "red" },
      color: "blue",
    });
  });
});

describe("collapseStylePaths", () => {
  test("strips : from known pseudo-class keys", () => {
    expect(collapseStylePaths({ ":hover": { color: "red" } })).toEqual({
      "hover.color": "red",
    });
  });

  test("strips @ from @-- media keys", () => {
    expect(collapseStylePaths({ "@--dark": { color: "white" } })).toEqual({
      "--dark.color": "white",
    });
  });

  test("keeps unknown : keys as-is", () => {
    expect(collapseStylePaths({ ":not-a-pseudo": "x" })).toEqual({ ":not-a-pseudo": "x" });
  });

  test("round-trips with expandStylePaths", () => {
    const flat = { "--dark.color": "white", "hover.color": "red", color: "blue" };
    expect(collapseStylePaths(expandStylePaths(flat))).toEqual(flat);
  });
});

// ─── isJxMarkdown ───────────────────────────────────────────────────────────

describe("isJxMarkdown", () => {
  test("true when frontmatter has hyphenated tagName", () => {
    expect(isJxMarkdown("---\ntagName: my-card\n---\n\nHello")).toBe(true);
  });

  test("handles CRLF line endings", () => {
    expect(isJxMarkdown("---\r\ntagName: my-card\r\n---\r\n\r\nHello")).toBe(true);
  });

  test("false when no frontmatter", () => {
    expect(isJxMarkdown("# Just a heading")).toBe(false);
  });

  test("false when frontmatter lacks tagName", () => {
    expect(isJxMarkdown("---\ntitle: Hello\n---\n\nBody")).toBe(false);
  });

  test("false when tagName has no hyphen", () => {
    expect(isJxMarkdown("---\ntagName: div\n---\n\nBody")).toBe(false);
  });

  test("false when the hyphen sits only in a YAML comment", () => {
    expect(isJxMarkdown("---\ntagName: div # my-note\n---\n")).toBe(false);
  });

  test("false when nothing precedes the hyphen", () => {
    expect(isJxMarkdown('---\ntagName: "-card"\n---\n')).toBe(false);
  });

  test("false for a non-string tagName", () => {
    expect(isJxMarkdown("---\ntagName:\n  - my-card\n---\n")).toBe(false);
  });

  test("false, without throwing, when the frontmatter does not parse", () => {
    expect(isJxMarkdown("---\ntagName: [my-card\n---\n")).toBe(false);
  });

  test("true for a block-scalar tagName", () => {
    expect(isJxMarkdown("---\ntagName: >-\n  my-card\n---\n")).toBe(true);
  });

  test("true for flow-mapping frontmatter", () => {
    expect(isJxMarkdown("---\n{tagName: my-card}\n---\n")).toBe(true);
  });
});

// ─── mdastNodeToJx: null / edge paths ───────────────────────────────────────

describe("mdastNodeToJx edge cases", () => {
  test("returns null for null / non-object input", () => {
    expect(mdastNodeToJx(null)).toBeNull();
    // A hand-built tree can put a bare string where a node belongs.
    /* SAFETY: deliberately outside MdastNode. A string has no `type`, so every `node.type`
       comparison in mdastNodeToJx fails and the JX_TAG_MAP lookup misses, which returns null before
       any other field is read; that null is what this pins. */
    const strayNode = (value: MdastNode | string) => value as MdastNode;
    expect(mdastNodeToJx(strayNode("text"))).toBeNull();
  });

  test("returns null for yaml and toml nodes", () => {
    expect(mdastNodeToJx({ type: "yaml", value: "a: 1" })).toBeNull();
    expect(mdastNodeToJx({ type: "toml", value: "a = 1" })).toBeNull();
  });

  test("returns null for unknown node types", () => {
    expect(mdastNodeToJx({ type: "made-up" })).toBeNull();
  });

  test("definition nodes render nothing", () => {
    expect(mdastNodeToJx({ type: "definition" })).toBeNull();
    expect(mdastNodeToJx({ type: "footnoteDefinition" })).toBeNull();
  });

  test("unresolved reference nodes keep their text", () => {
    expect(
      mdastNodeToJx({ children: [{ type: "text", value: "label" }], type: "linkReference" }),
    ).toEqual(["label"]);
    expect(mdastNodeToJx({ alt: "pic", type: "imageReference" })).toBe("pic");
    expect(mdastNodeToJx({ type: "imageReference" })).toBe("");
  });

  test("an unannotated footnote reference renders its label as text", () => {
    expect(mdastNodeToJx({ identifier: "a", label: "A", type: "footnoteReference" })).toBe("[^A]");
    expect(mdastNodeToJx({ identifier: "a", type: "footnoteReference" })).toBe("[^a]");
    expect(mdastNodeToJx({ type: "footnoteReference" })).toBe("[^]");
  });

  test("returns null for a node type named like an Object.prototype member", () => {
    // The tag table is a Map, so an inherited name such as `constructor` is not a known node type.
    expect(mdastNodeToJx({ type: "constructor" })).toBeNull();
    expect(mdastNodeToJx({ type: "toString" })).toBeNull();
  });

  test("returns text node value, or null when missing", () => {
    expect(mdastNodeToJx({ type: "text", value: "hi" })).toBe("hi");
    expect(mdastNodeToJx({ type: "text" })).toBeNull();
  });

  test("converts html nodes via htmlToJx", () => {
    const result = mdastNodeToJx({ type: "html", value: "<div>hi</div>" });
    expect(result).toEqual([{ tagName: "div", textContent: "hi" }]);
  });

  test("returns null for html nodes without value", () => {
    expect(mdastNodeToJx({ type: "html" })).toBeNull();
    expect(mdastNodeToJx({ type: "html", value: "" })).toBeNull();
  });
});

// ─── Prototype directives (:::Array) ────────────────────────────────────────

describe("prototype directives", () => {
  test(":::Array directive transpiles to a tagName-less $prototype node", () => {
    const md = [':::Array{items.ref="#/state/rows"}', "${$map.item.name}", ":::", ""].join("\n");
    const doc = transpileJxMarkdown(md);
    const node = elementAt(doc.children, 0);
    expect(node.$prototype).toBe("Array");
    expect(node.tagName).toBeUndefined();
    expect(node.items).toEqual({ $ref: "#/state/rows" });
    expect(node.map).toMatchObject({ tagName: "p", textContent: "${$map.item.name}" });
  });

  test(":::Array nestled among sibling blocks keeps order", () => {
    const md = [
      "# Title",
      "",
      ':::Array{items.ref="#/state/rows"}',
      ":span{}",
      ":::",
      "",
      "End",
      "",
    ].join("\n");
    const doc = transpileJxMarkdown(md);
    expect(elementAt(doc.children, 0).tagName).toBe("h1");
    expect(elementAt(doc.children, 1).$prototype).toBe("Array");
    // Trailing paragraph "End" remains a sibling after the array.
    const last = elementFrom(Array.isArray(doc.children) ? doc.children.at(-1) : undefined);
    const lastChildren = Array.isArray(last.children) ? last.children : [];
    expect(last.textContent ?? lastChildren[0]).toBeDefined();
  });

  test(":::Array with filter and sort attributes", () => {
    const md = [
      ':::Array{items.ref="#/state/rows" filter.ref="#/state/byDate" sort.ref="#/state/asc"}',
      "::li[row]",
      ":::",
      "",
    ].join("\n");
    const node = elementAt(transpileJxMarkdown(md).children, 0);
    expect(node.map).toEqual({ tagName: "li", textContent: "row" });
    expect(node.filter).toEqual({ $ref: "#/state/byDate" });
    expect(node.sort).toEqual({ $ref: "#/state/asc" });
  });
});

// ─── mdastNodeToJx: standard node kinds ─────────────────────────────────────

describe("mdastNodeToJx standard nodes", () => {
  test("heading maps depth to h-tag with textContent", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [{ type: "text", value: "Title" }],
        depth: 3,
        type: "heading",
      }),
    );
    expect(el).toEqual({ tagName: "h3", textContent: "Title" });
  });

  test("paragraph with mixed children gets children array", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [
          { type: "text", value: "Hello " },
          { children: [{ type: "text", value: "world" }], type: "strong" },
        ],
        type: "paragraph",
      }),
    );
    expect(el.tagName).toBe("p");
    expect(el.children).toEqual(["Hello ", { tagName: "strong", textContent: "world" }]);
  });

  test("paragraph with no convertible children has neither textContent nor children", () => {
    const el = elementFrom(mdastNodeToJx({ children: [], type: "paragraph" }));
    expect(el).toEqual({ tagName: "p" });
  });

  test("emphasis and delete map to em / del", () => {
    const em = elementFrom(
      mdastNodeToJx({
        children: [{ type: "text", value: "x" }],
        type: "emphasis",
      }),
    );
    expect(em).toEqual({ tagName: "em", textContent: "x" });

    const del = elementFrom(
      mdastNodeToJx({
        children: [{ type: "text", value: "y" }],
        type: "delete",
      }),
    );
    expect(del).toEqual({ tagName: "del", textContent: "y" });
  });

  test("blockquote wraps block children", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [{ children: [{ type: "text", value: "quoted" }], type: "paragraph" }],
        type: "blockquote",
      }),
    );
    expect(el).toEqual({
      children: [{ tagName: "p", textContent: "quoted" }],
      tagName: "blockquote",
    });
  });

  test("inlineCode becomes code with textContent", () => {
    expect(mdastNodeToJx({ type: "inlineCode", value: "x+1" })).toEqual({
      tagName: "code",
      textContent: "x+1",
    });
    expect(mdastNodeToJx({ type: "inlineCode" })).toEqual({
      tagName: "code",
      textContent: null,
    });
  });

  test("link gets href, optional title, and textContent", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [{ type: "text", value: "site" }],
        title: "Tip",
        type: "link",
        url: "https://example.com",
      }),
    );
    expect(el).toEqual({
      attributes: { href: "https://example.com", title: "Tip" },
      tagName: "a",
      textContent: "site",
    });
  });

  test("link without title or url defaults href to empty string", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [
          { type: "text", value: "a" },
          { children: [{ type: "text", value: "b" }], type: "emphasis" },
        ],
        type: "link",
      }),
    );
    expect(el.attributes).toEqual({ href: "" });
    expect(el.children).toEqual(["a", { tagName: "em", textContent: "b" }]);
  });

  test("image gets src, alt, and optional title", () => {
    expect(
      mdastNodeToJx({
        alt: "A cat",
        title: "Cat",
        type: "image",
        url: "/cat.png",
      }),
    ).toEqual({ attributes: { alt: "A cat", src: "/cat.png", title: "Cat" }, tagName: "img" });

    expect(mdastNodeToJx({ type: "image" })).toEqual({
      attributes: { alt: "", src: "" },
      tagName: "img",
    });
  });

  test("unordered list with items", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [
          {
            children: [{ children: [{ type: "text", value: "one" }], type: "paragraph" }],
            type: "listItem",
          },
        ],
        ordered: false,
        type: "list",
      }),
    );
    expect(el.tagName).toBe("ul");
    expect(el.children).toEqual([{ tagName: "li", textContent: "one" }]);
  });

  test("a task item with no content holds only its checkbox", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [{ checked: false, type: "listItem" }],
        type: "list",
      }),
    );
    expect(el.className).toBe("contains-task-list");
    expect(el.children).toEqual([
      {
        children: [{ attributes: { disabled: "", type: "checkbox" }, tagName: "input" }],
        className: "task-list-item",
        tagName: "li",
      },
    ]);
  });

  test("a hand-built item with two children is loose", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [
          {
            children: [
              { children: [{ type: "text", value: "one" }], type: "paragraph" },
              { children: [{ type: "text", value: "two" }], type: "paragraph" },
            ],
            type: "listItem",
          },
        ],
        ordered: false,
        type: "list",
      }),
    );
    expect(el.children).toEqual([
      {
        children: [
          { tagName: "p", textContent: "one" },
          { tagName: "p", textContent: "two" },
        ],
        tagName: "li",
      },
    ]);
  });

  test("ordered list with non-default start gets start attribute", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [],
        ordered: true,
        start: 4,
        type: "list",
      }),
    );
    expect(el.tagName).toBe("ol");
    expect(el.attributes).toEqual({ start: "4" });
    expect(el.children).toBeUndefined();
  });

  test("ordered list starting at 1 omits start attribute", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [],
        ordered: true,
        start: 1,
        type: "list",
      }),
    );
    expect(el.attributes).toBeUndefined();
  });

  test("code block becomes pre > code with language class", () => {
    expect(mdastNodeToJx({ lang: "js", type: "code", value: "let a = 1;" })).toEqual({
      children: [{ className: "language-js", tagName: "code", textContent: "let a = 1;" }],
      tagName: "pre",
    });
  });

  test("code block without language omits className", () => {
    expect(mdastNodeToJx({ type: "code", value: "plain" })).toEqual({
      children: [{ tagName: "code", textContent: "plain" }],
      tagName: "pre",
    });
  });

  test("thematicBreak and break map to hr / br", () => {
    expect(mdastNodeToJx({ type: "thematicBreak" })).toEqual({ tagName: "hr" });
    expect(mdastNodeToJx({ type: "break" })).toEqual({ tagName: "br" });
  });

  test("table splits first row into thead, rest into tbody", () => {
    const row = (cells: string[], isHeader?: boolean) => ({
      children: cells.map((value) => {
        const cell: MdastNode = { children: [{ type: "text", value }], type: "tableCell" };
        if (isHeader) {
          cell.isHeader = true;
        }
        return cell;
      }),
      type: "tableRow",
    });
    const el = elementFrom(
      mdastNodeToJx({
        children: [row(["Name"], true), row(["Ada"])],
        type: "table",
      }),
    );

    expect(el.tagName).toBe("table");
    expect(el.children).toEqual([
      {
        children: [{ children: [{ tagName: "th", textContent: "Name" }], tagName: "tr" }],
        tagName: "thead",
      },
      {
        children: [{ children: [{ tagName: "td", textContent: "Ada" }], tagName: "tr" }],
        tagName: "tbody",
      },
    ]);
  });

  test("table with a single row emits only thead", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [
          {
            children: [{ children: [{ type: "text", value: "Solo" }], type: "tableCell" }],
            type: "tableRow",
          },
        ],
        type: "table",
      }),
    );
    expect(el.children).toHaveLength(1);
    expect(elementAt(el.children, 0).tagName).toBe("thead");
  });

  test("empty table emits no children", () => {
    const el = elementFrom(mdastNodeToJx({ children: [], type: "table" }));
    expect(el).toEqual({ children: [], tagName: "table" });
  });
});

// ─── directives ─────────────────────────────────────────────────────────────

describe("mdastNodeToJx directives", () => {
  test("leafDirective converts to bare element with routed attributes", () => {
    const el = elementFrom(
      mdastNodeToJx({
        attributes: { ref: "#/x", src: "/img.png" },
        name: "img",
        type: "leafDirective",
      }),
    );
    expect(el).toEqual({ $ref: "#/x", attributes: { src: "/img.png" }, tagName: "img" });
  });

  test("textDirective with single text child uses textContent", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [{ type: "text", value: "hi" }],
        name: "span",
        type: "textDirective",
      }),
    );
    expect(el).toEqual({ tagName: "span", textContent: "hi" });
  });

  test("textDirective with mixed children uses children array", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [
          { type: "text", value: "a " },
          { children: [{ type: "text", value: "b" }], type: "strong" },
        ],
        name: "span",
        type: "textDirective",
      }),
    );
    expect(el.children).toEqual(["a ", { tagName: "strong", textContent: "b" }]);
    expect(el.textContent).toBeUndefined();
  });

  test("textDirective without children stays bare", () => {
    const el = elementFrom(mdastNodeToJx({ name: "wbr", type: "textDirective" }));
    expect(el).toEqual({ tagName: "wbr" });
  });

  test("standard element: DOM props stay element-level, rest become attributes", () => {
    const el = elementFrom(
      mdastNodeToJx({
        attributes: {
          "aria-label": "Close",
          className: "btn",
          "data-x": "1",
          href: "/go",
          id: "main",
          onclick: "doThing()",
          slot: "footer",
          type: "button",
        },
        name: "a",
        type: "leafDirective",
      }),
    );

    expect(el.tagName).toBe("a");
    expect(el.id).toBe("main");
    expect(el.className).toBe("btn");
    expect(el.onclick).toBe("doThing()");
    expect(el.attributes).toEqual({
      "aria-label": "Close",
      "data-x": "1",
      href: "/go",
      slot: "footer",
      type: "button",
    });
  });

  test("standard element: style dot-paths build a style object with pseudo mapping", () => {
    const el = elementFrom(
      mdastNodeToJx({
        attributes: { "style.color": "blue", "style.hover.color": "red" },
        name: "div",
        type: "leafDirective",
      }),
    );
    expect(el.style).toEqual({ ":hover": { color: "red" }, color: "blue" });
  });

  test("custom element: structural keys element-level, unknown keys become attributes", () => {
    const el = elementFrom(
      mdastNodeToJx({
        attributes: {
          ref: "#/$defs/thing",
          "style.color": "red",
          textContent: "Hi",
          variant: "primary",
        },
        name: "my-card",
        type: "leafDirective",
      }),
    );

    expect(el.tagName).toBe("my-card");
    expect(el.$ref).toBe("#/$defs/thing");
    expect(el.style).toEqual({ color: "red" });
    expect(el.textContent).toBe("Hi");
    expect(el.attributes).toEqual({ variant: "primary" });
  });

  test("custom element: props.* dot paths land in $props", () => {
    const el = elementFrom(
      mdastNodeToJx({
        attributes: { "props.count": "3", "props.title": "Hi" },
        name: "my-counter",
        type: "leafDirective",
      }),
    );
    expect(el.$props).toEqual({ count: "3", title: "Hi" });
  });

  // "props" is a JX_DOLLAR_KEYS entry, so expandDotPaths renames it to "$props" whether or not it
  // Carries a dot-path — the bare form takes the exact same route as a dotted one.
  test("custom element: a bare props attribute (no dot-path) still lands in $props", () => {
    const el = elementFrom(
      mdastNodeToJx({
        attributes: { props: "literal" },
        name: "my-counter",
        type: "leafDirective",
      }),
    );
    expect(el).toMatchObject({ $props: "literal" });
  });

  test("containerDirective converts block children", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [
          { children: [{ type: "text", value: "one" }], type: "paragraph" },
          { children: [{ type: "text", value: "two" }], type: "paragraph" },
        ],
        name: "section",
        type: "containerDirective",
      }),
    );
    expect(el.children).toEqual([
      { tagName: "p", textContent: "one" },
      { tagName: "p", textContent: "two" },
    ]);
  });

  test("containerDirective with a single text child collapses to textContent", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [{ children: [{ type: "text", value: "solo" }], type: "paragraph" }],
        name: "div",
        type: "containerDirective",
      }),
    );
    // Div is not a phrasing element, so the paragraph wrapper is kept
    expect(el.children).toEqual([{ tagName: "p", textContent: "solo" }]);
  });

  test("phrasing container unwraps paragraph children", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [
          {
            children: [
              { type: "text", value: "Click " },
              { children: [{ type: "text", value: "me" }], type: "strong" },
            ],
            type: "paragraph",
          },
        ],
        name: "button",
        type: "containerDirective",
      }),
    );
    expect(el.tagName).toBe("button");
    expect(el.children).toEqual(["Click ", { tagName: "strong", textContent: "me" }]);
  });

  test("phrasing container with a single unwrapped text child uses textContent", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [{ children: [{ type: "text", value: "just text" }], type: "paragraph" }],
        name: "button",
        type: "containerDirective",
      }),
    );
    expect(el).toEqual({ tagName: "button", textContent: "just text" });
  });

  test("phrasing container spreads array results from inline html children", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [
          {
            children: [{ type: "html", value: "<b>a</b><i>b</i>" }],
            type: "paragraph",
          },
        ],
        name: "button",
        type: "containerDirective",
      }),
    );
    expect(el.children).toEqual([
      { tagName: "b", textContent: "a" },
      { tagName: "i", textContent: "b" },
    ]);
  });

  test("phrasing container skips null inline children", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [
          {
            children: [{ type: "definition" }, { type: "text", value: "kept" }],
            type: "paragraph",
          },
        ],
        name: "button",
        type: "containerDirective",
      }),
    );
    expect(el).toEqual({ tagName: "button", textContent: "kept" });
  });

  test("non-phrasing container spreads array results from block html children", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [{ type: "html", value: "<span>a</span><span>b</span>" }],
        name: "div",
        type: "containerDirective",
      }),
    );
    expect(el.children).toEqual([
      { tagName: "span", textContent: "a" },
      { tagName: "span", textContent: "b" },
    ]);
  });

  test("non-phrasing container skips null children", () => {
    const el = elementFrom(
      mdastNodeToJx({
        children: [{ type: "definition" }],
        name: "div",
        type: "containerDirective",
      }),
    );
    expect(el).toEqual({ tagName: "div" });
  });

  test("children descriptor from dot-path attributes is not overwritten by body", () => {
    const el = elementFrom(
      mdastNodeToJx({
        attributes: { "children.items.ref": "#/$defs/items", "children.prototype": "Array" },
        children: [{ children: [{ type: "text", value: "fallback" }], type: "paragraph" }],
        name: "div",
        type: "containerDirective",
      }),
    );
    expect(el.children).toEqual({ $prototype: "Array", items: { $ref: "#/$defs/items" } });
  });
});

// ─── convertChildren ────────────────────────────────────────────────────────

describe("convertChildren", () => {
  test("returns [] for missing input", () => {
    expect(convertChildren()).toEqual([]);
    // SAFETY: deliberately outside the optional parameter; convertChildren tests `!children`, so null takes undefined's early return.
    const nullChildren = (value: MdastNode[] | null) => value as MdastNode[];
    expect(convertChildren(nullChildren(null))).toEqual([]);
  });

  test("filters nulls and flattens arrays", () => {
    const result = convertChildren([
      { type: "definition" },
      { type: "text", value: "t" },
      { type: "html", value: "<u>a</u><u>b</u>" },
    ]);
    expect(result).toEqual([
      "t",
      { tagName: "u", textContent: "a" },
      { tagName: "u", textContent: "b" },
    ]);
  });
});

// ─── htmlToJx re-export ─────────────────────────────────────────────────────

describe("htmlToJx re-export", () => {
  test("is exported and converts html fragments", () => {
    expect(htmlToJx("<p>hi</p>")).toEqual([{ tagName: "p", textContent: "hi" }]);
  });
});

// ─── transpileJxMarkdown (end-to-end) ───────────────────────────────────────

describe("transpileJxMarkdown", () => {
  test("merges frontmatter into the document root", () => {
    const doc = transpileJxMarkdown("---\ntagName: my-page\ntitle: Home\n---\n\nHello\n");
    expect(doc.tagName).toBe("my-page");
    expect(doc.title).toBe("Home");
    expect(doc.children).toEqual([{ tagName: "p", textContent: "Hello" }]);
  });

  test("returns an empty document for empty source", () => {
    expect(transpileJxMarkdown("")).toEqual({});
  });

  test("frontmatter-only source has no children", () => {
    const doc = transpileJxMarkdown("---\ntagName: my-page\n---\n");
    expect(doc).toEqual({ tagName: "my-page" });
  });

  test("converts headings, code fences, breaks, and tables", () => {
    const doc = transpileJxMarkdown(
      [
        "# Title",
        "",
        "```js",
        "let a = 1;",
        "```",
        "",
        "---",
        "",
        "| Name | Age |",
        "| ---- | --- |",
        "| Ada  | 36  |",
        "",
      ].join("\n"),
    );
    expect(doc.children).toEqual([
      { tagName: "h1", textContent: "Title" },
      {
        children: [{ className: "language-js", tagName: "code", textContent: "let a = 1;" }],
        tagName: "pre",
      },
      { tagName: "hr" },
      {
        children: [
          {
            children: [
              {
                children: [
                  // The first GFM row is the header row — its cells are retagged to <th>
                  { tagName: "th", textContent: "Name" },
                  { tagName: "th", textContent: "Age" },
                ],
                tagName: "tr",
              },
            ],
            tagName: "thead",
          },
          {
            children: [
              {
                children: [
                  { tagName: "td", textContent: "Ada" },
                  { tagName: "td", textContent: "36" },
                ],
                tagName: "tr",
              },
            ],
            tagName: "tbody",
          },
        ],
        tagName: "table",
      },
    ]);
  });

  test("hard break inside a paragraph becomes br", () => {
    const doc = transpileJxMarkdown("line one\\\nline two\n");
    const p = elementAt(doc.children, 0);
    expect(p.tagName).toBe("p");
    expect(p.children).toEqual(["line one", { tagName: "br" }, "line two"]);
  });

  test("strikethrough (gfm) becomes del", () => {
    const doc = transpileJxMarkdown("~~gone~~\n");
    const p = elementAt(doc.children, 0);
    expect(p.textContent).toBeUndefined();
    expect(p.children).toEqual([{ tagName: "del", textContent: "gone" }]);
  });

  test("container directive with attributes round-trips through the pipeline", () => {
    const doc = transpileJxMarkdown(
      [
        ":::my-card{ref=#/$defs/card style.color=red variant=primary}",
        "Body **text**",
        ":::",
        "",
      ].join("\n"),
    );
    const card = elementAt(doc.children, 0);
    expect(card.tagName).toBe("my-card");
    expect(card.$ref).toBe("#/$defs/card");
    expect(card.style).toEqual({ color: "red" });
    expect(card.attributes).toEqual({ variant: "primary" });
    expect(card.children).toEqual([
      { children: ["Body ", { tagName: "strong", textContent: "text" }], tagName: "p" },
    ]);
  });

  test("text directive inline in a paragraph", () => {
    const doc = transpileJxMarkdown("Press :kbd[Ctrl+S] to save.\n");
    const p = elementAt(doc.children, 0);
    expect(p.children).toEqual(["Press ", { tagName: "kbd", textContent: "Ctrl+S" }, " to save."]);
  });

  test("block html in the body is flattened into children", () => {
    const doc = transpileJxMarkdown("<aside>one</aside><aside>two</aside>\n");
    expect(doc.children).toEqual([
      { tagName: "aside", textContent: "one" },
      { tagName: "aside", textContent: "two" },
    ]);
  });

  test("annotation attributes (--title) become $ keys", () => {
    const doc = transpileJxMarkdown('::my-widget{--title="Widget Title"}\n');
    const widget = elementAt(doc.children, 0);
    expect(widget.$title).toBe("Widget Title");
  });
});

// ─── assignHeadingIds / slugifyHeading units ──────────────────────────────────

describe("assignHeadingIds", () => {
  test("mutates headings depth-first and returns matching toc entries", () => {
    const tree: (JxElement | string)[] = [
      { tagName: "h2", textContent: "One" },
      { children: [{ tagName: "h3", textContent: "Nested" }], tagName: "section" },
      "loose text",
    ];
    const toc = assignHeadingIds(tree);
    expect(elementAt(tree, 0).id).toBe("one");
    expect(toc).toEqual([
      { depth: 2, id: "one", text: "One" },
      { depth: 3, id: "nested", text: "Nested" },
    ]);
  });

  test("pre-existing ids are respected and still claim their slug", () => {
    const tree: JxElement[] = [
      { id: "custom", tagName: "h2", textContent: "Setup" },
      { tagName: "h2", textContent: "Setup" },
    ];
    const toc = assignHeadingIds(tree);
    expect(toc.map((e) => e.id)).toEqual(["custom", "setup"]);
    expect(elementAt(tree, 1).id).toBe("setup");
  });

  test("missing children yield no entries", () => {
    expect(assignHeadingIds()).toEqual([]);
  });
});

describe("slugifyHeading", () => {
  const legacy = (text: string) =>
    text
      .toLowerCase()
      .replaceAll(/[^\w\s-]/g, "")
      .replaceAll(/\s+/g, "-")
      .replaceAll(/-+/g, "-")
      .replaceAll(/^-|-$/g, "");

  test("lowercases, strips punctuation, and collapses whitespace", () => {
    expect(slugifyHeading("The `emit` Capability!")).toBe("the-emit-capability");
    expect(slugifyHeading("  spaced   out  ")).toBe("spaced-out");
  });

  test("the two spellings of an accented heading produce ONE anchor", () => {
    /*
     * UAX #15. "Café" typed on macOS is `e` + U+0301; typed on Windows it is U+00E9. They render
     * identically and compare unequal, so a link written against one heading stopped working when
     * someone re-typed the heading.
     */
    const decomposed = "Cafe\u0301 Menu";
    const precomposed = "Caf\u00E9 Menu";
    expect(decomposed).not.toBe(precomposed);
    expect(slugifyHeading(decomposed)).toBe(slugifyHeading(precomposed));
    expect(slugifyHeading(precomposed)).toBe("café-menu");
  });

  test("non-Latin headings keep their letters instead of vanishing", () => {
    // `\w` is ASCII-only, so these used to strip to nothing and fall back to "section".
    expect(slugifyHeading("日本語の見出し")).toBe("日本語の見出し");
    expect(slugifyHeading("Привет мир")).toBe("привет-мир");
    expect(slugifyHeading("مرحبا بالعالم")).toBe("مرحبا-بالعالم");
  });

  test("every pure-ASCII heading is byte-identical to the old implementation", () => {
    /*
     * The mitigation that makes this change safe to ship: `\w` includes `_` and `\p{L}\p{N}` does
     * not, so `_` is kept in the class explicitly. Nothing on an English site moves, which is what
     * lets existing anchors and the links pointing at them survive.
     */
    const corpus = [
      "The `emit` Capability!",
      "  spaced   out  ",
      "snake_case_heading",
      "Getting Started — Part 2",
      "API reference (v3.1)",
      "What's new?",
      "100% coverage",
      "A/B testing & you",
      "-leading and trailing-",
      "under_score-and-hyphen",
      "CAPS LOCK HEADING",
      "",
      "!!!",
      "tabs\tand\nnewlines",
    ];
    for (const heading of corpus) {
      expect(slugifyHeading(heading)).toBe(legacy(heading));
    }
  });

  test("a heading keeps the combining marks its script is written with", () => {
    expect(slugifyHeading("नमस्ते दुनिया")).toBe("नमस्ते-दुनिया");
    expect(slugifyHeading("สวัสดีชาวโลก")).toBe("สวัสดีชาวโลก");
    expect(slugifyHeading("வணக்கம் உலகம்")).toBe("வணக்கம்-உலகம்");
    expect(slugifyHeading("مَرْحَبًا")).toBe("مَرْحَبًا");
    expect(slugifyHeading("שָׁלוֹם עוֹלָם")).toBe("שָׁלוֹם-עוֹלָם");
    // NFC does not compose the nukta, so the mark stays a separate code point.
    expect([...slugifyHeading("क\u093Cलम")].map((c) => c.codePointAt(0)?.toString(16))).toEqual([
      "915",
      "93c",
      "932",
      "92e",
    ]);
    expect([...slugifyHeading("\u0958लम")].map((c) => c.codePointAt(0)?.toString(16))).toEqual([
      "915",
      "93c",
      "932",
      "92e",
    ]);
  });

  test("a mark with no precomposed form survives after NFC", () => {
    expect(slugifyHeading("q\u0303 tilde")).toBe("q\u0303-tilde");
    expect(slugifyHeading("Cafe\u0301")).toBe(slugifyHeading("Caf\u00E9"));
  });

  test("presentation marks never reach the slug", () => {
    expect(slugifyHeading("\u2764\uFE0F Love")).toBe("love");
    expect(slugifyHeading("\u2714\uFE0F Done")).toBe("done");
    expect(slugifyHeading("1\uFE0F\u20E3 Install")).toBe("1-install");
    expect(slugifyHeading("#\uFE0F\u20E3 hash")).toBe("hash");
    expect(slugifyHeading("葛\u{E0100}城")).toBe("葛城");
    expect(slugifyHeading("a\u20DD enclosed")).toBe("a-enclosed");
  });

  test("a mark goes with the character it was written on", () => {
    expect(slugifyHeading("a!\u0301b")).toBe("ab");
    expect(slugifyHeading(" \u0301lead")).toBe("lead");
    expect(slugifyHeading("\u0301")).toBe("");
  });

  test("casing never adds a mark", () => {
    expect(slugifyHeading("İstanbul")).toBe("istanbul");
    expect(slugifyHeading("İletişim")).toBe("iletişim");
    expect(slugifyHeading("I")).toBe("i");
  });

  test("every ASCII pair is byte-identical to the old implementation", () => {
    for (let a = 0; a < 128; a += 1) {
      for (let b = 0; b < 128; b += 1) {
        const text = `x${String.fromCodePoint(a)}${String.fromCodePoint(b)}y`;
        expect(slugifyHeading(text)).toBe(legacy(text));
      }
    }
  });
});

describe("overlay style keys — the states a popover in a .md component needs", () => {
  test("popover-open, open and modal become pseudo-classes", () => {
    expect(applyStyleKeyMapping({ "popover-open": { display: "flex" } })).toEqual({
      ":popover-open": { display: "flex" },
    });
    expect(applyStyleKeyMapping({ open: { color: "red" } })).toEqual({ ":open": { color: "red" } });
    expect(applyStyleKeyMapping({ modal: { inset: "0" } })).toEqual({ ":modal": { inset: "0" } });
  });

  test("backdrop becomes a pseudo-ELEMENT, with two colons", () => {
    expect(applyStyleKeyMapping({ backdrop: { opacity: "1" } })).toEqual({
      "::backdrop": { opacity: "1" },
    });
  });

  test("both round-trip through collapseStylePaths", () => {
    const style = { "::backdrop": { opacity: "1" }, ":popover-open": { display: "flex" } };
    expect(collapseStylePaths(style)).toEqual({
      "backdrop.opacity": "1",
      "popover-open.display": "flex",
    });
    const roundTripped = expandDotPaths(collapseStylePaths(style));
    expect(applyStyleKeyMapping(roundTripped)).toEqual(style);
  });

  test("an unmapped key stays bare — which is why the mapping had to exist", () => {
    // Before these names were known, `collectStyles` read the bare key as a descendant TYPE
    // Selector and emitted `#panel popover-open { … }`: a rule matching nothing, silently.
    expect(applyStyleKeyMapping({ "not-a-pseudo": { x: "1" } })).toEqual({
      "not-a-pseudo": { x: "1" },
    });
  });
});

describe("pseudo-element style keys take two colons", () => {
  test("placeholder, selection, before and after become pseudo-elements", () => {
    for (const name of ["placeholder", "selection", "before", "after"]) {
      expect(applyStyleKeyMapping({ [name]: { color: "x" } })).toEqual({
        [`::${name}`]: { color: "x" },
      });
    }
  });

  test("the rule is one the browser keeps", () => {
    const tree = transpileJxMarkdown(
      '::input{style.placeholder.color="gray" style.selection.color="red"}',
    );
    const { style } = elementAt(tree.children, 0);
    const rules = buildStyleRules(style ?? {}, { scope: "#x" });
    expect(rules.map((r) => r.text)).toEqual([
      "#x::placeholder { color: gray }",
      "#x::selection { color: red }",
    ]);
  });

  test("each collapses to its bare name and re-expands to itself", () => {
    const style = { "::placeholder": { color: "gray" }, "::before": { content: "'x'" } };
    const flat = collapseStylePaths(style);
    expect(flat).toEqual({ "placeholder.color": "gray", "before.content": "'x'" });
    expect(expandStylePaths(flat)).toEqual(style);
  });

  test("a key the mapping never writes is kept as written", () => {
    const style = { ":placeholder": { color: "b" }, "::marker": { color: "r" } };
    const flat = collapseStylePaths(style);
    expect(flat).toEqual({ ":placeholder.color": "b", "::marker.color": "r" });
    expect(expandStylePaths(flat)).toEqual(style);
  });
});

describe("style keys are restored at every depth", () => {
  test("a state inside a breakpoint, and a breakpoint inside a state", () => {
    const tree = transpileJxMarkdown(
      '::button{style.--md.hover.color="x" style.hover.--md.gap="1rem" style.hover.placeholder.color="y"}',
    );
    const { style } = elementAt(tree.children, 0);
    expect(style).toEqual({
      "@--md": { ":hover": { color: "x" } },
      ":hover": { "@--md": { gap: "1rem" }, "::placeholder": { color: "y" } },
    });
    const rules = buildStyleRules(style ?? {}, {
      scope: "#x",
      mediaQueries: { "--md": "(min-width: 768px)" },
    });
    const selectors = rules.map((r) => r.selector);
    expect(selectors).toContain("#x:hover");
    expect(selectors).toContain("#x:hover::placeholder");
    for (const sel of selectors) {
      expect(sel).not.toContain(" ");
    }
  });

  test("a custom property keeps its name, at the top and inside a block", () => {
    const tree = transpileJxMarkdown(
      '::div{style.--accent="teal" style.hover.--accent="navy" style.--glow.ref="#/state/glow"}',
    );
    const { style } = elementAt(tree.children, 0);
    expect(style).toEqual({
      "--accent": "teal",
      ":hover": { "--accent": "navy" },
      "--glow": { $ref: "#/state/glow" },
    });
    const rules = buildStyleRules({ "--accent": "teal" }, { scope: "#x" });
    expect(rules.map((r) => r.text)).toEqual(["#x { --accent: teal }"]);
  });

  test("only a block is mapped", () => {
    const style = { hover: "x", "first-child": "x", "@font-face": [{ "font-family": "A" }] };
    expect(applyStyleKeyMapping(style)).toEqual(style);
  });

  test("collapseStylePaths inverts every depth", () => {
    const style = {
      "@--md": { ":hover": { color: "x" } },
      ":hover": {
        "@--md": { gap: "1rem" },
        "::placeholder": { color: "y" },
        "--accent": "navy",
      },
      "--accent": "teal",
      "--glow": { $ref: "#/state/glow" },
    };
    expect(expandStylePaths(collapseStylePaths(style))).toEqual(style);
  });

  test("a Studio save and reopen keeps nested states and custom properties", () => {
    const doc = {
      tagName: "my-x",
      children: [
        {
          tagName: "button",
          style: {
            "@--dark": { ":hover": { color: "x" } },
            "--brand": "red",
            "::placeholder": { color: "gray" },
          },
        },
      ],
    };
    expect(transpileJxMarkdown(serializeJxMarkdown(doc))).toEqual(doc);
  });
});
