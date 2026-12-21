import "./with-dom.js";
import { describe, expect, test } from "bun:test";
import {
  COMMON_SELECTORS,
  VOID_ELEMENTS,
  cancelStyleDebounce,
  debouncedStyleCommit,
  isNestedSelector,
} from "../src/store";
import * as store from "../src/store";

// ─── isNestedSelector ───────────────────────────────────────────────────────

describe("isNestedSelector", () => {
  test("returns true for pseudo-class selectors", () => {
    expect(isNestedSelector(":hover")).toBe(true);
    expect(isNestedSelector(":focus")).toBe(true);
    expect(isNestedSelector("::before")).toBe(true);
  });

  test("returns true for class selectors", () => {
    expect(isNestedSelector(".active")).toBe(true);
    expect(isNestedSelector(".dark")).toBe(true);
  });

  test("returns true for & selectors", () => {
    expect(isNestedSelector("& > li")).toBe(true);
    expect(isNestedSelector("& .child")).toBe(true);
  });

  test("returns true for attribute selectors", () => {
    expect(isNestedSelector('[type="text"]')).toBe(true);
    expect(isNestedSelector("[hidden]")).toBe(true);
  });

  test("returns false for regular properties", () => {
    expect(isNestedSelector("color")).toBe(false);
    expect(isNestedSelector("fontSize")).toBe(false);
    expect(isNestedSelector("--custom-prop")).toBe(false);
    expect(isNestedSelector("@--md")).toBe(false);
  });
});

// `stripEventHandlers` moved to ../src/utils/strip-events — see strip-events.test.ts.

// ─── Constants ──────────────────────────────────────────────────────────────

describe("VOID_ELEMENTS", () => {
  test("contains standard void elements", () => {
    expect(VOID_ELEMENTS.has("input")).toBe(true);
    expect(VOID_ELEMENTS.has("br")).toBe(true);
    expect(VOID_ELEMENTS.has("hr")).toBe(true);
    expect(VOID_ELEMENTS.has("img")).toBe(true);
    expect(VOID_ELEMENTS.has("meta")).toBe(true);
    expect(VOID_ELEMENTS.has("link")).toBe(true);
  });

  test("does not contain non-void elements", () => {
    expect(VOID_ELEMENTS.has("div")).toBe(false);
    expect(VOID_ELEMENTS.has("span")).toBe(false);
    expect(VOID_ELEMENTS.has("p")).toBe(false);
  });
});

describe("COMMON_SELECTORS", () => {
  test("includes common pseudo-classes", () => {
    expect(COMMON_SELECTORS).toContain(":hover");
    expect(COMMON_SELECTORS).toContain(":focus");
    expect(COMMON_SELECTORS).toContain(":active");
    expect(COMMON_SELECTORS).toContain("::before");
    expect(COMMON_SELECTORS).toContain("::after");
  });
});

// ─── No renderer registry ───────────────────────────────────────────────────

describe("no renderer registry", () => {
  test("store.ts exports no render function and no name-keyed registry", () => {
    for (const name of ["registerRenderer", "render", "renderOnly", "rendersInFlight"]) {
      expect(Object.keys(store)).not.toContain(name);
    }
  });
});

// ─── Debounced style commit ─────────────────────────────────────────────────

describe("debouncedStyleCommit", () => {
  test("creates a debounced function", () => {
    const fn = debouncedStyleCommit("test-prop", 100, () => {});
    expect(fn).toBeFunction();
  });

  test("cancelStyleDebounce does not throw for unknown prop", () => {
    cancelStyleDebounce("unknown-prop");
  });
});
