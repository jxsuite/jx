import { describe, expect, test } from "bun:test";
import { escapeTextContent, keepSlotted, styleVariable } from "../src/shared";
import { compileStaticPage } from "../src/targets/compile-static";
import type { JsonObject, JxDocument, JxElement } from "@jxsuite/schema/types";

/** A node whose children are primitives the schema rejects but an unvalidated document can carry. */
function malformedNode(json: JsonObject): JxElement {
  /*
   * SAFETY: The schema allows only elements and strings as children, so this node is outside
   * JxElement on purpose; compileStaticPage's compileNode renders numbers and booleans as text and
   * returns "" for any other non-object child (null), which is what these tests exercise.
   */
  return json as JxElement;
}

// ─── compileStaticPage ─────────────────────────────────────────────────────

describe("compileStaticPage", () => {
  const baseOpts = {
    title: "Test Page",
  };

  test("a slotted child is rendered in the page's scope", () => {
    const instance: JxElement = {
      $static: true,
      innerHTML: "<section><!--jx-slotted 0--></section>",
      tagName: "my-box",
    };
    keepSlotted(instance, [{ tagName: "span", textContent: "${state.a}" }]);
    const doc: JxDocument = { children: [instance], state: { a: { default: "hi" } } };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain("<section><span>hi</span></section>");
  });

  test("a literal node emits its templates as text", () => {
    const doc: JxDocument = {
      children: [
        {
          $literal: true,
          attributes: { title: "${state.a}" },
          children: [{ $literal: true, tagName: "code", textContent: "x ${state.a} y" }],
          style: { color: "${state.a}" },
          tagName: "p",
        },
      ],
      state: { a: { default: "hi" } },
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain("<code>x ${state.a} y</code>");
    expect(html).toContain('title="${state.a}"');
    // The style's text is written as it stands too, in the variable the element's rule reads.
    expect(html).toContain(`style="${styleVariable("jx-0", "${state.a}")}: \${state.a}"`);
  });

  test("a page element's template reads a variable the element sets", () => {
    const doc: JxDocument = {
      children: [{ style: { ":hover": { color: "${state.c}" } }, tagName: "p" }],
      state: { c: "red" },
    };
    const { html } = compileStaticPage(doc, baseOpts);
    const name = styleVariable("jx-0", "${state.c}");
    expect(html).toContain(`.jx-0:hover { color: var(${name}) }`);
    expect(html).toContain(`<p class="jx-0" style="${name}: red"></p>`);
  });

  test("generates valid HTML document", () => {
    const doc = {
      children: [{ tagName: "p", textContent: "Hello" }],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("<title>Test Page</title>");
    expect(html).toContain("<p>Hello</p>");
    expect(html).toContain("</body>");
    expect(html).toContain("</html>");
  });

  test("children inside <pre> are concatenated without the readability indent", () => {
    // Syntax-highlighted code arrives as one span per token with bare "\n" line separators from
    // `extensions/parser` highlight.ts. Whitespace the emitter adds between them is rendered text
    // Inside a <pre> that is rendered text, which used to shred code blocks into one token a line.
    const doc: JxDocument = {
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
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain(
      "<pre><code><span>const</span><span> x = 1;</span>\n<span>return x;</span></code></pre>",
    );
  });

  test("block siblings outside <pre> keep the readability indent", () => {
    const doc: JxDocument = {
      children: [
        { tagName: "p", textContent: "a" },
        { tagName: "p", textContent: "b" },
      ],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain("<p>a</p>\n  <p>b</p>");
  });

  test("inline siblings and text are joined with nothing between them", () => {
    const doc: JxDocument = {
      children: [
        {
          tagName: "p",
          children: [
            { tagName: "a", attributes: { href: "/x/" }, textContent: "link" },
            ".",
            { tagName: "code", textContent: "x" },
            ",",
            " ",
            { tagName: "em", textContent: "y" },
            { tagName: "strong", textContent: "z" },
          ],
        },
      ],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain(
      '<p><a href="/x/">link</a>.<code>x</code>, <em>y</em><strong>z</strong></p>',
    );
  });

  test("includes meta charset and viewport", () => {
    const doc = { children: [] };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain('charset="utf-8"');
    expect(html).toContain("viewport");
  });

  test("injects the pre-paint script when a pure scheme query is declared", () => {
    const doc: JxDocument = {
      $media: { "--dark": "(prefers-color-scheme: dark)" },
      children: [{ tagName: "p", textContent: "Hi" }],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    const marker = 'localStorage.getItem("jx-color-scheme")';
    expect(html).toContain(marker);
    expect(html.indexOf(marker)).toBeLessThan(html.indexOf("<style>"));
  });

  test("omits the pre-paint script without a scheme query", () => {
    const doc: JxDocument = { $media: { "--md": "(min-width: 768px)" }, children: [] };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).not.toContain("jx-color-scheme");
  });

  test("renders nested static elements", () => {
    const doc = {
      children: [
        {
          children: [
            { tagName: "h1", textContent: "Title" },
            { tagName: "p", textContent: "Content" },
          ],
          id: "app",
          tagName: "div",
        },
      ],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain('<div id="app">');
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<p>Content</p>");
  });

  test("renders void elements without a closing tag", () => {
    const doc = {
      children: [
        {
          children: [
            "Build any website.",
            { tagName: "br" },
            { tagName: "span", textContent: "Ship as static HTML." },
          ],
          tagName: "h1",
        },
      ],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    // `<br></br>` would be parsed by browsers as two line breaks.
    expect(html).not.toContain("</br>");
    expect((html.match(/<br/g) ?? []).length).toBe(1);
  });

  test("escapes HTML in text content", () => {
    const doc = {
      children: [{ tagName: "p", textContent: "<script>alert('xss')</script>" }],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>alert");
  });

  test("includes style block when styles present", () => {
    const doc = {
      children: [
        {
          children: [],
          id: "styled",
          style: { "@(min-width: 768px)": { color: "blue" }, color: "red" },
          tagName: "div",
        },
      ],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain("<style>");
    expect(html).toContain("@media (min-width: 768px)");
  });

  test("emits no module, import map or script for a node the client would bind", () => {
    const doc = {
      children: [
        {
          onclick: { $ref: "#/state/fn" },
          state: { count: 0 },
          tagName: "div",
          textContent: "Dynamic",
        },
      ],
    };
    const { html, files } = compileStaticPage(doc, baseOpts);
    expect(files).toEqual([]);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("importmap");
    expect(html).not.toContain("jx-island");
    expect(html).not.toContain("_islands/");
  });

  test("returns no files for fully static page", () => {
    const doc = {
      children: [
        { tagName: "h1", textContent: "Static" },
        { tagName: "p", textContent: "No JS needed" },
      ],
    };
    const { files } = compileStaticPage(doc, baseOpts);
    expect(files).toEqual([]);
  });

  test("handles innerHTML content", () => {
    const doc = {
      children: [{ innerHTML: "<b>Bold</b>", tagName: "div" }],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain("<b>Bold</b>");
  });

  test("a static page carries the properties it sets", () => {
    const doc: JxDocument = {
      children: [
        { href: "/x", tagName: "a", textContent: "x" },
        { tagName: "textarea", value: "hi" },
        { disabled: true, placeholder: "p", tagName: "input", value: "v" },
        { innerText: "one\ntwo", tagName: "p" },
      ],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain('<a href="/x">x</a>');
    expect(html).toContain("<textarea>hi</textarea>");
    expect(html).toContain("<p>one<br>two</p>");
    const input = /<input[^>]*>/u.exec(html)?.[0] ?? "";
    expect(input).toContain(' value="v"');
    expect(input).toContain(' placeholder="p"');
    expect(input).toMatch(/ disabled(?: |>)/u);
  });

  test("an expanded instance's markup is not replaced by a content property", () => {
    const doc: JxDocument = {
      children: [{ $static: true, innerHTML: "<b>kept</b>", innerText: "x", tagName: "my-card" }],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain("<my-card data-jx-static><b>kept</b></my-card>");
  });

  test("handles string children", () => {
    const doc = {
      children: [{ children: ["Hello ", "World"], tagName: "p" }],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain("Hello");
    expect(html).toContain("World");
  });

  test("handles numeric and boolean children", () => {
    const doc: JxDocument = { children: [malformedNode({ children: [42, true], tagName: "p" })] };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain("42");
    expect(html).toContain("true");
  });

  test("skips a null child rather than rendering it", () => {
    const doc: JxDocument = {
      children: [malformedNode({ children: [null, "text"], tagName: "p" })],
    };
    const { html } = compileStaticPage(doc, baseOpts);
    expect(html).toContain("text");
    expect(html).not.toContain("null");
  });

  test("applies projectStyle to style output", () => {
    const doc = { children: [{ tagName: "p", textContent: "hi" }] };
    const opts = { ...baseOpts, projectStyle: { "--bg": "#000" } };
    const { html } = compileStaticPage(doc, opts);
    expect(html).toContain(":root");
    expect(html).toContain("--bg: #000");
  });
});

describe("raw text elements", () => {
  test("inline script and style code is written unescaped", () => {
    const { html } = compileStaticPage(
      {
        children: [
          { tagName: "script", textContent: 'if (a && b < 2) go("x");' },
          { tagName: "style", textContent: "a > b { color: red }" },
          { tagName: "p", textContent: "a && b" },
        ],
      },
      { title: "Raw" },
    );
    expect(html).toContain('<script>if (a && b < 2) go("x");</script>');
    expect(html).toContain("<style>a > b { color: red }</style>");
    expect(html).toContain("<p>a &amp;&amp; b</p>");
  });

  test("code cannot end its element early", () => {
    expect(escapeTextContent("script", 'a("</SCRIPT>")')).toBe(String.raw`a("<\/SCRIPT>")`);
    expect(escapeTextContent("script", 'a("<!--<script>")')).toBe(String.raw`a("<\!--<script>")`);
    expect(escapeTextContent("script", "x <!-- y")).toBe("x <!-- y");
    expect(escapeTextContent("style", 'a::after { content: "</style>" }')).toBe(
      String.raw`a::after { content: "<\/style>" }`,
    );
  });
});
