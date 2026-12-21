/**
 * Tests for src/paste-policy.ts (the shared rules a paste applies) and the plain paste
 * `plainTextToJx` makes of a clipboard's words.
 */
// oxlint-disable no-script-url -- these tests name the script schemes the policy removes
import { describe, expect, test } from "bun:test";
import { clipboardToJx, plainTextToJx } from "../src/clipboard-to-jx";
import {
  BLOCK_TAGS,
  DROPPED_TAGS,
  isScriptUrl,
  keepAttribute,
  SCRIPT_SCHEMES,
  startsMarkup,
  neutralizeCopied,
} from "../src/paste-policy";

describe("plainTextToJx", () => {
  test("the words of the clipboard become one paragraph, trimmed", () => {
    expect(plainTextToJx("  hello world \n")).toEqual([
      { tagName: "p", textContent: "hello world" },
    ]);
  });

  test("text that begins with a tag is its characters, not markup", () => {
    expect(plainTextToJx("<b>x</b>")).toEqual([{ tagName: "p", textContent: "<b>x</b>" }]);
  });

  test("an empty or missing clipboard text inserts nothing", () => {
    expect(plainTextToJx("")).toEqual([]);
    expect(plainTextToJx("   ")).toEqual([]);
    expect(plainTextToJx(null)).toEqual([]);
  });
});

describe("startsMarkup", () => {
  test("a known element, a custom element, or a comment starts markup", () => {
    expect(startsMarkup("<p>x")).toBe(true);
    expect(startsMarkup("<my-widget>")).toBe(true);
    expect(startsMarkup("<!-- note -->")).toBe(true);
  });

  test("words, and a bare angle bracket, do not", () => {
    expect(startsMarkup("plain words")).toBe(false);
    expect(startsMarkup("a < b")).toBe(false);
  });
});

describe("keepAttribute", () => {
  test("event handlers and srcdoc are dropped", () => {
    expect(keepAttribute("onclick", "x()")).toBe(false);
    expect(keepAttribute("ONLOAD", "x()")).toBe(false);
    expect(keepAttribute("srcdoc", "<p>x")).toBe(false);
  });

  test("a URL attribute holding a script scheme is dropped", () => {
    expect(keepAttribute("href", "javascript:alert(1)")).toBe(false);
    expect(keepAttribute("src", "data:text/html,<script>")).toBe(false);
  });

  test("an ordinary attribute, and a URL that is not a script, are kept", () => {
    expect(keepAttribute("class", "hero")).toBe(true);
    expect(keepAttribute("href", "https://example.com")).toBe(true);
  });

  test("a URL attribute whose value is not a string is kept, since it cannot be a script", () => {
    expect(keepAttribute("href", 1)).toBe(true);
  });
});

describe("isScriptUrl", () => {
  test("a script scheme is caught however the URL parser would read it", () => {
    expect(isScriptUrl("javascript:alert(1)")).toBe(true);
    expect(isScriptUrl("  JavaScript:alert(1)")).toBe(true);
    expect(isScriptUrl("java\tscript:alert(1)")).toBe(true);
  });

  test("an ordinary URL is not a script", () => {
    expect(isScriptUrl("https://example.com")).toBe(false);
    expect(isScriptUrl("/relative/path")).toBe(false);
  });
});

describe("the policy tables", () => {
  test("a script, a style, and a document head element are dropped", () => {
    for (const tag of ["script", "style", "meta", "title", "link", "base"]) {
      expect(DROPPED_TAGS.has(tag)).toBe(true);
    }
  });

  test("a block is a block, and a phrasing element is not", () => {
    expect(BLOCK_TAGS.has("p")).toBe(true);
    expect(BLOCK_TAGS.has("span")).toBe(false);
  });

  test("javascript: is one of the schemes a copy may not carry", () => {
    expect(SCRIPT_SCHEMES).toContain("javascript:");
  });
});

describe("neutralizeCopied", () => {
  test("a `${` is split by a zero-width space, which reads the same", () => {
    expect(neutralizeCopied("${x}")).toBe("$\u200B{x}");
    expect(neutralizeCopied("a ${b} and ${c}")).not.toContain("${");
  });

  test("a dollar sign that is not a template start is kept as written", () => {
    expect(neutralizeCopied("$5 and {x}")).toBe("$5 and {x}");
  });
});

describe("clipboardToJx neutralises a copied template", () => {
  test("a `${` in a copied text or attribute opens no binding", () => {
    const text = JSON.stringify(clipboardToJx({ html: '<span title="${x}">${y}</span>' }));
    expect(text).not.toContain("${");
    expect(text).toContain(neutralizeCopied("${x}"));
    expect(text).toContain(neutralizeCopied("${y}"));
  });

  test("a `${` in a copied style declaration opens no binding", () => {
    const text = JSON.stringify(clipboardToJx({ html: '<span style="color: ${c}">t</span>' }));
    expect(text).not.toContain("${");
    expect(text).toContain(neutralizeCopied("${c}"));
  });
});

describe("the canvas's own attributes never come from a copy", () => {
  test("a data-jx-* attribute is dropped, whatever its value", () => {
    expect(keepAttribute("data-jx-keep", '{"attributes":{"onerror":"x"}}')).toBe(false);
    expect(keepAttribute("data-jx-href", "https://example.com")).toBe(false);
    expect(keepAttribute("DATA-JX-HREF", "https://example.com")).toBe(false);
  });

  test("a link's data-jx-href cannot carry a script URL onto the block", () => {
    const text = JSON.stringify(
      clipboardToJx({ html: '<p><a data-jx-href="javascript:alert(1)">x</a></p>' }),
    );
    expect(text).not.toContain("data-jx-href");
    expect(text).not.toContain("javascript:");
  });

  test("a pasted data-jx-keep is not read back as a kept node", () => {
    const text = JSON.stringify(
      clipboardToJx({
        html: '<li><div><img src="x" data-jx-keep=\'{"attributes":{"onerror":"alert(1)"}}\'></div></li>',
      }),
    );
    expect(text).not.toContain("data-jx-keep");
    expect(text).not.toContain("onerror");
  });
});

describe("data: documents that run script", () => {
  test("an SVG or XHTML data URL is a script scheme, as text/html is", () => {
    expect(isScriptUrl("data:image/svg+xml,<svg onload=alert(1)>")).toBe(true);
    expect(isScriptUrl("data:application/xhtml+xml,<html>")).toBe(true);
    expect(SCRIPT_SCHEMES).toContain("data:image/svg+xml");
  });

  test("a pasted iframe whose source is one of those documents is dropped", () => {
    expect(keepAttribute("src", "data:application/xhtml+xml,<html>")).toBe(false);
    expect(keepAttribute("src", "https://example.com/frame")).toBe(true);
  });
});

describe("SVG animation and plain words cannot carry a script past the policy", () => {
  test("an animate element is dropped, so it cannot turn an inert href into a script URL", () => {
    const text = JSON.stringify(
      clipboardToJx({
        html: '<svg><a><animate attributeName="href" values="javascript:alert(1)"/><text>x</text></a></svg>',
      }),
    );
    expect(text).not.toContain("animate");
    expect(text).not.toContain("javascript");
  });

  test("a set element is dropped, so it cannot set an event handler at run time", () => {
    const text = JSON.stringify(
      clipboardToJx({
        html: '<svg><set attributeName="onmouseover" to="alert(1)"/><text>x</text></svg>',
      }),
    );
    expect(text).not.toContain("set");
    expect(text).not.toContain("alert");
  });

  test("an attribute name that is not a plain name is dropped", () => {
    expect(keepAttribute("${alert(1)}", "x")).toBe(false);
    expect(keepAttribute("aria-label", "x")).toBe(true);
    expect(keepAttribute("xlink:href", "#frag")).toBe(true);
  });

  test("plain words split a dollar-brace, as a copy's HTML does", () => {
    expect(plainTextToJx("${alert(1)}")).toEqual([
      { tagName: "p", textContent: neutralizeCopied("${alert(1)}") },
    ]);
    expect(plainTextToJx("${alert(1)}")[0]!.textContent).not.toContain("${");
  });
});
