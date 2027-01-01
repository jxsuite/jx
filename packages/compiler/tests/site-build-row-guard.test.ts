/**
 * Rows drawn in the browser, and the rule that a binding which throws writes nothing and warns only
 * once no lookup is left to answer it (spec.md §6.1).
 */
import { describe, expect, it } from "bun:test";
import type { JsonValue, JxDocument } from "@jxsuite/schema/types";
import { compileClient } from "../src/targets/compile-client";
import { compileElement } from "../src/targets/compile-element";
import { bindingGuardSource, guardRowHoles, rowGuardSource } from "../src/shared";

const NOTHING = Symbol("nothing");

type Read = () => JsonValue | undefined;

interface Guards {
  lookup: (lookup: Promise<void>) => void;
  row: (read: Read, index: number, item?: string) => JsonValue | symbol | undefined;
}

function guards(warnings: string[]): Guards {
  const source = `${bindingGuardSource()}\n${rowGuardSource()}\nreturn { lookup: __jxLookup, row: __jxRow };`;
  // SAFETY: the two sources declare the two functions the last line returns.
  return new Function("nothing", "console", source)(NOTHING, {
    warn: (message: string) => warnings.push(message),
  }) as Guards;
}

describe("a list row drawn in the browser", () => {
  it("reads every hole through the guard and leaves a listener as written", () => {
    expect(guardRowHoles('<li title="${item.a.b}" @click=${(e) => item}>x</li>')).toBe(
      '<li title="${__jxRow(() => (item.a.b), index, item, noChange)}" @click=${(e) => item}>x</li>',
    );
  });

  it("writes nothing for a hole that throws, and warns once for it", async () => {
    const warnings: string[] = [];
    const { row } = guards(warnings);
    const read = () => {
      throw new TypeError("no");
    };
    expect(row(read, 0)).toBe(NOTHING);
    expect(row(read, 1)).toBe(NOTHING);
    await Bun.sleep(1);
    expect(warnings).toHaveLength(1);
  });

  it("says nothing about a binding the answer to a lookup fixes", async () => {
    const warnings: string[] = [];
    const { lookup, row } = guards(warnings);
    let answer!: () => void;
    const pending = new Promise<void>((resolve) => {
      answer = resolve;
    });
    lookup(pending);
    let value: { name: string } | null = null;
    const read = () => value!.name;
    expect(row(read, 0)).toBe(NOTHING);
    value = { name: "Ada" };
    expect(row(read, 0)).toBe("Ada");
    answer();
    await pending;
    await Bun.sleep(0);
    expect(warnings).toEqual([]);
  });

  it("is guarded on both targets, and counts a Request as a lookup", async () => {
    const doc: JxDocument = {
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/rows" },
        map: { tagName: "li", textContent: "${item.name.first}" },
      },
      state: { rows: { $prototype: "Request", url: "/rows.json" } },
      tagName: "ul",
    };
    const page = compileClient(doc, { title: "t" }).files[0]!.content;
    const built = await compileElement({ ...doc, tagName: "x-rows" });
    const element = built.files[0]!.content;
    for (const code of [page, element]) {
      expect(code).toContain("__jxRow(() => (item.name.first), index, item)");
      expect(code).toContain("__jxLookup(fetch(url");
    }
  });

  it("hands a component's data handler the row it ran for", async () => {
    const built = await compileElement({
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/rows" },
        map: {
          onclick: {
            $expression: {
              operator: "=",
              target: { $ref: "#/state/picked" },
              value: { $ref: "$map/item" },
            },
          },
          tagName: "li",
        },
      },
      state: { picked: null, rows: ["a"] },
      tagName: "x-pick",
    });
    const code = built.files[0]!.content;
    expect(code).toContain("const _item = s.$map?.item");
  });
});
