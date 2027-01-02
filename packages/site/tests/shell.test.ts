/**
 * The document a composed page is served as.
 *
 * Two properties here are load-bearing rather than cosmetic: no value inside the document can close
 * the JSON block, and `base` is always stated. Without the second, a page at `/blog/hello/`
 * resolves every relative `$ref` two directories too deep.
 */
import { describe, expect, test } from "bun:test";
import { pageShell, problemShell } from "../src/shell.ts";
import type { ComposedPage } from "../src/compose.ts";
import type { ShellOptions } from "../src/shell.ts";
import type { JxDocument } from "@jxsuite/schema/types";

const BASIC: ShellOptions = { base: "/", runtimeUrl: "/__jx_live__/runtime.js" };

const DEFAULT_DOC: JxDocument = { children: ["Hi"], tagName: "main" };

function page(doc: JxDocument = DEFAULT_DOC): ComposedPage {
  return {
    dir: "ltr",
    doc,
    head: [],
    lang: "en",
    route: { _pathParams: {}, sourcePath: "pages/index.json", urlPattern: "/" },
  };
}

/** The payload as the browser would see it, between the JSON block's own tags. */
function payloadOf(html: string): string {
  return html.split('id="jx-page-document">')[1]!.split("</script>")[0]!;
}

describe("pageShell", () => {
  test("declares the document's language and direction", () => {
    const html = pageShell({ ...page(), dir: "rtl", lang: "ar" }, BASIC);
    expect(html).toContain('<html lang="ar" dir="rtl">');
  });

  test("an attribute value carrying a quote cannot break out of its attribute", () => {
    const html = pageShell({ ...page(), lang: '"><script>x' }, BASIC);
    expect(html).not.toContain('lang=""><script>');
    expect(html).toContain("&quot;&gt;&lt;script&gt;x");
  });

  test("NO value inside the document can close the JSON block", () => {
    const html = pageShell(page({ children: ["</script><img onerror=alert(1)>"] }), BASIC);
    const payload = payloadOf(html);
    expect(payload).not.toContain("<");
    expect(JSON.parse(payload).children[0]).toBe("</script><img onerror=alert(1)>");
  });

  test("the base is always stated, because the runtime cannot infer one from an object", () => {
    expect(pageShell(page(), BASIC)).toContain('{ base: "/" }');
  });

  test("a host serving under a prefix says so", () => {
    expect(pageShell(page(), { ...BASIC, base: "/preview/" })).toContain('{ base: "/preview/" }');
  });

  test("the runtime is imported from the URL the host named", () => {
    expect(pageShell(page(), { ...BASIC, runtimeUrl: "/_jx/runtime.js" })).toContain(
      'from "/_jx/runtime.js"',
    );
  });

  test("scroll restoration is turned off before first paint", () => {
    // Inline classic script, not a module: a deferred module would let the browser restore
    // Against a body a client-rendered page has not filled, leaving the reader at the top.
    const html = pageShell(page(), BASIC);
    const head = html.split("</head>")[0]!;
    expect(head).toContain('history.scrollRestoration = "manual"');
  });

  test("no stylesheet, no client and no token unless the host asks for them", () => {
    const html = pageShell(page(), BASIC);
    expect(html).not.toContain('<link rel="stylesheet"');
    expect(html).not.toContain("setResolveToken");
    expect(html).not.toContain('<script type="module" src=');
  });

  test("a site stylesheet is linked when the host emits one", () => {
    expect(pageShell(page(), { ...BASIC, styleUrl: "/__jx_live__/site.css" })).toContain(
      '<link rel="stylesheet" href="/__jx_live__/site.css">',
    );
  });

  test("a client module is appended after the render, not before it", () => {
    const html = pageShell(page(), { ...BASIC, clientScriptUrl: "/__jx_live__/client.js" });
    expect(html.indexOf("await Jx(")).toBeLessThan(html.indexOf("client.js"));
  });

  test("a resolve token is imported and set before the render", () => {
    const html = pageShell(page(), { ...BASIC, resolveToken: "tok-123" });
    expect(html).toContain("import { Jx, setResolveToken }");
    expect(html).toContain('setResolveToken("tok-123");');
    expect(html.indexOf("setResolveToken(")).toBeLessThan(html.indexOf("await Jx("));
  });

  test("a localized page sets its locale for the resolve proxy before the render", () => {
    const html = pageShell({ ...page(), locale: "es" }, { ...BASIC, resolveToken: "tok" });
    expect(html).toContain("import { Jx, setResolveToken, setResolveLocale }");
    expect(html).toContain('setResolveLocale("es");');
    expect(html.indexOf("setResolveLocale(")).toBeLessThan(html.indexOf("await Jx("));
  });

  // With no resolver there is no proxy to post a locale to; with no locale there is nothing to set.
  test("no locale setter without a resolver, or without a locale", () => {
    expect(pageShell({ ...page(), locale: "es" }, BASIC)).not.toContain("setResolveLocale");
    expect(pageShell(page(), { ...BASIC, resolveToken: "tok" })).not.toContain("setResolveLocale");
  });

  test("no eraser loader unless the host serves an eraser", () => {
    expect(pageShell(page(), BASIC)).not.toContain("setBodyEraserLoader");
  });

  test("an eraser URL becomes a loader set before the render, fetched only on demand", () => {
    const html = pageShell(page(), {
      ...BASIC,
      eraserUrl: "/__jx_live__/eraser.js",
      resolveToken: "tok",
    });
    expect(html).toContain("import { Jx, setResolveToken, setBodyEraserLoader }");
    expect(html).toContain('setBodyEraserLoader(() => import("/__jx_live__/eraser.js"));');
    expect(html.indexOf("setBodyEraserLoader(")).toBeLessThan(html.indexOf("await Jx("));
    expect(html).not.toContain('<script type="module" src="/__jx_live__/eraser.js"');
  });

  test("a token carrying a quote cannot break out of the module script", () => {
    const html = pageShell(page(), { ...BASIC, resolveToken: '");alert(1);//' });
    expect(html).toContain(String.raw`setResolveToken("\");alert(1);//");`);
  });

  test("the merged head is rendered server-side", () => {
    const html = pageShell(
      {
        ...page(),
        head: [{ attributes: { content: "hi", name: "description" }, tagName: "meta" }],
      },
      BASIC,
    );
    expect(html.split("</head>")[0]).toContain('name="description"');
  });
});

describe("pageShell — project formulas for components (spec.md §13.4)", () => {
  const double = {
    $description: "</script>",
    $expression: { operator: "*", target: { $ref: "$args/n" }, value: 2 },
    parameters: ["n"],
  };

  test("a page with none imports and sets nothing", () => {
    const html = pageShell(page(), BASIC);
    expect(html).not.toContain("setProjectFormulas");
    expect(html).not.toContain("jx-project-formulas");
  });

  test("they travel in a JSON block of their own and are set before the render", () => {
    const html = pageShell({ ...page(), formulas: { double } }, BASIC);
    expect(html).toContain("import { Jx, setProjectFormulas }");
    const payload = html.split('id="jx-project-formulas">')[1]!.split("</script>")[0]!;
    expect(payload).not.toContain("<");
    expect(JSON.parse(payload)).toEqual({ double });
    expect(html.indexOf("setProjectFormulas(JSON.parse(")).toBeLessThan(html.indexOf("await Jx("));
  });
});

describe("pageShell — the project's shadow default (spec.md §16.6)", () => {
  test("a project shadow default is set before the render", () => {
    const html = pageShell({ ...page(), shadow: "closed" }, BASIC);
    expect(html).toContain("import { Jx, setShadowDefault }");
    const at = html.indexOf('setShadowDefault("closed");');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(html.indexOf("await Jx("));
  });

  test("no default, no call", () => {
    expect(pageShell(page(), BASIC)).not.toContain("setShadowDefault");
  });
});

describe("problemShell", () => {
  test("names the reason the page could not render", () => {
    expect(problemShell("Layout not found: ./layouts/base.json")).toContain(
      "Layout not found: ./layouts/base.json",
    );
  });

  test("a message carrying markup is escaped rather than rendered", () => {
    const html = problemShell("<img src=x onerror=alert(1)>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});

describe("a templated page title", () => {
  const templated: ComposedPage = { ...page(), titleTemplate: "${state.post.title} </script>" };

  test("is written to the tab once the page has its state", () => {
    const html = pageShell(templated, BASIC);
    expect(html).toContain("bindDocumentTitle");
    expect(html).toContain("const scope = await Jx(");
    // The template is data inside the script, so it cannot close it.
    expect(html).not.toContain("} </script>");
  });

  test("a plain title adds nothing to the boot script", () => {
    expect(pageShell(page(), BASIC)).not.toContain("bindDocumentTitle");
  });
});
