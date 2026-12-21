import { describe, expect, test } from "bun:test";
import { clipboardToJx } from "../src/clipboard-to-jx";

describe("clipboardToJx: the text is HTML source", () => {
  test("copied markup in text/plain becomes nodes, not a paragraph of source", () => {
    const nodes = clipboardToJx({
      text: '<div class="hero">\n  <h2>Title</h2>\n</div>',
    });
    expect(nodes).toEqual([
      {
        attributes: { class: "hero" },
        children: [{ tagName: "h2", textContent: "Title" }],
        tagName: "div",
      },
    ]);
  });

  test("the copied source wins over a text/html rendering of it", () => {
    const nodes = clipboardToJx({
      html: "<h1>Rendered</h1>",
      text: "<h2>Source</h2>",
    });
    expect(nodes).toEqual([{ tagName: "h2", textContent: "Source" }]);
  });

  test("markup text with only dropped elements falls through to the rest of the clipboard", () => {
    const nodes = clipboardToJx({ html: "<b>kept</b>", text: "<style>p{}</style>" });
    expect(nodes).toEqual([{ children: [{ tagName: "b", textContent: "kept" }], tagName: "p" }]);
  });

  test("a comment is not markup with an element in it, so the html is read", () => {
    const nodes = clipboardToJx({ html: "<h1>Title</h1>", text: "<!-- note -->" });
    expect(nodes).toEqual([{ tagName: "h1", textContent: "Title" }]);
  });

  test("markup that yields nothing at all is shown as the text it is", () => {
    const nodes = clipboardToJx({ text: "<style>p{}</style>" });
    expect(nodes).toEqual([{ tagName: "p", textContent: "<style>p{}</style>" }]);
  });

  test("text that only mentions a tag is words", () => {
    expect(clipboardToJx({ text: "Use <div> for blocks" })).toEqual([
      { tagName: "p", textContent: "Use <div> for blocks" },
    ]);
  });
});

describe("clipboardToJx: text/html carries structure", () => {
  test("a rendered fragment converts to its elements, without the head metadata", () => {
    const nodes = clipboardToJx({ html: "<meta charset='utf-8'><h3>Title</h3>" });
    expect(nodes).toEqual([{ tagName: "h3", textContent: "Title" }]);
  });

  test("a Chrome copy keeps its span wrapper inside a paragraph", () => {
    const nodes = clipboardToJx({
      html: "<meta charset='utf-8'><span style=\"color: red;\">Hello <b>world</b></span>",
    });
    expect(nodes).toEqual([
      {
        children: [
          {
            children: ["Hello ", { tagName: "b", textContent: "world" }],
            style: { color: "red" },
            tagName: "span",
          },
        ],
        tagName: "p",
      },
    ]);
  });

  test("escaped source in text/html is markup, and converts", () => {
    const nodes = clipboardToJx({
      html: '&lt;div class="hero"&gt;&lt;p&gt;x&lt;/p&gt;&lt;/div&gt;',
    });
    expect(nodes).toEqual([
      {
        attributes: { class: "hero" },
        children: [{ tagName: "p", textContent: "x" }],
        tagName: "div",
      },
    ]);
  });

  test("a text/html payload with a dropped element and words falls through to the words", () => {
    expect(clipboardToJx({ html: "<script>x()</script>plain words" })).toEqual([
      { tagName: "p", textContent: "plain words" },
    ]);
  });

  test("a whole document keeps its body and drops its head", () => {
    const nodes = clipboardToJx({
      text: '<!DOCTYPE html><html><head><meta charset="utf-8"><title>T</title><link rel="stylesheet" href="x.css"></head><body><p>x</p></body></html>',
    });
    expect(nodes).toEqual([{ tagName: "p", textContent: "x" }]);
  });
});

describe("clipboardToJx: the top level is elements", () => {
  test("a run of text and phrasing elements is one paragraph", () => {
    const nodes = clipboardToJx({ html: "Hello <b>world</b> and more" });
    expect(nodes).toEqual([
      {
        children: ["Hello ", { tagName: "b", textContent: "world" }, " and more"],
        tagName: "p",
      },
    ]);
  });

  test("a block stands on its own after a run of inline content", () => {
    const nodes = clipboardToJx({ html: "Intro <span>x</span><div>Block</div>" });
    expect(nodes).toEqual([
      {
        children: ["Intro ", { tagName: "span", textContent: "x" }],
        tagName: "p",
      },
      { tagName: "div", textContent: "Block" },
    ]);
  });

  test("the space between two inline elements is kept", () => {
    const nodes = clipboardToJx({ html: "<b>a</b> <i>b</i>" });
    expect(nodes).toEqual([
      {
        children: [{ tagName: "b", textContent: "a" }, " ", { tagName: "i", textContent: "b" }],
        tagName: "p",
      },
    ]);
  });

  test("a run's leading and trailing spaces are trimmed, its inner spaces kept", () => {
    expect(clipboardToJx({ html: "  Hello <b>a</b> there  " })).toEqual([
      {
        children: ["Hello ", { tagName: "b", textContent: "a" }, " there"],
        tagName: "p",
      },
    ]);
    expect(clipboardToJx({ html: "  <b>a</b>  " })).toEqual([
      { children: [{ tagName: "b", textContent: "a" }], tagName: "p" },
    ]);
  });

  test("an image at the top level is a paragraph of its own", () => {
    expect(clipboardToJx({ html: '<img src="/a.png" alt="A">' })).toEqual([
      {
        children: [{ attributes: { alt: "A", src: "/a.png" }, tagName: "img" }],
        tagName: "p",
      },
    ]);
  });
});

describe("clipboardToJx: a paste is cleaned", () => {
  test("script and style elements are dropped with their content", () => {
    const nodes = clipboardToJx({
      html: "<style>p{color:red}</style><script>alert(1)</script><div>kept</div>",
    });
    expect(nodes).toEqual([{ tagName: "div", textContent: "kept" }]);
  });

  test("event handlers and script URLs are removed, and the element is kept", () => {
    const nodes = clipboardToJx({
      html: '<div><a href="java&#x09;script:alert(1)" onclick="alert(1)">go</a><img src="ok.png" onerror="alert(1)"></div>',
    });
    expect(nodes).toEqual([
      {
        children: [
          { tagName: "a", textContent: "go" },
          { attributes: { src: "ok.png" }, tagName: "img" },
        ],
        tagName: "div",
      },
    ]);
  });

  test("a script scheme is caught in any case, and behind leading spaces", () => {
    const nodes = clipboardToJx({
      html: '<div><a href="  JavaScript:alert(1)">a</a><a href="vbscript:x">b</a><a href="https://example.com/">c</a></div>',
    });
    expect(nodes).toEqual([
      {
        children: [
          { tagName: "a", textContent: "a" },
          { tagName: "a", textContent: "b" },
          { attributes: { href: "https://example.com/" }, tagName: "a", textContent: "c" },
        ],
        tagName: "div",
      },
    ]);
  });

  test("a data URL that renders HTML is removed from an embed", () => {
    const nodes = clipboardToJx({
      html: '<iframe src="data:text/html,<script>alert(1)</script>" title="t"></iframe>',
    });
    expect(nodes).toEqual([{ attributes: { title: "t" }, tagName: "iframe" }]);
  });

  test("srcdoc is removed from an embed, and a real embed keeps its source", () => {
    const nodes = clipboardToJx({
      html: '<iframe srcdoc="<script>x()</script>" src="https://example.com/embed"></iframe>',
    });
    expect(nodes).toEqual([
      { attributes: { src: "https://example.com/embed" }, tagName: "iframe" },
    ]);
  });

  test("an element from another namespace is unwrapped, and its text kept", () => {
    const nodes = clipboardToJx({
      html: "<p class=MsoNormal><o:p>&nbsp;</o:p>Hello</p>",
    });
    expect(nodes).toEqual([
      {
        attributes: { class: "MsoNormal" },
        children: [" ", "Hello"],
        tagName: "p",
      },
    ]);
  });
});

describe("clipboardToJx: the edges of a paragraph", () => {
  test("a single run of words beside a block is a paragraph of text", () => {
    expect(clipboardToJx({ html: "Plain<div>x</div>" })).toEqual([
      { tagName: "p", textContent: "Plain" },
      { tagName: "div", textContent: "x" },
    ]);
  });

  test("a space before a custom element is trimmed from the paragraph before it", () => {
    expect(clipboardToJx({ html: "<b>a</b> <jx-card></jx-card>" })).toEqual([
      { children: [{ tagName: "b", textContent: "a" }], tagName: "p" },
      { tagName: "jx-card" },
    ]);
  });

  test("an element whose only content is dropped stays, empty", () => {
    expect(clipboardToJx({ html: "<div><script>x()</script></div>" })).toEqual([
      { tagName: "div" },
    ]);
  });
});

describe("clipboardToJx: a phrasing element that holds a block", () => {
  test("a Google Docs wrapper stands alone, with its paragraphs inside it", () => {
    const nodes = clipboardToJx({
      html: '<meta charset="utf-8"><b id="docs-internal-guid-1"><p><span>Hello</span></p><p><span>World</span></p></b>',
    });
    expect(nodes).toEqual([
      {
        attributes: { id: "docs-internal-guid-1" },
        children: [
          { children: [{ tagName: "span", textContent: "Hello" }], tagName: "p" },
          { children: [{ tagName: "span", textContent: "World" }], tagName: "p" },
        ],
        tagName: "b",
      },
    ]);
  });

  test("a link around a block is not wrapped in a paragraph", () => {
    expect(clipboardToJx({ html: '<a href="/x"><div>card</div></a>' })).toEqual([
      {
        attributes: { href: "/x" },
        children: [{ tagName: "div", textContent: "card" }],
        tagName: "a",
      },
    ]);
  });
});

describe("clipboardToJx: phrasing content inside a sentence", () => {
  test("an inline SVG icon keeps its sentence in one paragraph", () => {
    expect(clipboardToJx({ html: 'Logo <svg><circle r="1"></circle></svg> here' })).toEqual([
      {
        children: [
          "Logo ",
          { children: [{ attributes: { r: "1" }, tagName: "circle" }], tagName: "svg" },
          " here",
        ],
        tagName: "p",
      },
    ]);
  });

  test("a meter inside a sentence keeps its sentence in one paragraph", () => {
    expect(clipboardToJx({ html: 'Score: <meter value="3"></meter> out of 5' })).toEqual([
      {
        children: ["Score: ", { attributes: { value: "3" }, tagName: "meter" }, " out of 5"],
        tagName: "p",
      },
    ]);
  });

  test("a video stands alone, as a copied embed does", () => {
    expect(clipboardToJx({ html: 'Watch <video src="/a.mp4"></video> now' })).toEqual([
      { tagName: "p", textContent: "Watch" },
      { attributes: { src: "/a.mp4" }, tagName: "video" },
      { tagName: "p", textContent: "now" },
    ]);
  });
});

describe("clipboardToJx: a word in angle brackets is words", () => {
  test("a type parameter is a paragraph of its text, not an element named t", () => {
    expect(clipboardToJx({ text: "<T> is the type parameter" })).toEqual([
      { tagName: "p", textContent: "<T> is the type parameter" },
    ]);
  });

  test("a key name in angle brackets is a paragraph of its text", () => {
    expect(clipboardToJx({ text: "<Enter> to continue" })).toEqual([
      { tagName: "p", textContent: "<Enter> to continue" },
    ]);
  });

  test("a custom element, whose name has a hyphen, is still markup", () => {
    expect(clipboardToJx({ text: '<jx-card title="A"></jx-card>' })).toEqual([
      { attributes: { title: "A" }, tagName: "jx-card" },
    ]);
  });

  test("escaped words in text/html keep their brackets when the plain text is words", () => {
    expect(
      clipboardToJx({
        html: "&lt;T&gt; is the type parameter",
        text: "<T> is the type parameter",
      }),
    ).toEqual([{ tagName: "p", textContent: "<T> is the type parameter" }]);
  });
});

describe("clipboardToJx: the reading order between plain text and text/html", () => {
  test("a rendered html with a tag beats plain words that carry the same text", () => {
    expect(clipboardToJx({ html: "Hello <b>bold</b>", text: "Hello bold" })).toEqual([
      {
        children: ["Hello ", { tagName: "b", textContent: "bold" }],
        tagName: "p",
      },
    ]);
  });
});

describe("clipboardToJx: an empty or blank clipboard", () => {
  test("nothing on the clipboard is nothing to insert", () => {
    expect(clipboardToJx({})).toEqual([]);
    expect(clipboardToJx({ html: null, text: null })).toEqual([]);
  });

  test("whitespace is nothing to insert", () => {
    expect(clipboardToJx({ html: "   ", text: "   " })).toEqual([]);
  });

  test("plain words are one paragraph, trimmed", () => {
    expect(clipboardToJx({ text: "  hello world  " })).toEqual([
      { tagName: "p", textContent: "hello world" },
    ]);
  });

  test("plain text across lines stays one paragraph", () => {
    expect(clipboardToJx({ text: "line one\nline two" })).toEqual([
      { tagName: "p", textContent: "line one\nline two" },
    ]);
  });
});

describe("clipboardToJx: scripts in copied source", () => {
  test("an embed snippet keeps its container and its script", () => {
    const nodes = clipboardToJx({
      text: '<div class="_form_25"></div><script src="https://example.activehosted.com/f/embed.php?id=25"></script>',
    });
    expect(nodes).toEqual([
      { attributes: { class: "_form_25" }, tagName: "div" },
      {
        attributes: {
          src: "https://example.activehosted.com/f/embed.php?id=25",
        },
        tagName: "script",
      },
    ]);
  });

  test("inline code is kept byte for byte, nested in its element", () => {
    const code = 'if (a && b < 2) {\n  go("</p>");\n}';
    const nodes = clipboardToJx({ text: `<div><script>${code}</script></div>` });
    expect(nodes).toEqual([
      { children: [{ tagName: "script", textContent: code }], tagName: "div" },
    ]);
  });

  test("an inline script's ${ is kept, since a script's code is never a template", () => {
    const nodes = clipboardToJx({ text: "<div></div><script>log(`${a}`)</script>" });
    expect(nodes).toEqual([{ tagName: "div" }, { tagName: "script", textContent: "log(`${a}`)" }]);
  });

  test("a data block holding a ${ is left out, since Jx would read it as a binding", () => {
    const nodes = clipboardToJx({
      text: '<div></div><script type="application/ld+json">{"a": "${a}"}</script>',
    });
    expect(nodes).toEqual([{ tagName: "div" }]);
  });

  test("a data block without one is kept", () => {
    const nodes = clipboardToJx({
      text: '<div></div><script type="application/ld+json">{"a": 1}</script>',
    });
    expect(nodes).toEqual([
      { tagName: "div" },
      { attributes: { type: "application/ld+json" }, tagName: "script", textContent: '{"a": 1}' },
    ]);
  });

  test("an inline module script is left out, since a document reads one as its own module", () => {
    const nodes = clipboardToJx({
      text: '<div></div><script type="module">export const a = 1;</script>',
    });
    expect(nodes).toEqual([{ tagName: "div" }]);
  });

  test("a module script with a src is an element of the page, and is kept", () => {
    const nodes = clipboardToJx({ text: '<script type="module" src="/a.js"></script>' });
    expect(nodes).toEqual([{ attributes: { src: "/a.js", type: "module" }, tagName: "script" }]);
  });

  test("event handlers are removed, and a script URL takes the script with it", () => {
    const nodes = clipboardToJx({
      text: '<div></div><script src="javascript:alert(1)"></script><script src="/a.js" onload="x()"></script>',
    });
    expect(nodes).toEqual([
      { tagName: "div" },
      { attributes: { src: "/a.js" }, tagName: "script" },
    ]);
  });

  test("a rendered copy still takes no script", () => {
    const nodes = clipboardToJx({
      html: '<div>kept</div><script src="/a.js"></script>',
      text: "kept",
    });
    expect(nodes).toEqual([{ tagName: "div", textContent: "kept" }]);
  });
});
