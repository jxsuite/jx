import { describe, expect, test } from "bun:test";
import { jxToMdast, mdastToJx, serializeJxMarkdown } from "../src/serialize";
import type { SerializeOptions } from "../src/serialize";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { JsonValue, JxDocument, JxElement, JxStateDefinition } from "@jxsuite/schema/types";

// ─── Export-mode helpers (mirror serialize-export.test.ts) ───────────────────
// Typed through SerializeOptions so each hook takes exactly the parameters the serializer passes.
const templateHooks: Pick<SerializeOptions, "buildScope" | "evaluateTemplate"> = {
  buildScope(stateDefs) {
    const scope: Record<string, JsonValue | JxStateDefinition> = {};
    for (const [key, def] of Object.entries(stateDefs)) {
      scope[key] = isJsonObject(def) && "default" in def ? def.default : def;
    }
    return scope;
  },
  evaluateTemplate(str, scope) {
    if (!str.includes("${")) {
      return;
    }
    try {
      const singleExprMatch = str.match(/^\$\{(.+)\}$/s);
      if (singleExprMatch) {
        const fn = new Function("state", "$map", `return (${singleExprMatch[1]})`);
        return fn(scope, scope.$map) ?? str;
      }
      const fn = new Function("state", "$map", `return \`${str}\``);
      return fn(scope, scope.$map) ?? str;
    } catch {
      return str;
    }
  },
};

function exportMd(doc: JxDocument, componentDefs?: Map<string, JxElement>) {
  const options: SerializeOptions = { mode: "export", ...templateHooks };
  if (componentDefs) {
    options.componentDefs = componentDefs;
  }
  return serializeJxMarkdown(doc, options);
}

/* SAFETY: deliberately outside JxElement["children"], which holds only elements and strings (and an
   element's own `children` only a list or a repeater). A hand-built tree can carry a null hole or an
   element whose `children` is a plain object. nodeToMdast returns [] for anything that is not a
   string, number or non-null object, and collectDirectiveAttrs copies a non-array object `children`
   into the directive attributes without reading any repeater field, so neither reaches a typed
   access; the tests using this pin both. */
const authoredChildren = (children: JsonValue[]) => children as (JxElement | string)[];

// ═════════════════════════════════════════════════════════════════════════════
// Roundtrip: mdast → Jx (mdastToJx)
// ═════════════════════════════════════════════════════════════════════════════

describe("mdToJx — the transpiler's own walk", () => {
  test("a root converts to an element holding the transpiled children", () => {
    const el = mdastToJx({
      children: [{ children: [{ type: "text", value: "hi" }], type: "paragraph" }],
      type: "root",
    });
    expect(el).toEqual({ children: [{ tagName: "p", textContent: "hi" }] });
  });

  test("any other node converts to what it maps to", () => {
    expect(mdastToJx({ type: "thematicBreak" })).toEqual({ tagName: "hr" });
  });
});

describe("jxToMd — uncovered tag types", () => {
  test("a span standing alone at block level is a directive (custom allowlist)", () => {
    const result: any = jxToMdast(
      { children: [{ tagName: "span", textContent: "hi" }], tagName: "div" },
      {
        allowlist: ["span"],
      },
    );
    expect(result.children[0]).toMatchObject({ name: "span", type: "leafDirective" });
  });

  test("allowlisted tag with no mdast mapping is kept as a directive (array allowlist)", () => {
    const result: any = jxToMdast(
      { children: [{ tagName: "custom" }], tagName: "div" },
      {
        allowlist: ["custom"],
      },
    );
    expect(result.children[0]).toMatchObject({ name: "custom", type: "leafDirective" });
  });

  test("emphasis, strong, delete", () => {
    const result: any = jxToMdast({
      children: [
        {
          children: [
            { tagName: "em", textContent: "i" },
            { tagName: "strong", textContent: "b" },
            { tagName: "del", textContent: "d" },
          ],
          tagName: "p",
        },
      ],
      tagName: "div",
    });
    const kids = result.children[0].children;
    expect(kids[0].type).toBe("emphasis");
    expect(kids[1].type).toBe("strong");
    expect(kids[2].type).toBe("delete");
  });

  test("inline code", () => {
    const result: any = jxToMdast({
      children: [{ children: [{ tagName: "code", textContent: "x" }], tagName: "p" }],
      tagName: "div",
    });
    expect(result.children[0].children[0]).toEqual({ type: "inlineCode", value: "x" });
  });

  test("blockquote", () => {
    const result: any = jxToMdast({
      children: [{ children: [{ tagName: "p", textContent: "q" }], tagName: "blockquote" }],
      tagName: "div",
    });
    expect(result.children[0].type).toBe("blockquote");
    expect(result.children[0].children[0].type).toBe("paragraph");
  });

  test("line break", () => {
    const result: any = jxToMdast({ children: [{ tagName: "br" }], tagName: "div" });
    expect(result.children[0]).toMatchObject({ name: "br", type: "leafDirective" });
  });

  test("table with thead/tbody, rows and header cells", () => {
    const result: any = jxToMdast({
      children: [
        {
          children: [
            "   ",
            {
              children: [{ children: [{ tagName: "th", textContent: "H" }], tagName: "tr" }],
              tagName: "thead",
            },
            {
              children: [{ children: [{ tagName: "td", textContent: "C" }], tagName: "tr" }],
              tagName: "tbody",
            },
          ],
          tagName: "table",
        },
      ],
      tagName: "div",
    });
    const [table] = result.children;
    expect(table.type).toBe("table");
    expect(table.children.length).toBe(2);
    expect(table.children[0].type).toBe("tableRow");
    expect(table.children[0].children[0].isHeader).toBe(true);
    expect(table.children[1].children[0].isHeader).toBeUndefined();
  });
});

describe("jxToMd — directive conversion", () => {
  test("inline custom element with textContent becomes textDirective", () => {
    const result: any = jxToMdast({
      children: [{ children: [{ tagName: "x-icon", textContent: "star" }], tagName: "p" }],
      tagName: "div",
    });
    const [directive] = result.children[0].children;
    expect(directive.type).toBe("textDirective");
    expect(directive.name).toBe("x-icon");
    expect(directive.children[0].value).toBe("star");
  });

  test("inline custom element with children becomes textDirective with child nodes", () => {
    const result: any = jxToMdast({
      children: [
        {
          children: [{ children: [{ tagName: "em", textContent: "i" }], tagName: "x-wrap" }],
          tagName: "p",
        },
      ],
      tagName: "div",
    });
    const [directive] = result.children[0].children;
    expect(directive.type).toBe("textDirective");
    expect(directive.children[0].type).toBe("emphasis");
  });

  test("directive collects object-valued children into attributes", () => {
    const result: any = jxToMdast({
      // A hand-built element whose `children` is a plain object rather than a list or repeater.
      children: authoredChildren([{ children: { foo: "bar" }, tagName: "my-widget" }]),
      tagName: "div",
    });
    const [directive] = result.children;
    expect(directive.attributes["children.foo"]).toBe("bar");
  });

  test("directive attribute key normalization (annotations)", () => {
    const result: any = jxToMdast({
      children: [
        {
          $title: "My Title",
          tagName: "my-widget",
        },
      ],
      tagName: "div",
    });
    const attrs = result.children[0].attributes;
    expect(attrs["--title"]).toBe("My Title");
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Export mode — clean markdown
// ═════════════════════════════════════════════════════════════════════════════

describe("export mode — uncovered branches", () => {
  test("innerHTML that yields no parseable blocks falls through", () => {
    const content = exportMd({ children: [{ innerHTML: "<custom>x</custom>", tagName: "div" }] });
    expect(content).not.toContain("custom");
  });

  test("empty paragraph produces nothing", () => {
    const content = exportMd({ children: [{ tagName: "p" }] });
    expect(content.trim()).toBe("");
  });

  test("table with no rows produces nothing", () => {
    const content = exportMd({
      children: [{ children: [{ children: [], tagName: "thead" }], tagName: "table" }],
    });
    expect(content).not.toContain("|");
  });

  test("Array prototype with no map template produces nothing", () => {
    const content = exportMd({
      children: [{ $prototype: "Array", items: { $ref: "#/state/items" } }],
      state: { items: [{ name: "a" }] },
    });
    expect(content.trim()).toBe("");
  });

  test("Array prototype with string map template", () => {
    const content = exportMd({
      children: [{ $prototype: "Array", items: { $ref: "#/state/items" }, map: "plain" }],
      state: { items: [1, 2] },
    });
    expect(content).toContain("plain");
  });

  test("Array prototype with non-object child in map template", () => {
    const content = exportMd({
      children: [
        {
          $prototype: "Array",
          items: { $ref: "#/state/items" },
          map: { children: [42], tagName: "p" },
        },
      ],
      state: { items: [1] },
    });
    expect(content).toContain("42");
  });

  test("Array prototype with items ref through a null branch", () => {
    const content = exportMd({
      children: [{ $prototype: "Array", items: { $ref: "#/state/obj/items" } }],
      state: { obj: null },
    });
    expect(content.trim()).toBe("");
  });

  test("innerHTML <p> with only whitespace yields no paragraph", () => {
    const content = exportMd({ children: [{ innerHTML: "<p> </p>", tagName: "div" }] });
    expect(content.trim()).toBe("");
  });

  test("innerHTML empty <ul> yields nothing", () => {
    const content = exportMd({ children: [{ innerHTML: "<ul></ul>", tagName: "div" }] });
    expect(content).not.toContain("-");
  });

  test("innerHTML empty <ol> yields nothing", () => {
    const content = exportMd({ children: [{ innerHTML: "<ol></ol>", tagName: "div" }] });
    expect(content.trim()).toBe("");
  });

  test("innerHTML table with no rows yields nothing", () => {
    const content = exportMd({ children: [{ innerHTML: "<table></table>", tagName: "div" }] });
    expect(content.trim()).toBe("");
  });

  test("innerHTML link with empty text uses decoded inner", () => {
    const content = exportMd({
      children: [{ innerHTML: '<p><a href="https://x.com"></a></p>', tagName: "div" }],
    });
    expect(content).toContain("https://x.com");
  });

  test("component definition with null child is skipped", () => {
    const defs = new Map<string, JxElement>([
      [
        "my-comp",
        {
          children: authoredChildren([null, { tagName: "p", textContent: "hi" }]),
          state: {},
          tagName: "my-comp",
        },
      ],
    ]);
    const content = exportMd({ children: [{ tagName: "my-comp" }] }, defs);
    expect(content).toContain("hi");
  });
});
