/**
 * Roundtrip mode is the inverse of the transpiler (jx-markdown.md §12.8): every output here is fed
 * back through `transpileJxMarkdown`, so each row states what a saved document reopens as.
 */

import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { resolve } from "node:path";
import type { JsonValue, JxDocument, JxElement } from "@jxsuite/schema/types";
import { serializeJxMarkdown } from "../src/serialize.ts";
import { transpileJxMarkdown } from "../src/transpile.ts";

const ROOT = resolve(import.meta.dir, "../../..");

/** What a row may put among an element's children. */
type Slot = JxElement | string | number;

/** An element's other keys, as hand-built JSON. */
type Field = JsonValue | Slot | Field[] | Partial<Record<string, JsonValue | Slot>>;
type Fields = Record<string, Field>;

/* SAFETY: the rows are hand-built, some of them deliberately not valid elements. The serializer
   takes any JSON value and either writes it or refuses it, which these tests pin. */
const asElement = <Input>(value: Input) => value as JxElement;
/* SAFETY: as above, for a whole document. */
const asDoc = <Input>(value: Input) => value as JxDocument;
const roundTrip = (doc: JxDocument) => transpileJxMarkdown(serializeJxMarkdown(doc));

/** A document of one or more root children. */
const docOf = (...children: Slot[]) => asDoc({ children });

const tag = (tagName: string, rest: Fields = {}) => asElement({ tagName, ...rest });
const text = (tagName: string, textContent: string, rest: Fields = {}) =>
  tag(tagName, { textContent, ...rest });
const kids = (tagName: string, children: Slot[], rest: Fields = {}) =>
  tag(tagName, { children, ...rest });

const PATTERNS = [
  "examples/**/*.md",
  "packages/create/template/**/*.md",
  "packages/create/templates/**/*.md",
  "packages/starters/sites/**/*.md",
];

const scan = (pattern: string) => [...new Glob(pattern).scanSync({ cwd: ROOT })];
const tracked = PATTERNS.flatMap((pattern) => scan(pattern)).filter(
  (path) => !path.split("/").some((part) => part === "node_modules" || part === "dist"),
);

describe("tracked documents are fixed points", () => {
  test("the corpus reaches every root that holds documents", () => {
    for (const root of ["examples/", "packages/create/", "packages/starters/"]) {
      expect(tracked.some((path) => path.startsWith(root))).toBe(true);
    }
  });

  test.each(tracked)("%s", async (path) => {
    const parsed = transpileJxMarkdown(await Bun.file(resolve(ROOT, path)).text());
    expect(roundTrip(parsed)).toEqual(parsed);
  });
});

describe("the spec's examples are fixed points", async () => {
  const spec = await Bun.file(resolve(ROOT, "specs/jx-markdown.md")).text();
  const fences = [...spec.matchAll(/^(`{3,})markdown\n([\s\S]*?)^\1$/gm)].map(
    (m, i): [number, string] => [i + 1, m[2] ?? ""],
  );

  test("the spec has examples", () => {
    expect(fences.length).toBeGreaterThan(0);
  });

  test.each(fences)("fence %i", (_index, source) => {
    const parsed = transpileJxMarkdown(source);
    expect(roundTrip(parsed)).toEqual(parsed);
  });
});

const styledCell = (content: Fields) => {
  const head = kids("tr", [text("th", "h")]);
  const body = kids("tr", [tag("td", content)]);
  return kids("table", [kids("thead", [head]), kids("tbody", [body])]);
};

const styled = (style: Fields) => text("div", "x", { style });

const oneCell = kids("tr", [text("td", "1")]);
const twoHeads = kids("tr", [text("th", "a"), text("th", "b")]);

const EXACT: [string, JxElement][] = [
  ...["div", "section", "option", "my-card"].map((name): [string, JxElement] => {
    const content = text(name, "  a *b* [c] <d> &amp; :e\nf ](g) `h` | # ");
    return [`static text on ${name}`, content];
  }),
  ["a phrasing tag holding two paragraphs", kids("p", [text("p", "One"), text("p", "Two")])],
  [
    "inline children with a break, code holding a bracket or line ending, and a classed span",
    kids("div", [
      "a",
      tag("br"),
      text("code", "x]y"),
      text("code", "m\nn"),
      text("span", "s", { className: "c" }),
      "z",
    ]),
  ],
  ["private-use characters, as an icon font writes them", text("p", "a \uE000\uE004 b")],
  [
    "every other state and pseudo-element name",
    styled({
      ":open": { opacity: "1" },
      ":modal": { opacity: "1" },
      ":focus-visible": { opacity: "1" },
      ":active": { opacity: "1" },
      "::selection": { color: "red" },
      "::before": { content: "a" },
      "::after": { content: "b" },
    }),
  ],
  ["a hard break opening a second-level heading", kids("h2", [tag("br"), "a"])],
  ["a mark inside itself", kids("p", ["x ", kids("del", [text("del", "a")]), " y"])],
  ["two deletions side by side", kids("p", [text("del", "a"), text("del", "b")])],
  ["two code spans side by side", kids("p", [text("code", "a"), text("code", "b")])],
  ["braces after an inline element", kids("p", [text("span", "s"), "{x}"])],
  ["a colon before an inline element", kids("p", ["a:", text("span", "s")])],
  ["two empty inline elements side by side", kids("p", ["a", tag("span"), tag("span"), "b"])],
  [
    "a line ending in an inline element's attribute",
    kids("p", ["a ", text("span", "s", { attributes: { "data-x": "1\n2" } })]),
  ],
  ["inline elements with no text", kids("div", [text("strong", "a"), text("em", "b")])],
  ["text, a space and an element", kids("div", [text("em", "a"), " ", text("strong", "b")])],
  ["a button", kids("button", ["Go ", text("strong", "now")])],
  ["a styled cell", styledCell({ children: ["a ", text("em", "b")], style: { color: "red" } })],
  ["a card link", kids("a", [text("h3", "T"), text("p", "B")], { attributes: { href: "/" } })],
  ["a link holding a heading and text", kids("a", [text("h3", "T"), "text"], { className: "c" })],
  ["a linked heading in a paragraph", kids("p", [kids("a", [text("h3", "T")])])],
  ["a link in nav", kids("nav", [text("a", "Home", { attributes: { href: "/" } })])],
  ["a phrasing directive holding one paragraph", kids("button", [text("p", "only")])],
  ["native paragraph attributes", text("p", "a", { attributes: { "data-x": "1" } })],
  ["native heading attributes", text("h2", "a", { attributes: { "aria-label": "x" } })],
  ["a link without href", text("a", "go")],
  ["an image without alt", tag("img", { attributes: { src: "/a.png" } })],
  ["a link with an empty title", text("a", "g", { attributes: { href: "/", title: "" } })],
  ["an empty list", tag("ul")],
  ["an empty table", tag("table")],
  ["an empty strong", kids("p", ["x ", tag("strong"), " y"])],
  ["an empty paragraph with a class", tag("p", { className: "c" })],
  ["a hard break ending a paragraph", kids("p", ["a", tag("br")])],
  ["a hard break in a third-level heading", kids("h3", ["a", tag("br"), "b"])],
  ["pre with a plain class", kids("pre", [text("code", "a\n\n\n\nb", { className: "x" })])],
  ["pre with attributes", kids("pre", [text("code", "a", { attributes: { "data-x": "1" } })])],
  ["pre with two codes", kids("pre", [text("code", "a"), text("code", "b")])],
  ["pre with bound code", kids("pre", [tag("code", { textContent: { $ref: "#/state/x" } })])],
  ["innerHTML on a div", tag("div", { innerHTML: '<b class="x">a</b>\n"q" &amp;' })],
  ["innerHTML on a paragraph", tag("p", { innerHTML: "<b>a</b>" })],
  [
    "a paragraph with a repeater",
    tag("p", {
      children: { $prototype: "Array", items: { $ref: "#/state/x" }, map: text("span", "a") },
    }),
  ],
  ["a cell holding a break", styledCell({ children: ["a", tag("br"), "b"] })],
  ["a cell with edge spaces", styledCell({ textContent: " a " })],
  [
    "every pseudo name and nested breakpoints",
    styled({
      ":hover": { color: "red" },
      ":popover-open": { opacity: "1" },
      "::backdrop": { background: "blue" },
      "::placeholder": { color: "gray" },
      "@--dark": { ":hover": { color: "white" } },
      ":focus": { "@--sm": { color: "black" } },
      "--brand": "red",
      color: { $ref: "#/state/c" },
    }),
  ],
  [
    "a switch with cases",
    tag("div", {
      $switch: { $ref: "#/state/tab" },
      cases: { a: text("p", "A") },
    }),
  ],
  ["innerText", tag("p", { innerText: "a" })],
  ["innerText on a custom element", tag("my-card", { innerText: "a" })],
  ["hidden", tag("div", { hidden: true })],
  ["an element id annotation", text("div", "x", { $id: "hero" })],
  ["props", tag("my-card", { $props: { a: "1", b: { $ref: "#/state/b" }, c: { d: "e" } } })],
  ["title and description annotations", tag("div", { $description: "d", $title: "t" })],
  ["a table without thead", kids("table", [kids("tbody", [oneCell])])],
  [
    "a table with a short row",
    kids("table", [kids("thead", [twoHeads]), kids("tbody", [oneCell])]),
  ],
];

describe("shapes come back as written", () => {
  test.each(EXACT)("%s", (_name, element) => {
    expect(roundTrip(docOf(element))).toEqual(docOf(element));
  });

  test("root blocks beside each other", () => {
    const doc = docOf(
      tag("hr"),
      tag("input", { attributes: { type: "text" } }),
      tag("img", { attributes: { alt: "A", src: "/a.png" } }),
      text("p", "a"),
    );
    expect(roundTrip(doc)).toEqual(doc);
  });

  test("frontmatter strings a YAML 1.1 reader would type", () => {
    const doc = asDoc({ a: "yes", b: "on", c: "2024-01-01", d: null });
    expect(roundTrip(doc)).toEqual(doc);
  });
});

const NORMALIZED: [string, Slot[], JxElement[]][] = [
  ["a lone text child is textContent", [kids("div", ["x"])], [text("div", "x")]],
  ["adjacent text and numbers merge", [kids("div", ["Score: ", 42])], [text("div", "Score: 42")]],
  [
    "empty values are dropped",
    [tag("div", { $props: {}, children: [], title: null })],
    [tag("div")],
  ],
  [
    "whitespace between blocks is dropped",
    [text("p", "a"), "\n", text("p", "b")],
    [text("p", "a"), text("p", "b")],
  ],
  ["root text gains a paragraph", ["a"], [text("p", "a")]],
  [
    "text beside a block gains a paragraph",
    [kids("section", ["a", text("h2", "b")])],
    [kids("section", [text("p", "a"), text("h2", "b")])],
  ],
  [
    "an empty paragraph between two blocks in a list item is dropped",
    [kids("ul", [kids("li", [text("h2", "a"), tag("p"), text("h3", "b")])])],
    [kids("ul", [kids("li", [text("h2", "a"), text("h3", "b")])])],
  ],
  [
    "tight list text stays in its item",
    [kids("ul", [text("li", "a")])],
    [kids("ul", [text("li", "a")])],
  ],
  [
    "a loose list item gains a paragraph",
    [kids("ul", [kids("li", [text("p", "a")]), text("li", "b")])],
    [kids("ul", [kids("li", [text("p", "a")]), kids("li", [text("p", "b")])])],
  ],
  [
    "block quote text gains a paragraph",
    [text("blockquote", "a")],
    [kids("blockquote", [text("p", "a")])],
  ],
  [
    "a switch without a tag gains div",
    [{ $switch: { $ref: "#/state/t" } }],
    [tag("div", { $switch: { $ref: "#/state/t" } })],
  ],
  [
    "an element-level href moves under attributes",
    [tag("my-card", { href: "/" })],
    [tag("my-card", { attributes: { href: "/" } })],
  ],
  [
    "an id attribute moves to the element",
    [tag("div", { attributes: { id: "a" } })],
    [tag("div", { id: "a" })],
  ],
  [
    "numbers become strings",
    [tag("my-card", { $props: { n: 5 }, tabIndex: 0 })],
    [tag("my-card", { $props: { n: "5" }, tabIndex: "0" })],
  ],
  [
    "hidden false and empty are dropped",
    [tag("div", { hidden: false }), tag("hr", { hidden: "" })],
    [tag("div"), tag("hr")],
  ],
  ["pre text becomes pre > code", [text("pre", "a")], [kids("pre", [text("code", "a")])]],
];

describe("an address inside a label does not swallow what follows it", () => {
  const address = tag("a", { attributes: { href: "http://a.com" }, textContent: "http://a.com" });
  const wwwAddress = tag("a", {
    attributes: { href: "http://www.a.com" },
    textContent: "www.a.com",
  });
  const cases: [string, string, Slot[]][] = [
    ["a closing bracket", "[http://a.com]", ["[", address, "]"]],
    ["a line ending", "Visit http://a.com\nor", ["Visit ", address, "\nor"]],
    ["angle brackets", "see <http://a.com> now", ["see <", address, "> now"]],
    ["a www address", "[www.a.com]", ["[", wwwAddress, "]"]],
  ];

  test.each(cases)("%s", (_name, textContent, children) => {
    const saved = docOf(text("div", textContent));
    const expected = docOf(kids("div", children));
    expect(roundTrip(saved)).toEqual(expected);
  });
});

describe("normalizations come back in the form §12.8 names", () => {
  test.each(NORMALIZED)("%s", (_name, input, expected) => {
    expect(roundTrip(docOf(...input))).toEqual(docOf(...expected));
  });

  test("the empty paragraph Studio seeds a document with writes nothing", () => {
    const doc = asDoc({ children: [kids("p", [])], title: "T" });
    expect(serializeJxMarkdown(doc)).toBe("---\ntitle: T\n---\n");
  });
});

const REFUSED: [string, JxElement, string][] = [
  ["a nested $shadow", tag("section", { $shadow: "open" }), "$shadow"],
  ["a class selector", styled({ ".title": { color: "red" } }), 'style[".title"]'],
  ["a nesting selector", styled({ "& .x": { color: "red" } }), 'style["& .x"]'],
  ["a raw media query", styled({ "@media (min-width: 600px)": { color: "red" } }), "@media"],
  ["a font-face list", styled({ "@font-face": [{ a: "b" }] }), "@font-face"],
  ["an annotation-named custom property", styled({ "--title": "x" }), "--title"],
  ["an unprefixed block the parser would prefix", styled({ hover: { color: "red" } }), "hover"],
  ["a class list", tag("div", { className: ["a"] }), "className"],
  ["a ref prop", tag("my-card", { $props: { ref: "x" } }), "$props.ref"],
  ["a dotted attribute", tag("div", { attributes: { "x.y": "1" } }), "x.y"],
  ["two ids", tag("div", { attributes: { id: "b" }, id: "a" }), "id"],
  ["a bound control value", tag("input", { value: { $ref: "#/state/v" } }), "value"],
  ["a templated control value", tag("input", { checked: "${state.on}" }), "checked"],
  ["a false prop", tag("my-card", { $props: { open: false } }), "open"],
  ["a false attribute", tag("div", { attributes: { disabled: false } }), "disabled"],
  ["a namespaced tag", tag("svg:rect"), "svg:rect"],
  ["text beside a break", kids("p", [tag("br")], { textContent: "a" }), "textContent"],
  ["text beside children", kids("div", [text("p", "a")], { textContent: "b" }), "textContent"],
];

describe("refusals", () => {
  test.each(REFUSED)("%s", (_name, element, key) => {
    let message = "";
    try {
      serializeJxMarkdown(docOf(element));
    } catch (error) {
      message = String(error);
    }
    expect(message).toStartWith("Error: Markdown cannot express ");
    expect(message).toContain(key);
  });

  test("aria false and two equal ids are written", () => {
    const doc = docOf(tag("div", { attributes: { "aria-hidden": false, id: "a" }, id: "a" }));
    expect(roundTrip(doc)).toEqual(
      docOf(tag("div", { attributes: { "aria-hidden": "false" }, id: "a" })),
    );
  });
});

describe("no written attribute is unreadable", () => {
  const names = [
    "a",
    "Z",
    "é",
    "ß",
    "名",
    "x1",
    "1x",
    "-x",
    "_x",
    "--x",
    "x-",
    "x_",
    "a:b",
    "a.b",
    "a..b",
    "$x",
    "@x",
    "&x",
    "x$",
    "x y",
    "x(1)",
    ".x",
    "x.",
    ":x",
    "#x",
    "x#",
    "x=y",
    'x"y',
    "x/y",
    "x>y",
    "x{y",
    "x}y",
    "x|y",
    "x+y",
    "x%y",
    "x!y",
    "x?y",
    "ref",
    "--title",
    "😀",
    "a·b",
    "",
  ];

  test.each(names)("%p", (name) => {
    const doc = docOf(tag("div", { attributes: { [name]: "v" } }));
    let out: string;
    try {
      out = serializeJxMarkdown(doc);
    } catch (error) {
      expect(String(error)).toStartWith("Error: Markdown cannot express ");
      return;
    }
    expect(transpileJxMarkdown(out)).toEqual(doc);
  });
});
