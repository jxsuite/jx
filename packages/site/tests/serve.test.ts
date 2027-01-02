/**
 * The decision order a site origin answers with: file, then route, then the host's own lane, then
 * the project's own 404.
 *
 * Getting that order wrong is visible in both directions — a `pages/` document served as JSON
 * instead of rendered, or a `/favicon.svg` answered with someone's index page.
 */
import { describe, expect, test } from "bun:test";
import { serveSite, siteContext, siteHeaders } from "../src/serve.ts";
import type { AssetIO, ServeOptions, SiteContext, SiteTree } from "../src/serve.ts";
import type { SiteIO } from "../src/compose.ts";
import type { JsonValue } from "@jxsuite/schema/types";

const SHELL: ServeOptions = { shell: { base: "/", runtimeUrl: "/__jx_live__/runtime.js" } };
const PAGE = JSON.stringify({ children: ["Hello"], tagName: "main" });

/** One in-memory working tree. */
function tree(files: Record<string, string>): SiteTree {
  return {
    assets: {
      bytes: (path) =>
        Promise.resolve(path in files ? new TextEncoder().encode(files[path]) : null),
    },
    io: { paths: () => Object.keys(files), read: (path) => Promise.resolve(files[path] ?? null) },
  };
}

async function serve(files: Record<string, string>, pathname: string, options = SHELL) {
  const { io, assets } = tree(files);
  return serveSite(pathname, io, assets, await siteContext(io), options);
}

describe("siteHeaders", () => {
  test("a composed page is never cached — it is not revalidatable", () => {
    expect(siteHeaders("text/html")["Cache-Control"]).toBe("private, no-store");
  });

  test("a working copy is never indexed", () => {
    expect(siteHeaders("text/html")["X-Robots-Tag"]).toBe("noindex, nofollow");
  });

  test("the declared type is the served type, and sniffing is off", () => {
    const headers = siteHeaders("image/png");
    expect(headers["Content-Type"]).toBe("image/png");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Referrer-Policy"]).toBe("same-origin");
  });
});

describe("serveSite", () => {
  test("a file the tree really has beats a route", async () => {
    const res = await serve({ "public/robots.txt": "User-agent: *" }, "/robots.txt");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe("User-agent: *");
  });

  test("a page route renders the shell", async () => {
    const res = await serve({ "pages/index.json": PAGE }, "/");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toContain('id="jx-page-document"');
  });

  test("a page URL with the trailing slash build.trailingSlash writes renders", async () => {
    const res = await serve({ "pages/blog/hello.json": PAGE }, "/blog/hello/");
    expect(res.status).toBe(200);
  });

  test("a component the runtime asks for is served at its own project path", async () => {
    const res = await serve({ "components/card.json": "{}" }, "/components/card.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
  });

  test("the project's own 404 page is served, at 404", async () => {
    const res = await serve(
      { "pages/404.json": JSON.stringify({ children: ["Nothing here"], tagName: "main" }) },
      "/nope",
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toContain("Nothing here");
  });

  test("a project with no 404 page gets a plain one", async () => {
    const res = await serve({ "pages/index.json": PAGE }, "/nope");
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  });

  test("a path that is not one 404s without reading anything", async () => {
    const res = await serve({ "pages/index.json": PAGE }, "/../secrets");
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  });

  test("project.json is not servable, even though the composer reads it", async () => {
    const res = await serve({ "project.json": '{"name":"Acme"}' }, "/project.json");
    expect(res.status).toBe(404);
  });

  test("a compose failure is a page naming the reason, not an opaque 500", async () => {
    const res = await serve(
      {
        "pages/index.json": JSON.stringify({ $layout: "./layouts/gone.json", tagName: "main" }),
      },
      "/",
    );
    expect(res.status).toBe(500);
    expect(await res.text()).toContain("Layout not found: ./layouts/gone.json");
  });

  test("a host's mediaType answer types a file ahead of the table", async () => {
    const res = await serve({ "public/a.png": "x" }, "/a.png", {
      ...SHELL,
      mediaType: () => Promise.resolve("image/x-special"),
    });
    expect(res.headers.get("Content-Type")).toBe("image/x-special");
  });

  test("a host answering null keeps the table's type", async () => {
    const res = await serve({ "public/a.png": "x" }, "/a.png", {
      ...SHELL,
      mediaType: () => Promise.resolve(null),
    });
    expect(res.headers.get("Content-Type")).toBe("image/png");
  });

  test("the host's fallback runs after routes and before the 404", async () => {
    const seen: string[] = [];
    const res = await serve({ "pages/index.json": PAGE }, "/node_modules/x/index.js", {
      ...SHELL,
      fallback: (requestPath) => {
        seen.push(requestPath);
        return Promise.resolve(new Response("bundled", { status: 200 }));
      },
    });
    expect(seen).toEqual(["node_modules/x/index.js"]);
    expect(await res.text()).toBe("bundled");
  });

  test("a fallback that declines still reaches the project's own 404", async () => {
    const res = await serve(
      { "pages/404.json": JSON.stringify({ children: ["Nope"], tagName: "main" }) },
      "/missing",
      { ...SHELL, fallback: () => Promise.resolve(null) },
    );
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("Nope");
  });

  test("a route wins over the fallback — the fallback is not consulted at all", async () => {
    let called = false;
    await serve({ "pages/index.json": PAGE }, "/", {
      ...SHELL,
      fallback: () => {
        called = true;
        return Promise.resolve(null);
      },
    });
    expect(called).toBe(false);
  });

  test("a non-ComposeError from the tree is not swallowed", async () => {
    const io: SiteIO = {
      paths: () => ["pages/index.json"],
      read: (path) => {
        if (path === "pages/index.json") {
          return Promise.reject(new TypeError("disk on fire"));
        }
        return Promise.resolve(null);
      },
    };
    const assets: AssetIO = { bytes: () => Promise.resolve(null) };
    const seeded = await siteContext(tree({ "pages/index.json": PAGE }).io);
    const withRoutes: SiteContext = { config: {}, routes: seeded.routes };
    // oxlint-disable-next-line typescript/await-thenable -- bun test .rejects is typed `void` but returns a real Promise; the await is required.
    await expect(serveSite("/", io, assets, withRoutes, SHELL)).rejects.toThrow("disk on fire");
  });
});

describe("a document with modules of its own, on a site origin", () => {
  const CLIENT = {
    attributes: { type: "module" },
    tagName: "script",
    textContent: "export function bump() {}",
  };
  const SERVER = {
    attributes: { type: "module" },
    tagName: "script",
    textContent: "export const secret = 1;",
    timing: "server",
  };
  const SCRIPTED = {
    children: [CLIENT, SERVER, { tagName: "p", textContent: "Count" }],
    state: { bump: { $prototype: "Function", $src: "#client" } },
    tagName: "x-counter",
  };

  test("is served without its server module, and otherwise as it is", async () => {
    const response = await serve(
      { "components/x-counter.json": JSON.stringify(SCRIPTED) },
      "/components/x-counter.json",
    );
    expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    const text = await response.text();
    expect(text).not.toContain("secret");
    expect(JSON.parse(text)).toEqual({
      ...SCRIPTED,
      children: [CLIENT, { tagName: "p", textContent: "Count" }],
    });
  });

  test("written as .jxn is served without its server module too", async () => {
    const jxn = [
      "x-counter {",
      '    script type=module "export function bump() {}"',
      '    script type=module timing=server "export const secret = 1;"',
      "}",
      "",
    ].join("\n");
    const response = await serve({ "components/x-counter.jxn": jxn }, "/components/x-counter.jxn");
    const text = await response.text();
    expect(text).not.toContain("secret");
    expect(JSON.parse(text)).toEqual({ children: [CLIENT], tagName: "x-counter" });
  });

  test("with only a client module is the bytes the tree has", async () => {
    const authored = JSON.stringify(
      {
        children: [
          { attributes: { type: "module" }, tagName: "script", textContent: "export const a = 1;" },
        ],
        state: { a: { timing: "compiler", value: 1 } },
      },
      null,
      4,
    );
    const response = await serve({ "components/a.json": authored }, "/components/a.json");
    expect(await response.text()).toBe(authored);
  });

  test("a page's shell carries neither module, and names the page's own", async () => {
    const response = await serve({ "pages/index.json": JSON.stringify(SCRIPTED) }, "/");
    const html = await response.text();
    expect(html).not.toContain("secret");
    expect(html).not.toContain("export function bump");
    expect(html).toContain('"$src":"jx-script:pages/index.json#client"');
  });

  test("a file that only mentions the key is served as the bytes it is", async () => {
    for (const authored of ['["timing"]', '{ "timing": ', '{"note":"timing","timing":null}']) {
      const response = await serve({ "data/odd.json": authored }, "/data/odd.json");
      expect(await response.text()).toBe(authored);
    }
  });
});

describe("a .jxn file on a site origin", () => {
  test("is answered as JSON, so a reader never needs a parser", async () => {
    const response = await serve({ "components/x-a.jxn": 'x-a "hi"' }, "/components/x-a.jxn");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/json;charset=utf-8");
    expect(await response.json()).toEqual({ tagName: "x-a", textContent: "hi" });
  });

  test("that does not read is the author's to fix, and says why", async () => {
    const response = await serve({ "components/x-a.jxn": "a\nb" }, "/components/x-a.jxn");
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("components/x-a.jxn: ");
  });

  test("a .jxn page renders as a page", async () => {
    const response = await serve({ "pages/index.jxn": 'main "Hello"' }, "/");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Hello");
  });
});

describe("a host that resolves build-time state itself", () => {
  const LAYOUT = JSON.stringify({
    children: [{ children: [], tagName: "slot" }],
    state: {
      ui: { $prototype: "ContentEntry", contentType: "ui", id: "site", timing: "compiler" },
    },
    tagName: "div",
  });
  const PROJECT = JSON.stringify({
    defaults: { layout: "./layouts/base.json" },
    i18n: { defaultLocale: "en", locales: ["en", "es"], routing: "prefix" },
  });
  const files = {
    "layouts/base.json": LAYOUT,
    "pages/404.json": JSON.stringify({ tagName: "main" }),
    "pages/es/stories/[slug].json": JSON.stringify({
      state: { entry: { $prototype: "ContentEntry", contentType: "stories" } },
      tagName: "main",
    }),
    "project.json": PROJECT,
  };
  /** The composed document the shell carries, as the runtime will parse it. */
  const documentOf = async (res: Response): Promise<JsonValue> => {
    const html = await res.text();
    return JSON.parse(html.split('id="jx-page-document">')[1]!.split("</script>")[0]!);
  };

  test("the page is shelled with the values, for the layout's entries and the page's alike", async () => {
    const asked: unknown[] = [];
    const res = await serve(files, "/es/stories/hola/", {
      ...SHELL,
      resolveEntry: (entry, context) => {
        asked.push([entry.contentType, context.route]);
        return Promise.resolve({ value: { data: { kind: String(entry.contentType) } } });
      },
    });
    expect(res.status).toBe(200);
    const doc = await documentOf(res);
    expect(doc).toHaveProperty(["state", "ui"], { data: { kind: "ui" } });
    expect(doc).toHaveProperty(["state", "entry"], { data: { kind: "stories" } });
    // The route a build hands the class: its parameters, its source, its URL and its language.
    expect(asked).toContainEqual([
      "stories",
      {
        _pathParams: { slug: "hola" },
        locale: "es",
        sourcePath: "pages/es/stories/[slug].json",
        urlPattern: "/es/stories/hola",
      },
    ]);
  });

  test("an entry the host cannot resolve is named on the page, at 500", async () => {
    const res = await serve(files, "/es/stories/hola/", {
      ...SHELL,
      resolveEntry: () => Promise.reject(new Error("content/ui/es/site.json is missing")),
    });
    expect(res.status).toBe(500);
    const html = await res.text();
    expect(html).toContain("This page could not be rendered");
    expect(html).toContain('State entry "ui" ($prototype "ContentEntry"): content/ui/es/site.json');
  });

  /* A content entry's body is only in state once the host has resolved it, after composition. */
  test("a component a baked entry's body names is registered", async () => {
    const res = await serve(
      {
        "components/x-note.json": JSON.stringify({ tagName: "x-note" }),
        "pages/index.json": JSON.stringify({
          children: "${state.post.$children}",
          state: { post: { $prototype: "ContentEntry", contentType: "posts", id: "a" } },
          tagName: "main",
        }),
      },
      "/",
      {
        ...SHELL,
        resolveEntry: () => Promise.resolve({ value: { $children: [{ tagName: "x-note" }] } }),
      },
    );
    const html = await res.text();
    const doc = JSON.parse(html.split('id="jx-page-document">')[1]!.split("</script>")[0]!);
    expect(doc.$elements).toEqual([{ $ref: "./components/x-note.json" }]);
  });

  test("the project's 404 is baked too, since it is composed through the same layout", async () => {
    const res = await serve(files, "/nowhere", {
      ...SHELL,
      resolveEntry: () => Promise.resolve({ value: { data: { brand: "Acme" } } }),
    });
    expect(res.status).toBe(404);
    const doc = await documentOf(res);
    expect(doc).toHaveProperty(["state", "ui"], { data: { brand: "Acme" } });
  });

  test("with no resolver the entries reach the runtime as written, as they always have", async () => {
    const doc = await documentOf(await serve(files, "/es/stories/hola/"));
    expect(doc).toHaveProperty(["state", "ui"], {
      $prototype: "ContentEntry",
      contentType: "ui",
      id: "site",
      timing: "compiler",
    });
  });
});
