/**
 * The route locale `/__jx_resolve__` hands a class (server.md §3.2): the language the posting
 * document is served in, else the editor's working `$locale`, else none. A `ContentEntry` or
 * `ContentCollection` scopes a `{locale}` content type by it (site-architecture.md §13.3), so a
 * resolve without it drew every translation of a localized collection on a page that is in one.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import { handleResolve } from "../src/resolve";

let base = "";
/** A project declaring `en` (default, unprefixed) and `es`. */
let localized = "";
/** A project with no `i18n`. */
let plain = "";

/** Echoes what the class was constructed with: the route, and every config key it was handed. */
const ECHO_IMPL = `export class Echo {
  constructor(config) { this.config = config; }
  resolve() {
    return { keys: Object.keys(this.config).toSorted(), route: this.config._document.route };
  }
}
`;

function project(name: string, config: JsonObject): string {
  const root = join(base, name);
  mkdirSync(join(root, "pages", "es"), { recursive: true });
  writeFileSync(join(root, "project.json"), JSON.stringify(config));
  writeFileSync(
    join(root, "Echo.class.json"),
    JSON.stringify({ $implementation: "./echo.js", $prototype: "Class", title: "Echo" }),
  );
  writeFileSync(join(root, "echo.js"), ECHO_IMPL);
  return root;
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "jx-resolve-locale-"));
  localized = project("localized", {
    i18n: { defaultLocale: "en", locales: ["en", "es"], routing: "prefix-except-default" },
    name: "Localized",
  });
  plain = project("plain", { name: "Plain" });
});

afterAll(() => {
  rmSync(base, { force: true, recursive: true });
});

/** What the echo class answered: its status, and its JSON body (a problem on a refusal). */
interface Answer {
  status: number;
  body: JsonObject;
}

/** POST one resolve body to `/__jx_resolve__` with `root` and the active project. */
async function post(body: JsonObject, root: string, projectRoot: string): Promise<Answer> {
  const res = await handleResolve(
    new Request("http://localhost/__jx_resolve__", { body: JSON.stringify(body), method: "POST" }),
    root,
    projectRoot,
  );
  /* SAFETY: the echo class answers an object, and a refusal is an RFC 9457 problem object. */
  return { body: (await res.json()) as JsonObject, status: res.status };
}

/**
 * Resolve the echo class in `root`. A `$base` is a document path under the project, and the
 * relative `$src` is written from that document's directory, as a page names a class.
 */
function echo(root: string, extra: JsonObject = {}, document?: string): Promise<Answer> {
  const depth = document === undefined ? 0 : document.split("/").length - 1;
  const body: JsonObject = {
    $prototype: "Echo",
    $src: `./${"../".repeat(depth)}Echo.class.json`,
    ...(document !== undefined && { $base: `http://localhost/${document}` }),
    ...extra,
  };
  return post(body, root, root);
}

/** The route a 200 answered with. */
function routeOf(answer: Answer): JsonValue | undefined {
  expect(answer.status).toBe(200);
  return answer.body.route;
}

const ES = { _pathParams: {}, locale: "es" };
const UNSCOPED = { _pathParams: {} };

describe("the route locale /__jx_resolve__ constructs a class with", () => {
  test("is the language the $base document is served in", async () => {
    expect(routeOf(await echo(localized, {}, "pages/es/videos.json"))).toEqual(ES);
  });

  // Under `prefix-except-default`, an unprefixed page IS the default language's copy.
  test("is the default locale for an unprefixed page", async () => {
    expect(routeOf(await echo(localized, {}, "pages/videos.json"))).toEqual({
      _pathParams: {},
      locale: "en",
    });
  });

  test("reads the absolute-path base Studio's canvas sends", async () => {
    const document = join(localized, "pages", "es", "x.json").replace(/^\//, "");
    const answer = await post(
      {
        $base: `http://127.0.0.1:1//${document}`,
        $prototype: "Echo",
        $src: "../../Echo.class.json",
      },
      base,
      localized,
    );
    expect(routeOf(answer)).toEqual(ES);
  });

  test("falls back to $locale for a document whose path names no language", async () => {
    expect(routeOf(await echo(localized, { $locale: "es" }, "layouts/base.json"))).toEqual(ES);
    expect(routeOf(await echo(localized, { $locale: "es" }))).toEqual(ES);
  });

  test("compares $locale in its canonical form", async () => {
    expect(routeOf(await echo(localized, { $locale: "ES" }))).toEqual(ES);
  });

  // `pages/es/x.json` is served in Spanish whatever the editor last picked.
  test("takes the $base document's language over $locale", async () => {
    expect(routeOf(await echo(localized, { $locale: "en" }, "pages/es/videos.json"))).toEqual(ES);
  });

  test("is absent with neither, so the lookup is unscoped", async () => {
    expect(routeOf(await echo(localized, {}, "layouts/base.json"))).toEqual(UNSCOPED);
    expect(routeOf(await echo(plain, {}, "pages/es/videos.json"))).toEqual(UNSCOPED);
  });

  // A path outside the project says nothing about its locales, whatever its segments spell.
  test("ignores a $base document outside the project", async () => {
    const answer = await post(
      {
        $base: "http://localhost/es/page.json",
        $prototype: "Echo",
        $src: "../localized/Echo.class.json",
      },
      base,
      localized,
    );
    expect(routeOf(answer)).toEqual(UNSCOPED);
  });

  test("never hands $locale to the class constructor", async () => {
    const answer = await echo(localized, { $locale: "es", contentType: "videos" });
    expect(answer.status).toBe(200);
    expect(answer.body.keys).toEqual(["_document", "_project", "contentType"]);
  });
});

describe("a $locale /__jx_resolve__ refuses", () => {
  const refusals: { what: string; root: () => string; tag: JsonValue }[] = [
    { root: () => localized, tag: "fr", what: "an undeclared locale" },
    { root: () => localized, tag: "not a tag!", what: "a malformed tag" },
    { root: () => localized, tag: 7, what: "a non-string" },
    { root: () => plain, tag: "es", what: "any locale in a project with no i18n" },
  ];
  test.each(refusals)("$what", async ({ root, tag }) => {
    const answer = await echo(root(), { $locale: tag });
    expect(answer.status).toBe(400);
    expect(answer.body.detail).toBe(
      `$locale ${JSON.stringify(tag)} is not one of the project's declared locales`,
    );
  });

  // The cloud's resolver answers for an unresolvable `$src` first, so this host does too.
  test("only once its $src resolves", async () => {
    const res = await handleResolve(
      new Request("http://localhost/__jx_resolve__", {
        body: JSON.stringify({ $locale: "fr", $prototype: "Echo", $src: "@jx-none/x.class.json" }),
        method: "POST",
      }),
      localized,
      localized,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toStartWith('Cannot resolve $src "@jx-none/x.class.json"');
  });
});
