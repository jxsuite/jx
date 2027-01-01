import { describe, expect, test } from "bun:test";
import { classEntrySource } from "../src/site/external-class";
import { compileClient } from "../src/targets/compile-client";
import { compileElement } from "../src/targets/compile-element";
import type { JxDocument } from "@jxsuite/schema/types";

/**
 * Spec §21.1 guarantee: compiled island/client output contains NO runtime eval. A `${}` template is
 * spliced verbatim into the emitted module as a real template literal, and function bodies lower to
 * genuine JS — never `new Function` / `eval`. This test locks that so a future compiler change
 * can't silently reintroduce an eval requirement (which would force `'unsafe-eval'` on production
 * sites).
 */

describe("compiled output contains no eval (spec §21.1)", () => {
  test("templates, computed bodies, and handlers emit no new Function / eval", () => {
    const doc: JxDocument = {
      tagName: "div",
      state: {
        count: { default: 0, type: "integer" },
        // A ${} template (computed) — the primary eval-risk surface at runtime.
        label: "${state.count} items",
        // A computed function body (returns a value).
        doubled: { $prototype: "Function", body: "return state.count * 2" },
        // An event handler body (mutates state).
        inc: { $prototype: "Function", body: "state.count++" },
        // A Cookie entry, so the inlined cookie helper is under the lock.
        session: { $prototype: "Cookie", name: "sid", default: "anon" },
        // The other built-in data prototypes, whose bindings and database helper are inlined too.
        theme: { $prototype: "LocalStorage", default: "light" },
        rows: { $prototype: "IndexedDB", database: "app", store: "rows" },
        query: { $prototype: "URLSearchParams", q: "${state.count}" },
        // A Request with urlParams, so the inlined URL helper is under the lock.
        found: { $prototype: "Request", url: "/api/s", urlParams: { q: "${state.count}" } },
      },
      children: [
        { tagName: "span", textContent: "${state.count}" },
        { tagName: "span", textContent: { $ref: "#/state/label" } },
        { tagName: "button", textContent: "+", onclick: { $ref: "#/state/inc" } },
        // A filtered, sorted and keyed list: its inlined helpers and directive are held to the rule.
        {
          tagName: "ul",
          children: [
            {
              $prototype: "Array",
              filter: { $ref: "#/state/keep" },
              items: { $ref: "#/state/rows" },
              key: { $ref: "$map/item/id" },
              map: { tagName: "li", textContent: "${$map.item.id}" },
              sort: { $ref: "#/state/keep" },
            },
          ],
        },
      ],
    };

    const result = compileClient(doc, {
      reactivitySrc: "https://esm.sh/@vue/reactivity@3.5.40",
      title: "NoEval",
    });

    const js = result.files.map((f) => f.content).join("\n");
    expect(js.length).toBeGreaterThan(0);
    expect(js).toContain("__jxKeyed(");
    expect(js).not.toContain("new Function");
    expect(js).not.toMatch(/\beval\s*\(/);
    // Sanity: the template text really did make it into the module (verbatim splice, not eval).
    expect(js).toContain("state.count");
  });

  test("a page hydrating a self-contained class emits no new Function or eval", () => {
    const doc: JxDocument = {
      children: [{ tagName: "p", textContent: "${state.g}" }],
      state: { g: { $prototype: "Greeter", $src: "./Greeter.class.json", timing: "client" } },
      tagName: "main",
    };
    const page = compileClient(doc, { resolveClass: () => "/assets/class-Greeter.js" });
    // The class the page loads: generated from its schema, as the site build ships it.
    const classModule = classEntrySource({
      classDef: {
        $defs: {
          fields: { name: { default: "world", identifier: "name", role: "field" } },
          methods: {
            value: {
              getter: { body: "return 'Hello ' + this.name;" },
              identifier: "value",
              role: "accessor",
            },
          },
        },
        $prototype: "Class",
        title: "Greeter",
      },
      classJsonPath: "/site/Greeter.class.json",
      exportName: "Greeter",
    });
    expect(classModule).toContain("class Greeter {");
    for (const js of [page.files[0]!.content, classModule]) {
      expect(js).not.toContain("new Function");
      expect(js).not.toMatch(/\beval\s*\(/);
    }
  });

  test("an external case module and the loader that imports it emit no new Function or eval", async () => {
    const caseModules = new Map([["jx-case-a-1", "./components/jx-case-a-1.js"]]);
    const page = compileClient(
      {
        children: [
          {
            $switch: { $ref: "#/state/view" },
            cases: { a: { tagName: "jx-case-a-1" } },
            tagName: "div",
          },
        ],
        state: { view: "a" },
        tagName: "main",
      },
      { caseModules },
    );
    const host = await compileElement(
      {
        children: [{ tagName: "p", textContent: "${state.n}" }],
        state: { n: 1 },
        tagName: "section",
      },
      { caseTag: "jx-case-a-1" },
    );
    const nested = await compileElement(
      {
        children: [{ $switch: "a", cases: { a: { tagName: "jx-case-a-1" } }, tagName: "div" }],
        tagName: "x-owner",
      },
      { caseModules },
    );
    const js = [...page.files, ...host.files, ...nested.files].map((f) => f.content).join("\n");
    expect(js).toContain("_jxSwitch(");
    expect(js).toContain("import(spec)");
    expect(js).not.toContain("new Function");
    expect(js).not.toMatch(/\beval\s*\(/);
  });
});
