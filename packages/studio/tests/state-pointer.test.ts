import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  parseStateRef,
  readSegments,
  stateAccessor,
  stateRef,
  stateRefLabel,
} from "../src/ui/state-pointer";

describe("state pointers (studio.md §6.8)", () => {
  test("stateRef and parseStateRef are inverses", () => {
    const cases: [string, string[], string][] = [
      ["count", [], "#/state/count"],
      ["user.name", [], "#/state/user.name"],
      ["a/b", [], "#/state/a~1b"],
      ["t~x", [], "#/state/t~0x"],
      ["~1", [], "#/state/~01"],
      ["entry", ["$children"], "#/state/entry/$children"],
    ];
    for (const [name, path, written] of cases) {
      expect(stateRef(name, ...path)).toBe(written);
      expect(parseStateRef(written)).toEqual({ name, path });
    }
  });

  test("parseStateRef refuses what is not a state pointer", () => {
    for (const ref of ["#/state/", "#/$params/slug", "window#/Math/max", "$map/item", ""]) {
      expect(parseStateRef(ref)).toBeNull();
    }
  });

  test("stateRefLabel decodes and joins", () => {
    expect(stateRefLabel("#/state/a~1b")).toBe("a/b");
    expect(stateRefLabel("#/state/nav/data/sections")).toBe("nav › data › sections");
    expect(stateRefLabel("#/$params/slug")).toBe("#/$params/slug");
  });

  test("stateAccessor quotes what is not an identifier", () => {
    expect(stateAccessor("count")).toBe("state.count");
    expect(stateAccessor("a/b")).toBe('state["a/b"]');
  });

  test("readSegments walks decoded segments and stops at a missing step", () => {
    expect(readSegments({ a: { "b/c": [1, 2] } }, ["a", "b/c", "length"])).toBe(2);
    expect(readSegments({ a: null }, ["a", "x"])).toBeUndefined();
    expect(readSegments(5, [])).toBe(5);
  });

  test("no Studio source spells a state pointer by hand", () => {
    const hand = [
      /`#\/state\/\$\{/,
      /startsWith\("#\/state\/"\)/,
      /replace\("#\/state\/"/,
      /"#\/state\/"\.length/,
    ];
    const root = join(import.meta.dir, "../src");
    const offenders: string[] = [];
    const scan = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
          scan(path);
        } else if (path.endsWith(".ts") && !path.endsWith("ui/state-pointer.ts")) {
          const text = readFileSync(path, "utf8");
          if (hand.some((re) => re.test(text))) {
            offenders.push(path);
          }
        }
      }
    };
    scan(root);
    expect(offenders).toEqual([]);
  });
});
