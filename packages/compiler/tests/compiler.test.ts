import { describe, expect, spyOn, test } from "bun:test";
import { compile, isDynamic, runCli } from "../src/compiler";
import { isClassJsonSrc } from "../src/shared";
import type { JsonValue, JxMappedArray, JxMutableNode } from "@jxsuite/schema/types";

// ─── isClassJsonSrc ─────────────────────────────────────────────────────────

describe("isClassJsonSrc", () => {
  test("returns true for .class.json path", () => {
    expect(isClassJsonSrc("./MyClass.class.json")).toBe(true);
  });
  test("returns true for absolute .class.json path", () => {
    expect(isClassJsonSrc("/path/to/Widget.class.json")).toBe(true);
  });
  test("returns true for a .class.jxn path (spec.md §22.7)", () => {
    expect(isClassJsonSrc("./Widget.class.jxn")).toBe(true);
  });
  test("returns false for .json path", () => {
    expect(isClassJsonSrc("./component.json")).toBe(false);
  });
  test("returns false for .js path", () => {
    expect(isClassJsonSrc("./module.js")).toBe(false);
  });
  test("returns false for non-string", () => {
    expect(isClassJsonSrc(null)).toBe(false);
    expect(isClassJsonSrc()).toBe(false);
    expect(isClassJsonSrc(42)).toBe(false);
  });
});

// ─── isDynamic — Five-Shape state Grammar ────────────────────────────────────

describe("isDynamic", () => {
  test("null → false", () => {
    // A child slot as a parsed document carries it, before any schema validation.
    const absent: JsonValue = JSON.parse("null");
    // SAFETY: A JSON `null` slot is outside JxMutableNode, and isDynamic's first check
    // (`!isNonNullObject(def)` → false) runs before any member read, which is what this pins.
    expect(isDynamic(absent as JxMutableNode)).toBe(false);
  });
  test("non-object → false", () => expect(isDynamic("string")).toBe(false));
  test("fully static node → false", () => {
    expect(isDynamic({ tagName: "div", textContent: "hello" })).toBe(false);
  });

  // Shape 1: Naked values in state → dynamic
  test("naked string in state → true", () => {
    expect(isDynamic({ state: { $name: "hello" } })).toBe(true);
  });
  test("naked number in state → true", () => {
    expect(isDynamic({ state: { $count: 42 } })).toBe(true);
  });
  test("naked boolean in state → true", () => {
    expect(isDynamic({ state: { $flag: false } })).toBe(true);
  });
  test("naked null in state → true", () => {
    expect(isDynamic({ state: { $x: null } })).toBe(true);
  });
  test("naked array in state → true", () => {
    expect(isDynamic({ state: { $items: [1, 2] } })).toBe(true);
  });

  // Shape 2: Expanded signal with default → dynamic
  test("object with default in state → true", () => {
    expect(isDynamic({ state: { $count: { default: 0, type: "integer" } } })).toBe(true);
  });

  // Shape 2b: Pure type def → static
  test("object with only schema keywords (no default) → false", () => {
    expect(isDynamic({ state: { email: { format: "email", type: "string" } } })).toBe(false);
  });

  // Shape 3: Template string in state → dynamic (it's a naked string with ${})
  test("template string in state → true", () => {
    expect(isDynamic({ state: { $label: "${$count.get()} items" } })).toBe(true);
  });

  // Shape 4 & 5: $prototype → dynamic
  test("$prototype in state → true", () => {
    expect(isDynamic({ state: { $r: { $prototype: "Request" } } })).toBe(true);
  });
  test('$prototype: "Function" in state → true', () => {
    expect(
      isDynamic({
        state: { fn: { $prototype: "Function", body: "return 1;" } },
      }),
    ).toBe(true);
  });

  // Plain object in state → dynamic (Signal.State)
  test("plain object in state → true", () => {
    expect(isDynamic({ state: { $cfg: { x: 1, y: 2 } } })).toBe(true);
  });

  // Structural dynamic indicators
  test("$switch on node → true", () => {
    expect(isDynamic({ $switch: { $ref: "#/state/$x" } })).toBe(true);
  });
  test("children.$prototype Array → true", () => {
    expect(
      isDynamic({
        /*
         * SAFETY: A repeater with no `items` is outside JxMappedArray on purpose; isDynamic tests
         * children with isMappedArray, which reads only `$prototype`, never `items`.
         */
        children: { $prototype: "Array" } as JxMappedArray,
      }),
    ).toBe(true);
  });
  test("$ref in non-reserved property → true", () => {
    expect(
      isDynamic({
        tagName: "span",
        textContent: { $ref: "#/state/$x" },
      }),
    ).toBe(true);
  });

  // Template strings in properties → dynamic
  test("${} template string in textContent property → true", () => {
    expect(isDynamic({ tagName: "span", textContent: "${$count.get()}" })).toBe(true);
  });
  test("${} template string in className property → true", () => {
    expect(
      isDynamic({
        className: '${$active.get() ? "on" : "off"}',
        tagName: "div",
      }),
    ).toBe(true);
  });

  // Static checks
  test("static property object without $ref → false", () => {
    expect(isDynamic({ style: { color: "red" }, tagName: "div" })).toBe(false);
  });
  test("dynamic child in children array → true", () => {
    expect(
      isDynamic({
        children: [{ tagName: "span" }, { tagName: "p", textContent: { $ref: "#/state/$x" } }],
        tagName: "div",
      }),
    ).toBe(true);
  });
  test("all-static children array → false", () => {
    expect(
      isDynamic({
        children: [
          { tagName: "li", textContent: "A" },
          { tagName: "li", textContent: "B" },
        ],
        tagName: "ul",
      }),
    ).toBe(false);
  });
  test("empty state (no dynamic entries) → false", () => {
    expect(isDynamic({ state: {} })).toBe(false);
  });
});

// ─── compile — output structure ───────────────────────────────────────────────

describe("compile — output structure", () => {
  test("returns { html, files } with html as a full HTML document string", async () => {
    const { html } = await compile({ tagName: "div", textContent: "hi" });
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("<html");
    expect(html).toContain("<head>");
    expect(html).toContain("<body>");
  });

  test("returns files array (empty for static)", async () => {
    const { files } = await compile({ tagName: "div", textContent: "hi" });
    expect(Array.isArray(files)).toBe(true);
    expect(files.length).toBe(0);
  });

  test('default title is "Jx App"', async () => {
    const { html } = await compile({ tagName: "div" });
    expect(html).toContain("<title>Jx App</title>");
  });

  test("custom title is escaped and inserted", async () => {
    const { html } = await compile({ tagName: "div" }, { title: "My <App>" });
    expect(html).toContain("My &lt;App&gt;");
  });
});

// ─── compile — static nodes ───────────────────────────────────────────────────

describe("compile — static nodes", () => {
  test("a root with no tagName renders as a div, static and dynamic", async () => {
    const stat = await compile({ children: [{ tagName: "p", textContent: "static" }] });
    expect(stat.html).toContain("<div><p>static</p></div>");
    const dyn = await compile({
      children: [{ tagName: "p", textContent: "${state.n}" }],
      state: { n: 1 },
    });
    expect(dyn.html).toMatch(/<div><p data-bind[^>]*>1<\/p><\/div>/);
  });

  test("static node emits plain HTML element", async () => {
    const { html } = await compile({ tagName: "p", textContent: "hello" });
    expect(html).toContain("<p>hello</p>");
  });

  test("id attribute", async () => {
    const { html } = await compile({ id: "main", tagName: "div" });
    expect(html).toContain('id="main"');
  });

  test("className → class attribute", async () => {
    const { html } = await compile({ className: "box card", tagName: "div" });
    expect(html).toContain('class="box card"');
  });

  test("hidden attribute", async () => {
    const { html } = await compile({ hidden: true, tagName: "div" });
    expect(html).toContain(" hidden");
  });

  test("tabIndex → tabindex attribute", async () => {
    const { html } = await compile({ tabIndex: 0, tagName: "div" });
    expect(html).toContain('tabindex="0"');
  });

  test("title attribute", async () => {
    const { html } = await compile({ tagName: "div", title: "tip" });
    expect(html).toContain('title="tip"');
  });

  test("lang attribute", async () => {
    const { html } = await compile({ lang: "fr", tagName: "div" });
    expect(html).toContain('lang="fr"');
  });

  test("dir attribute", async () => {
    const { html } = await compile({ dir: "rtl", tagName: "div" });
    expect(html).toContain('dir="rtl"');
  });

  test("inline style from style object", async () => {
    const { html } = await compile({
      style: { backgroundColor: "red", fontSize: "16px" },
      tagName: "div",
    });
    expect(html).toContain("background-color: red");
    expect(html).toContain("font-size: 16px");
  });

  test("style with nested selector excluded from inline", async () => {
    const { html } = await compile({
      style: { ":hover": { color: "red" }, color: "blue" },
      tagName: "div",
    });
    const inlineMatch = html.match(/style="([^"]*)"/);
    if (inlineMatch) {
      expect(inlineMatch[1]).not.toContain(":hover");
    }
  });

  test("custom attributes block — string value", async () => {
    const { html } = await compile({
      attributes: { "data-id": "abc" },
      tagName: "div",
    });
    expect(html).toContain('data-id="abc"');
  });

  test("custom attributes block — number value", async () => {
    const { html } = await compile({
      attributes: { "data-n": 42 },
      tagName: "div",
    });
    expect(html).toContain('data-n="42"');
  });

  /*
   * A boolean is the attribute's PRESENCE, not its text (compiler spec §8). `data-flag="false"`
   * would read as present to every HTML boolean attribute, so the emitter spells absence with
   * `false` and presence with a bare name.
   */
  test("custom attributes block — boolean true emits the name bare", async () => {
    const { html } = await compile({
      attributes: { "data-flag": true },
      tagName: "div",
    });
    expect(html).toContain("<div data-flag>");
  });

  test("custom attributes block — boolean false omits the attribute", async () => {
    const { html } = await compile({
      attributes: { "data-flag": false },
      tagName: "div",
    });
    expect(html).toContain("<div></div>");
    expect(html).not.toContain("data-flag");
  });

  test("textContent escaped", async () => {
    const { html } = await compile({
      tagName: "p",
      textContent: '<b>bold</b> & "quotes"',
    });
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt; &amp; &quot;quotes&quot;");
  });

  test("innerHTML emitted as trusted raw HTML", async () => {
    const { html } = await compile({ innerHTML: "<b>raw</b>", tagName: "div" });
    expect(html).toContain("<b>raw</b>");
  });

  test("static children rendered recursively", async () => {
    const { html } = await compile({
      children: [
        { tagName: "li", textContent: "first" },
        { tagName: "li", textContent: "second" },
      ],
      tagName: "ul",
    });
    expect(html).toContain("<li>first</li>");
    expect(html).toContain("<li>second</li>");
  });

  test("void elements", async () => {
    const { html } = await compile({ tagName: "br" });
    expect(html).toContain("<br>");
    expect(html).not.toContain("<br></br>");
  });

  test("node with no textContent, innerHTML, or children → empty inner", async () => {
    const { html } = await compile({ tagName: "div" });
    expect(html).toContain("<div></div>");
  });

  test("no dynamic content → no module script", async () => {
    const { html } = await compile({ tagName: "div" });
    expect(html).not.toContain('type="module"');
  });

  test("pure type def state → static output (no custom element)", async () => {
    const { html, files } = await compile({
      state: { email: { format: "email", type: "string" } },
      tagName: "div",
      textContent: "hello",
    });
    expect(files.length).toBe(0);
    expect(html).toContain("hello");
    expect(html).not.toContain("importmap");
  });
});

// ─── compile — dynamic documents ──────────────────────────────────────────────

describe("compile — dynamic documents (standard tagName → client target)", () => {
  test("a document whose only template is a text child routes to the client target", async () => {
    const { html, files } = await compile({ children: ["Year ${1 + 1}"], tagName: "p" });
    expect(files.map((f) => f.path)).toEqual(["app.js"]);
    expect(html).toContain("<!--jx-text:_t0-->Year 2<!--/jx-text-->");
  });

  test("dynamic root with standard tag emits pre-rendered HTML + JS module", async () => {
    const { html, files } = await compile(
      { state: { $count: 0 }, tagName: "div" },
      { title: "My Counter" },
    );
    expect(html).toContain("importmap");
    expect(html).toContain("@vue/reactivity");
    expect(files.length).toBe(1);
    expect(files[0]!.path).toBe("app.js");
    // Client target: pre-rendered HTML, no custom element tag
    expect(html).not.toContain("<my-counter>");
    // Should have reactive state in JS
    expect(files[0]!.content).toContain("const state = reactive({");
  });

  test("dynamic root with expanded signal uses client target", async () => {
    const { html, files } = await compile(
      { state: { $x: { default: 1, type: "integer" } }, tagName: "div" },
      { title: "My Widget" },
    );
    expect(files.length).toBe(1);
    expect(files[0]!.path).toBe("app.js");
    expect(html).not.toContain("<my-widget>");
    // JS should extract default value correctly
    expect(files[0]!.content).toContain("$x: 1,");
  });

  test("fully static doc has no module files and no importmap", async () => {
    const { html, files } = await compile({
      tagName: "div",
      textContent: "static",
    });
    expect(files.length).toBe(0);
    expect(html).not.toContain("importmap");
    expect(html).not.toContain('type="module"');
  });

  test("static parent with one dynamic child: the whole page routes to the client target, with no islands", async () => {
    const { html, files } = await compile({
      children: [
        { tagName: "p", textContent: "static" },
        { state: { $v: 0 }, tagName: "span" },
      ],
      tagName: "main",
    });
    // IsDynamic detects the dynamic child → client target
    expect(files.length).toBe(1);
    expect(files.map((f) => f.path)).toEqual(["app.js"]);
    expect(html).toContain("importmap");
    expect(html).not.toContain("<jx-app>");
    expect(html).not.toContain("jx-island");
  });

  test("${} template string in property makes node dynamic → client target", async () => {
    const { html, files } = await compile({
      children: [
        { tagName: "p", textContent: "static" },
        { tagName: "span", textContent: "${$count.get()}" },
      ],
      tagName: "main",
    });
    // Dynamic child → client target
    expect(files.length).toBe(1);
    expect(html).toContain("importmap");
    expect(html).not.toContain("<jx-app>");
  });

  test("no hydration island markers in output", async () => {
    const { html } = await compile({
      state: { $count: 0 },
      tagName: "div",
    });
    expect(html).not.toContain("data-jx-island");
    expect(html).not.toContain("application/jx+json");
  });
});

describe("compile — dynamic documents (custom element tagName → element target)", () => {
  test("hyphenated tagName routes to element target", async () => {
    const { html, files } = await compile({
      state: { count: 0 },
      tagName: "my-counter",
    });
    expect(html).toContain("importmap");
    expect(html).toContain("@vue/reactivity");
    expect(html).toContain("lit-html");
    expect(files.length).toBe(1);
    expect(files[0]).toHaveProperty("tagName", "my-counter");
    expect(html).toContain("<my-counter></my-counter>");
    expect(html).toContain('src="./my-counter.js"');
  });

  test("a reactive host style gets a rule keyed on the tag, which the module's variable feeds", async () => {
    const { files, html } = await compile({
      state: { c: "red" },
      style: { color: "${state.c}" },
      tagName: "my-tint",
    });
    // The page's host element carries no handle, so a rule on one could never reach it.
    const [, name] = /my-tint \{ display: block; color: var\((--jx-s[0-9a-z]+)\) \}/.exec(html)!;
    expect(files[0]!.content).toContain(`this.style.setProperty("${name}",`);
  });

  test("custom element module contains class definition", async () => {
    const { files } = await compile({
      state: { x: { default: 1, type: "integer" } },
      tagName: "my-widget",
    });
    expect(files.length).toBe(1);
    expect(files[0]!.content).toContain("class MyWidget extends HTMLElement");
    expect(files[0]!.content).toContain("customElements.define('my-widget'");
  });
});

// ─── compile — CSS extraction ─────────────────────────────────────────────────

describe("compile — CSS extraction", () => {
  test("nested :selector extracted to <style> block", async () => {
    const { html } = await compile({
      id: "btn",
      style: { ":hover": { color: "red" }, color: "blue" },
      tagName: "button",
    });
    expect(html).toContain("<style>");
    expect(html).toContain(".jx-0:hover");
    expect(html).toContain("color: red");
  });

  test(".class selector in style", async () => {
    const { html } = await compile({
      className: "card hero",
      style: { ".inner": { padding: "1rem" } },
      tagName: "div",
    });
    expect(html).toContain(".jx-0.inner");
    expect(html).not.toContain(".card.inner");
    expect(html).toContain('class="card hero jx-0"');
  });

  test("&.compound selector in style", async () => {
    const { html } = await compile({
      id: "root",
      style: { "&.active": { outline: "2px solid blue" } },
      tagName: "div",
    });
    expect(html).toContain(".jx-0.active");
  });

  test("[attr] selector in style", async () => {
    const { html } = await compile({
      id: "inp",
      style: { "[disabled]": { opacity: "0.5" } },
      tagName: "input",
    });
    expect(html).toContain(".jx-0[disabled]");
  });

  test("node with no id or className gets auto-scoped class", async () => {
    const { html } = await compile({
      style: { ":first-child": { fontWeight: "bold" } },
      tagName: "nav",
    });
    expect(html).toContain('class="jx-0"');
    expect(html).toContain(".jx-0:first-child");
  });

  test("flat styles emitted as CSS rules in <style> block", async () => {
    const { html } = await compile({ style: { color: "red" }, tagName: "div" });
    expect(html).toContain("<style>");
    expect(html).toContain("color: red");
  });

  test("nested styles in child nodes collected", async () => {
    const { html } = await compile({
      children: [
        {
          id: "para",
          style: { ":hover": { textDecoration: "underline" } },
          tagName: "p",
        },
      ],
      tagName: "div",
    });
    expect(html).toContain(".jx-0:hover");
    expect(html).toContain("text-decoration: underline");
  });

  test("nested selector inside media block", async () => {
    const { html } = await compile({
      $media: { "--md": "(min-width: 768px)" },
      id: "box",
      style: {
        "@--md": { ":hover": { color: "blue" }, fontSize: "2rem" },
      },
      tagName: "div",
    });
    expect(html).toContain("@media (min-width: 768px)");
    expect(html).toContain("font-size: 2rem");
    expect(html).toContain(".jx-0:hover");
    expect(html).toContain("color: blue");
  });
});

describe("compile — Class route ($prototype: 'Class')", () => {
  test("routes $prototype: Class to compileClassJson", async () => {
    const classDef = {
      $defs: {
        fields: {
          count: {
            access: "public",
            default: 0,
            identifier: "count",
            role: "field",
            scope: "instance",
          },
        },
        methods: {
          increment: {
            body: "this.count++;",
            identifier: "increment",
            role: "method",
          },
        },
      },
      $prototype: "Class",
      title: "Counter",
    };
    const { html, files } = await compile(classDef);
    expect(html).toBe("");
    expect(files.length).toBe(1);
    expect(files[0]!.path).toContain("Counter.js");
    expect(files[0]!.content).toContain("class Counter");
    expect(files[0]!.content).toContain("increment");
  });

  test("Class route uses source path for output when given string path", async () => {
    const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_class");
    mkdirSync(fixDir, { recursive: true });
    const classPath = join(fixDir, "Widget.class.json");
    writeFileSync(
      classPath,
      JSON.stringify({
        $defs: {
          fields: {
            active: {
              access: "public",
              default: false,
              identifier: "active",
              role: "field",
              scope: "instance",
            },
          },
        },
        $prototype: "Class",
        title: "Widget",
      }),
    );
    try {
      const { html, files } = await compile(classPath);
      expect(html).toBe("");
      expect(files[0]!.path).toBe(join(fixDir, "Widget.js"));
      expect(files[0]!.content).toContain("class Widget");
    } finally {
      rmSync(fixDir, { force: true, recursive: true });
    }
  });

  test("a class document named .json compiles to a .js module", async () => {
    const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_class");
    mkdirSync(fixDir, { recursive: true });
    const classPath = join(fixDir, "Widget.json");
    writeFileSync(classPath, JSON.stringify({ $prototype: "Class", title: "Widget" }));
    try {
      const { files } = await compile(classPath);
      // Beside the source, never over it.
      expect(files[0]!.path).toBe(join(fixDir, "Widget.js"));
    } finally {
      rmSync(fixDir, { force: true, recursive: true });
    }
  });

  test("a .class.json file without $prototype Class is not route 0", async () => {
    const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_class");
    mkdirSync(fixDir, { recursive: true });
    const classPath = join(fixDir, "Plain.class.json");
    writeFileSync(
      classPath,
      JSON.stringify({ $defs: { methods: { go: { body: "return 1;" } } }, title: "Plain" }),
    );
    try {
      const { html, files } = await compile(classPath);
      expect(files).toEqual([]);
      expect(html).toContain("<!DOCTYPE html>");
    } finally {
      rmSync(fixDir, { force: true, recursive: true });
    }
  });

  test("$defs categories do not route a document to route 0", async () => {
    const { html, files } = await compile({
      $defs: { constructor: { body: "x" }, fields: {}, methods: {} },
    });
    expect(files).toEqual([]);
    expect(html).toContain("<!DOCTYPE html>");
  });
});

// ─── compile — file-based input ─────────────────────────────────────────────

describe("compile — file-based input", () => {
  test("reads and compiles JSON file by path", async () => {
    const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_file");
    mkdirSync(fixDir, { recursive: true });
    const filePath = join(fixDir, "page.json");
    writeFileSync(filePath, JSON.stringify({ tagName: "div", textContent: "from file" }));
    try {
      const { html } = await compile(filePath);
      expect(html).toContain("from file");
    } finally {
      rmSync(fixDir, { force: true, recursive: true });
    }
  });
});

// ─── compile — markdown file input ───────────────────────────────────────────

describe("compile — markdown file input", () => {
  test("reads and compiles .md file by path", async () => {
    const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_md");
    mkdirSync(fixDir, { recursive: true });
    const filePath = join(fixDir, "page.md");
    writeFileSync(filePath, "# Hello World\n\nSome paragraph text.\n");
    try {
      const { buildProjectExtensionRegistry } = await import("../src/site/format-host");
      const { formats } = await buildProjectExtensionRegistry(fixDir, {
        extensions: ["@jxsuite/parser"],
      });
      const { html } = await compile(filePath, { formats });
      expect(html).toContain("Hello World");
    } finally {
      rmSync(fixDir, { force: true, recursive: true });
    }
  });
});

// ─── compile — unrecognized file extension ───────────────────────────────────

describe("compile — file-based input with no matching format class", () => {
  test("throws naming the extension and the extensions-based fix", async () => {
    const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_unknown_format");
    mkdirSync(fixDir, { recursive: true });
    const filePath = join(fixDir, "page.csv");
    writeFileSync(filePath, "a,b\n1,2\n");
    try {
      let caught: unknown;
      try {
        await compile(filePath);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).toHaveProperty(
        "message",
        expect.stringContaining('No format class registered for ".csv"'),
      );
      expect(caught).toHaveProperty(
        "message",
        expect.stringContaining('project.json "extensions"'),
      );
    } finally {
      rmSync(fixDir, { force: true, recursive: true });
    }
  });
});

// ─── compile — CLI (runCli) ──────────────────────────────────────────────────

describe("runCli", () => {
  test("writes output file when given output path", async () => {
    const { writeFileSync, readFileSync, mkdirSync, rmSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_cli");
    mkdirSync(fixDir, { recursive: true });
    const srcPath = join(fixDir, "page.json");
    const outPath = join(fixDir, "output.html");
    writeFileSync(srcPath, JSON.stringify({ tagName: "div", textContent: "cli test" }));
    try {
      await runCli(srcPath, outPath);
      expect(existsSync(outPath)).toBe(true);
      const content = readFileSync(outPath, "utf8");
      expect(content).toContain("cli test");
    } finally {
      rmSync(fixDir, { force: true, recursive: true });
    }
  });

  test("warns about each dropped declaration, naming the source file", async () => {
    const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_cli_drop");
    mkdirSync(fixDir, { recursive: true });
    const srcPath = join(fixDir, "page.json");
    writeFileSync(
      srcPath,
      JSON.stringify({
        style: { "@property --x": { "initial-value": "${state.c}" } },
        tagName: "p",
      }),
    );
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await runCli(srcPath);
      expect(warnSpy.mock.calls).toHaveLength(1);
      const message = String(warnSpy.mock.calls[0]![0]);
      expect(message).toContain("`initial-value: ${state.c}`");
      expect(message).toContain(srcPath);
    } finally {
      warnSpy.mockRestore();
      writeSpy.mockRestore();
      rmSync(fixDir, { force: true, recursive: true });
    }
  });

  test("writes to stdout when no output path given", async () => {
    const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_cli2");
    mkdirSync(fixDir, { recursive: true });
    const srcPath = join(fixDir, "page.json");
    writeFileSync(srcPath, JSON.stringify({ tagName: "p", textContent: "stdout output" }));
    const writeSpy = spyOn(process.stdout, "write");
    try {
      await runCli(srcPath);
      const output = writeSpy.mock.calls.map((c) => c[0]).join("");
      expect(output).toContain("stdout output");
    } finally {
      writeSpy.mockRestore();
      rmSync(fixDir, { force: true, recursive: true });
    }
  });

  test("writes module files alongside output for dynamic docs", async () => {
    const { writeFileSync, readFileSync, mkdirSync, rmSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_cli3");
    mkdirSync(fixDir, { recursive: true });
    const srcPath = join(fixDir, "app.json");
    const outPath = join(fixDir, "index.html");
    writeFileSync(
      srcPath,
      JSON.stringify({
        state: { $count: 0 },
        tagName: "div",
        textContent: "dynamic",
      }),
    );
    try {
      await runCli(srcPath, outPath);
      expect(existsSync(outPath)).toBe(true);
      expect(existsSync(join(fixDir, "app.js"))).toBe(true);
      const moduleContent = readFileSync(join(fixDir, "app.js"), "utf8");
      expect(moduleContent).toContain("reactive");
    } finally {
      rmSync(fixDir, { force: true, recursive: true });
    }
  });

  test("writes no -server.js for a document with server entries", async () => {
    const { writeFileSync, mkdirSync, rmSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_cli4");
    mkdirSync(fixDir, { recursive: true });
    const srcPath = join(fixDir, "app.json");
    const outPath = join(fixDir, "index.html");
    writeFileSync(
      srcPath,
      JSON.stringify({
        state: {
          $save: {
            $export: "saveData",
            $src: "./handler.js",
            timing: "server",
          },
        },
        tagName: "div",
      }),
    );
    try {
      await runCli(srcPath, outPath);
      expect(existsSync(outPath)).toBe(true);
      expect(existsSync(join(fixDir, "index-server.js"))).toBe(false);
    } finally {
      rmSync(fixDir, { force: true, recursive: true });
    }
  });

  test("rejects on invalid input", async () => {
    const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fixDir = join(import.meta.dir, "_fixtures_cli5");
    mkdirSync(fixDir, { recursive: true });
    const srcPath = join(fixDir, "bad.json");
    writeFileSync(srcPath, "not valid json {{{");
    try {
      // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
      await expect(runCli(srcPath)).rejects.toThrow();
    } finally {
      rmSync(fixDir, { force: true, recursive: true });
    }
  });
});

// ─── escapeHtml (exercised via compile) ───────────────────────────────────────

describe("escapeHtml — via compile output", () => {
  test("& escaped", async () => {
    const { html } = await compile({ tagName: "p", textContent: "a & b" });
    expect(html).toContain("a &amp; b");
  });
  test("< escaped", async () => {
    const { html } = await compile({ tagName: "p", textContent: "a < b" });
    expect(html).toContain("a &lt; b");
  });
  test("> escaped", async () => {
    const { html } = await compile({ tagName: "p", textContent: "a > b" });
    expect(html).toContain("a &gt; b");
  });
  test('" escaped in title', async () => {
    const { html } = await compile({ tagName: "p" }, { title: 'say "hi"' });
    expect(html).toContain("say &quot;hi&quot;");
  });
  test("' escaped in title", async () => {
    const { html } = await compile({ tagName: "p" }, { title: "it's fine" });
    expect(html).toContain("it&#39;s fine");
  });
});

// ─── Project style reaches every route (issue #123) ──────────────────────────

/**
 * `project.json#/style` declares site-wide tokens and typography. The static and client routes
 * threaded it into `compileStyles`; the custom-element route built its own <head> inline and
 * dropped it, so a project whose pages are JSON documents under a component layout emitted no
 * `:root` rule at all. Every `var(--x)` in the project then resolved to nothing and the page
 * rendered unstyled — while passing lint, `jx validate`, the build, and a DOM-level check.
 */
describe("compile — project style", () => {
  const STYLE = { "--probe-token": "#ff0000", fontFamily: "ProbeFont, sans-serif" };

  test("emits :root custom properties on the custom-element route", async () => {
    const result = await compile(
      { children: [{ tagName: "slot" }], state: { n: 0 }, tagName: "probe-base" },
      { projectStyle: STYLE, title: "probe" },
    );

    expect(result.html).toContain(":root { --probe-token: #ff0000 }");
  });

  test("emits direct properties on body on the custom-element route", async () => {
    const result = await compile(
      { children: [{ tagName: "slot" }], state: { n: 0 }, tagName: "probe-base" },
      { projectStyle: STYLE, title: "probe" },
    );

    expect(result.html).toContain("body { font-family: ProbeFont, sans-serif }");
  });

  test("still emits the element's own rules alongside the project's", async () => {
    const result = await compile(
      {
        children: [{ style: { color: "var(--probe-token)" }, tagName: "span" }],
        state: { n: 0 },
        tagName: "probe-base",
      },
      { projectStyle: STYLE, title: "probe" },
    );

    expect(result.html).toContain("--probe-token");
    expect(result.html).toContain("var(--probe-token)");
  });

  test("emits no project rules when the project declares no style", async () => {
    const result = await compile(
      { children: [{ tagName: "slot" }], state: { n: 0 }, tagName: "probe-base" },
      { title: "probe" },
    );

    expect(result.html).not.toContain(":root {");
  });
});
