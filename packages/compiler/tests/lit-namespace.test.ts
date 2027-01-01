/**
 * Lit-namespace.test.ts: a template written inside `<svg>` or `<math>` draws foreign elements.
 *
 * Lit parses each template by itself, so a repeater's `<circle>` under the `html` tag was an
 * unknown HTML element: the markup read correctly and nothing was drawn. The element target is run
 * in a DOM, because the namespace is the one thing the emitted text does not show.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { JxDocument, JxElement } from "@jxsuite/schema/types";
import { compileClient } from "../src/targets/compile-client";
import { compileElement } from "../src/targets/compile-element";

const SVG = "http://www.w3.org/2000/svg";
const TMP = resolve(import.meta.dir, "__test-lit-namespace__");

const rows = (map: JxElement) => ({
  $prototype: "Array" as const,
  items: { $ref: "#/state/rows" },
  map,
});

const chart = (tagName: string, children: NonNullable<JxDocument["children"]>): JxDocument => ({
  children,
  state: { mark: "dot", rows: [{ x: 1 }, { x: 2 }] },
  tagName,
});

const dots = rows({ tagName: "circle" });
const label = { children: ["${$map.item.x}"], tagName: "text" };

async function moduleOf(doc: JxDocument): Promise<string> {
  const { files } = await compileElement(doc);
  const [file] = files;
  if (!file) {
    throw new Error("no module was emitted");
  }
  return file.content;
}

describe("the element target", () => {
  beforeAll(() => {
    rmSync(TMP, { force: true, recursive: true });
    mkdirSync(TMP, { recursive: true });
  });
  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  test("a repeater, a switch and a chosen tag inside svg use lit's svg tag", async () => {
    const text = await moduleOf(
      chart("ns-chart", [
        {
          children: [
            rows({ children: [label, dots], tagName: "g" }),
            {
              $switch: { $ref: "#/state/mark" },
              cases: { bar: { tagName: "rect" }, dot: { tagName: "circle" } },
              tagName: "g",
            },
            {
              children: [{ tagName: "title", textContent: "shared" }],
              tagName: {
                $expression: {
                  initial: "g",
                  operator: "?:",
                  target: { $ref: "#/state/mark" },
                  value: "a",
                },
              },
            },
          ],
          tagName: "svg",
        },
      ]),
    );
    expect(text).toContain("import { render, html, svg, nothing, noChange } from 'lit-html';");
    // The component's own template is the one `html` left.
    expect(text.match(/\bhtml`/g)).toHaveLength(1);
    expect(text.match(/\bsvg`/g)).toHaveLength(7);
  });

  test("foreignObject returns to html, and math uses mathml", async () => {
    const text = await moduleOf(
      chart("ns-mixed", [
        {
          children: [{ children: [rows({ tagName: "p" })], tagName: "foreignObject" }],
          tagName: "svg",
        },
        { children: [rows({ tagName: "mi" })], tagName: "math" },
      ]),
    );
    expect(text).toContain("import { render, html, mathml, nothing, noChange } from 'lit-html';");
    expect(text).not.toContain("svg`");
  });

  test("a module with no foreign content imports only html", async () => {
    const text = await moduleOf(chart("ns-plain", [rows({ tagName: "p" })]));
    expect(text).toContain("import { render, html, nothing, noChange } from 'lit-html';");
  });

  test("candidates in different namespaces do not share their content", async () => {
    const text = await moduleOf(
      chart("ns-choice", [
        {
          children: [rows({ tagName: "b" })],
          tagName: {
            $expression: {
              initial: "div",
              operator: "?:",
              target: { $ref: "#/state/mark" },
              value: "svg",
            },
          },
        },
      ]),
    );
    expect(text).toContain("svg`\n");
    expect(text).not.toContain("_c0");
  });

  test("the repeated elements are SVG elements in a document", async () => {
    const text = await moduleOf(
      chart("ns-live", [
        {
          children: [rows({ attributes: { cx: "${$map.item.x}" }, tagName: "circle" })],
          tagName: "svg",
        },
      ]),
    );
    const path = resolve(TMP, "ns-live.js");
    writeFileSync(path, text, "utf8");
    GlobalRegistrator.register();
    try {
      await import(path);
      const host = document.createElement("ns-live");
      document.body.append(host);
      const circles = [...host.querySelectorAll("circle")];
      expect(circles.map((c) => c.getAttribute("cx"))).toEqual(["1", "2"]);
      expect(circles.map((c) => c.namespaceURI)).toEqual([SVG, SVG]);
    } finally {
      await GlobalRegistrator.unregister();
    }
  });
});

describe("the page target", () => {
  const moduleText = (children: NonNullable<JxDocument["children"]>): string => {
    const { files } = compileClient(chart("main", children));
    return files.map((f) => f.content).join("\n");
  };

  test("every kind of lit region inside svg uses the svg tag", () => {
    const text = moduleText([
      { children: rows({ children: [rows({ tagName: "circle" })], tagName: "g" }), tagName: "svg" },
      { children: [{ tagName: "title" }, rows({ tagName: "circle" })], tagName: "svg" },
      {
        children: [
          {
            $switch: { $ref: "#/state/mark" },
            cases: { dot: { tagName: "circle" } },
            tagName: "g",
          },
        ],
        tagName: "svg",
      },
    ]);
    expect(text).toContain("import { html, svg, noChange, nothing, render } from 'lit-html';");
    expect(text).not.toContain("html`");
    expect(text.match(/\bsvg`/g)?.length).toBeGreaterThanOrEqual(6);
  });

  test("an html repeater beside an svg one keeps the html tag", () => {
    const text = moduleText([
      { children: rows({ tagName: "circle" }), tagName: "svg" },
      { children: rows({ tagName: "li" }), tagName: "ul" },
    ]);
    expect(text).toMatch(/html`<li/);
    expect(text).toMatch(/svg`<circle/);
  });

  test("a repeater among the text of a pre keeps its whitespace and the html tag", () => {
    const text = moduleText([{ children: ["a\n", rows({ tagName: "b" })], tagName: "pre" }]);
    expect(text).toContain("() => html`a\n${");
  });
});
