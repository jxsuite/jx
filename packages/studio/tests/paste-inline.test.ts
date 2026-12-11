/**
 * Tests for src/editor/paste-inline.ts: the rich paste a text caret makes. The conversion is
 * checked on the DOM it builds, and the insertion on the selection it leaves behind.
 */
import "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { KEEP_ATTR } from "../src/editor/kept-node";
import { neutralizeCopied } from "@jxsuite/markup/paste-policy";
import { insertRichPaste, richPasteFragment } from "../src/editor/paste-inline";

/** The fragment a copy converts to, as the children of a host element a test can read. */
function pasted(html: string, text = "", inline: readonly string[] | null = null): HTMLElement {
  const host = document.createElement("div");
  const frag = richPasteFragment({ html, text }, document, inline);
  if (frag) {
    host.append(frag);
  }
  return host;
}

/** The kept attribute the element `selector` matches, as the JSON a paste wrote; "null" when none. */
function keptJson(host: HTMLElement, selector: string): string {
  return host.querySelector(selector)?.getAttribute(KEEP_ATTR) ?? "null";
}

describe("richPasteFragment: what a native document keeps", () => {
  test("a copy of words alone keeps no element, so there is no rich paste", () => {
    expect(
      richPasteFragment({ html: "<meta charset=utf-8>hello", text: "hello" }, document, null),
    ).toBeNull();
    expect(richPasteFragment({ html: "hello", text: "hello" }, document, null)).toBeNull();
  });

  test("bold, italic and strikethrough come through as the elements they were copied as", () => {
    const host = pasted("<p><b>bold</b> and <i>it</i> and <s>gone</s></p>");
    expect(host.innerHTML).toBe("<strong>bold</strong> and <em>it</em> and <del>gone</del>");
  });

  test("a block in the copy becomes a line break, since a paragraph cannot hold one", () => {
    expect(pasted("<p>one</p><p>two</p>").innerHTML).toBe("one<br>two");
  });

  test("whitespace between two inline pieces is one space, and beside a block it is dropped", () => {
    expect(pasted("<p>\n  <b>a</b> <i>b</i>\n</p>").innerHTML).toBe(
      "<strong>a</strong> <em>b</em>",
    );
  });

  test("a span keeps its class and its style, with the style in Jx's camelCase", () => {
    const host = pasted(
      '<span class="hero" style="font-size: 12px; color: red !important; mso-line-height-alt: 3pt">x</span>',
    );
    expect(JSON.parse(keptJson(host, "span"))).toEqual({
      attributes: { class: "hero" },
      style: { color: "red", fontSize: "12px" },
    });
  });

  test("a link keeps its href as the de-linked data-jx-href, and its title", () => {
    const anchor = pasted('<a href="https://example.com" title="Home">go</a>').querySelector("a");
    expect(anchor?.dataset.jxHref).toBe("https://example.com");
    expect(anchor?.getAttribute("title")).toBe("Home");
    expect(anchor?.hasAttribute("href")).toBe(false);
  });

  test("a script link and an event handler are dropped, and the text is kept", () => {
    expect(pasted('<a href="javascript:alert(1)" onclick="x()">no</a>').innerHTML).toBe(
      "<a>no</a>",
    );
  });

  test("editor and data attributes never come across from a copy of the canvas", () => {
    const host = pasted(
      '<span id="x" data-jx-path="children/0" contenteditable="true" tabindex="0" spellcheck="false">y</span>',
    );
    expect(host.querySelector("span")?.attributes.length).toBe(0);
  });

  test("an image is never pasted, since it would load a remote resource", () => {
    const host = pasted('<p><b>a</b><img src="https://example.com/y.png">b</p>');
    expect(host.querySelector("img")).toBeNull();
    expect(host.innerHTML).toBe("<strong>a</strong>b");
  });

  test("a paragraph of words alone has no element to keep, so it is not a rich paste", () => {
    expect(
      richPasteFragment({ html: '<p>a<img src="x.png">b</p>', text: "" }, document, null),
    ).toBeNull();
  });

  test("a `${` in a copied attribute is split, so it reads as text and opens no binding", () => {
    const host = pasted('<span title="${x}">t</span>');
    expect(JSON.parse(keptJson(host, "span"))).toEqual({
      attributes: { title: neutralizeCopied("${x}") },
    });
    expect(neutralizeCopied("${x}")).not.toContain("${");
  });

  test("a `${` in copied text is split too, and the text reads the same", () => {
    const host = pasted("<p><b>code</b> ${state.count}</p>");
    expect(host.textContent).not.toContain("${");
    expect(host.textContent).toBe("code $​{state.count}");
  });

  test("a pre keeps its newlines as line breaks", () => {
    expect(pasted("<pre>a\nb</pre>").innerHTML).toBe("a<br>b");
  });

  test("a copy that is whitespace alone pastes nothing", () => {
    expect(pasted("   ").childNodes.length).toBe(0);
  });

  test("plain text that begins with a tag is read as the HTML source it is", () => {
    const host = document.createElement("div");
    const frag = richPasteFragment({ html: "", text: "<b>x</b>" }, document, null);
    host.append(frag ?? "");
    expect(host.innerHTML).toBe("<strong>x</strong>");
  });
});

describe("richPasteFragment: what a format keeps", () => {
  test("only the inline elements the format lists are kept", () => {
    const host = pasted(
      '<b>x</b> <em class="c" style="color:red">y</em> <a href="u" title="t" class="z">l</a> <del>d</del>',
      "",
      ["em", "a", "br"],
    );
    expect(host.innerHTML).toBe('x <em>y</em> <a data-jx-href="u" title="t">l</a> d');
  });

  test("a format keeps no style and no class, so no keep attribute is written", () => {
    const host = pasted('<em class="c" style="color:red">y</em>', "", ["em"]);
    expect(host.querySelector("em")?.hasAttribute(KEEP_ATTR)).toBe(false);
  });

  test("a format that lists no inline element keeps the words alone, so there is no rich paste", () => {
    expect(richPasteFragment({ html: "<b>x</b>", text: "" }, document, [])).toBeNull();
  });
});

describe("insertRichPaste", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("p");
    root.textContent = "Hello world";
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
    document.getSelection()?.removeAllRanges();
  });

  /** Select `needle`'s span of `root`'s text. */
  function selectWord(word: string) {
    const text = root.firstChild;
    if (!(text instanceof Text)) {
      throw new TypeError("the test paragraph holds its words in one text node");
    }
    const start = (text.nodeValue ?? "").indexOf(word);
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + word.length);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  test("replaces the selection with the kept formatting and leaves the caret after it", () => {
    selectWord("world");
    expect(insertRichPaste(root, { html: "<b>big</b>", text: "big" }, null)).toBe(true);
    expect(root.innerHTML).toBe("Hello <strong>big</strong>");
    const selection = document.getSelection();
    expect(selection?.anchorNode).toBe(root);
    expect(selection?.anchorOffset).toBe(2);
    expect(selection?.isCollapsed).toBe(true);
  });

  test("a selection outside the paragraph is not changed", () => {
    const other = document.createElement("p");
    other.textContent = "elsewhere";
    document.body.append(other);
    const range = document.createRange();
    range.selectNodeContents(other);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    expect(insertRichPaste(root, { html: "<b>x</b>", text: "x" }, null)).toBe(false);
    expect(root.innerHTML).toBe("Hello world");
    other.remove();
  });

  test("no selection, or nothing to keep, leaves the paragraph as it was", () => {
    document.getSelection()?.removeAllRanges();
    expect(insertRichPaste(root, { html: "<b>x</b>", text: "x" }, null)).toBe(false);
    selectWord("world");
    expect(insertRichPaste(root, { html: "", text: "words" }, null)).toBe(false);
    expect(root.innerHTML).toBe("Hello world");
  });
});

describe("richPasteFragment: line breaks and links", () => {
  test("a blank line in a pre stays a blank line, and a trailing newline makes none", () => {
    expect(pasted("<pre>a\n\nb</pre>").innerHTML).toBe("a<br><br>b");
    expect(pasted("<pre><b>a</b>\n</pre>").innerHTML).toBe("<strong>a</strong>");
  });

  test("a block inside an inline element is two copies of the element with a break between", () => {
    expect(pasted("<span><p>a</p><p>b</p></span>").innerHTML).toBe(
      "<span>a</span><br><span>b</span>",
    );
  });

  test("inside a link the paragraph holds, a pasted link is unwrapped to its text", () => {
    const frag = richPasteFragment(
      { html: '<a href="https://new.example">new</a> <b>tail</b>', text: "" },
      document,
      null,
      true,
    );
    const host = document.createElement("div");
    if (frag) {
      host.append(frag);
    }
    expect(host.querySelector("a")).toBeNull();
    expect(host.innerHTML).toBe("new <strong>tail</strong>");
  });

  test("a pre's indented and bold first line keeps its text, and a line break is a break", () => {
    expect(pasted("<pre>\n  <b>x</b></pre>").innerHTML).toBe("<strong>x</strong>");
    expect(pasted("<p><b>a</b><br>c</p>").innerHTML).toBe("<strong>a</strong><br>c");
    expect(pasted("<p><b></b>x<i>y</i></p>").innerHTML).toBe("x<em>y</em>");
  });

  test("a custom property is kept verbatim in the kept style", () => {
    expect(keptJson(pasted('<span style="--brand: red">t</span>'), "span")).toContain(
      '"--brand":"red"',
    );
  });
});

describe("insertRichPaste inside a link or over a binding chip", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("p");
    root.innerHTML = 'one <a data-jx-href="https://old.example">two</a> three';
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
    document.getSelection()?.removeAllRanges();
  });

  test("a paste with the caret inside the link leaves no link inside a link", () => {
    const anchor = root.querySelector("a");
    const text = anchor?.firstChild;
    if (!(text instanceof Text)) {
      throw new TypeError("the test link holds its words in one text node");
    }
    const range = document.createRange();
    range.setStart(text, 1);
    range.collapse(true);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    expect(
      insertRichPaste(
        root,
        { html: '<a href="https://new.example">new</a> <b>again</b>', text: "new again" },
        null,
      ),
    ).toBe(true);
    expect(root.querySelectorAll("a")).toHaveLength(1);
    expect(root.querySelector("strong")?.textContent).toBe("again");
    expect(root.querySelector("a a")).toBeNull();
  });

  test("a selection over a binding chip is left to the native paste, which reports the chip", () => {
    root.innerHTML = 'x <span contenteditable="false">chip</span> y';
    const before = root.innerHTML;
    const first = root.firstChild;
    const last = root.lastChild;
    if (!(first instanceof Text) || !(last instanceof Text)) {
      throw new TypeError("the test paragraph holds two text nodes around the chip");
    }
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(last, 2);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    expect(insertRichPaste(root, { html: "<b>big</b>", text: "big" }, null)).toBe(false);
    expect(root.innerHTML).toBe(before);
  });
});

describe("richPasteFragment: spaces, breaks and attribute names from a review", () => {
  test("a space alone in a kept element keeps the words either side of it apart", () => {
    expect(pasted("<b>foo</b><span> </span><b>bar</b>").textContent).toBe("foo bar");
    expect(
      pasted(
        '<a href="https://a.example">One</a><span class="sep"> </span><a href="https://b.example">Two</a>',
      ).textContent,
    ).toBe("One Two");
  });

  test("a space in an element the paragraph does not hold is kept between its neighbours", () => {
    expect(pasted("<p><b>a</b><font> </font><b>b</b></p>").textContent).toBe("a b");
  });

  test("a space at the edge of a line is trimmed, down into the element that holds it", () => {
    expect(pasted("<span> </span><b>x</b>").innerHTML).toBe("<strong>x</strong>");
    expect(pasted("<p><b> x </b></p>").innerHTML).toBe("<strong>x</strong>");
  });

  test("a no-break space is kept as the glue the copy drew, not collapsed into a space", () => {
    expect(pasted("<b>a&nbsp;&nbsp;b</b>").textContent).toBe("a  b");
    expect(pasted("<b>10&nbsp;km</b>").textContent).toBe("10 km");
  });

  test("a br at the end of a block draws no blank line before the next block", () => {
    expect(pasted("<div>a<br></div><div>b</div>").innerHTML).toBe("a<br>b");
  });

  test("a br at the end of the paste is kept, since the paragraph's text follows it", () => {
    expect(pasted("<b>a</b><br>").innerHTML).toBe("<strong>a</strong><br>");
  });

  test("a style key that is not a CSS name is dropped, so no key carries a binding", () => {
    expect(keptJson(pasted('<span style="${alert(1)}: x">t</span>'), "span")).toBe("null");
  });
});

describe("insertRichPaste: where a pasted link lands", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("p");
    root.innerHTML = 'one <a data-jx-href="https://old.example">two</a> three';
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
    document.getSelection()?.removeAllRanges();
  });

  function select(start: Node, startAt: number, end: Node, endAt: number) {
    const range = document.createRange();
    range.setStart(start, startAt);
    range.setEnd(end, endAt);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  }

  test("a selection that starts outside a link and ends inside it keeps the pasted link", () => {
    const first = root.firstChild!;
    const inside = root.querySelector("a")!.firstChild!;
    select(first, 0, inside, 2);
    expect(
      insertRichPaste(
        root,
        { html: '<b>B</b> <a href="https://new.example">link</a>', text: "B link" },
        null,
      ),
    ).toBe(true);
    expect(root.querySelector('a[data-jx-href="https://new.example"]')).not.toBeNull();
  });

  test("a selection that starts inside a link and ends outside it unwraps the pasted link", () => {
    const inside = root.querySelector("a")!.firstChild!;
    const after = root.lastChild!;
    select(inside, 1, after, 3);
    expect(
      insertRichPaste(
        root,
        { html: '<b>B</b> <a href="https://new.example">link</a>', text: "B link" },
        null,
      ),
    ).toBe(true);
    expect(root.querySelector('a[data-jx-href="https://new.example"]')).toBeNull();
    expect(root.textContent).toContain("link");
  });
});
