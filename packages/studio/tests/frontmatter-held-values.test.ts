/**
 * Frontmatter values a field's control cannot write back: a list of numbers, a mixed list, a list
 * of objects, an object, or a value of another type than the one the schema declares.
 *
 * Such a row shows the value, and committing it, whatever was typed, leaves the value as it was.
 */
import "./with-dom.js";
import { afterEach, describe, expect, test } from "bun:test";
import { collectFmFields, projectFmField } from "../src/panels/frontmatter-fields";
import { mutateUpdateFrontmatter, transactDoc } from "../src/tabs/transact";
import { closeAllTabs, openTab } from "../src/workspace/workspace";

import type { FmSchemaEntry } from "../src/panels/frontmatter-fields";
import type { JsonValue } from "@jxsuite/schema/types";

const HELD: [name: string, value: JsonValue][] = [
  ["a number list", [1, 2]],
  ["a mixed list", ["a", 2]],
  ["a list of objects", [{ name: "Ada" }]],
  ["an object", { lat: 40.2, lng: -76.3 }],
];

/** Open an entry holding `value` under `held`, and project that key's row as the Page tab does. */
function project(value: JsonValue) {
  const tab = openTab({
    document: { tagName: "div" },
    documentPath: "posts/hello.md",
    frontmatter: { held: structuredClone(value) },
    id: "held-values",
  });
  const { fields, requiredFields } = collectFmFields(tab, {}, new Set());
  const field = fields.find((f) => f.field === "held")!;
  const { parse, row } = projectFmField(field.field, field.entry, field.value, requiredFields, {
    rerender: () => {},
  });
  return {
    /** Commit what the control settled on, the way `frontmatterSection` does. */
    commit: (raw: string) =>
      transactDoc(tab, (t) => mutateUpdateFrontmatter(t, "held", parse(raw))),
    held: () => tab.doc.content.frontmatter.held,
    row,
  };
}

/** Project a field whose schema is `entry`, holding `value`. */
function declared(entry: FmSchemaEntry, value?: JsonValue) {
  return projectFmField("held", entry, value, new Set(), { rerender: () => {} });
}

afterEach(() => {
  closeAllTabs();
});

describe("an undeclared frontmatter value text cannot hold", () => {
  for (const [name, value] of HELD) {
    test(`${name} is shown, not drawn as an empty field`, () => {
      const { row } = project(value);
      expect(row.kind).toBe("readout");
      expect(row.value).toBe(JSON.stringify(value));
    });

    test(`${name} survives committing what its row shows`, () => {
      const { commit, held, row } = project(value);
      commit(row.value);
      expect(held()).toEqual(value);
    });

    test(`${name} is never replaced by the string typed into its row`, () => {
      const { commit, held } = project(value);
      commit("3, 4");
      expect(held()).toEqual(value);
    });
  }
});

describe("a declared field holding a value its control cannot write back", () => {
  const CASES: [name: string, entry: FmSchemaEntry, value: JsonValue][] = [
    ["an object under type object", { type: "object" }, { a: 1 }],
    ["a number list under type array", { type: "array" }, [1, 2]],
    ["an object under type array", { type: "array" }, { a: 1 }],
    ["a list under type string", { type: "string" }, ["a"]],
    ["a list under type boolean", { type: "boolean" }, ["a"]],
    ["a list under type number", { type: "number" }, [1]],
    ["a list under an enum", { enum: ["news", "guide"] }, ["news"]],
    ["a number under a numeric enum", { enum: ["1", "2"], type: "number" }, 1],
    ["a list under a media format", { format: "image", type: "string" }, ["/a.png"]],
    ["a list under a reference", { $ref: "#/content/authors" }, ["ada"]],
    ["a number under type string", { type: "string" }, 7],
    ["false under type string", { type: "string" }, false],
  ];
  for (const [name, entry, value] of CASES) {
    test(`${name} is read-only and keeps its value`, () => {
      const { parse, row } = declared(entry, value);
      expect(row.kind).toBe("readout");
      expect(row.value).toBe(JSON.stringify(value));
      expect(row.isSet).toBe(true);
      expect(parse("x")).toEqual(value);
      expect(parse("")).toEqual(value);
    });
  }
});

describe("a value its control can write back stays editable", () => {
  test("a list of strings, and an empty list, under type array", () => {
    const list = declared({ type: "array" }, ["a", "b"]);
    expect(list.row.kind).toBe("text");
    expect(list.row.value).toBe("a, b");
    expect(list.parse("a, c")).toEqual(["a", "c"]);
    const empty = declared({ type: "array" }, []);
    expect(empty.row.kind).toBe("text");
    expect(empty.parse("a")).toEqual(["a"]);
  });

  for (const type of ["number", "integer"]) {
    test(`a number under type ${type}`, () => {
      const { parse, row } = declared({ type }, 3);
      expect(row.kind).toBe("number");
      expect(row.value).toBe("3");
      expect(parse("4")).toBe(4);
    });
  }

  test("a boolean under type boolean", () => {
    for (const value of [true, false]) {
      const { parse, row } = declared({ type: "boolean" }, value);
      expect(row.kind).toBe("boolean");
      expect(row.checked).toBe(value);
      expect(parse(true)).toBe(true);
    }
  });

  test("a null or unset value under type string", () => {
    for (const value of [null, undefined]) {
      const { parse, row } = declared({ type: "string" }, value);
      expect(row.kind).toBe("text");
      expect(row.value).toBe("");
      expect(parse("x")).toBe("x");
    }
  });
});
