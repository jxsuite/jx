import { describe, expect, test } from "bun:test";
import { requestUrl } from "../src/request-url.ts";

describe("requestUrl", () => {
  test("returns url unchanged for null, an empty map and an empty string", () => {
    expect(requestUrl("/a", null)).toBe("/a");
    expect(requestUrl("/a", {})).toBe("/a");
    expect(requestUrl("/a", "")).toBe("/a");
    expect(requestUrl("/a", { x: null })).toBe("/a");
    expect(requestUrl("/a", 3)).toBe("/a");
  });

  test("holds for an unusable url", () => {
    for (const url of [undefined, "", 42, {}, "/u/undefined"]) {
      expect(requestUrl(url, null)).toBeUndefined();
    }
  });

  test("holds for undefined params or an undefined value", () => {
    // oxlint-disable-next-line unicorn/no-useless-undefined -- `undefined` is the input under test
    expect(requestUrl("/a", undefined)).toBeUndefined();
    expect(requestUrl("/a", { a: undefined })).toBeUndefined();
    expect(requestUrl("/a", { a: ["x", undefined] })).toBeUndefined();
  });

  test("appends with ?, & or nothing, before a fragment", () => {
    const p = { k: "v" };
    expect(requestUrl("/a", p)).toBe("/a?k=v");
    expect(requestUrl("/a?x=1", p)).toBe("/a?x=1&k=v");
    expect(requestUrl("/a?", p)).toBe("/a?k=v");
    expect(requestUrl("/a?x=1&", p)).toBe("/a?x=1&k=v");
    expect(requestUrl("/a#top", p)).toBe("/a?k=v#top");
  });

  test("encodes as URLSearchParams does", () => {
    expect(requestUrl("/a", { q: "a b&c=d#e", ü: "✓" })).toBe(
      "/a?q=a+b%26c%3Dd%23e&%C3%BC=%E2%9C%93",
    );
  });

  test("arrays repeat, scalars are their text, key order holds", () => {
    expect(requestUrl("/a", { t: ["a", "b"], n: 0, f: false })).toBe("/a?t=a&t=b&n=0&f=false");
    expect(requestUrl("/a", { t: ["a", null, "b"] })).toBe("/a?t=a&t=b");
  });

  test("a string is a query string, with or without its ?", () => {
    expect(requestUrl("/a", "?a=1&b=2")).toBe("/a?a=1&b=2");
    expect(requestUrl("/a", "a=1&b=2")).toBe("/a?a=1&b=2");
  });

  test("a name url already carries is repeated", () => {
    expect(requestUrl("/a?k=1", { k: 2 })).toBe("/a?k=1&k=2");
  });
});
