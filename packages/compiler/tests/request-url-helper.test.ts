/**
 * The URL builder a generated module inlines is a copy of the runtime's `requestUrl`. Two copies of
 * a rule drift without either half's tests noticing, so the emitted source is evaluated and its
 * output compared with the runtime's over a corpus (spec.md §11.1).
 */

import { describe, expect, test } from "bun:test";
import { requestUrl } from "@jxsuite/runtime";
import type { RequestUrlValue } from "@jxsuite/runtime/request-url";
import { REQUEST_URL_HELPER, requestUrlHelperSource } from "../src/shared.ts";

type Helper = (u: RequestUrlValue, p: RequestUrlValue) => string | undefined;

/* SAFETY: the emitted source declares exactly one function, `__jxRequestUrl(u, p)`, and returns it. */
// oxlint-disable-next-line no-new-func -- evaluating the emitted artefact IS the assertion here.
const helper = new Function(
  `${requestUrlHelperSource()}\nreturn ${REQUEST_URL_HELPER};`,
)() as Helper;

const URLS: RequestUrlValue[] = [
  "/a",
  "/a?x=1",
  "/a?",
  "/a?x=1&",
  "/a#h",
  "/a?x=1#h",
  "",
  "/undefined",
  undefined,
  7,
];
const PARAMS: RequestUrlValue[] = [
  null,
  undefined,
  {},
  { k: "v" },
  { k: null },
  { k: undefined },
  { k: ["a", null, "b"] },
  { k: ["a", undefined] },
  { b: true, n: 0, "sp ace": "a&b" },
  "?a=1",
  "",
  3,
];

describe("the inlined Request URL helper", () => {
  test("agrees with requestUrl", () => {
    for (const u of URLS) {
      for (const p of PARAMS) {
        expect(helper(u, p)).toEqual(requestUrl(u, p));
      }
    }
  });

  test("is plain ES2020 with no import", () => {
    const src = requestUrlHelperSource();
    expect(src).not.toMatch(/\bimport\b|\brequire\b|\beval\b|new Function/);
  });
});
