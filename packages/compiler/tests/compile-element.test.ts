import { enumeratedAttrNames } from "@jxsuite/runtime";
import { describe, expect, test } from "bun:test";
import { unguarded } from "./unguarded";
import { compileElement, compileElementPage } from "../src/compiler";
import {
  DEFAULT_LIT_HTML_SRC,
  DEFAULT_REACTIVITY_SRC,
  buildComponentCSS,
  observedAttrHelperSource,
  observedDefaultsSource,
  propSupplyHelperSource,
  styleVariable,
  takeDroppedReactiveStyles,
} from "../src/shared";
import { emitElementModule } from "../src/targets/compile-element";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
  JsonObject,
  JsonValue,
  JxAttributeValue,
  JxDocument,
  JxElement,
  JxStateDefinition,
} from "@jxsuite/schema/types";

const fixturesDir = import.meta.dir;
const examplesDir = resolve(fixturesDir, "../../../examples/components");

// ─── compileElement — basic output ──────────────────────────────────────────

describe("compileElement", () => {
  test("compiles a simple custom element from a raw object", async () => {
    const result = await compileElement({
      children: [{ tagName: "span", textContent: "${state.count}" }],
      state: { count: 0 },
      tagName: "test-basic",
    });

    expect(result.files).toHaveLength(1);
    const file = result.files[0]!;
    expect(file.tagName).toBe("test-basic");
    expect(file.content).toContain("class TestBasic extends HTMLElement");
    expect(file.content).toContain("customElements.define('test-basic'");
    expect(file.content).toContain(
      "import { reactive, computed, effect, stop } from '@vue/reactivity'",
    );
    // `nothing` arrives with the boolean-attribute helper: it is the only way a lit template can
    // Say "remove this attribute", which is what a false presence attribute means.
    expect(file.content).toContain("import { render, html, nothing } from 'lit-html'");
    expect(file.content).toContain("function __jxAttrText(n, v)");
  });

  test("reactive state from state", async () => {
    const result = await compileElement({
      children: [],
      state: { count: 0, items: [1, 2, 3], label: "hello" },
      tagName: "test-state",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("this.state = reactive({");
    expect(content).toContain('label: "hello"');
    expect(content).toContain("count: 0");
    expect(content).toContain("items: [1,2,3]");
  });

  describe("a tag chosen at element creation", () => {
    /*
     * Lit cannot bind a tag name, and `lit-html/static.js`'s `unsafeStatic` — an HTML-injection
     * primitive with an unbounded template cache — is deliberately avoided in this repo. So a
     * chosen tag becomes one TEMPLATE per candidate, keyed by the discriminant: the same shape
     * this emitter already uses for `$switch`, and the reason the schema insists every branch is a
     * literal `TagName` rather than an arbitrary expression.
     */
    const conditional = {
      $expression: {
        initial: "div",
        operator: "?:" as const,
        target: { $ref: "#/state/href" },
        value: "a",
      },
    };

    test("the two-way form emits both branches, each with the subtree", async () => {
      const result = await compileElement({
        children: [
          {
            attributes: { href: "${state.href}" },
            children: [{ tagName: "span" }],
            tagName: conditional,
          },
        ],
        state: { href: "" },
        tagName: "test-chosen-tag",
      });
      const { content } = result.files[0]!;
      expect(content).toContain("${s.href");
      expect(content).toContain("<a");
      expect(content).toContain("</a>");
      expect(content).toContain("<div");
      // The subtree is written once in the DOCUMENT and now once in the BUNDLE too: it is hoisted
      // Into a `const` inside `template()` that both branches reference. Asserted as a COUNT — the
      // Duplicating emitter passed every other assertion in this test.
      expect(content.split("<span").length - 1).toBe(1);
      expect(content).toMatch(/const _c0 = html`/);
      // Declared inside template(), above the return, so it is rebuilt per render and reads `s`.
      const hoistedAt = content.indexOf("const _c0");
      expect(hoistedAt).toBeGreaterThan(content.indexOf("const s = this.state"));
      expect(hoistedAt).toBeLessThan(content.indexOf("return html`"));
      // Both branches reference it rather than repeating the subtree.
      expect(content.split("${_c0}").length - 1).toBe(2);
      expect(content).not.toContain("[object Object]");
    });

    test("the multiway form emits a keyed lookup with the fallback", async () => {
      const result = await compileElement({
        children: [
          {
            tagName: {
              $expression: {
                cases: { "1": "h1", "2": "h2" },
                default: "p",
                operator: "switch",
                target: { $ref: "#/state/level" },
              },
            },
          },
        ],
        state: { level: 1 },
        tagName: "test-chosen-heading",
      });
      const { content } = result.files[0]!;
      expect(content).toContain('"1": html');
      expect(content).toContain('"2": html');
      expect(content).toContain("<h1");
      // The required fallback is the `??` arm, not a case key.
      expect(content).toContain("?? html");
      expect(content).toContain("<p");
    });

    test("a plain tag still emits a plain tag", async () => {
      const result = await compileElement({
        children: [{ tagName: "section" }],
        state: {},
        tagName: "test-plain-tag",
      });
      expect(result.files[0]!.content).toContain("<section");
      expect(result.files[0]!.content).not.toContain("?? html");
    });
  });

  describe("a `${…}` state entry is a COMPUTED, the same as at runtime", () => {
    /*
     * The runtime has always said so — `runtime.ts`'s second state pass is
     * `if (typeof def === "string" && def.includes("${")) state[key] = computed(…)` — and
     * `StateEntry`'s schema description reads "string with ${} → computed". The compiler had no
     * such branch and emitted the template as a literal, so ONE component behaved two ways: right
     * in Studio's canvas, which runs the runtime, and wrong on the deployed site, which runs this.
     *
     * Found by building a real site: a `$switch` discriminant shipped as the literal text of its
     * own expression, so the case never matched and the element silently never rendered.
     */
    test("it is emitted as a computed, not as an initial value", async () => {
      const result = await compileElement({
        children: [],
        state: { href: "", linkKey: "${state.href ? 'link' : 'plain'}" },
        tagName: "test-template-state",
      });
      const { content } = result.files[0]!;
      expect(content).toContain(
        "this.state.linkKey = computed(() => (this.state.href ? 'link' : 'plain'))",
      );
      // …and NOT sitting in the initial reactive() block as its own source text.
      expect(content).not.toContain('linkKey: "${state.href');
    });

    /* Per spec.md §5.3, a single expression keeps its own type, as the runtime and the build-time
       scope read it. As a template literal, `isBrand` here was the string "false", which is
       truthy, so a hydrated component took the branch its prerendered HTML had not. */
    test("a single expression keeps its type; a mixed template is a string", async () => {
      const result = await compileElement({
        children: [],
        state: {
          isBrand: "${state.name === 'github'}",
          label: "Icon: ${state.name}",
          name: "check",
        },
        tagName: "test-typed-template",
      });
      const { content } = result.files[0]!;
      expect(content).toContain(
        "this.state.isBrand = computed(() => (this.state.name === 'github'))",
      );
      expect(content).toContain("this.state.label = computed(() => `Icon: ${this.state.name}`)");
    });

    test("a plain string with no interpolation stays an initial value", async () => {
      const result = await compileElement({
        children: [],
        state: { label: "hello" },
        tagName: "test-plain-state",
      });
      const { content } = result.files[0]!;
      expect(content).toContain('label: "hello"');
      expect(content).not.toContain("this.state.label = computed");
    });

    test("the discriminant of a $switch resolves, which is what made this visible", async () => {
      const result = await compileElement({
        children: [
          {
            $switch: { $ref: "#/state/imageKey" },
            cases: { set: { tagName: "img" } },
          },
        ],
        state: { image: "", imageKey: "${state.image ? 'set' : ''}" },
        tagName: "test-switch-discriminant",
      });
      const { content } = result.files[0]!;
      expect(content).toContain("this.state.imageKey = computed(");
      // The case lookup reads the computed, so a truthy `image` now selects `set`.
      expect(content).toContain("imageKey]");
    });
  });

  test("functions become methods on state", async () => {
    const result = await compileElement({
      children: [],
      state: {
        count: 0,
        increment: {
          $prototype: "Function",
          body: "state.count++",
        },
      },
      tagName: "test-fn",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("this.state.increment = (state) => {");
    expect(content).toContain("state.count++");
  });

  test("signal functions become computed", async () => {
    const result = await compileElement({
      children: [],
      state: {
        items: [],
        total: {
          $prototype: "Function",
          body: "return state.items.length",
        },
      },
      tagName: "test-computed",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("this.state.total = computed(() => {");
    expect(content).toContain("return this.state.items.length");
  });

  test("connectedCallback merges properties and starts effect", async () => {
    const result = await compileElement({
      children: [],
      state: { x: 1 },
      tagName: "test-connect",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("connectedCallback()");
    expect(content).toContain("this.state[_k] = this[_k];");
    expect(content).toContain("this.#effects.push(effect(() => render(this.template(), this)))");
  });

  test("disconnectedCallback disposes effect", async () => {
    const result = await compileElement({
      children: [],
      state: {},
      tagName: "test-disconnect",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("disconnectedCallback()");
    expect(content).toContain("for (const _e of this.#effects) { stop(_e); }");
    expect(content).toContain("this.#effects.length = 0;");
  });

  test("throws for non-hyphenated tagName", async () => {
    let caught: unknown;
    try {
      await compileElement({ state: {}, tagName: "nohyphen" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toHaveProperty("message", expect.stringContaining("must contain a hyphen"));
  });

  test("tagName converts to PascalCase class name", async () => {
    const result = await compileElement({
      children: [],
      state: {},
      tagName: "my-cool-element",
    });

    expect(result.files[0]!.content).toContain("class MyCoolElement extends HTMLElement");
  });
});

// ─── compileElement — template generation ───────────────────────────────────

describe("compileElement — templates", () => {
  test("textContent with template string", async () => {
    const result = await compileElement({
      children: [{ tagName: "span", textContent: "${state.name}" }],
      state: { name: "world" },
      tagName: "test-text",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("${s.name}");
  });

  test("template string in children array emits unescaped lit expression", async () => {
    const result = await compileElement({
      children: [
        {
          children: ["${state.status === 'submitting' ? 'Sending...' : 'Submit'}"],
          tagName: "button",
        },
      ],
      state: { status: "idle" },
      tagName: "test-tpl-child",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("s.status === 'submitting' ? 'Sending...' : 'Submit'");
    expect(content).not.toContain("&#39;");
    expect(content).not.toContain("&amp;");
  });

  test("static textContent", async () => {
    const result = await compileElement({
      children: [{ tagName: "span", textContent: "Hello" }],
      state: {},
      tagName: "test-static-text",
    });

    const { content } = result.files[0]!;
    expect(content).toContain(">Hello</span>");
  });

  test("inner styles use class names (CSS in sidecar, not JS)", async () => {
    const result = await compileElement({
      children: [
        {
          style: { backgroundColor: "#fff", display: "flex", gap: "1em" },
          tagName: "div",
        },
      ],
      state: {},
      tagName: "test-style",
    });

    const { content } = result.files[0]!;
    expect(content).toContain('class="test-style-0"');
    expect(content).not.toContain("display: flex");
    expect(content).not.toContain("background-color: #fff");
    expect(content).not.toContain('data-jx="');
  });

  test("dynamic style with template expression", async () => {
    const result = await compileElement({
      children: [
        {
          style: { color: "${state.active ? 'red' : 'gray'}" },
          tagName: "div",
        },
      ],
      state: { active: true },
      tagName: "test-dyn-style",
    });

    const { content } = result.files[0]!;
    const name = styleVariable("test-dyn-style-0", "${state.active ? 'red' : 'gray'}");
    expect(content).toContain(`style="${name}: \${s.active ? 'red' : 'gray'}"`);
  });

  test("a child's $ref style value is a variable in its style attribute", async () => {
    const result = await compileElement({
      children: [{ style: { ":hover": { color: { $ref: "#/state/ink" } } }, tagName: "div" }],
      state: { ink: "red" },
      tagName: "test-ref-style",
    });

    const name = styleVariable("test-ref-style-0", { $ref: "#/state/ink" });
    expect(result.files[0]!.content).toContain(`style="${name}: \${s.ink}"`);
  });

  test("event handlers from $ref", async () => {
    const result = await compileElement({
      children: [
        {
          onclick: { $ref: "#/state/handleClick" },
          tagName: "button",
          textContent: "Click",
        },
      ],
      state: {
        handleClick: { $prototype: "Function", body: 'console.log("clicked")' },
      },
      tagName: "test-event",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("@click=");
    expect(content).toContain("s.handleClick");
  });

  test("inline event handler", async () => {
    const result = await compileElement({
      children: [
        {
          onclick: { $prototype: "Function", body: "state.count++" },
          tagName: "button",
          textContent: "Inc",
        },
      ],
      state: { count: 0 },
      tagName: "test-inline-event",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("@click=");
    expect(content).toContain("s.count++");
  });

  test("inline event handler with a structured statement-array body", async () => {
    const result = await compileElement({
      children: [
        {
          onclick: {
            $prototype: "Function",
            body: [{ operator: "+=", target: { $ref: "#/state/count" }, value: 1 }],
          },
          tagName: "button",
          textContent: "Inc",
        },
      ],
      state: { count: 0 },
      tagName: "test-inline-structured-event",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("@click=");
    expect(content).toContain("s.count += 1");
  });

  test("$props on custom element child", async () => {
    const result = await compileElement({
      children: [
        {
          $props: {
            items: { $ref: "#/state/data" },
            label: "test",
          },
          tagName: "child-el",
        },
      ],
      state: { data: [] },
      tagName: "test-props",
    });

    const { content } = result.files[0]!;
    expect(content).toContain('.items="${s.data}"');
    expect(content).toContain('.label="${"test"}"');
  });

  test("mapped array", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: {
          tagName: "div",
          textContent: "${$map.item}",
        },
      },
      state: { items: [1, 2, 3] },
      tagName: "test-map",
    });

    const { content } = result.files[0]!;
    expect(content).toContain(".map((item, index)");
    expect(content).toContain("s.items");
  });

  test("mapped array item with a template-string style value", async () => {
    // EmitStyleString only emits a style value that is itself a template string — a static
    // Literal is baked into the component's stylesheet rule instead, so this is the one shape
    // That reaches the map item's inline `style="..."` attribute at all.
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: {
          style: { color: "${$map.item}" },
          tagName: "div",
          textContent: "${$map.item}",
        },
      },
      state: { items: ["red", "blue"] },
      tagName: "test-map-style",
    });

    const { content } = result.files[0]!;
    // Every row shares the template's one rule and sets its own value.
    const name = styleVariable("test-map-style-0", "${$map.item}");
    expect(unguarded(content)).toContain(`style="${name}: \${$map.item}"`);
    expect(content).not.toContain('style="color:');
  });

  test("mapped array as a member among sibling children (wrapper-less)", async () => {
    const result = await compileElement({
      children: [
        { tagName: "h2", textContent: "Items" },
        {
          $prototype: "Array",
          items: { $ref: "#/state/items" },
          map: { tagName: "li", textContent: "${$map.item}" },
        },
        { tagName: "footer", textContent: "end" },
      ],
      state: { items: [1, 2, 3] },
      tagName: "test-mixed-map",
    });

    const { content } = result.files[0]!;
    // The array expands inline among siblings — no wrapper element, siblings preserved.
    expect(content).toContain("<h2");
    expect(content).toContain("<footer");
    expect(content).toContain(".map((item, index)");
    expect(content).toContain("s.items");
  });

  test("always clears innerHTML before render (no duplicate content on hydration)", async () => {
    const result = await compileElement({
      children: [{ tagName: "span", textContent: "${state.name}" }],
      state: { name: "world" },
      tagName: "test-hydrate",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("if (_first) this.replaceChildren();");
    expect(content).not.toContain("} else {");
    expect(content).not.toContain("} else {\n      this.replaceChildren();");
  });

  test("attributes", async () => {
    const result = await compileElement({
      children: [
        {
          attributes: { placeholder: "Enter...", type: "text" },
          tagName: "input",
        },
      ],
      state: {},
      tagName: "test-attrs",
    });

    const { content } = result.files[0]!;
    expect(content).toContain('type="text"');
    expect(content).toContain('placeholder="Enter..."');
  });
});

// ─── compileElement — $elements dependencies ────────────────────────────────

describe("compileElement — $elements", () => {
  test("compiles task-item.json from file", async () => {
    const result = await compileElement(resolve(examplesDir, "task-item.json"));

    expect(result.files).toHaveLength(1);
    const file = result.files[0]!;
    expect(file.tagName).toBe("task-item");
    expect(file.content).toContain("class TaskItem extends HTMLElement");
    expect(file.content).toContain("this.state.toggleDone");
    expect(file.content).toContain("this.state.removeTask");
  });

  test("compiles task-stats.json with computed signals", async () => {
    const result = await compileElement(resolve(examplesDir, "task-stats.json"));

    const { content } = result.files[0]!;
    expect(content).toContain("class TaskStats extends HTMLElement");
    expect(content).toContain("this.state.total = computed(");
    expect(content).toContain("this.state.done = computed(");
    expect(content).toContain("this.state.remaining = computed(");
  });

  test("compiles task-manager.json with $elements deps", async () => {
    const result = await compileElement(resolve(examplesDir, "task-manager.json"));

    // Should have 3 files: task-item, task-stats, task-manager
    expect(result.files).toHaveLength(3);
    expect(result.files.map((f) => f.tagName)).toEqual(["task-item", "task-stats", "task-manager"]);

    // Root element (task-manager) should import the deps
    const root = result.files.slice(2)[0]!;
    expect(root.content).toContain("import './task-item.js'");
    expect(root.content).toContain("import './task-stats.js'");
  });

  test("does not duplicate visited elements from file", async () => {
    // Task-manager.json references task-item and task-stats
    // Compiling it should not produce duplicates
    const result = await compileElement(resolve(examplesDir, "task-manager.json"));

    const tagNames = result.files.map((f) => f.tagName);
    // Each tag should appear exactly once
    const unique = [...new Set(tagNames)];
    expect(tagNames.length).toBe(unique.length);
  });
});

// ─── compileElementPage ─────────────────────────────────────────────────────

describe("compileElementPage", () => {
  test("generates HTML with import map", async () => {
    const result = await compileElementPage(
      {
        children: [{ tagName: "span", textContent: "${state.x}" }],
        state: { x: 1 },
        tagName: "test-page",
      },
      { title: "Test Page" },
    );

    expect(result.html).toContain("<!DOCTYPE html>");
    expect(result.html).toContain("<title>Test Page</title>");
    expect(result.html).toContain('"@vue/reactivity"');
    expect(result.html).toContain('"lit-html"');
    // One pinned version per runtime module, whichever target wrote the import map.
    expect(result.html).toContain(DEFAULT_REACTIVITY_SRC);
    expect(result.html).toContain(DEFAULT_LIT_HTML_SRC);
    expect(result.html).toContain("<test-page></test-page>");
    expect(result.html).toContain('type="module"');
  });

  test("compiles .md markdown file input", async () => {
    const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const tmpDir = resolve(import.meta.dir, "__tmp_md_test__");
    mkdirSync(tmpDir, { recursive: true });
    const mdPath = resolve(tmpDir, "test-markdown.md");
    writeFileSync(
      mdPath,
      `---
tagName: test-markdown
state:
  count: 0
---

# Hello

Paragraph content
`,
    );
    try {
      const { buildProjectExtensionRegistry } = await import("../src/site/format-host");
      const { formats } = await buildProjectExtensionRegistry(tmpDir, {
        extensions: ["@jxsuite/parser"],
      });
      const result = await compileElementPage(mdPath, {
        formats,
        title: "MD Test",
      });
      expect(result.html).toContain("<!DOCTYPE html>");
      expect(result.html).toContain("<test-markdown></test-markdown>");
      expect(result.files.length).toBeGreaterThanOrEqual(1);
      expect(result.files[0]!.tagName).toBe("test-markdown");
    } finally {
      rmSync(tmpDir, { force: true, recursive: true });
    }
  });

  test("throws naming the extension when a non-json $elements dependency has no format class", async () => {
    const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const tmpDir = resolve(import.meta.dir, "__tmp_elements_unknown_format__");
    mkdirSync(tmpDir, { recursive: true });
    const mainPath = resolve(tmpDir, "main.json");
    writeFileSync(
      mainPath,
      JSON.stringify({
        $elements: ["./dep.xyz"],
        children: [{ tagName: "dep-el" }],
        tagName: "main-el",
      }),
    );
    writeFileSync(resolve(tmpDir, "dep.xyz"), "whatever, this extension is never parsed");
    try {
      let caught: unknown;
      try {
        await compileElement(mainPath, {});
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).toHaveProperty(
        "message",
        expect.stringContaining('No format class registered for ".xyz"'),
      );
      expect(caught).toHaveProperty(
        "message",
        expect.stringContaining('project.json "extensions"'),
      );
    } finally {
      rmSync(tmpDir, { force: true, recursive: true });
    }
  });

  test("custom resolveElementPath callback", async () => {
    const result = await compileElement(
      {
        $elements: ["./components/child-el.json"],
        children: [],
        state: {},
        tagName: "test-resolve",
      },
      {
        resolveElementPath: (refPath: string, _dir: string | null) =>
          refPath.replace(/\.json$/, ".bundle.js"),
      },
    );

    const root = result.files.at(-1)!;
    expect(root.content).toContain("import './components/child-el.bundle.js'");
  });
});

// ─── extractInitialValue — $prototype edge cases ───────────────────────────

describe("compileElement — extractInitialValue prototypes", () => {
  test("a storage entry starts null and binds in the constructor", async () => {
    const result = await compileElement({
      children: [],
      state: {
        theme: { $prototype: "LocalStorage", default: "dark" },
      },
      tagName: "test-localstorage",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("theme: null");
    expect(content).toContain("localStorage.getItem(_k)");
    expect(content).toContain('catch { this.state.theme = "dark"; }');
    expect(content.indexOf("localStorage.getItem")).toBeLessThan(content.indexOf("template()"));
  });

  test("LocalStorage $prototype without default uses null", async () => {
    const result = await compileElement({
      children: [],
      state: {
        token: { $prototype: "LocalStorage" },
      },
      tagName: "test-ls-null",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("catch { this.state.token = null; }");
  });

  test("Request $prototype uses null as initial value", async () => {
    const result = await compileElement({
      children: [],
      state: {
        data: { $prototype: "Request", url: "https://api.example.com/data" },
      },
      tagName: "test-request",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("data: null");
  });
});

// ─── $src imports ───────────────────────────────────────────────────────────

describe("compileElement — $src imports", () => {
  test("Function with $src generates import and wrapper", async () => {
    const result = await compileElement({
      children: [{ onclick: { $ref: "#/state/handler" }, tagName: "button" }],
      state: {
        handler: { $export: "handler", $prototype: "Function", $src: "./utils.js" },
      },
      tagName: "test-src-fn",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("import { handler } from './utils.js'");
    expect(content).toContain("this.state.handler = handler;");
  });

  test("computed Function with $src generates import and computed wrapper", async () => {
    const result = await compileElement({
      children: [],
      state: {
        total: {
          $export: "total",
          $prototype: "Function",
          $src: "./calc.js",
        },
      },
      tagName: "test-src-computed",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("import { total } from './calc.js'");
    expect(content).toContain("this.state.total = computed(() => total(this.state))");
  });

  test("multiple $src imports from same file are grouped", async () => {
    const result = await compileElement({
      children: [],
      state: {
        add: { $prototype: "Function", $src: "./math.js" },
        sub: { $prototype: "Function", $src: "./math.js" },
      },
      tagName: "test-src-multi",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("import { add, sub } from './math.js'");
  });
});

// ─── Dynamic styles on host element ─────────────────────────────────────────

describe("compileElement — dynamic host styles", () => {
  test("a reactive host value sets its variable", () => {
    const content = emitElementModule(
      {
        children: [],
        state: { theme: "blue" },
        style: { ":hover": { color: "${state.theme}" }, display: "flex" },
        tagName: "test-dyn-host",
      },
      "TestDynHost",
      [],
    );

    const name = styleVariable("test-dyn-host", "${state.theme}");
    expect(content).toContain("effect(() => {");
    expect(content).toContain(
      `this.style.setProperty("${name}", String((this.state.theme) ?? ""));`,
    );
    // Every declaration is the component sheet's: the module writes none on the host.
    expect(content).not.toContain("this.style['");
  });

  test("a host custom property goes through a variable an instance's rule can outrank", () => {
    const content = emitElementModule(
      {
        state: { face: "serif" },
        style: { "--rowFace": "${state.face}" },
        tagName: "test-prop-host",
      },
      "TestPropHost",
      [],
    );
    expect(content).toContain(
      `this.style.setProperty("${styleVariable("test-prop-host", "${state.face}")}", String((this.state.face) ?? ""));`,
    );
    expect(content).not.toContain('setProperty("--rowFace"');
  });

  test("a host $ref, and a template mixing text, are set", () => {
    const content = emitElementModule(
      {
        state: { face: "serif", size: 4 },
        style: { fontFamily: { $ref: "#/state/face" }, height: "${state.size}px" },
        tagName: "test-ref-host",
      },
      "TestRefHost",
      [],
    );
    const face = styleVariable("test-ref-host", { $ref: "#/state/face" });
    const height = styleVariable("test-ref-host", "${state.size}px");
    expect(content).toContain(`this.style.setProperty("${face}", String(this.state.face ?? ""));`);
    expect(content).toContain(
      `this.style.setProperty("${height}", String(\`\${this.state.size}px\` ?? ""));`,
    );
  });

  test("a host template that hands state to a helper binds it", () => {
    const content = emitElementModule(
      {
        state: { size: 4 },
        style: { height: "${String(Object.keys(state).length)}px" },
        tagName: "test-bare-host",
      },
      "TestBareHost",
      [],
    );
    expect(content).toContain("const state = this.state;");
  });
});

// ─── Slot handling ──────────────────────────────────────────────────────────

describe("compileElement — slot handling", () => {
  test("element with slot child captures and distributes by the shared rule", async () => {
    const result = await compileElement({
      children: [{ children: [{ tagName: "slot" }], tagName: "div" }],
      state: {},
      tagName: "test-slot",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("const _slotted = _first ? __jxCaptureSlotted(this) : null;");
    expect(content).toContain("__jxDistributeSlots(this, _slotted);");
    expect(content.split("function __jxDistributeSlots(").length).toBe(2);
    expect(content).not.toContain("querySelector('slot')");
    // A guard before the slot and before its closing tag, so no lit part ends at either.
    expect(content).toContain("<!----><slot");
    expect(content).toContain("<!----></slot>");
  });

  test("a slot only inside a $switch case still distributes", async () => {
    const result = await compileElement({
      children: [
        {
          $switch: { $ref: "#/state/mode" },
          cases: { a: { children: [{ tagName: "slot" }], tagName: "div" } },
          tagName: "div",
        },
      ],
      state: { mode: "a" },
      tagName: "test-slot-case",
    });
    expect(result.files[0]!.content).toContain("__jxDistributeSlots(this, _slotted);");
  });

  test("a module with no slot carries no helper", async () => {
    const result = await compileElement({
      children: [{ tagName: "p", textContent: "x" }],
      tagName: "test-no-slot",
    });
    expect(result.files[0]!.content).not.toContain("__jxCaptureSlotted");
  });

  test("a binding among an instance's children is followed by a guard", async () => {
    const result = await compileElement({
      children: [
        {
          children: ["${state.title}", { tagName: "p", textContent: "static" }],
          tagName: "x-card",
        },
        { tagName: "x-card", textContent: "${state.title}" },
        { children: ["${state.title}"], tagName: "div" },
      ],
      state: { title: "T" },
      tagName: "test-guard-host",
    });
    const { content } = result.files[0]!;
    expect(content.match(/\$\{s\.title\}<!---->/g)?.length).toBe(2);
    // An ordinary element's children are never redistributed, so they carry no guard.
    expect(content).toMatch(/<div\s*>\s*\$\{s\.title\}\s*<\/div>/);
  });
});

// ─── emitLitNode — attributes and property bindings ─────────────────────────

describe("compileElement — emitLitNode edge cases", () => {
  test("dynamic attribute with template string", async () => {
    const result = await compileElement({
      children: [
        {
          attributes: { "data-x": "${state.val}" },
          tagName: "div",
        },
      ],
      state: { val: "hello" },
      tagName: "test-dyn-attr",
    });

    const { content } = result.files[0]!;
    // A whole-value template can resolve to a boolean, and only the runtime knows — so the binding
    // Goes through the emitted helper, whose null becomes `nothing` and takes the attribute off.
    expect(content).toContain("data-x=\"${__jxAttrText('data-x', s.val) ?? nothing}\"");
  });

  test("property bindings with template strings on non-reserved keys", async () => {
    const result = await compileElement({
      children: [
        {
          tagName: "custom-child",
          value: "${state.val}",
        },
      ],
      state: { val: "test" },
      tagName: "test-prop-bind",
    });

    const { content } = result.files[0]!;
    expect(content).toContain('.value="${s.val}"');
  });

  test("boolean/number child nodes are escaped", async () => {
    const numberChild: JsonObject = { children: [42], tagName: "div" };
    const content = emitElementModule(
      {
        /*
         * SAFETY: The schema allows only elements and strings as children, so a number child is
         * outside JxElement on purpose; emitElementModule renders primitive children with an
         * isNumber/isBoolean branch, which is what this test covers.
         */
        children: [numberChild as JxElement],
        state: {},
        tagName: "test-bool-child",
      },
      "TestBoolChild",
      [],
    );

    expect(content).toContain("42");
  });

  test("innerHTML in node definition", async () => {
    const result = await compileElement({
      children: [
        {
          innerHTML: "<b>content</b>",
          tagName: "div",
        },
      ],
      state: {},
      tagName: "test-innerhtml",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("<b>content</b>");
    expect(content).toContain("<div");
  });
});

// ─── emitMappedArray edge cases ─────────────────────────────────────────────

describe("compileElement — emitMappedArray edge cases", () => {
  test("$props without $ref in mapped array", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: {
          $props: { title: "Static" },
          tagName: "child-el",
          textContent: "${$map.item}",
        },
      },
      state: { items: [] },
      tagName: "test-map-props",
    });

    const { content } = result.files[0]!;
    expect(unguarded(content)).toContain('.title="${"Static"}"');
    expect(content).toContain(".map((item, index)");
  });

  test("event handlers in mapped array", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: {
          onclick: { $ref: "#/state/handleClick" },
          tagName: "button",
          textContent: "${$map.item}",
        },
      },
      state: {
        handleClick: { $prototype: "Function", body: 'console.log("click")' },
        items: [],
      },
      tagName: "test-map-event",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("@click=");
    expect(content).toContain("s.handleClick(s, e)");
  });

  test("a <pre> subtree emits without the lit template's indentation", async () => {
    const result = await compileElement({
      children: [
        {
          tagName: "pre",
          children: [
            {
              tagName: "code",
              children: [
                { tagName: "span", textContent: "const" },
                { tagName: "span", textContent: " x = 1;" },
                "\n",
                { tagName: "span", textContent: "return x;" },
              ],
            },
          ],
        },
      ],
      tagName: "test-pre",
    });

    const { content } = result.files[0]!;
    expect(content).toContain(
      "<pre><code><span>const</span><span> x = 1;</span>\n<span>return x;</span></code></pre>",
    );
  });

  test("attributes, id and className on the map root reach the template", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: {
          attributes: {
            "aria-selected": "${index === s.active ? 'true' : 'false'}",
            href: "${item.url}",
            role: "option",
            target: { $ref: "$map/item/target" },
          },
          className: "row ${index === state.active ? 'is-active' : ''}",
          id: "row-${index}",
          tagName: "a",
          textContent: "${$map.item.title}",
        },
      },
      state: { active: 0, items: [] },
      tagName: "test-map-attrs",
    });

    const { content } = result.files[0]!;
    const plain = unguarded(content);
    expect(plain).toContain("href=\"${__jxAttrText('href', item.url) ?? nothing}\"");
    expect(content).toContain('role="option"');
    expect(plain).toContain(
      "aria-selected=\"${__jxAttrText('aria-selected', index === s.active ? 'true' : 'false') ?? nothing}\"",
    );
    expect(plain).toContain("target=\"${__jxAttrText('target', item?.target) ?? nothing}\"");
    expect(plain).toContain('id="row-${index}"');
    // `state.` is rewritten to the component's `s` alias, as everywhere else in the template.
    expect(plain).toContain("class=\"row ${index === s.active ? 'is-active' : ''}\"");
  });

  test("children in mapped array", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: {
          children: [{ tagName: "span", textContent: "nested" }],
          tagName: "div",
        },
      },
      state: { items: [] },
      tagName: "test-map-children",
    });

    const { content } = result.files[0]!;
    expect(content).toContain(".map((item, index)");
    expect(content).toContain("<span");
    expect(content).toContain(">nested</span>");
  });
});

// ─── refToExpr edge cases ───────────────────────────────────────────────────

describe("compileElement — refToExpr edge cases", () => {
  test("$map/ prefix resolves to dotted path", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: {
          $props: { name: { $ref: "$map/item/name" } },
          tagName: "span",
        },
      },
      state: { items: [] },
      tagName: "test-map-ref",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("item?.name");
  });

  /*
   * A ref with no recognized prefix is still a path. This used to paste the whole ref after `s.`
   * and emit `s.custom/path` — which is not a parse error but a *division*, `s.custom / path`,
   * against an undeclared identifier. The build reported success and the value was NaN.
   */
  test("unknown ref without #/state/ prefix is lowered as a path under s", async () => {
    const result = await compileElement({
      children: [
        {
          $props: { data: { $ref: "custom/path" } },
          tagName: "div",
        },
      ],
      state: { items: [] },
      tagName: "test-unknown-ref",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("s.custom?.path");
    expect(content).not.toContain("s.custom/path");
  });

  test("$map/ prefix ref resolves to dot path without s. prefix", async () => {
    const result = await compileElement({
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: {
              $props: { label: { $ref: "$map/item/title" } },
              onclick: { $ref: "$map/item/handler" },
              tagName: "li",
            },
          },
          tagName: "ul",
        },
      ],
      state: { items: { default: [], type: "array" } },
      tagName: "test-map-ref",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("item?.title");
    expect(content).toContain("item.handler");
    expect(content).not.toContain("s.$map.");
    expect(content).not.toContain("s.$map/");
  });

  test("Request prototype state initializes as null", async () => {
    const result = await compileElement({
      children: [{ tagName: "div", textContent: "loading" }],
      state: {
        data: { $prototype: "Request", url: "/api/items" },
      },
      tagName: "test-request",
    });
    const { content } = result.files[0]!;
    expect(content).toContain("data: null");
  });

  test("plain string child in lit template is escaped", async () => {
    const result = await compileElement({
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: {
              children: ["Hello world"],
              tagName: "li",
            },
          },
          tagName: "ul",
        },
      ],
      state: { items: { default: [], type: "array" } },
      tagName: "test-plain-text",
    });
    const { content } = result.files[0]!;
    expect(content).toContain("Hello world");
  });
});

// ─── $media propagation through opts ──────────────────────────────────────────

describe("compileElement — $media opts", () => {
  test("assigns class names when $media opts are provided", async () => {
    const result = await compileElement(
      {
        children: [
          {
            style: {
              "@--md": { display: "block" },
              display: "none",
            },
            tagName: "button",
          },
        ],
        tagName: "test-media-prop",
      },
      { $media: { "--md": "(max-width: 768px)" } },
    );
    const { content } = result.files[0]!;
    expect(content).toContain('class="test-media-prop-0"');
  });

  test("component's own $media takes precedence over opts $media", async () => {
    const result = await compileElement(
      {
        $media: { "--md": "(max-width: 900px)" },
        children: [
          {
            style: { "@--md": { color: "red" } },
            tagName: "div",
          },
        ],
        tagName: "test-media-override",
      },
      { $media: { "--md": "(max-width: 768px)" } },
    );
    const { content } = result.files[0]!;
    expect(content).toContain('class="test-media-override-0"');
  });

  test("assigns class names for elements with @starting-style", async () => {
    const result = await compileElement({
      children: [
        {
          style: {
            ":popover-open": { transform: "translateX(0)" },
            "@starting-style": {
              ":popover-open": { transform: "translateX(100%)" },
            },
            transform: "translateX(100%)",
          },
          tagName: "nav",
        },
      ],
      tagName: "test-starting-style",
    });
    const { content } = result.files[0]!;
    expect(content).toContain('class="test-starting-style-0"');
  });

  test("popover and popovertarget attributes are rendered", async () => {
    const result = await compileElement({
      children: [
        {
          attributes: { "aria-label": "Toggle", popovertarget: "my-menu" },
          tagName: "button",
          textContent: "Menu",
        },
        {
          attributes: { popover: "" },
          children: [{ attributes: { href: "/" }, tagName: "a", textContent: "Home" }],
          id: "my-menu",
          tagName: "nav",
        },
      ],
      tagName: "test-popover-attrs",
    });
    const { content } = result.files[0]!;
    expect(content).toContain('popovertarget="my-menu"');
    expect(content).toContain("popover");
  });
});

// ─── $src `$export` aliasing (issue #106) ───────────────────────────────────

describe("compileElement — $src $export aliasing", () => {
  test("aliases the import when $export differs from the state key", async () => {
    const result = await compileElement({
      children: [],
      state: {
        filtered: { $export: "filterLeads", $prototype: "Function", $src: "./lib.js" },
      },
      tagName: "test-alias",
    });

    const { content } = result.files[0]!;
    // The local binding stays the state key, because that is what the rest of the module calls.
    expect(content).toContain("import { filterLeads as filtered } from './lib.js'");
    expect(content).not.toContain("import { filtered } from './lib.js'");
  });

  test("imports the bare key when $export is absent or matches the key", async () => {
    const result = await compileElement({
      children: [],
      state: {
        same: { $export: "same", $prototype: "Function", $src: "./a.js" },
        unnamed: { $prototype: "Function", $src: "./b.js" },
      },
      tagName: "test-noalias",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("import { same } from './a.js'");
    expect(content).toContain("import { unnamed } from './b.js'");
    expect(content).not.toContain(" as ");
  });

  test("two keys may alias the same export from one module", async () => {
    const result = await compileElement({
      children: [],
      state: {
        a: { $export: "shared", $prototype: "Function", $src: "./m.js" },
        b: { $export: "shared", $prototype: "Function", $src: "./m.js" },
      },
      tagName: "test-dual-alias",
    });

    expect(result.files[0]!.content).toContain("import { shared as a, shared as b } from './m.js'");
  });
});

// ─── Bodyless $src classification (issue #107) ──────────────────────────────

describe("compileElement — bodyless $src classification", () => {
  const compile = (
    children: NonNullable<JxElement["children"]>,
    extraState: Record<string, JxStateDefinition> = {},
  ) =>
    compileElement({
      children,
      state: {
        rows: { $export: "getRows", $prototype: "Function", $src: "./lib.js" },
        ...extraState,
      },
      tagName: "test-src-class",
    });

  test("a bodyless $src read as a value becomes a computed", async () => {
    // `items` reads the entry's return value, so the template needs the array, not the function.
    const result = await compile({
      $prototype: "Array",
      items: { $ref: "#/state/rows" },
      map: { tagName: "li", textContent: "${$map.item}" },
    });

    const { content } = result.files[0]!;
    expect(content).toContain("this.state.rows = computed(() => rows(this.state));");
    expect(content).not.toContain("this.state.rows = rows;");
  });

  test("a bodyless $src bound to an on* event stays callable", async () => {
    const result = await compile([{ onclick: { $ref: "#/state/rows" }, tagName: "button" }]);

    expect(result.files[0]!.content).toContain("this.state.rows = rows;");
  });

  test("a bodyless $src invoked from a template string stays callable", async () => {
    const result = await compile([{ tagName: "p", textContent: "n=${state.rows(state)}" }]);

    expect(result.files[0]!.content).toContain("this.state.rows = rows;");
  });

  test("a bodyless $src invoked by an $expression call node stays callable", async () => {
    const result = await compile([{ tagName: "p", textContent: "x" }], {
      total: { $expression: { operator: "call", target: { $ref: "#/state/rows" }, value: [] } },
    });

    expect(result.files[0]!.content).toContain("this.state.rows = rows;");
  });

  test("a root-level on* $ref keeps a bodyless $src entry callable", async () => {
    const result = await compileElement({
      children: [],
      onkeydown: { $ref: "#/state/rows" },
      state: { rows: { $export: "getRows", $prototype: "Function", $src: "./lib.js" } },
      tagName: "test-src-root",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("this.state.rows = rows;");
    expect(content).not.toContain("this.state.rows = computed(");
  });

  test("a parameterised string body that returns a value is a function", async () => {
    const result = await compileElement({
      children: [],
      state: { double: { $prototype: "Function", body: "return x * 2", parameters: ["x"] } },
      tagName: "test-param-body",
    });

    expect(result.files[0]!.content).not.toContain("this.state.double = computed(");
  });

  test("a $lazy entry that declares parameters is not a computed-use error", async () => {
    const result = await compileElement({
      children: [],
      state: {
        rows: { $lazy: true, $prototype: "Function", $src: "./lib.js", parameters: ["q"] },
      },
      tagName: "test-lazy-params",
    });

    expect(result.files[0]!.content).toContain("rows");
  });

  test("a value-returning onMount compiles to a function", async () => {
    const result = await compileElement({
      children: [],
      state: { onMount: { $prototype: "Function", body: "state.ran = true; return state.ran" } },
      tagName: "test-body-lifecycle",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("this.state.onMount = (state) => {");
    expect(content).not.toContain("this.state.onMount = computed(");
  });

  test("a bodyless $src lifecycle hook stays callable", async () => {
    const result = await compileElement({
      children: [],
      state: { onMount: { $prototype: "Function", $src: "./lib.js" } },
      tagName: "test-src-lifecycle",
    });

    const { content } = result.files[0]!;
    // A computed here would be *evaluated* by the `typeof … === 'function'` probe and never called.
    expect(content).toContain("this.state.onMount = onMount;");
    expect(content).not.toContain("this.state.onMount = computed(");
  });
});

// ─── $map bindings in compiled templates (issue #108) ───────────────────────

describe("compileElement — $map template bindings", () => {
  test("binds $map in the map callback so ${$map.item} resolves", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: { tagName: "li", textContent: "${$map.item.name}" },
      },
      state: { items: [] },
      tagName: "test-map-bind",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("const $map = { item, index };");
    expect(unguarded(content)).toContain("${$map.item.name}");
  });

  test("resolves $map on map descendants, id and className included", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: {
          children: [
            {
              className: "cell ${state.active}",
              id: "s-${$map.index}",
              tagName: "span",
              textContent: "${$map.item.name}",
            },
          ],
          className: "row ${state.active} ${$map.item.kind}",
          tagName: "li",
        },
      },
      state: { active: 0, items: [] },
      tagName: "test-map-descendants",
    });

    const { content } = result.files[0]!;
    const plain = unguarded(content);
    expect(plain).toContain('id="s-${$map.index}"');
    // `state.` still rewrites to the `s` alias alongside the untouched $map read.
    expect(plain).toContain('class="row ${s.active} ${$map.item.kind}"');
    // Descendants of the map root took no template rewriting at all before, so a `state.` read in a
    // Nested id/class reached the module unresolved.
    expect(plain).toContain('class="cell ${s.active}"');
    expect(content).not.toContain('class="cell ${state.active}"');
  });

  test("supports the optional-chaining and bracket access forms", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: { tagName: "li", textContent: '${$map?.item?.name}${$map["index"]}' },
      },
      state: { items: [] },
      tagName: "test-map-forms",
    });

    const { content } = result.files[0]!;
    const plain = unguarded(content);
    expect(plain).toContain("${$map?.item?.name}");
    expect(plain).toContain('${$map["index"]}');
  });

  test("omits the $map binding when the template never references it", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: { tagName: "li", textContent: "${item.name}" },
      },
      state: { items: [] },
      tagName: "test-map-nobind",
    });

    const { content } = result.files[0]!;
    expect(content).not.toContain("const $map =");
    expect(content).toContain(".map((item, index) => html`");
  });

  test("leaves a literal $map. mention in static text alone", async () => {
    const result = await compileElement({
      children: [{ tagName: "p", textContent: "write $map.item to read the item" }],
      state: {},
      tagName: "test-map-literal",
    });

    expect(result.files[0]!.content).toContain("write $map.item to read the item");
  });
});

// ─── Request auto-fetch (issue #109) ────────────────────────────────────────

describe("compileElement — Request auto-fetch", () => {
  test("emits a fetch effect on connect that assigns the response", async () => {
    const result = await compileElement({
      children: [],
      state: { leads: { $prototype: "Request", timing: "client", url: "/api/leads" } },
      tagName: "test-req-basic",
    });

    const { content } = result.files[0]!;
    expect(content).toContain('const url = "/api/leads";');
    expect(content).toContain("fetch(url, { signal: _ac.signal })");
    expect(content).toContain("this.state.leads = d;");
    expect(content).toContain(
      'if (e?.name !== "AbortError") this.state.leads = { error: String(e) };',
    );
    // Still initialised to null, and the fetch runs after the $props merge.
    expect(content).toContain("leads: null");
    expect(content.indexOf("data-jx-props")).toBeLessThan(content.indexOf("fetch(url,"));
  });

  test("rewrites a templated url through this.state without touching literal text", async () => {
    const result = await compileElement({
      children: [],
      state: {
        q: "",
        rows: { $prototype: "Request", url: "/api/state.json?q=${state.q}" },
      },
      tagName: "test-req-template",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("const url = `/api/state.json?q=${this.state.q}`;");
    expect(content).not.toContain("/api/this.state.json");
    expect(content).toContain(
      'if (!url || url === "undefined" || url.includes("undefined")) return;',
    );
  });

  test("a Request with urlParams carries the url helper once", async () => {
    const result = await compileElement({
      children: [],
      state: {
        a: { $prototype: "Request", url: "/a", urlParams: { q: "x" } },
        b: { $prototype: "Request", url: "/b", urlParams: { q: "y" } },
      },
      tagName: "test-req-params",
    });

    const { content } = result.files[0]!;
    expect(content.split("function __jxRequestUrl(").length - 1).toBe(1);
    expect(content).toContain('__jxRequestUrl("/a", { q: "x" })');
  });

  test("a module whose Requests need no helper carries none", async () => {
    const result = await compileElement({
      children: [],
      state: { d: { $prototype: "Request", url: "/api/d" } },
      tagName: "test-req-nohelper",
    });

    expect(result.files[0]!.content).not.toContain("__jxRequestUrl");
  });

  test("honours manual by emitting no fetch", async () => {
    const result = await compileElement({
      children: [],
      state: { d: { $prototype: "Request", manual: true, url: "/api/d" } },
      tagName: "test-req-manual",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("manual Request — fetch triggered by user action");
    expect(content).not.toContain("fetch(url");
  });

  test("passes method, headers and body through to fetch", async () => {
    const result = await compileElement({
      children: [],
      state: {
        d: {
          $prototype: "Request",
          body: { q: 1 },
          headers: { "X-Key": "v" },
          method: "POST",
          url: "/api/d",
        },
      },
      tagName: "test-req-opts",
    });

    const { content } = result.files[0]!;
    expect(content).toContain('method: "POST"');
    expect(content).toContain('headers: {"X-Key":"v"}');
    expect(content).toContain(String.raw`body: "{\"q\":1}"`);
  });

  test("stops the fetch effects on disconnect", async () => {
    const result = await compileElement({
      children: [],
      state: { d: { $prototype: "Request", url: "/api/d" } },
      tagName: "test-req-dispose",
    });

    const { content } = result.files[0]!;
    // Calling an @vue/reactivity runner re-runs it, so teardown has to use stop().
    expect(content).toContain(
      "import { reactive, computed, effect, stop, onEffectCleanup } from '@vue/reactivity'",
    );
    expect(content).toContain("#effects = [];");
    expect(content).toContain("this.#effects.push(effect(() => {");
    expect(content).toContain("for (const _e of this.#effects) { stop(_e); }");
  });

  test("adds no Request machinery to a document without one", async () => {
    const result = await compileElement({
      children: [{ tagName: "p", textContent: "hi" }],
      state: { n: 0 },
      tagName: "test-req-none",
    });

    const { content } = result.files[0]!;
    expect(content).not.toContain("fetch(url");
    expect(content).not.toContain("auto-fetch");
    expect(content).toContain(
      "import { reactive, computed, effect, stop } from '@vue/reactivity';",
    );
    expect(content).not.toContain("AbortController");
  });

  test("a manual-only Request imports no onEffectCleanup", async () => {
    const result = await compileElement({
      children: [],
      state: { d: { $prototype: "Request", manual: true, url: "/api/d" } },
      tagName: "test-req-manual-only",
    });

    const { content } = result.files[0]!;
    expect(content).toContain(
      "import { reactive, computed, effect, stop } from '@vue/reactivity';",
    );
    expect(content).not.toContain("onEffectCleanup");
  });
});

// ─── Declared handler parameters (issue #113) ──────────────────────────────

describe("compileElement — declared handler parameters", () => {
  test('builds a declared ["event"] with state first, so the event is the second argument', async () => {
    const result = await compileElement({
      children: [{ oninput: { $ref: "#/state/onSearch" }, tagName: "input" }],
      state: {
        onSearch: {
          $prototype: "Function",
          body: "state.term = event.target.value;",
          parameters: ["event"],
        },
        term: "",
      },
      tagName: "test-param-event",
    });

    const { content } = result.files[0]!;
    // Call sites pass (state, event), and the body is built with exactly that list.
    expect(content).toContain("this.state.onSearch = (state, event) => {");
    expect(content).toContain('@input="${(e) => s.onSearch(s, e)}"');
  });

  test("binds state even when no parameter is declared at all", async () => {
    const result = await compileElement({
      children: [],
      state: { bump: { $prototype: "Function", arguments: [], body: "state.n++;" }, n: 0 },
      tagName: "test-param-none",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("this.state.bump = (state) => {");
  });

  test("keeps declared state where the body is built, and never repeats it", async () => {
    const result = await compileElement({
      children: [],
      state: {
        a: { $prototype: "Function", body: "state.n++;", parameters: ["state"] },
        b: { $prototype: "Function", body: "state.n = 1;", parameters: ["state", "event"] },
        n: 0,
      },
      tagName: "test-param-aligned",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("this.state.a = (state) => {");
    expect(content).toContain("this.state.b = (state, event) => {");
    expect(content).not.toContain("const _fn =");
  });

  test('moves a declared "state" to the front instead of repeating it', async () => {
    const result = await compileElement({
      children: [],
      state: {
        n: 0,
        swap: { $prototype: "Function", body: "state.n = 1;", parameters: ["event", "state"] },
      },
      tagName: "test-param-swapped",
    });

    expect(result.files[0]!.content).toContain("this.state.swap = (state, event) => {");
  });

  test("binds declared parameters on an inline on* handler too", async () => {
    // Examples/components/task-manager.json declares `["state", "event"]` inline on an `oninput`.
    const result = await compileElement({
      children: [
        {
          oninput: {
            $prototype: "Function",
            body: "state.text = event.target.value",
            parameters: ["state", "event"],
          },
          tagName: "input",
        },
      ],
      state: { text: "" },
      tagName: "test-inline-params",
    });

    const { content } = result.files[0]!;
    expect(content).toContain(
      '@input="${(e) => { ((state, event) => { state.text = event.target.value\n})(s, e); }}"',
    );
  });

  test("a declared name other than event resolves on an inline handler", async () => {
    const result = await compileElement({
      children: [
        {
          onclick: {
            $prototype: "Function",
            body: "state.text = evt.type",
            parameters: ["state", "evt"],
          },
          tagName: "b",
        },
      ],
      state: { text: "" },
      tagName: "test-inline-named",
    });

    // Previously emitted a free `evt`, which threw ReferenceError; `event` only ever "worked" by
    // Accidentally resolving to the deprecated window.event global.
    expect(result.files[0]!.content).toContain(
      "((state, evt) => { state.text = evt.type\n})(s, e);",
    );
  });

  test("an inline structured body is an async listener", async () => {
    const result = await compileElement({
      children: [
        {
          onclick: {
            $prototype: "Function",
            body: [{ operator: "+=", target: { $ref: "#/state/n" }, value: 1 }],
          },
          tagName: "i",
        },
      ],
      state: { n: 0 },
      tagName: "test-inline-structured",
    });
    expect(result.files[0]!.content).toContain("async (e) =>");
  });

  test("leaves an inline handler that declares nothing on the plain rewrite", async () => {
    const result = await compileElement({
      children: [{ onclick: { $prototype: "Function", body: "state.text = 1" }, tagName: "i" }],
      state: { text: "" },
      tagName: "test-inline-plain",
    });

    expect(result.files[0]!.content).toContain('@click="${(e) => { s.text = 1\n }}"');
  });

  test("an inline handler declaring only event can still reach state", async () => {
    const result = await compileElement({
      children: [
        {
          onclick: {
            $prototype: "Function",
            body: "state.n = event.detail;",
            parameters: ["event"],
          },
          tagName: "button",
        },
      ],
      state: { n: 0 },
      tagName: "test-inline-event-state",
    });

    // The body is built `(state, event)`, so the `state` it reads is a parameter, not a ReferenceError.
    expect(result.files[0]!.content).toContain(
      "((state, event) => { state.n = event.detail;\n})(s, e);",
    );
  });

  test("a $src callable is its import, whatever it declares", async () => {
    const result = await compileElement({
      children: [{ onclick: { $ref: "#/state/save" }, tagName: "button" }],
      state: {
        save: { $export: "saveIt", $prototype: "Function", parameters: ["event"], $src: "./l.js" },
      },
      tagName: "test-param-src",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("this.state.save = save;");
    expect(content).toContain('@click="${(e) => s.save(s, e)}"');
  });
});

// ─── $map context for handlers bound inside a map ───────────────────────────

describe("compileElement — $map context for map handlers", () => {
  test("a handler on the map root publishes its iteration to state", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: { onclick: { $ref: "#/state/pick" }, tagName: "li" },
      },
      state: { items: [], pick: { $prototype: "Function", body: "state.i = state.$map.index" } },
      tagName: "test-mapctx-root",
    });

    const { content } = result.files[0]!;
    expect(content).toContain('@click="${(e) => { s.$map = $map; s.pick(s, e); }}"');
  });

  test("a handler on a map descendant publishes it too", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: {
          children: [{ onclick: { $ref: "#/state/pick" }, tagName: "button" }],
          tagName: "li",
        },
      },
      state: { items: [], pick: { $prototype: "Function", body: "state.i = state.$map.index" } },
      tagName: "test-mapctx-descendant",
    });

    const { content } = result.files[0]!;
    // Examples/components/todo-app.json binds its checkbox handler exactly here, and it read
    // `state.$map?.index` — which was undefined, so the handler early-returned and did nothing.
    expect(content).toContain('@click="${(e) => { s.$map = $map; s.pick(s, e); }}"');
    expect(content).toContain("const $map = { item, index };");
  });

  test("an inline and an $expression handler inside a map publish it as well", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: {
          children: [
            { onclick: { $prototype: "Function", body: "state.n++" }, tagName: "b" },
            {
              onclick: { $expression: { operator: "+=", target: { $ref: "#/state/n" }, value: 1 } },
              tagName: "i",
            },
          ],
          tagName: "li",
        },
      },
      state: { items: [], n: 0 },
      tagName: "test-mapctx-inline",
    });

    const { content } = result.files[0]!;
    expect(content).toContain('@click="${(e) => { s.$map = $map; s.n++\n }}"');
    expect(content).toMatch(/@click="\$\{\(e\) => \{ s\.\$map = \$map; s\.n/);
  });

  test("a handler outside any map is emitted unchanged", async () => {
    const result = await compileElement({
      children: [{ onclick: { $ref: "#/state/pick" }, tagName: "button" }],
      state: { pick: { $prototype: "Function", body: "state.n++" } },
      tagName: "test-mapctx-none",
    });

    const { content } = result.files[0]!;
    expect(content).toContain('@click="${(e) => s.pick(s, e)}"');
    expect(content).not.toContain("s.$map");
  });

  test("a nested map shadows the outer iteration", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/groups" },
        map: {
          children: {
            $prototype: "Array",
            items: { $ref: "$map/item/rows" },
            map: { onclick: { $ref: "#/state/pick" }, tagName: "span" },
          },
          tagName: "li",
        },
      },
      state: { groups: [], pick: { $prototype: "Function", body: "state.n++" } },
      tagName: "test-mapctx-nested",
    });

    const { content } = result.files[0]!;
    // Two callbacks, each with its own binding — the inner assignment resolves to the inner one.
    expect(content.match(/const \$map = \{ item, index \};/g)).toHaveLength(2);
  });
});

// ─── Effect disposal ────────────────────────────────────────────────────────

describe("compileElement — effect disposal", () => {
  test("every effect the element creates lands in one registry", async () => {
    const result = await compileElement({
      children: [{ tagName: "p", textContent: "x" }],
      state: { c: "red", d: { $prototype: "Request", url: "/api/d" } },
      style: { color: "${state.c}" },
      tagName: "test-dispose-all",
    });

    const { content } = result.files[0]!;
    // Render effect, dynamic host style effect, and Request auto-fetch — three pushes.
    expect(content.match(/this\.#effects\.push\(effect\(/g)).toHaveLength(3);
    expect(content).toContain("this.#effects.push(effect(() => render(this.template(), this)))");
  });

  test("the dynamic host-style effect is closed through the registry push", async () => {
    const result = await compileElement({
      children: [],
      state: { c: "red" },
      style: { color: "${state.c}" },
      tagName: "test-dispose-style",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("this.#effects.push(effect(() => {");
    expect(content).toContain("}));");
  });

  test("disconnect stops the runners rather than calling them", async () => {
    const result = await compileElement({
      children: [],
      state: {},
      tagName: "test-dispose-stop",
    });

    const { content } = result.files[0]!;
    // Calling an @vue/reactivity runner RE-RUNS the effect — it renders once more into a detached
    // Element and stays subscribed. `stop()` is the only thing that ends it.
    expect(content).toContain("for (const _e of this.#effects) { stop(_e); }");
    expect(content).not.toContain("this.#dispose()");
  });
});

// ─── $props delivery ───────────────────────────────────────────────────────

describe("compileElement — $props delivery", () => {
  test("a template-valued $prop is a binding, not literal text", async () => {
    const result = await compileElement({
      children: [{ $props: { label: "${state.who}" }, tagName: "ls-row" }],
      state: { who: "Ann" },
      tagName: "test-props-tpl",
    });

    const { content } = result.files[0]!;
    expect(content).toContain('.label="${s.who}"');
    // Was JSON-quoted, handing the component the template's own source as its value.
    expect(content).not.toContain('.label="${"${state.who}"}"');
  });

  test("a template-valued $prop inside a map reads the item", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/rows" },
        map: { $props: { label: "${$map.item.name}" }, tagName: "ls-row" },
      },
      state: { rows: [] },
      tagName: "test-props-map",
    });

    const { content } = result.files[0]!;
    expect(unguarded(content)).toContain('.label="${$map.item.name}"');
  });

  test("$ref and static $props are unchanged", async () => {
    const result = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/rows" },
        map: { $props: { k: "static", n: { $ref: "$map/index" } }, tagName: "ls-row" },
      },
      state: { rows: [] },
      tagName: "test-props-plain",
    });

    const { content } = result.files[0]!;
    const plain = unguarded(content);
    expect(plain).toContain('.n="${index}"');
    expect(plain).toContain('.k="${"static"}"');
  });

  test("connectedCallback reads literal props.* attributes", async () => {
    const result = await compileElement({
      children: [{ tagName: "h3", textContent: "${state.label}" }],
      state: { label: { default: "DEFAULT" } },
      tagName: "test-props-attr",
    });

    const { content } = result.files[0]!;
    // Mirrors the interpreted runtime: island-rendered and JSON-authored instances both deliver
    // Props as `props.*` attributes, and the compiled element used to ignore them entirely.
    expect(content).toContain(
      "const _pn = this.getAttributeNames().filter(n => n.startsWith('props.') && n.length > 6);",
    );
    expect(content).toContain("const _k = _n.slice(6);");
    expect(content).toContain("if (__jxProps.includes(_k)) {");
    expect(content).toContain("this.state[_k] = this.getAttribute(_n);");
    expect(content).toContain("this.removeAttribute(_n);");
  });
});

// ─── The property bridge ────────────────────────────────────────────────────

describe("compileElement — the property bridge (spec.md §13.2, §16.2)", () => {
  async function moduleOf(state: Record<string, JxStateDefinition>, opts = {}): Promise<string> {
    const result = await compileElement({ children: [], state, tagName: "test-bridge" }, opts);
    return result.files[0]!.content;
  }

  test("props are accepted for every declared key, pure type definitions included", async () => {
    const content = await moduleOf({ "#cache": 1, count: 0, label: { type: "string" } });
    expect(content).toContain('const __jxProps = ["count","label"];');
    expect(content).toContain("if (__jxProps.includes(k)) this.state[k] = v;");
    expect(content).toContain("if (__jxProps.includes(_k)) {");
    expect(content).not.toContain("in this.state)");
  });

  test("the property merge uses the supply rule, not an own-property test", async () => {
    const content = await moduleOf({ count: 0 });
    expect(content).not.toContain("hasOwnProperty");
    expect(content).toContain("_k in this && this[_k] !== undefined && __jxSupplies(this, _k)");
    expect(content.split(propSupplyHelperSource())).toHaveLength(2);
  });

  test("accessors are installed once, after the merge, and call the platform's setter first", async () => {
    const content = await moduleOf({ count: 0 });
    const guard = content.indexOf("if (_first) {");
    const merge = content.indexOf("this.state[_k] = this[_k];");
    const define = content.indexOf("Object.defineProperty(this, _k, {");
    expect(guard).toBeGreaterThan(-1);
    expect(merge).toBeGreaterThan(guard);
    expect(define).toBeGreaterThan(merge);
    expect(content).toContain("const _set = __jxNativeSetter(this, _k);");
    expect(content).toContain("set: (v) => { if (_set) _set.call(this, v); this.state[_k] = v;");
    // The one first-connection flag is read before anything else in the callback.
    expect(content).toContain("connectedCallback() {\n    const _first = !this.#rendered;");
  });

  test("a key naming a member of the emitted class arrives by attribute but is not bridged", async () => {
    const content = await moduleOf({ n: 0, state: 1, template: "t" });
    expect(content).toContain('const __jxProps = ["n","state","template"];');
    expect(content).toContain('const __jxBridged = ["n"];');
  });

  test("a document with nothing to bridge emits no bridge", async () => {
    for (const state of [{ "#x": 1 }, { template: "t" }]) {
      const content = await moduleOf(state);
      expect(content).toContain("const __jxProps = ");
      expect(content).not.toContain("__jxBridged");
      expect(content).not.toContain("__jxSupplies");
      expect(content).not.toContain("__jxNativeSetter");
      expect(content).not.toContain("defineProperty");
    }
  });

  test("an inherited project formula is bridged only on an instance given a prop of that name", async () => {
    const projectState = {
      shout: {
        $expression: { operator: "+", target: { $ref: "$args/text" }, value: "!" },
        parameters: ["text"],
      },
    } satisfies Record<string, JxStateDefinition>;
    const result = await compileElement(
      {
        children: [{ tagName: "p", textContent: "${state.shout(state.name)}" }],
        state: { name: "a" },
        tagName: "test-bridge-inherit",
      },
      { projectState },
    );
    const { content } = result.files[0]!;
    expect(content).toContain('const __jxBridged = ["shout","name"];');
    expect(content).toContain('const __jxInherited = new Set(["shout"]);');
    expect(content).toContain("const _given = new Set();");
    expect(content).toContain("if (__jxProps.includes(k)) { this.state[k] = v; _given.add(k); }");
    expect(content).toContain("if (__jxInherited.has(_k) && !_given.has(_k)) continue;");
    // A component that inherits nothing tracks nothing.
    const plain = await moduleOf({ name: "a" });
    expect(plain).not.toContain("__jxInherited");
    expect(plain).not.toContain("_given");
  });
});

describe("compileElement — a handler naming project state (spec.md §13.4)", () => {
  const projectState = {
    "a/b": "x",
    send: { $prototype: "SendEmail", timing: "client" },
    shout: {
      $expression: { operator: "+", target: { $ref: "$args/text" }, value: "!" },
      parameters: ["text"],
    },
  } satisfies Record<string, JxStateDefinition>;
  const form = (ref: string, extra: Partial<JxDocument> = {}): JxDocument => ({
    children: [{ onsubmit: { $ref: ref }, tagName: "form" }],
    tagName: "test-handler-scope",
    ...extra,
  });

  test("fails, naming the handler and the entry", async () => {
    const compiled = compileElement(form("#/state/send"), { projectState });
    await expect(compiled).rejects.toThrow(
      /component does not inherit project state[^]*\/children\/0\/onsubmit: "#\/state\/send"/u,
    );
  });

  test("names every such handler, the root's and a repeater's too", async () => {
    const doc = form("#/state/a~1b", {
      children: [
        {
          $prototype: "Array",
          items: [1],
          map: { onclick: { $ref: "#/state/send" }, tagName: "button" },
        },
      ],
      onclick: { $ref: "#/state/a~1b" },
    });
    const compiled = compileElement(doc, { projectState });
    await expect(compiled).rejects.toThrow('/onclick: "#/state/a/b"');
    await expect(compiled).rejects.toThrow('/map/onclick: "#/state/send"');
  });

  test("fails on a handler passed to a child through $props", async () => {
    const child = { $props: { onAction: { $ref: "#/state/send" } }, tagName: "x-child" };
    const doc = form("#/state/own", { children: [child] });
    await expect(compileElement(doc, { projectState })).rejects.toThrow(
      '/children/0/$props/onAction: "#/state/send"',
    );
    const { files } = await compileElement(
      { ...doc, state: { send: { type: "object" } } },
      { projectState },
    );
    expect(files[0]!.content).toContain(".onAction=");
  });

  test("a nested element's state does not put an entry in the component's scope", async () => {
    const doc = form("#/state/own", {
      children: [{ state: { send: { type: "object" } }, tagName: "div" }],
      onclick: { $ref: "#/state/send" },
    });
    await expect(compileElement(doc, { projectState })).rejects.toThrow('/onclick: "#/state/send"');
  });

  test("accepts an entry the component declares or inherits, and a name the project lacks", async () => {
    const declared = form("#/state/send", { state: { send: { type: "object" } } });
    for (const doc of [declared, form("#/state/shout"), form("#/state/own")]) {
      const { files } = await compileElement(doc, { projectState });
      expect(files[0]!.content).toContain("@submit=");
    }
    // Outside a project there is no project entry to name.
    const alone = await compileElement(form("#/state/send"));
    expect(alone.files).toHaveLength(1);
  });
});

// ─── Lifecycle hooks and observed attributes ────────────────────────────────

describe("compileElement — lifecycle and observed attributes (spec.md §16.4, §16.5)", () => {
  const OBSERVING: JxDocument = {
    children: [],
    observedAttributes: ["username", "count", "user-name", "meta", "shout"],
    state: {
      count: { default: 1, type: "number" },
      meta: { kind: "none" },
      other: "unobserved",
      pure: { type: "string" },
      shout: "${state.username}!",
      userName: "",
      username: "Guest",
    },
    tagName: "test-observing",
  };

  async function moduleOf(doc: JxDocument): Promise<string> {
    const result = await compileElement(doc);
    return result.files[0]!.content;
  }

  test("onMount receives the host, as its argument and its receiver, on the first connection", async () => {
    const content = await moduleOf({
      children: [],
      state: { onMount: { $prototype: "Function", body: "host.dataset.m = '1'" } },
      tagName: "test-mount-host",
    });
    expect(content).toContain("if (_first && typeof this.state.onMount === 'function') {");
    expect(content).toContain(
      "queueMicrotask(() => this.state.onMount.call(this, this.state, this));",
    );
  });

  test("adoptedCallback is emitted only when onAdopted is declared", async () => {
    const adopted = await moduleOf({
      children: [],
      state: { onAdopted: { $prototype: "Function", body: "state.n = 1" } },
      tagName: "test-adopted",
    });
    expect(adopted).toContain("adoptedCallback() {");
    expect(adopted).toContain("this.state.onAdopted(this.state);");
    expect(
      await moduleOf({ children: [], state: { n: 0 }, tagName: "test-not-adopted" }),
    ).not.toContain("adoptedCallback");
  });

  test("a document without observedAttributes compiles to no observed machinery", async () => {
    for (const doc of [
      { children: [], state: { n: 0 }, tagName: "test-unobserved" },
      { children: [], observedAttributes: [], state: { n: 0 }, tagName: "test-observes-none" },
    ] satisfies JxDocument[]) {
      const content = await moduleOf(doc);
      expect(content).not.toContain("__jxAbsorbAttr");
      expect(content).not.toContain("observedAttributes");
      expect(content).not.toContain("attributeChangedCallback");
      expect(content).not.toContain("__jxObserved");
    }
  });

  test("the static getter lists the declared names", async () => {
    const content = await moduleOf(OBSERVING);
    expect(content).toContain(
      'const __jxObserved = ["username","count","user-name","meta","shout"];',
    );
    expect(content).toContain("static get observedAttributes() { return __jxObserved; }");
    expect(content.split(observedAttrHelperSource())).toHaveLength(2);
  });

  test("the first connection reads the attributes present, before any prop source", async () => {
    const content = await moduleOf(OBSERVING);
    const read = content.indexOf(
      "if (this.hasAttribute(_a)) __jxAbsorbAttr(this.state, _a, this.getAttribute(_a), _d);",
    );
    expect(read).toBeGreaterThan(content.indexOf("const _first = !this.#rendered;"));
    expect(read).toBeLessThan(content.indexOf("this.getAttribute('data-jx-props')"));
    expect(content).toContain(
      "attributeChangedCallback(name, oldVal, newVal) {\n    if (oldVal === newVal) return;\n" +
        "    __jxAbsorbAttr(this.state, name, newVal, __jxObservedDefaults());",
    );
  });

  test("the module carries the observed keys' defaults as observedDefaultsSource writes them", async () => {
    // `observed-attr-agreement.test.ts` evaluates that source against the runtime's answer.
    const content = await moduleOf(OBSERVING);
    expect(content).toContain(
      `const __jxObservedDefaults = () => ${observedDefaultsSource(OBSERVING)};`,
    );
    expect(observedDefaultsSource(OBSERVING)).toBe(
      'new Map([["count", 1], ["meta", {"kind":"none"}], ["shout", undefined], ' +
        '["userName", ""], ["username", "Guest"]])',
    );
  });
});

// ─── $ref schemes other than state ──────────────────────────────────────────

describe("compileElement — the non-state $ref schemes", () => {
  /*
   * These used to fall through to the state branch, so `parent#/user` emitted `s.parent#/user` —
   * a syntax error that took the whole element module down with it. They mirror `compileRef` in
   * @jxsuite/runtime, and a prop reaches an element through `state`, so `parent#/` reads from `s`
   * exactly as `#/state/` does.
   */
  test("parent, window and document refs each compile to their own accessor", async () => {
    const result = await compileElement({
      $props: { user: { type: "string" } },
      children: [
        { tagName: "span", textContent: { $ref: "parent#/user" } },
        { tagName: "em", textContent: { $ref: "window#/location/href" } },
        { tagName: "b", textContent: { $ref: "document#/title" } },
      ],
      state: {},
      tagName: "test-ref-schemes",
    });

    const { content } = result.files[0]!;
    expect(content).toContain("s.user");
    expect(content).toContain("window.location");
    expect(content).toContain("document.title");
    // The defect itself: no scheme prefix survives into the emitted expression.
    expect(content).not.toContain("parent#/");
    expect(content).not.toContain("window#/");
    expect(content).not.toContain("document#/");
  });
});

describe("compileElement — boolean attributes (spec.md §8.3)", () => {
  /** The lit template for one element carrying `attributes`. */
  async function template(attributes: Record<string, JxAttributeValue>) {
    const result = await compileElement({
      children: [{ attributes, tagName: "details" }],
      state: { unused: 0 },
      tagName: "test-bool-attrs",
    });
    return result.files[0]!.content;
  }

  test("a presence attribute is bare when true and absent when false", async () => {
    const open = await template({ open: true });
    expect(open).toContain("open");
    expect(open).not.toContain('open="true"');
    expect(await template({ open: false })).not.toContain("open");
  });

  test("an enumerated attribute carries its value in its text, both ways", async () => {
    expect(await template({ "aria-hidden": true })).toContain('aria-hidden="true"');
    expect(await template({ "aria-hidden": false })).toContain('aria-hidden="false"');
    expect(await template({ spellcheck: false })).toContain('spellcheck="false"');
  });

  test('popover stays in the presence family — popover="true" would mean manual', async () => {
    const out = await template({ popover: true });
    expect(out).not.toContain('popover="true"');
  });

  test("a $ref-bound attribute defers the decision to the helper", async () => {
    const result = await compileElement({
      children: [{ attributes: { open: { $ref: "#/state/isOpen" } }, tagName: "details" }],
      state: { isOpen: true },
      tagName: "test-bound-bool",
    });
    expect(result.files[0]!.content).toContain("__jxAttrText('open', s.isOpen) ?? nothing");
  });

  test("a template with literal text around it is a string, and is not wrapped", async () => {
    const result = await compileElement({
      children: [{ attributes: { "data-x": "page ${state.n}" }, tagName: "div" }],
      state: { n: 1 },
      tagName: "test-mixed-tpl",
    });
    const { content } = result.files[0]!;
    expect(content).toContain('data-x="page ${s.n}"');
    expect(content).not.toContain("__jxAttrText('data-x'");
  });

  test("the inlined enumerated list still equals the runtime's — the drift guard", async () => {
    // The emitted modules cannot import `@jxsuite/runtime`, so the rule is inlined. This is what
    // Keeps that copy from becoming a fourth, drifting definition of which family an attribute is
    // In — the exact failure these two targets shipped for months.
    const content = await template({ open: true });
    const emitted = /const __jxEnumAttrs = new Set\((\[[^\]]*])\);/.exec(content);
    expect(emitted).not.toBeNull();
    expect(JSON.parse(emitted![1]!)).toEqual(enumeratedAttrNames());
  });
});

// ─── The binding table and worked example (compiler.md §4.2, §4.3) ──────────

/*
 * Each emitted form is tested on its own elsewhere in this file. This describe exists so that a
 * change to one of them fails a test that names the spec text to update with it: compiler.md §4.3's
 * table and §4.2's example output.
 */
describe("compileElement — the binding table (compiler.md §4.3)", () => {
  async function tableModule() {
    const hiddenRow: JsonObject = { hidden: "${state.loading}", tagName: "div" };
    /*
     * SAFETY: JxElement types `hidden` as the boolean the property holds, and a template string is
     * how a document binds one (spec.md §8.1); the element target reads the key as authored and
     * emits a property binding for it, which is what this row covers.
     */
    const boundHidden = hiddenRow as JxElement;
    const result = await compileElement({
      children: [
        { tagName: "p", textContent: "${state.name}" },
        { onclick: { $ref: "#/state/fn" }, tagName: "button" },
        { $props: { items: { $ref: "#/state/items" } }, tagName: "x-list" },
        boundHidden,
        { className: "${state.cls}", tagName: "div" },
        { style: { color: "${state.c}" }, tagName: "div" },
        {
          attributes: { "aria-expanded": "${state.open}", hidden: "${state.loading}" },
          tagName: "details",
        },
      ],
      state: {
        c: "red",
        cls: "c",
        fn: { $prototype: "Function", body: "state.n++" },
        items: [],
        loading: false,
        n: 0,
        name: "n",
        open: false,
      },
      tagName: "test-binding-table",
    });
    return result.files[0]!.content;
  }

  test("every row compiles to the lit-html form the table shows", async () => {
    const module = await tableModule();
    expect(module).toContain(">${s.name}</p>");
    expect(module).toContain('@click="${(e) => s.fn(s, e)}"');
    expect(module).toContain('.items="${s.items}"');
    expect(module).toContain('.hidden="${s.loading}"');
    expect(module).toContain('class="${s.cls}"');
    expect(module).toMatch(/style="--jx-s[0-9a-z]+: \$\{s\.c\}"/);
    expect(module).toContain(
      "aria-expanded=\"${__jxAttrText('aria-expanded', s.open) ?? nothing}\"",
    );
  });

  test("a boolean is decided by the property or by the helper, never by a lit boolean binding", async () => {
    const module = await tableModule();
    expect(module).toContain('.hidden="${s.loading}"');
    expect(module).toContain("hidden=\"${__jxAttrText('hidden', s.loading) ?? nothing}\"");
    // `?? nothing` cannot match: the pattern needs a name and `=` straight after the `?`.
    expect(module).not.toMatch(/\s\?[a-z][\w-]*=/);
  });

  test("the worked example (compiler.md §4.2) emits what the section shows", async () => {
    // The §4.2 input, verbatim.
    const result = await compileElement({
      tagName: "user-card",
      state: {
        username: "Guest",
        status: "online",
        displayStatus: "${state.status === 'online' ? 'Available' : 'Away'}",
        setAway: {
          $prototype: "Function",
          body: "state.status = 'away'",
        },
      },
      style: { display: "block", padding: "1em" },
      children: [
        { tagName: "h3", textContent: "${state.username}" },
        {
          tagName: "button",
          textContent: "Set Away",
          onclick: { $ref: "#/state/setAway" },
        },
      ],
    });
    const module = result.files[0]!.content;
    for (const line of [
      "import { reactive, computed, effect, stop } from '@vue/reactivity';",
      "import { render, html, nothing } from 'lit-html';",
      "#effects = [];",
      "#rendered = false;",
      "this.state.setAway = (state) => {",
      "this.state.displayStatus = computed(() => (this.state.status === 'online' ? 'Available' : 'Away'));",
      ">${s.username}</h3>",
      '@click="${(e) => s.setAway(s, e)}"',
      "const _first = !this.#rendered;",
      "this.#rendered = true;",
      "this.removeAttribute('data-jx-prerendered');",
      "if (_first) this.replaceChildren();",
      "this.#effects.push(effect(() => render(this.template(), this)));",
      "for (const _e of this.#effects) { stop(_e); }",
      "this.#effects.length = 0;",
      "customElements.define('user-card', UserCard);",
    ]) {
      expect(module).toContain(line);
    }
    // A function entry is assigned before a computed one, whatever order `state` declares them in.
    expect(module.indexOf("this.state.setAway =")).toBeLessThan(
      module.indexOf("this.state.displayStatus ="),
    );
    // The static `style` goes to the component stylesheet (§8.2), never into the module.
    expect(module).not.toContain("padding");
    expect(module).not.toContain("display: block");
  });
});

// ─── timing: "server" entries ─────────────────────────────────────────────────

describe("compileElement — timing server entries", () => {
  const hit = (args: Record<string, JsonValue>): JsonObject => ({
    $export: "hit",
    $src: "./c.server.js",
    arguments: args,
    timing: "server",
  });

  test("a server Request is called by its state key and is not fetched in the browser", async () => {
    const result = await compileElement({
      children: [],
      state: {
        quote: {
          $prototype: "Request",
          timing: "server",
          url: "https://api.example.com/quote?k=${env.QUOTE_KEY}",
        },
      },
      tagName: "test-server-request",
    });
    const { content } = result.files[0]!;
    expect(content).toContain('__jxServerCall("/_jx/server/quote", {})');
    expect(content).not.toContain("api.example.com");
    expect(content).not.toContain("QUOTE_KEY");
  });

  test("calls in connectedCallback after the props merge and the Request fetches, collecting the effect", async () => {
    const result = await compileElement({
      children: [{ tagName: "span", textContent: "${state.hit?.n}" }],
      state: {
        feed: { $prototype: "Request", url: "/api/feed" },
        hit: hit({ who: { $ref: "#/state/who" } }),
        who: "ann",
      },
      tagName: "test-server-order",
    });
    const { content } = result.files[0]!;

    const merged = content.indexOf("data-jx-props");
    const requestFetch = content.indexOf('const url = "/api/feed";');
    const serverCall = content.indexOf(
      '__jxServerCall("/_jx/server/hit", { who: this.state.who })',
    );
    expect(merged).toBeGreaterThan(-1);
    expect(requestFetch).toBeGreaterThan(merged);
    expect(serverCall).toBeGreaterThan(requestFetch);
    // The effect joins the registry `disconnectedCallback` stops, so a disconnect ends the call.
    expect(content.slice(content.lastIndexOf("let _jxSeq", serverCall), serverCall)).toContain(
      "this.#effects.push(effect(() => {",
    );
    expect(content).toContain("for (const _e of this.#effects) { stop(_e); }");
    expect(content).toContain("if (_seq === _jxSeq) this.state.hit = d;");
  });

  test("the entry is initialised to null and the definition object is never serialised", async () => {
    const result = await compileElement({
      children: [],
      state: { hit: hit({}) },
      tagName: "test-server-null",
    });
    const { content } = result.files[0]!;
    expect(content).toContain("hit: null,");
    expect(content).not.toContain("c.server.js");
    expect(content).toContain('__jxServerCall("/_jx/server/hit", {})');
  });

  test("a parent#/ argument reads this.state, and a window#/ argument reads window", async () => {
    const result = await compileElement({
      children: [],
      state: {
        hit: hit({ w: { $ref: "window#/innerWidth" }, who: { $ref: "parent#/who" } }),
        who: "ann",
      },
      tagName: "test-server-refs",
    });
    const { content } = result.files[0]!;
    expect(content).toContain("w: window.innerWidth");
    expect(content).toContain("who: this.state.who");
  });

  test("an entry with no $ref argument calls once, outside any effect", async () => {
    const result = await compileElement({
      children: [],
      state: { hit: hit({ kind: "full" }) },
      tagName: "test-server-once",
    });
    const { content } = result.files[0]!;
    expect(content).toContain('__jxServerCall("/_jx/server/hit", { kind: "full" })');
    expect(content).not.toContain("_jxSeq");
  });

  test("serverBaseUrl prefixes the route, and a document with no entry carries no helper", async () => {
    const based = await compileElement(
      { children: [], state: { hit: hit({}) }, tagName: "test-server-base" },
      { serverBaseUrl: "/m/site/_jx/server" },
    );
    expect(based.files[0]!.content).toContain('__jxServerCall("/m/site/_jx/server/hit", {})');

    const plain = await compileElement({
      children: [],
      state: { n: 1 },
      tagName: "test-server-none",
    });
    expect(plain.files[0]!.content).not.toContain("__jxServerCall");
  });

  test("a $map ref in arguments fails naming the entry", async () => {
    // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
    await expect(
      compileElement({
        children: [],
        state: { hit: hit({ id: { $ref: "$map/item/id" } }) },
        tagName: "test-server-badref",
      }),
    ).rejects.toThrow(/"hit".*"id"/s);
  });
});

describe("compileElement: body and $src are mutually exclusive (spec.md §5.3 4d)", () => {
  const both = { $prototype: "Function", $src: "./a.js", body: "state.n++" };
  const build = (doc: JxDocument) => compileElement(doc);

  test("a state entry declaring both body and $src is a build error", async () => {
    await expect(build({ children: [], state: { go: both }, tagName: "x-both" })).rejects.toThrow(
      'state entry "go" declares both "body" and "$src"',
    );
  });

  test("an inline on* Function declaring both is a build error", async () => {
    // oxlint-disable-next-line typescript/await-thenable -- bun-types types `.rejects.toThrow()` as void, but it returns a Promise at runtime that must be awaited
    await expect(
      build({ children: [{ onclick: both, tagName: "button" }], tagName: "x-both" }),
    ).rejects.toThrow('inline "onclick" handler declares both');
  });

  test("so is one on a map root", async () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/rows" },
            map: { onclick: both, tagName: "li" },
          },
          tagName: "ul",
        },
      ],
      state: { rows: [1] },
      tagName: "x-both",
    };
    // oxlint-disable-next-line typescript/await-thenable -- bun-types types `.rejects.toThrow()` as void, but it returns a Promise at runtime that must be awaited
    await expect(build(doc)).rejects.toThrow('inline "onclick" handler declares both');
  });
});

describe("compileElement: an inline handler on a map root", () => {
  test("is bound with the iteration published", async () => {
    const result = await compileElement({
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/rows" },
            map: {
              onclick: {
                $prototype: "Function",
                body: "state.picked = state.$map.index;",
                parameters: ["event"],
              },
              tagName: "li",
            },
          },
          tagName: "ul",
        },
      ],
      state: { picked: -1, rows: [1, 2] },
      tagName: "test-map-root-handler",
    });

    expect(result.files[0]!.content).toContain(
      '@click="${(e) => { s.$map = $map; ((state, event) => { state.picked = state.$map.index;\n})(s, e); }}"',
    );
  });
});

describe("compileElement — style handles (spec.md §9.2)", () => {
  const row: JsonObject = {
    className: "row",
    style: { ":hover": { color: "blue" }, color: "red" },
    tagName: "li",
    textContent: "${$map.item}",
  };
  const repeater = (): JsonObject => ({
    $prototype: "Array",
    items: { $ref: "#/state/rows" },
    map: structuredClone(row),
  });
  /** A parsed copy, as the build gives the sheet and the module one parse each. */
  const parsed = (doc: JsonObject): JxDocument => structuredClone(doc);
  const sheetOf = (doc: JsonObject): string => {
    const copy = parsed(doc);
    return buildComponentCSS("x-list", copy.style, copy, {});
  };

  test("a row template carries the definition's handle and its rules reach the sheet", () => {
    const rootRepeater: JsonObject = {
      children: repeater(),
      state: { rows: [] },
      tagName: "x-list",
    };
    const nested: JsonObject = {
      children: [{ children: [repeater()], tagName: "ul" }],
      state: { rows: [] },
      tagName: "x-list",
    };
    for (const doc of [rootRepeater, nested]) {
      const module = emitElementModule(parsed(doc), "XList", []);
      expect(module).toContain('class="row x-list-0"');
      const css = sheetOf(doc);
      expect(css).toContain(".x-list-0 { color: red }");
      expect(css).toContain(".x-list-0:hover { color: blue }");
    }
  });

  test("the module stamps exactly the handles the component sheet selects", () => {
    const doc: JsonObject = {
      children: [
        { id: "a", style: { color: "red" }, tagName: "p" },
        { className: "b", style: { color: "green" }, tagName: "p" },
        {
          $switch: { $ref: "#/state/mode" },
          cases: { one: { style: { color: "blue" }, tagName: "b" } },
          style: { display: "block" },
          tagName: "div",
        },
        { children: [repeater()], tagName: "ul" },
      ],
      state: { mode: "one", rows: [] },
      tagName: "x-el",
    };
    const copy = parsed(doc);
    const css = buildComponentCSS("x-el", copy.style, copy, {});
    const module = emitElementModule(parsed(doc), "XEl", []);
    const tokens = (text: string) => [...new Set(text.match(/x-el-\d+/gu))].toSorted();
    expect(tokens(css)).toEqual(["x-el-0", "x-el-1", "x-el-2", "x-el-3", "x-el-4"]);
    expect(tokens(module)).toEqual(tokens(css));
    expect(module).toContain('id="a"');
    expect(module).toContain('class="b x-el-1"');
  });

  test("a dropped reactive declaration is recorded once", () => {
    const doc: JsonObject = {
      children: [{ style: { "@property --x": { "initial-value": "${state.c}" } }, tagName: "p" }],
      state: { c: "red" },
      tagName: "x-el",
    };
    takeDroppedReactiveStyles();
    const copy = parsed(doc);
    buildComponentCSS("x-el", copy.style, copy, {});
    emitElementModule(parsed(doc), "XEl", []);
    expect(takeDroppedReactiveStyles()).toHaveLength(1);
  });

  test("one class attribute with attributes.class, literal and bound", () => {
    const module = emitElementModule(
      parsed({
        children: [
          {
            attributes: { class: "b" },
            className: "a",
            style: { color: "red" },
            tagName: "p",
          },
          { attributes: { class: "${state.cls}" }, style: { color: "red" }, tagName: "p" },
          { attributes: { class: { $ref: "#/state/cls" } }, style: { color: "red" }, tagName: "p" },
          { attributes: { class: 7 }, style: { color: "red" }, tagName: "p" },
          // No handle and no className: the attributes loop still writes it, as it always did.
          { attributes: { class: "plain" }, tagName: "p" },
        ],
        state: { cls: "hot" },
        tagName: "x-el",
      }),
      "XEl",
      [],
    );
    expect(module).toContain('class="b x-el-0"');
    expect(module).toContain('class="${s.cls} x-el-1"');
    expect(module).toContain('class="${s.cls ?? ""} x-el-2"');
    expect(module).toContain('class="7 x-el-3"');
    expect(module).toContain('class="plain"');
    expect(module.match(/class="/gu)).toHaveLength(5);
  });

  test("a $ref className binds instead of printing [object Object]", () => {
    const module = emitElementModule(
      parsed({
        children: [
          { className: { $ref: "#/state/cls" }, tagName: "p" },
          {
            children: [
              {
                $prototype: "Array",
                items: { $ref: "#/state/rows" },
                map: {
                  attributes: { class: "x", title: "t" },
                  className: { $ref: "$map/item/cls" },
                  tagName: "li",
                },
              },
            ],
            tagName: "ul",
          },
        ],
        state: { cls: "hot", rows: [] },
        tagName: "x-el",
      }),
      "XEl",
      [],
    );
    expect(module).not.toContain("[object Object]");
    expect(module).toContain('class="${s.cls ?? ""}"');
    // The row writes `attributes.class`, which replaces its `className`, once.
    expect(module).toContain('class="x"');
    expect(module).toContain('title="t"');
  });
});

// ─── `timing: "client"` external classes (compiler.md §3) ────────────────────

describe("compileElement — client-timed external classes", () => {
  const doc = (): JxDocument => ({
    children: [{ tagName: "p", textContent: "${state.forecast.days}" }],
    imports: { Session: "./Session.class.json" },
    state: {
      forecast: {
        $prototype: "Weather",
        $src: "./Weather.class.json",
        city: "Lancaster",
        description: "The forecast",
        timing: "client",
      },
      session: { $prototype: "Session", timing: "client" },
    },
    tagName: "x-weather",
  });
  /** The one module a document compiles to. */
  async function moduleOf(source: JxDocument, opts: Parameters<typeof compileElement>[1] = {}) {
    const { files } = await compileElement(source, opts);
    return files[0]!.content;
  }
  const seen: (string | null)[] = [];
  const resolveClass = (
    def: { $prototype: string },
    docDir: string | null,
    imports: Record<string, string>,
  ) => {
    seen.push(docDir, imports[def.$prototype] ?? "");
    return `/assets/class-${def.$prototype}.js`;
  };

  test("a client-timed external class imports its module and starts null", async () => {
    seen.length = 0;
    const js = await moduleOf(doc(), { resolveClass });
    // The resolver is given where the document is and what it imports.
    expect(seen).toEqual([null, "", null, "./Session.class.json"]);
    expect(js).toContain("import _JxClass0 from '/assets/class-Weather.js';");
    expect(js).toContain("import _JxClass1 from '/assets/class-Session.js';");
    expect(js).toContain("      forecast: null,\n      session: null,");
    expect(js).toContain("async function __jxInstantiate(C, name, config) {");
    expect(js).toContain("  #jxInstances = new Map();");
    // The classes are constructed once per instance, and the draw waits for them.
    expect(js).toContain("    this.#jxReady ??= Promise.all([");
    expect(js).toContain("        this.state.forecast = v;");
    expect(js).toContain('        this.#jxInstances.set("session", i);');
    expect(js).toContain(
      [
        "    const _c = ++this.#jxConnection;",
        "    this.#jxReady.then(() => {",
        "      if (_c === this.#jxConnection && this.isConnected) this.#jxRender();",
        "    });",
        "  }",
        "",
        "  #jxRender() {",
        "    const _first = !this.#jxDrawn;",
        "    this.#jxDrawn = true;",
      ].join("\n"),
    );
    // Everything a connection draws moved into the render method, after the wait.
    expect(js.indexOf("render(this.template(), this)")).toBeGreaterThan(
      js.indexOf("#jxRender() {"),
    );
    expect(js.indexOf("this.state.onMount.call(")).toBeGreaterThan(js.indexOf("#jxRender() {"));
  });

  test("the config literal omits the reserved keys", async () => {
    const js = await moduleOf(doc(), { resolveClass });
    expect(js).toContain('__jxInstantiate(_JxClass0, "Weather", {"city":"Lancaster"})');
    expect(js).toContain('__jxInstantiate(_JxClass1, "Session", {})');
  });

  test("without a resolver a client-timed class is a compile error", async () => {
    let message = "";
    try {
      await compileElement(doc());
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toBe(
      '"forecast": external class "Weather" with timing "client" compiles only in a site build',
    );
  });

  test("a document with no client class keeps the inline connectedCallback", async () => {
    const plain = (): JxDocument => ({
      children: [{ tagName: "p", textContent: "${state.n}" }],
      state: { feed: { $prototype: "Request", url: "/api" }, n: 1 },
      tagName: "x-plain",
    });
    const js = await moduleOf(plain(), { resolveClass });
    expect(js).not.toContain("__jxInstantiate");
    expect(js).not.toContain("#jx");
    expect(js).toBe(await moduleOf(plain()));
  });

  test("prepareDocument sees each document before it is compiled", async () => {
    const prepared: (string | null)[] = [];
    const js = await moduleOf(
      { state: { n: 1 }, tagName: "x-prepared", textContent: "${state.n}" },
      {
        prepareDocument: async (document, filePath) => {
          prepared.push(filePath);
          document.state = { ...document.state, n: { default: 7 } };
          await Promise.resolve();
        },
      },
    );
    expect(prepared).toEqual([null]);
    expect(js).toContain("      n: 7,");
  });
});

// ─── External $switch cases (spec.md §14.1) ─────────────────────────────────

/** A node whose `cases` holds the null and bare-string slots that unvalidated JSON can carry. */
function slotNode(json: JsonObject): JxElement {
  // SAFETY: the schema types a case as an element or a reference; the compiler skips a null slot.
  return json as JxElement;
}

describe("compileElement — external $switch cases", () => {
  const CASE_MODULES = new Map([["jx-case-a-1", "./jx-case-a-1.js"]]);

  test("caseTag compiles a document as its case host", async () => {
    const { files } = await compileElement(
      {
        $id: "Case",
        children: [{ tagName: "p", textContent: "${state.n}" }],
        state: { n: 1, onMount: { $prototype: "Function", body: "state.n = 2" } },
        tagName: "section",
      },
      { caseTag: "jx-case-a-1" },
    );
    const js = files[0]!.content;
    expect(files[0]!.tagName).toBe("jx-case-a-1");
    expect(js).toContain("customElements.define('jx-case-a-1'");
    // The document's root is the host's one child, and its hook gets the scope alone.
    expect(js).toContain("<section");
    expect(js).toContain("this.state.onMount(this.state)");
    expect(js).not.toContain("this.state.onMount.call");
  });

  test("transformDocument applies to the root and to each $elements dependency", async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "jx-transform-"));
    try {
      fs.writeFileSync(
        join(dir, "root.json"),
        JSON.stringify({ $elements: [{ $ref: "./dep.json" }], tagName: "x-root" }),
      );
      fs.writeFileSync(join(dir, "dep.json"), JSON.stringify({ tagName: "x-dep" }));
      const seen: string[] = [];
      await compileElement(join(dir, "root.json"), {
        transformDocument: (doc, filePath) => {
          seen.push(filePath);
          return doc;
        },
      });
      expect(seen).toEqual([join(dir, "root.json"), join(dir, "dep.json")]);
    } finally {
      fs.rmSync(dir, { force: true, recursive: true });
    }
  });

  test("a lowered case loads lazily and is never imported statically", async () => {
    const { files } = await compileElement(
      {
        children: [
          {
            $switch: { $ref: "#/state/view" },
            cases: { a: { tagName: "jx-case-a-1" }, b: { tagName: "p", textContent: "inline" } },
            tagName: "div",
          },
        ],
        state: { view: "a" },
        tagName: "x-owner",
      },
      { caseModules: CASE_MODULES },
    );
    const js = files[0]!.content;
    expect(js).toContain("_jxSwitch({");
    expect(js).toContain('{"a": "./jx-case-a-1.js"}, String(s.view))');
    expect(js.match(/function _jxSwitch/gu)).toHaveLength(1);
    expect(js).not.toMatch(/^import .*jx-case/mu);
  });

  test("a null case slot renders nothing", async () => {
    const { files } = await compileElement({
      children: [
        slotNode({
          $switch: "a",
          cases: { a: null, b: { tagName: "p", textContent: "BBB" }, c: "bare text" },
          tagName: "div",
        }),
      ],
      tagName: "x-null-case",
    });
    expect(files[0]!.content).toContain("BBB");
    expect(files[0]!.content).not.toContain('"a":');
  });

  test("a module with no lowered case is unchanged by the loader marker", async () => {
    const { files } = await compileElement({ tagName: "x-plain" });
    expect(files[0]!.content).not.toContain("_jxSwitch");
    expect(files[0]!.content).not.toContain("@jx-case-loader");
  });

  test("a compiler-timed Request outside a site build is a compile error", async () => {
    let message = "";
    try {
      await compileElement({
        state: { data: { $prototype: "Request", timing: "compiler", url: "https://x.test/d" } },
        tagName: "x-timed",
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe(
      'state entry "data": a timing "compiler" Request resolves only in a site build',
    );
  });
});

describe("a date in a component's text", () => {
  test("writes nothing when it cannot be read", () => {
    const source = emitElementModule(
      {
        children: [{ tagName: "time", textContent: "${new Date(state.date)}" }],
        state: { date: { default: "" } },
        tagName: "x-when",
      },
      "XWhen",
      [],
    );
    expect(source).toContain('?? "").replace(/^Invalid Date$/, "")');
  });
});

describe("a date guarded with && in a component's text", () => {
  test.each(["state.date && new Date(state.date)", "new Date(state.date) || state.fallback"])(
    "%s still emits a module that parses",
    (expression) => {
      const source = emitElementModule(
        {
          children: [{ tagName: "time", textContent: `\${${expression}}` }],
          state: { date: { default: "" }, fallback: { default: "" } },
          tagName: "x-when",
        },
        "XWhen",
        [],
      );
      expect(() => new Bun.Transpiler({ loader: "js" }).transformSync(source)).not.toThrow();
    },
  );
});
