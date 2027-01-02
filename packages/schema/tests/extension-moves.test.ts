import { describe, expect, test } from "bun:test";
import { extensionMoves, movedTarget, rewriteMovedRefs } from "../src/extension-moves";

const moves = extensionMoves([
  { moved: { "./Map.class.json": "./Map.class.jxn" }, name: "@acme/maps" },
  { name: "quiet" },
]);

describe("extensionMoves", () => {
  test("keys a move by the specifier a document writes", () => {
    expect([...moves]).toEqual([["@acme/maps/Map.class.json", "@acme/maps/Map.class.jxn"]]);
  });

  test("a path that moved twice ends at its last name", () => {
    const twice = extensionMoves([{ moved: { "./a": "./b", "./b": "./c" }, name: "x" }]);
    expect([...twice]).toEqual([
      ["x/a", "x/c"],
      ["x/b", "x/c"],
    ]);
  });

  test("a circle names no destination", () => {
    expect(extensionMoves([{ moved: { "./a": "./b", "./b": "./a" }, name: "x" }]).size).toBe(0);
  });

  test("a member that is not a package path is ignored", () => {
    expect(extensionMoves([{ moved: { a: "./b", "./": "./c", "./d": "e" }, name: "x" }]).size).toBe(
      0,
    );
  });
});

describe("rewriteMovedRefs", () => {
  test("rewrites $src, $ref and imports members, and keeps a fragment", () => {
    const old = "@acme/maps/Map.class.json";
    const doc = {
      children: [{ $ref: `${old}#/$defs/x` }, "text"],
      extends: { $ref: old },
      imports: { Map: old, Other: "./local.class.json" },
      state: { map: { $src: old, zoom: 3 } },
    };
    expect(rewriteMovedRefs(doc, moves)).toHaveLength(4);
    expect(doc).toEqual({
      children: [{ $ref: "@acme/maps/Map.class.jxn#/$defs/x" }, "text"],
      extends: { $ref: "@acme/maps/Map.class.jxn" },
      imports: { Map: "@acme/maps/Map.class.jxn", Other: "./local.class.json" },
      state: { map: { $src: "@acme/maps/Map.class.jxn", zoom: 3 } },
    });
  });

  test("leaves the same text alone where it is prose", () => {
    const doc = { children: ["@acme/maps/Map.class.json"], title: "@acme/maps/Map.class.json" };
    expect(rewriteMovedRefs(doc, moves)).toEqual([]);
  });

  test("a path that only begins like a moved one has not moved", () => {
    expect(movedTarget("@acme/maps/Map.class.json.bak", moves)).toBeNull();
  });
});
