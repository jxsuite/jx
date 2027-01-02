/**
 * Site-build-nested-components.test.ts — issue #286, built end to end.
 *
 * The reproduction in the issue, verbatim: two static components and one page. Page-level and
 * slotted instances always expanded; the instance written inside `outer-box`'s own `children` came
 * out as `<inner-chip></inner-chip>` under a parent stamped `data-jx-static`, so the content was
 * simply gone — no markup, and no module to fill it in later. The component-library shape (card →
 * button → icon, with per-instance host styles) is here too, because that is what the issue was
 * actually hit on.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSite } from "../src/site/site-build";
import { styleVariable } from "../src/shared";
import type { JsonValue } from "@jxsuite/schema/types";

/** @param {string} root - @param {string} path @param {JsonValue} obj */
function writeJSON(root: string, path: string, obj: JsonValue) {
  const full = resolve(root, path);
  mkdirSync(resolve(full, ".."), { recursive: true });
  writeFileSync(full, JSON.stringify(obj, null, 2), "utf8");
}

/** The `<body>` of a built page, with the emitter's indentation and newlines collapsed. */
function bodyOf(root: string, page = "index.html"): string {
  const html = readFileSync(resolve(root, "dist", page), "utf8");
  return html
    .slice(html.indexOf("<body>") + "<body>".length, html.indexOf("</body>"))
    .replaceAll(/\s*\n\s*/g, "");
}

// ── The issue's reproduction ──────────────────────────────────────────────────

describe("buildSite — a component instance inside another component's children (issue #286)", () => {
  const TMP = resolve(import.meta.dir, "__test-site-nested-comp__");
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "repro" });
    writeJSON(TMP, "components/inner-chip.json", {
      children: [{ tagName: "span", textContent: "[${state.label}]" }],
      state: { label: "chip" },
      tagName: "inner-chip",
    });
    writeJSON(TMP, "components/outer-box.json", {
      $elements: [{ $ref: "./inner-chip.json" }],
      children: [
        { tagName: "h2", textContent: "${state.title}" },
        { $props: { label: "NESTED" }, tagName: "inner-chip" },
        { children: [{ tagName: "slot" }], tagName: "div" },
      ],
      state: { title: "box" },
      tagName: "outer-box",
    });
    writeJSON(TMP, "pages/index.json", {
      $elements: [
        { $ref: "../components/outer-box.json" },
        { $ref: "../components/inner-chip.json" },
      ],
      $layout: false,
      children: [
        { $props: { label: "PAGE-LEVEL" }, tagName: "inner-chip" },
        {
          $props: { title: "Outer" },
          children: [{ $props: { label: "SLOTTED" }, tagName: "inner-chip" }],
          tagName: "outer-box",
        },
      ],
      tagName: "div",
      title: "repro",
    });
    ({ errors } = await buildSite(TMP, { verbose: false }));
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("builds without error", () => {
    expect(errors).toEqual([]);
  });

  it("expands the page-level instance, as before", () => {
    expect(bodyOf(TMP)).toContain(
      "<inner-chip data-jx-static><span>[PAGE-LEVEL]</span></inner-chip>",
    );
  });

  it("expands the slotted instance, as before", () => {
    expect(bodyOf(TMP)).toContain(
      "<div><!--jx-slot 1 --><inner-chip data-jx-static><span>[SLOTTED]</span></inner-chip><!--/jx-slot 1--></div>",
    );
  });

  it("expands the instance written inside the definition — the issue's Expected", () => {
    const body = bodyOf(TMP);
    expect(body).toContain("<inner-chip data-jx-static><span>[NESTED]</span></inner-chip>");
    expect(body).not.toContain("<inner-chip></inner-chip>");
  });

  it("the whole tree, in order", () => {
    expect(bodyOf(TMP)).toBe(
      "<div>" +
        "<inner-chip data-jx-static><span>[PAGE-LEVEL]</span></inner-chip>" +
        '<outer-box data-jx-slots="1" data-jx-static><h2>Outer</h2>' +
        "<inner-chip data-jx-static><span>[NESTED]</span></inner-chip>" +
        "<div><!--jx-slot 1 --><inner-chip data-jx-static><span>[SLOTTED]</span></inner-chip><!--/jx-slot 1--></div>" +
        "</outer-box></div>",
    );
  });

  it("ships no JavaScript: both components are fully static and now fully rendered", () => {
    const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("modulepreload");
  });
});

// ── A component library: card → button → icon, with per-instance host styles ─

describe("buildSite — two levels of nesting and a per-instance host style", () => {
  const TMP = resolve(import.meta.dir, "__test-site-nested-library__");
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "library" });
    // The issue's `lcb-icon`: a glyph masked from a `--icon-*` custom property, sized per instance.
    writeJSON(TMP, "components/lcb-icon.json", {
      state: { name: "arrow", size: "16px" },
      style: {
        display: "inline-block",
        height: "${state.size}",
        maskImage: "${'var(--icon-' + state.name + ')'}",
      },
      tagName: "lcb-icon",
    });
    writeJSON(TMP, "components/lcb-button.json", {
      $elements: [{ $ref: "./lcb-icon.json" }],
      children: [
        {
          attributes: { href: "/quote" },
          children: [
            "${state.label}",
            {
              $props: { name: "${state.icon}", size: "24px" },
              style: { marginLeft: "4px" },
              tagName: "lcb-icon",
            },
          ],
          tagName: "a",
        },
      ],
      state: { icon: "arrow", label: "Go" },
      tagName: "lcb-button",
    });
    writeJSON(TMP, "components/lcb-card.json", {
      $elements: [{ $ref: "./lcb-button.json" }],
      children: [
        { tagName: "h3", textContent: "${state.title}" },
        { $props: { icon: "phone", label: "Free Quote" }, tagName: "lcb-button" },
      ],
      state: { title: "Card" },
      tagName: "lcb-card",
    });
    writeJSON(TMP, "pages/index.json", {
      $layout: false,
      children: [
        { $props: { name: "page", size: "32px" }, tagName: "lcb-icon" },
        { $props: { title: "Outer" }, tagName: "lcb-card" },
        { tagName: "lcb-icon" },
        { style: { height: "40px" }, tagName: "lcb-icon" },
      ],
      tagName: "div",
      title: "library",
    });
    ({ errors } = await buildSite(TMP, { verbose: false }));
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("builds without error", () => {
    expect(errors).toEqual([]);
  });

  it("expands card → button → icon, each level with its own props", () => {
    expect(bodyOf(TMP)).toContain(
      '<lcb-card data-jx-static><h3>Outer</h3><lcb-button data-jx-static><a href="/quote">Free Quote',
    );
  });

  /** The custom properties the icon's sheet reads its two reactive declarations through. */
  const height = styleVariable("lcb-icon", "${state.size}");
  const mask = styleVariable("lcb-icon", "${'var(--icon-' + state.name + ')'}");

  it("sets the nested icon's variables on the element, resolved against its own props", () => {
    // The mask and the size are the two declarations that were missing entirely when nested — an
    // Invisible icon. `mask-image` reads the prop the BUTTON passed, which the CARD chose.
    expect(bodyOf(TMP)).toContain(
      `<lcb-icon class="lcb-button-0" style="${height}: 24px; ${mask}: var(--icon-phone)" ` +
        "data-jx-static></lcb-icon>",
    );
    const css = readFileSync(resolve(TMP, "dist/components/lcb-icon.css"), "utf8");
    expect(css).toContain(`height: var(${height}); mask-image: var(${mask})`);
  });

  it("writes no declaration inline on any element", () => {
    const inline = [...bodyOf(TMP).matchAll(/style="([^"]*)"/g)].flatMap(([, value]) =>
      value!.split("; ").map((declaration) => declaration.split(":")[0]!),
    );
    expect(inline.length).toBeGreaterThan(0);
    expect(inline.filter((name) => !name.startsWith("--"))).toEqual([]);
  });

  it("keeps the nested instance's own class handle, so its stylesheet rule still reaches it", () => {
    const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    expect(html).toContain(".lcb-button-0 { margin-left: 4px }");
  });

  it("gives the page-level icon the same values, through the page's own style pass", () => {
    const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    expect(html).toContain('<lcb-icon class="jx-0" data-jx-static></lcb-icon>');
    expect(html).toContain(`.jx-0 { ${height}: 32px; ${mask}: var(--icon-page) }`);
  });

  it("resolves a page-level instance's host style from the defaults when it passes no props", () => {
    /* The component sheet reads the property either way, so this is the only route by which the
       default mask and size reach a static page. The resolution was guarded on `$props`, and an
       instance taking the definition's defaults had no size and no mask at page level while the
       same instance one level down had both. */
    const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    expect(html).toContain('<lcb-icon class="jx-1" data-jx-static></lcb-icon>');
    expect(html).toContain(`.jx-1 { ${height}: 16px; ${mask}: var(--icon-arrow) }`);
  });

  it("an instance's own height wins over the definition's reactive one", () => {
    const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    // The instance's rule is a class on its handle; the definition's is a type selector.
    expect(html).toContain(`.jx-2 { ${height}: 16px; ${mask}: var(--icon-arrow); height: 40px }`);
    expect(html).toContain(`height: var(${height})`);
  });

  it("ships no JavaScript for a static library", () => {
    const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    expect(html).not.toContain("<script");
  });
});

// ── A host value that holds template syntax ──────────────────────────────────

describe("buildSite — a resolved host value that holds `${`", () => {
  const TMP = resolve(import.meta.dir, "__test-site-host-value-data__");
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "data" });
    writeJSON(TMP, "components/tag-note.json", {
      state: { parts: ["$", "{1 + 1}"] },
      style: { "--note": "${state.parts.join('')}" },
      tagName: "tag-note",
    });
    writeJSON(TMP, "pages/index.json", {
      $layout: false,
      children: [{ tagName: "tag-note" }],
      tagName: "div",
    });
    ({ errors } = await buildSite(TMP, { verbose: false }));
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("is data, and the page's style pass does not evaluate it", () => {
    expect(errors).toEqual([]);
    const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    const note = styleVariable("tag-note", "${state.parts.join('')}");
    expect(html).toContain(`.jx-0 { ${note}: $\u200B{1 + 1} }`);
    expect(html).not.toContain(`${note}: 2`);
  });
});

// ── Two instances that share an author's class ───────────────────────────────

describe("buildSite — two page-level instances sharing a class", () => {
  const TMP = resolve(import.meta.dir, "__test-site-shared-class__");
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "shared-class" });
    writeJSON(TMP, "components/lcb-icon.json", {
      state: { name: "arrow" },
      style: { display: "inline-block", maskImage: "${'var(--icon-' + state.name + ')'}" },
      tagName: "lcb-icon",
    });
    writeJSON(TMP, "pages/index.json", {
      $layout: false,
      children: [
        { $props: { name: "phone" }, className: "icon", tagName: "lcb-icon" },
        { $props: { name: "mail" }, className: "icon", tagName: "lcb-icon" },
      ],
      tagName: "div",
      title: "shared class",
    });
    ({ errors } = await buildSite(TMP, { verbose: false }));
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("two page-level instances sharing a class keep their own values", () => {
    expect(errors).toEqual([]);
    const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    // The author's class was the handle, so both icons rendered the second mask (spec.md §9.2).
    expect(html).toContain('<lcb-icon class="icon jx-0" data-jx-static></lcb-icon>');
    expect(html).toContain('<lcb-icon class="icon jx-1" data-jx-static></lcb-icon>');
    const mask = styleVariable("lcb-icon", "${'var(--icon-' + state.name + ')'}");
    expect(html).toContain(`.jx-0 { ${mask}: var(--icon-phone) }`);
    expect(html).toContain(`.jx-1 { ${mask}: var(--icon-mail) }`);
    expect(html).not.toContain(".icon {");
  });
});

// ── A live child inside a static parent ───────────────────────────────────────

describe("buildSite — a non-static instance nested inside a static component", () => {
  const TMP = resolve(import.meta.dir, "__test-site-nested-live__");
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "live" });
    writeJSON(TMP, "components/live-chip.json", {
      children: [
        { onclick: { $ref: "#/state/bump" }, tagName: "button", textContent: "${state.label}" },
      ],
      state: { bump: { $prototype: "Function", body: "state.n++;" }, label: "chip", n: 0 },
      tagName: "live-chip",
    });
    writeJSON(TMP, "components/static-shell.json", {
      $elements: [{ $ref: "./live-chip.json" }],
      children: [
        { tagName: "p", textContent: "shell" },
        { $props: { label: "inside" }, tagName: "live-chip" },
      ],
      tagName: "static-shell",
    });
    writeJSON(TMP, "pages/index.json", {
      $layout: false,
      children: [{ tagName: "static-shell" }],
      tagName: "div",
      title: "live",
    });
    ({ errors } = await buildSite(TMP, { verbose: false }));
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("builds without error", () => {
    expect(errors).toEqual([]);
  });

  it("prerenders the child as a shell carrying its props, exactly as a page-level instance", () => {
    expect(bodyOf(TMP)).toContain(
      '<live-chip data-jx-props="{&quot;label&quot;:&quot;inside&quot;}" data-jx-prerendered>' +
        "<button>inside</button></live-chip>",
    );
  });

  it("loads the child's module and not the parent's", () => {
    // The parent is static and its markup is final; the child upgrades in place inside it. The
    // Parent needs no script for that, and the page walk reaches the same conclusion for a live
    // Instance written directly on a static page.
    const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    expect(html).toContain('<script type="module" src="/components/live-chip.js"></script>');
    expect(html).toContain('<link rel="modulepreload" href="/components/live-chip.js">');
    expect(html).not.toContain("/components/static-shell.js");
    expect(bodyOf(TMP)).toContain("<static-shell data-jx-static><p>shell</p>");
  });
});

// ── Observed attributes in a built site (spec.md §16.5) ───────────────────────

describe("buildSite — a page instance's observed attribute", () => {
  const TMP = resolve(import.meta.dir, "__test-site-observed__");
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "observed" });
    // No handler, no function: the definition's only runtime surface is its observed attribute.
    writeJSON(TMP, "components/user-card.json", {
      children: [{ tagName: "h3", textContent: "${state.username}" }],
      observedAttributes: ["username"],
      state: { username: "Guest" },
      tagName: "user-card",
    });
    writeJSON(TMP, "pages/index.json", {
      $layout: false,
      children: [
        { attributes: { username: "Ada" }, tagName: "user-card" },
        { $props: { username: "Props" }, attributes: { username: "Attr" }, tagName: "user-card" },
        { tagName: "user-card" },
      ],
      tagName: "div",
      title: "observed",
    });
    ({ errors } = await buildSite(TMP, { verbose: false }));
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("builds without error", () => {
    expect(errors).toEqual([]);
  });

  it("is in the prerender, with the attribute still on the element and no props payload", () => {
    expect(bodyOf(TMP)).toContain(
      '<user-card username="Ada" data-jx-prerendered><h3>Ada</h3></user-card>',
    );
  });

  it("lies beneath $props, which alone travel in data-jx-props", () => {
    expect(bodyOf(TMP)).toContain(
      '<user-card username="Attr" data-jx-props="{&quot;username&quot;:&quot;Props&quot;}" ' +
        "data-jx-prerendered><h3>Props</h3></user-card>",
    );
  });

  it("leaves an instance that writes none at the declared default", () => {
    expect(bodyOf(TMP)).toContain("<user-card data-jx-prerendered><h3>Guest</h3></user-card>");
  });

  it("loads the component's module, which is what hears a later change", () => {
    const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    expect(html).toContain('<script type="module" src="/components/user-card.js"></script>');
    const module = readFileSync(resolve(TMP, "dist/components/user-card.js"), "utf8");
    expect(module).toContain("static get observedAttributes()");
    expect(module).toContain("attributeChangedCallback(name, oldVal, newVal)");
  });
});

// ── A definition that names itself ────────────────────────────────────────────

describe("buildSite — a component that renders itself", () => {
  const TMP = resolve(import.meta.dir, "__test-site-nested-cycle__");
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "cycle" });
    writeJSON(TMP, "components/a-loop.json", {
      children: [{ tagName: "p", textContent: "loop" }, { tagName: "a-loop" }],
      tagName: "a-loop",
    });
    writeJSON(TMP, "pages/index.json", {
      $layout: false,
      children: [{ tagName: "a-loop" }],
      tagName: "div",
      title: "cycle",
    });
    writeJSON(TMP, "pages/plain.json", {
      $layout: false,
      children: [{ tagName: "p", textContent: "no components here" }],
      tagName: "div",
      title: "plain",
    });
    ({ errors } = await buildSite(TMP, { verbose: false }));
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("fails that route with a diagnostic naming the chain, not a stack overflow", () => {
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(
      /^Error compiling \/: Component <a-loop> renders itself: a-loop → a-loop\./,
    );
    expect(errors[0]).not.toContain("Maximum call stack");
  });

  it("still builds the routes that do not use it", () => {
    expect(existsSync(resolve(TMP, "dist/index.html"))).toBe(false);
    expect(bodyOf(TMP, "plain/index.html")).toContain("<p>no components here</p>");
  });
});

// ── Slot content keeps the page's scope (spec.md §15.2) ───────────────────────

describe("slot content keeps the page's scope (spec.md §15.2)", () => {
  const TMP = resolve(import.meta.dir, "__test-site-slot-scope__");
  const read = (path: string) => readFileSync(resolve(TMP, "dist", path), "utf8");
  const state = {
    arr: { default: ["a", "b"] },
    inc: { $prototype: "Function", body: "state.n++" },
    n: 1,
  };
  const span = { attributes: { id: "s" }, tagName: "span", textContent: "${state.n}" };
  const page = (children: JsonValue[], extra: Record<string, JsonValue> = {}) => ({
    $elements: [{ $ref: "../components/my-box.json" }, { $ref: "../components/my-count.json" }],
    $layout: false,
    children: [{ onclick: { $ref: "#/state/inc" }, tagName: "button" }, ...children],
    state,
    tagName: "div",
    title: "slot",
    ...extra,
  });

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "slot-scope" });
    writeJSON(TMP, "components/my-box.json", {
      children: [{ children: [{ tagName: "slot" }], tagName: "section" }],
      tagName: "my-box",
    });
    writeJSON(TMP, "components/my-shadow-box.json", {
      $shadow: "open",
      children: [{ tagName: "slot" }],
      tagName: "my-shadow-box",
    });
    writeJSON(TMP, "components/my-count.json", {
      children: [{ tagName: "p", textContent: "${state.count}" }],
      state: { count: { default: 0 } },
      tagName: "my-count",
    });
    writeJSON(TMP, "pages/index.json", page([{ children: [span], tagName: "my-box" }]));
    writeJSON(
      TMP,
      "pages/shadow.json",
      page([{ children: [span], tagName: "my-shadow-box" }], {
        $elements: [{ $ref: "../components/my-shadow-box.json" }],
      }),
    );
    writeJSON(
      TMP,
      "pages/prop.json",
      page([
        {
          children: [{ $props: { count: { $ref: "#/state/n" } }, tagName: "my-count" }],
          tagName: "my-box",
        },
      ]),
    );
    writeJSON(
      TMP,
      "pages/retained.json",
      page([
        {
          children: [
            {
              children: {
                $prototype: "Array",
                items: { $ref: "#/state/arr" },
                map: { tagName: "i", textContent: "${$map.item}" },
              },
              tagName: "div",
            },
          ],
          tagName: "my-box",
        },
      ]),
    );
    await buildSite(TMP, { verbose: false });
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("a binding in slot content prerenders the page value and is bound", () => {
    const html = read("index.html");
    expect(html).toMatch(/<span id="s" data-bind :text-content="(_\w+)">1<\/span>/);
    expect(html).not.toContain("jx-slotted");
    const key = /:text-content="(_\w+)"/.exec(html)![1]!;
    expect(read("app.js")).toContain(`${key}:`);
  });

  it("a fully static definition's slot content is bound too", () => {
    const html = read("index.html");
    expect(html).toContain("data-jx-static");
    expect(html).toContain(":text-content");
  });

  it("a shadow component's light children are bound", () => {
    const html = read("shadow/index.html");
    expect(html).toContain("</template>");
    expect(html).toMatch(/<\/template><span id="s" data-bind :text-content="_\w+">1<\/span>/);
  });

  it("an instance in slot content receives its live prop", () => {
    const html = read("prop/index.html");
    expect(html).toMatch(/<my-count[^>]*:prop\._p0="/);
  });

  it("state read only in slot content is retained", () => {
    expect(read("retained/app.js")).toContain("arr");
  });
});
