import "./with-dom.js";
import { describe, expect, test } from "bun:test";
import { effect, reactive } from "../src/reactivity";
import {
  extractReferences,
  partitionComponents,
  referencesComponent,
} from "../src/files/component-scope";
import type { ComponentEntry } from "../src/files/components";
import type { JxMutableNode } from "@jxsuite/schema/types";

const card: ComponentEntry = {
  path: "components/card.json",
  props: [],
  source: "project",
  tagName: "my-card",
};
const hero: ComponentEntry = {
  path: "components/hero.json",
  props: [],
  source: "project",
  tagName: "my-hero",
};

function uses(doc: JxMutableNode, comp: ComponentEntry, path: string | null = null): boolean {
  return referencesComponent(extractReferences(doc), comp, path);
}

describe("extractReferences", () => {
  test("a tag used below the root is a reference, wherever the node sits", () => {
    const place = (node: JxMutableNode): JxMutableNode => ({ children: [node], tagName: "div" });
    expect(uses(place({ tagName: "my-card" }), card)).toBe(true);
    expect(
      uses(
        place({
          $switch: { $ref: "#/state/x" },
          cases: { a: { tagName: "my-card" } },
          tagName: "div",
        }),
        card,
      ),
    ).toBe(true);
    expect(uses(place({ $prototype: "Array", items: [], map: { tagName: "my-card" } }), card)).toBe(
      true,
    );
    expect(
      uses(
        place({
          children: [{ children: [{ tagName: "my-card" }], tagName: "slot" }],
          tagName: "section",
        }),
        card,
      ),
    ).toBe(true);
    expect(uses(place({ tagName: "p" }), card)).toBe(false);
  });

  test("the root's own tagName is not a reference, and an instance of it below the root is", () => {
    expect(uses({ tagName: "my-card" }, card)).toBe(false);
    expect(uses({ children: [{ tagName: "my-card" }], tagName: "my-card" }, card)).toBe(true);
  });

  test("every tag a tagName expression can take is a reference", () => {
    const doc: JxMutableNode = {
      children: [
        {
          tagName: {
            $expression: {
              cases: { a: "my-hero" },
              default: "my-card",
              operator: "switch",
              target: { $ref: "#/state/kind" },
            },
          },
        },
      ],
      tagName: "div",
    };
    expect(uses(doc, card)).toBe(true);
    expect(uses(doc, hero)).toBe(true);
  });

  test("the document's own $elements entries are references, in both forms", () => {
    const doc = {
      $elements: ["@acme/ui", { $ref: "../components/card.json" }],
      tagName: "div",
    };
    expect(uses(doc, card, "pages/index.json")).toBe(true);
    expect(uses(doc, hero, "pages/index.json")).toBe(false);
    expect(extractReferences(doc).entries).toContain("@acme/ui");
  });

  test("a $switch case naming a file is a reference, and a state pointer is not", () => {
    const doc = {
      children: [
        {
          $switch: { $ref: "#/state/kind" },
          cases: { a: { $ref: "./components/hero.json" }, b: { $ref: "#/state/card" } },
          tagName: "div",
        },
      ],
      tagName: "div",
    };
    expect(uses(doc, hero)).toBe(true);
    expect(uses(doc, card)).toBe(false);
  });

  test("a $ref is compared from the document's own directory", () => {
    const doc = { children: [{ $ref: "../../components/card.json" }], tagName: "div" };
    expect(uses(doc, card, "pages/blog/index.json")).toBe(true);
    expect(uses(doc, card, "pages/index.json")).toBe(false);
    expect(
      uses({ children: [{ $ref: "./components/card.json" }], tagName: "div" }, card, null),
    ).toBe(true);
  });

  test("an npm component is referenced by its subpath, by its package, or by its tag", () => {
    const sub: ComponentEntry = {
      modulePath: "dist/btn.js",
      package: "@acme/ui",
      props: [],
      source: "npm",
      tagName: "acme-btn",
    };
    expect(uses({ $elements: ["@acme/ui/dist/btn.js"], tagName: "div" }, sub)).toBe(true);
    expect(uses({ $elements: ["@acme/ui"], tagName: "div" }, sub)).toBe(true);
    expect(uses({ children: [{ tagName: "acme-btn" }], tagName: "div" }, sub)).toBe(true);
    expect(uses({ $elements: ["@other/ui"], tagName: "div" }, sub)).toBe(false);
  });
});

describe("partitionComponents", () => {
  test("keeps input order in both halves and places every component once", () => {
    const third: ComponentEntry = { ...card, path: "components/c.json", tagName: "my-c" };
    const fourth: ComponentEntry = { ...card, path: "components/d.json", tagName: "my-d" };
    const doc = { children: [{ tagName: "my-d" }, { tagName: "my-card" }], tagName: "div" };
    const { active, global } = partitionComponents([card, hero, third, fourth], doc, null);
    expect(active.map((c) => c.tagName)).toEqual(["my-card", "my-d"]);
    expect(global.map((c) => c.tagName)).toEqual(["my-hero", "my-c"]);
  });
});

describe("reactive documents", () => {
  test("walking a reactive document subscribes an effect to nothing below the root", async () => {
    const doc = reactive({ children: [{ tagName: "p" }], tagName: "div" });
    let runs = 0;
    effect(() => {
      runs += 1;
      extractReferences(doc);
    });
    expect(runs).toBe(1);
    /* SAFETY: the fixture's first child is the node written two lines above. */
    (doc.children[0] as { tagName: string }).tagName = "my-card";
    await Promise.resolve();
    expect(runs).toBe(1);
  });
});
