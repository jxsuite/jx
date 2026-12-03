/**
 * Switch-cases.test.ts — external `$switch` cases in a site build (spec.md §14.1).
 *
 * The module is pure: it names a case file, finds the references a document makes, rewrites a copy
 * of the document and wraps a case as its host element.
 */

import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import type { JxDocument } from "@jxsuite/schema/types";
import {
  caseTagName,
  forEachExternalCase,
  lowerExternalCases,
  wrapCaseDocument,
} from "../src/switch-cases";

const ROOT = resolve("/proj");

/** A document holding an external case in each place one can sit. */
const DOC: JxDocument = {
  children: [
    {
      $switch: "a",
      cases: {
        top: { $ref: "./top.json" },
        nested: {
          children: [
            { $switch: "b", cases: { deep: { $ref: "./deep.json" }, inline: { tagName: "p" } } },
          ],
          tagName: "div",
        },
      },
      tagName: "div",
    },
    {
      $prototype: "Array",
      items: { $ref: "#/state/rows" },
      map: { $switch: "x", cases: { row: { $ref: "./row.json" } }, tagName: "li" },
    },
  ],
  tagName: "main",
};

describe("caseTagName", () => {
  it("is a valid custom-element name built from the basename and a path hash", () => {
    const tag = caseTagName(ROOT, resolve(ROOT, "pages/views/Home Page.json"));
    expect(tag).toMatch(/^jx-case-home-page-[0-9a-f]{8}$/u);
  });

  it("is deterministic and differs for the same name in two directories", () => {
    const a = caseTagName(ROOT, resolve(ROOT, "a/home.json"));
    const b = caseTagName(ROOT, resolve(ROOT, "b/home.json"));
    expect(caseTagName(ROOT, resolve(ROOT, "a/home.json"))).toBe(a);
    expect(a).not.toBe(b);
  });

  it("falls back to the slug doc when the basename holds no letter or digit", () => {
    expect(caseTagName(ROOT, resolve(ROOT, "views/___.json"))).toMatch(
      /^jx-case-doc-[0-9a-f]{8}$/u,
    );
  });
});

describe("forEachExternalCase", () => {
  it("finds references in children, map templates, inline cases and nested switches", () => {
    const seen: [string, string][] = [];
    forEachExternalCase(DOC, (key, ref) => {
      seen.push([key, ref]);
    });
    expect(seen).toEqual([
      ["top", "./top.json"],
      ["deep", "./deep.json"],
      ["row", "./row.json"],
    ]);
  });

  it("ignores state, $defs and $props", () => {
    const seen: string[] = [];
    forEachExternalCase(
      {
        $defs: { x: { type: "string" } },
        state: { z: { $ref: "./s.json" } },
        tagName: "main",
      },
      (_key, ref) => {
        seen.push(ref);
      },
    );
    expect(seen).toEqual([]);
  });
});

describe("lowerExternalCases", () => {
  const lower = (tags: Record<string, string>) =>
    lowerExternalCases(DOC, "/proj/pages", (path) => tags[path]);

  it("replaces an accepted case with its tag and deletes a refused one", () => {
    const lowered = lower({
      "/proj/pages/top.json": "jx-case-top-1",
      "/proj/pages/row.json": "jx-case-row-2",
    });
    expect(lowered.children).toMatchObject([
      {
        cases: {
          nested: { children: [{ cases: { inline: { tagName: "p" } } }] },
          top: { tagName: "jx-case-top-1" },
        },
      },
      { map: { cases: { row: { tagName: "jx-case-row-2" } } } },
    ]);
    // The refused reference is deleted, so nothing names it any more.
    expect(JSON.stringify(lowered)).not.toContain("deep.json");
  });

  it("never mutates its input", () => {
    const before = structuredClone(DOC);
    lower({ "/proj/pages/top.json": "jx-case-top-1" });
    expect(DOC).toEqual(before);
  });

  it("returns a document with no external case as it is", () => {
    const plain: JxDocument = { children: [{ tagName: "p" }], tagName: "div" };
    expect(lowerExternalCases(plain, "/proj", () => "x")).toBe(plain);
  });
});

describe("wrapCaseDocument", () => {
  const wrapped = wrapCaseDocument(
    {
      $defs: { n: { type: "integer" } },
      $elements: ["x-y"],
      $head: [{ tagName: "meta" }],
      $id: "Case",
      $layout: false,
      $media: { "--sm": "(min-width: 1px)" },
      $schema: "s",
      children: [{ tagName: "p" }],
      imports: { a: "./a.js" },
      state: { n: 1 },
      style: { color: "red" },
      tagName: "section",
    },
    "jx-case-x-1",
  );

  it("moves the document-level keys to the host, forced to light DOM and display: contents", () => {
    expect(wrapped).toMatchObject({
      $defs: { n: { type: "integer" } },
      $elements: ["x-y"],
      $id: "Case",
      $media: { "--sm": "(min-width: 1px)" },
      $shadow: false,
      imports: { a: "./a.js" },
      state: { n: 1 },
      style: { display: "contents" },
      tagName: "jx-case-x-1",
    });
  });

  it("keeps the root's element keys on its one child and drops the page-only keys", () => {
    expect(wrapped.children).toEqual([
      { children: [{ tagName: "p" }], style: { color: "red" }, tagName: "section" },
    ]);
  });

  it("a document with no document-level keys wraps with none on the host", () => {
    const bare = wrapCaseDocument({ tagName: "section" }, "jx-case-y-2");
    expect(Object.keys(bare).toSorted()).toEqual(["$shadow", "children", "style", "tagName"]);
  });
});
