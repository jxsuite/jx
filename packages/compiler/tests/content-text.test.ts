/**
 * A template's result is data (compiler.md §2.2): text that looks like a template or like markup is
 * the same text in the built page, wherever the page puts it.
 */

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { JsonObject } from "@jxsuite/schema/types";
import { buildSite } from "../src/site/site-build.ts";

const TMP = mkdtempSync(join(tmpdir(), "jx-content-text-"));
const NOTE = "</title><b>${globalThis.evaluatedNote = 'ran'}";
const SHOWN = "&lt;/title&gt;&lt;b&gt;${globalThis.evaluatedNote = &#39;ran&#39;}";
const SPLIT = SHOWN.replace("${", "$\u200B{");

function write(path: string, content: JsonObject) {
  const file = join(TMP, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(content));
}

let html = "";

beforeAll(async () => {
  write("project.json", { build: { outDir: "./dist" }, name: "Notes" });
  write("components/note-text.json", {
    children: ["${state.note}"],
    state: { note: "" },
    tagName: "note-text",
  });
  write("components/note-list.json", {
    children: [{ $props: { note: { $ref: "#/state/note" } }, tagName: "note-text" }],
    state: { note: "" },
    tagName: "note-list",
  });
  write("pages/index.json", {
    $elements: [{ $ref: "../components/note-text.json" }, { $ref: "../components/note-list.json" }],
    children: [
      { children: ["${state.note}"], id: "child", tagName: "p" },
      { $props: { note: "${state.note}" }, id: "template", tagName: "note-text" },
      { $props: { note: { $ref: "#/state/note" } }, id: "ref", tagName: "note-text" },
      { $props: { note: { $ref: "#/state/note" } }, id: "nested", tagName: "note-list" },
      { id: "styled", style: { "--note": "${state.note}" }, tagName: "i" },
      {
        $prototype: "Array",
        items: { $ref: "#/state/notes" },
        map: {
          $props: { note: "${$map.item}" },
          children: [
            { children: ["${$map.item}"], tagName: "em" },
            { $props: { note: "${$map.item}" }, tagName: "note-text" },
          ],
          style: { "--row": "${$map.item}" },
          tagName: "li",
        },
      },
    ],
    state: { note: { default: NOTE }, notes: { default: [NOTE] } },
    tagName: "main",
    title: "${state.note}",
  });
  const { errors } = await buildSite(TMP);
  expect(errors).toEqual([]);
  html = readFileSync(join(TMP, "dist/index.html"), "utf8");
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

test("nothing in the text is evaluated", () => {
  expect(globalThis).not.toHaveProperty("evaluatedNote");
  // A style's text is not markup.
  expect(html.replaceAll(/<style>[\s\S]*?<\/style>/g, "")).not.toContain("<b>");
});

test("a text child is the text, on the page and in a repeater's row", () => {
  expect(html).toContain(`<p id="child">${SHOWN}</p>`);
  expect(html).toContain(`<em>${SHOWN}</em>`);
});

test("a component shows the prop it was given, at any depth", () => {
  expect(html).toMatch(/<note-text[^>]*id="template"/);
  expect(html.split(SPLIT).length - 1).toBe(2);
  expect(html.split(SHOWN).length - 1).toBe(4);
});

test("the page's title is text", () => {
  expect(html).toContain("<title>&lt;/title>&lt;b>${globalThis.evaluatedNote = 'ran'}</title>");
});
