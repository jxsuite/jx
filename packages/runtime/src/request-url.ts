/**
 * The one rule for a `Request`'s URL (spec.md §11.1): `url` plus its `urlParams` as a query string.
 *
 * The interpreter calls {@link requestUrl}. The compiled targets inline a copy
 * (`requestUrlHelperSource` in `@jxsuite/compiler`) so a built module carries no runtime import,
 * and a compiler test holds that copy to this function by comparing their outputs.
 *
 * @docs framework/concepts/data-prototypes
 */
import { isNonNullObject, isString } from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";

/** A value a `Request`'s `url` or `urlParams` resolves to, `undefined` meaning "not ready". */
export type RequestUrlValue =
  | JsonValue
  | undefined
  | readonly RequestUrlValue[]
  | { readonly [key: string]: RequestUrlValue };

/**
 * Build the URL a `Request` fetches.
 *
 * @param {RequestUrlValue} url - The resolved `url`; anything but a non-empty string without
 *   "undefined" holds the fetch
 * @param {RequestUrlValue} params - A map of parameters (arrays repeat, `null` is left out), a
 *   query string, or `null` for none. An `undefined` params, or an `undefined` value in a map,
 *   holds the fetch
 * @returns {string | undefined} The URL to fetch, or `undefined` for "do not fetch"
 */
export function requestUrl(url: RequestUrlValue, params: RequestUrlValue): string | undefined {
  if (!isString(url) || url === "" || url.includes("undefined")) {
    return undefined;
  }
  if (params === undefined) {
    return undefined;
  }
  const query = new URLSearchParams();
  if (isString(params)) {
    for (const [k, v] of new URLSearchParams(params)) {
      query.append(k, v);
    }
  } else if (isNonNullObject(params)) {
    for (const [k, v] of Object.entries(params)) {
      for (const item of Array.isArray(v) ? v : [v]) {
        if (item === undefined) {
          return undefined;
        }
        if (item !== null) {
          query.append(k, String(item));
        }
      }
    }
  }
  const text = query.toString();
  if (text === "") {
    return url;
  }
  const hash = url.indexOf("#");
  const base = hash === -1 ? url : url.slice(0, hash);
  const fragment = hash === -1 ? "" : url.slice(hash);
  let joiner = "?";
  if (base.includes("?")) {
    joiner = base.endsWith("?") || base.endsWith("&") ? "" : "&";
  }
  return `${base}${joiner}${text}${fragment}`;
}
