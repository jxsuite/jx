/**
 * Build-time-request.ts — the `$prototype: "Request"` entry a site build fetches once (spec.md
 * §11.3)
 *
 * A `Request` at `timing: "compiler"` is the one built-in with a build-time value: the build sends
 * the request the interpreter would send (the same method, headers and body), and its parsed JSON
 * response becomes the entry's value, baked into the page. Anything the build cannot answer fails
 * the build, naming the entry, because a page bound to nothing while the build reports success is
 * the failure this exists to prevent.
 *
 * Identical requests share one fetch per build, so a layout read by a hundred pages is one call to
 * the API it names, and a rate-limited endpoint is not hammered once per page.
 *
 * @module build-time-request
 * @docs framework/concepts/timing
 */

import { isRef, isString, isTemplateString } from "@jxsuite/schema/guards";
import type { JsonValue, JxPrototypeDef } from "@jxsuite/schema/types";
import { requestUrl } from '@jxsuite/runtime/request-url';
import type { RequestUrlValue } from '@jxsuite/runtime/request-url';
import type { JxScope, JxScopeValue } from "@jxsuite/runtime/types";
import { resolveRefValue, resolveStaticValue } from "../shared.ts";

/** How long a build waits for a `Request`'s answer before it fails the build. */
export const BUILD_REQUEST_TIMEOUT_MS = 30_000;

/** The promises of the requests one build has started, keyed by {@link buildRequest}'s `key`. */
export type BuildRequestCache = Map<string, Promise<JsonValue>>;

/** A `Request` entry resolved to what the build sends for it. */
export interface BuildRequest {
  /** The absolute URL the build fetches. */
  url: string;
  /** The `fetch` options, as the interpreter would pass them. */
  init: RequestInit;
  /** Identifies the request: two entries with the same key are the same fetch. */
  key: string;
}

/**
 * The request a build sends for a `Request` entry, evaluated against the build-time scope.
 *
 * @param def - A `$prototype: "Request"` entry
 * @param scope - The build-time scope a `url` template reads (`$site`, `$page`, constants)
 * @returns The URL, the fetch options and the cache key
 * @throws {Error} When the entry is `manual`, its `url` or `urlParams` does not resolve, or the
 *   result is not an absolute `http:` or `https:` URL
 */
export function buildRequest(def: JxPrototypeDef, scope: JxScope | null): BuildRequest {
  const { body: rawBody, headers, manual, method = "GET" } = def;
  if (manual) {
    throw new Error("a manual Request has no build-time value");
  }
  const url = resolveUrl(def, scope);
  let protocol: string;
  try {
    ({ protocol } = new URL(url));
  } catch {
    protocol = "";
  }
  if (protocol !== "http:" && protocol !== "https:") {
    throw new Error(
      `a build-time Request needs an absolute http(s) URL, got ${JSON.stringify(url)}`,
    );
  }
  // The interpreter sends an object body as JSON and any other truthy body as it is.
  const body = rawBody ? (isString(rawBody) ? rawBody : JSON.stringify(rawBody)) : undefined;
  const init: RequestInit = {
    method,
    ...(headers && { headers }),
    ...(body !== undefined && { body }),
  };
  return { init, key: JSON.stringify([method, url, headers ?? null, body ?? null]), url };
}

/**
 * The URL a `Request` names, its `url` and `urlParams` read against the build-time scope and joined
 * by the interpreter's own rule (spec.md §11.1). A template or `$ref` that reads a runtime-only
 * value, or that still reads `undefined`, does not resolve at build time.
 */
function resolveUrl(def: JxPrototypeDef, scope: JxScope | null): string {
  const { url: raw, urlParams } = def;
  let params: RequestUrlValue = null;
  if (isRef(urlParams)) {
    params = scope ? asUrlValue(resolveRefValue(urlParams.$ref, scope)) : undefined;
  } else if (urlParams !== undefined) {
    params = Object.fromEntries(
      Object.entries(urlParams).map(([name, value]) => {
        const resolved = asUrlValue(resolveStaticValue(value, scope));
        // A template that throws evaluates to `null`, which would leave the parameter out: it has
        // Not resolved, so it holds the request as an `undefined` value does.
        return [name, resolved === null && isTemplateString(value) ? undefined : resolved];
      }),
    );
  }
  const url = requestUrl(asUrlValue(resolveStaticValue(raw, scope)), params);
  if (url === undefined) {
    throw new Error(`Request url ${JSON.stringify(raw ?? null)} does not resolve at build time`);
  }
  return url;
}

/** A value read from the build-time scope, as {@link requestUrl} takes it. */
function asUrlValue(value: JxScopeValue): RequestUrlValue {
  /* SAFETY: a build-time scope holds JSON values, the class results the resolver assigned and the
     `$site`/`$page` context; `requestUrl` reads only strings, arrays, maps and `undefined`, and
     sends any other value as its text, as the interpreter does. */
  return value as RequestUrlValue;
}

/**
 * Fetches a `Request` entry once per build and returns its parsed JSON response.
 *
 * Every caller gets its own structured copy of the response: the resolver writes a `timing` marker
 * onto an object value, and one page's state must not share an object with another's.
 *
 * @param def - A `$prototype: "Request"` entry
 * @param scope - The build-time scope its `url` template is evaluated against
 * @param options.cache - Shares the fetch between identical requests in one build (rejections too)
 * @param options.timeoutMs - How long to wait for the answer (default
 *   {@link BUILD_REQUEST_TIMEOUT_MS})
 * @returns The response body as JSON
 * @throws {Error} When the request cannot be built, the answer is not 2xx, the body is not JSON, or
 *   no answer arrives within the timeout
 */
export async function fetchAtBuildTime(
  def: JxPrototypeDef,
  scope: JxScope | null,
  options: { cache?: BuildRequestCache | undefined; timeoutMs?: number | undefined } = {},
): Promise<JsonValue> {
  const { init, key, url } = buildRequest(def, scope);
  const timeoutMs = options.timeoutMs ?? BUILD_REQUEST_TIMEOUT_MS;
  const cached = options.cache?.get(key);
  const pending = cached ?? request(url, init, timeoutMs);
  if (cached === undefined) {
    options.cache?.set(key, pending);
  }
  return structuredClone(await pending);
}

/** One fetch, failing on a non-2xx answer, a body that is not JSON, or the timeout. */
async function request(url: string, init: RequestInit, timeoutMs: number): Promise<JsonValue> {
  const timeout = new Error(`no response within ${timeoutMs / 1000} s`);
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw error instanceof DOMException && error.name === "TimeoutError" ? timeout : error;
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`.trimEnd());
  }
  // Reading the body and parsing it fail for different reasons, and each keeps its own message.
  // A connection dropped mid-body fails as itself; only a body that does not parse is "not JSON".
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw error instanceof DOMException && error.name === "TimeoutError" ? timeout : error;
  }
  try {
    /* SAFETY: `JSON.parse` accepted the text, so the value is JSON, which is what JsonValue names. */
    return JSON.parse(text) as JsonValue;
  } catch {
    throw new Error("response is not JSON");
  }
}
