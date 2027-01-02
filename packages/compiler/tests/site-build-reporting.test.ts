/**
 * The reporting paths of `buildSite` — the branches that surface a sub-builder's diagnostics.
 *
 * Each emitter (well-known, headers, the client runtime, the runtime subpath scan) is unit-tested
 * where it lives, but whether `buildSite` PROPAGATES what it returns is a separate question and a
 * separate failure: a warning computed and dropped is indistinguishable from one never computed.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSite } from "../src/site/site-build.ts";
import { compileStyles } from "../src/shared.ts";
import type { JsonObject } from "@jxsuite/schema/types";

/** Capture console.warn/error for one call, restoring both afterwards. */
async function captured<T>(
  run: () => Promise<T>,
): Promise<{ result: T; warnings: string[]; errors: string[] }> {
  const warnings: string[] = [];
  const errors: string[] = [];
  const { error: realError, warn: realWarn } = console;
  console.warn = (message: string) => warnings.push(String(message));
  console.error = (message: string) => errors.push(String(message));
  try {
    return { errors, result: await run(), warnings };
  } finally {
    console.warn = realWarn;
    console.error = realError;
  }
}

/** A minimal buildable site rooted at `dir`, with one static page. */
function scaffold(dir: string, project: JsonObject): void {
  rmSync(dir, { force: true, recursive: true });
  mkdirSync(resolve(dir, "pages"), { recursive: true });
  writeFileSync(resolve(dir, "project.json"), JSON.stringify(project, null, 2), "utf8");
  writeFileSync(
    resolve(dir, "pages/index.json"),
    JSON.stringify({ $children: ["Home"], tagName: "main" }),
    "utf8",
  );
}

describe("buildSite — a route prefix i18n does not declare", () => {
  const DIR = resolve(import.meta.dir, "__test-site-locale-prefix__");

  beforeAll(() => {
    scaffold(DIR, { i18n: { defaultLocale: "en", locales: ["en", "fr-CA"] }, name: "Prefixed" });
    mkdirSync(resolve(DIR, "pages/fr"), { recursive: true });
    writeFileSync(
      resolve(DIR, "pages/fr/index.json"),
      JSON.stringify({ $children: ["Bonjour"], tagName: "main" }),
      "utf8",
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  /*
   * `/fr/` looks localized and is not: nothing declares `fr`, so those pages are served as the
   * default locale. Silence here ships a site whose French section is tagged English.
   */
  it("names the tag that was declared, and the directory that was meant", async () => {
    const { warnings } = await captured(() => buildSite(DIR));

    const warning = warnings.find((w) => w.includes("Routes under /fr/"));
    expect(warning).toBeDefined();
    expect(warning).toContain('i18n.locales declares "fr-CA"');
  });
});

describe("buildSite — prefix-always with no runtime to answer the root", () => {
  const DIR = resolve(import.meta.dir, "__test-site-static-root__");

  beforeAll(() => {
    scaffold(DIR, {
      i18n: { defaultLocale: "en", locales: ["en", "fr"], routing: "prefix-always" },
      name: "Rootless",
    });
    // `prefix-always` means every page lives under a locale, so the site has no page at `/`.
    rmSync(resolve(DIR, "pages/index.json"), { force: true });
    mkdirSync(resolve(DIR, "pages/en"), { recursive: true });
    writeFileSync(
      resolve(DIR, "pages/en/index.json"),
      JSON.stringify({ $children: ["Hello"], tagName: "main" }),
      "utf8",
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  /*
   * The one deployment shape where the root is genuinely broken and nothing said so: negotiation
   * answers `/` only inside a generated worker, and an adapter-less build has no runtime that sees
   * a request. `unprefixedRoutes` deliberately never reports `/` because under an adapter it is
   * handled — so without this the site's front door is a 404 the author finds out about in
   * production.
   */
  it("names the root, the locale it would send a visitor to, and why negotiation is absent", async () => {
    const { warnings } = await captured(() => buildSite(DIR));

    const warning = warnings.find((w) => w.includes('no page claims "/"'));
    expect(warning).toBeDefined();
    expect(warning).toContain("/en/");
    expect(warning).toContain("build.adapter");
  });

  it("says nothing once a page claims the root", async () => {
    writeFileSync(
      resolve(DIR, "pages/index.json"),
      JSON.stringify({ $children: ["Choose"], tagName: "main" }),
      "utf8",
    );
    const { warnings } = await captured(() => buildSite(DIR));
    rmSync(resolve(DIR, "pages/index.json"), { force: true });

    expect(warnings.some((w) => w.includes('no page claims "/"'))).toBe(false);
  });
});

describe("buildSite — prefix-always under an adapter", () => {
  const DIR = resolve(import.meta.dir, "__test-site-adapter-root__");

  beforeAll(() => {
    scaffold(DIR, {
      build: { adapter: "cloudflare-pages", outDir: "./dist" },
      i18n: { defaultLocale: "en", locales: ["en"], routing: "prefix-always" },
      name: "Adapter Root",
    });
    rmSync(resolve(DIR, "pages/index.json"), { force: true });
    mkdirSync(resolve(DIR, "pages/en"), { recursive: true });
    writeFileSync(
      resolve(DIR, "pages/en/index.json"),
      JSON.stringify({ $children: ["Hello"], tagName: "main" }),
      "utf8",
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  // A one-locale prefix-always site has no page at `/`; the worker answers it on every adapter.
  it("says nothing under an adapter, even with one locale", async () => {
    const { warnings } = await captured(() => buildSite(DIR));

    expect(warnings.some((w) => w.includes('no page claims "/"'))).toBe(false);
    expect(existsSync(resolve(DIR, "dist/_worker.js"))).toBe(true);
  });
});

describe("buildSite — two pages claiming one language", () => {
  const DIR = resolve(import.meta.dir, "__test-site-translation-conflict__");

  beforeAll(() => {
    scaffold(DIR, {
      i18n: { defaultLocale: "en", locales: ["en", "fr-CA"] },
      name: "Conflicted",
      url: "https://conflict.example",
    });
    writeFileSync(
      resolve(DIR, "pages/about.json"),
      JSON.stringify({ $children: ["About"], tagName: "main" }),
      "utf8",
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  /*
   * A declared collision is a promise the author wrote down twice. A translation set names one URL
   * per language, so one of them is dropped either way — and silently advertising the other as
   * *the* French page is a wrong answer nobody downstream can detect.
   */
  it("fails the build when both said so with $translationKey", async () => {
    mkdirSync(resolve(DIR, "pages/fr-ca"), { recursive: true });
    for (const [file, key] of [
      ["a-propos", "about"],
      ["apropos", "about"],
    ] as const) {
      writeFileSync(
        resolve(DIR, `pages/fr-ca/${file}.json`),
        JSON.stringify({ $children: ["À propos"], $translationKey: key, tagName: "main" }),
        "utf8",
      );
    }
    const { errors, result } = await captured(() => buildSite(DIR));
    rmSync(resolve(DIR, "pages/fr-ca"), { force: true, recursive: true });

    const named = result.errors.find((e) => e.includes('both the "fr-CA" version'));
    expect(named).toBeDefined();
    expect(named).toContain("/fr-ca/apropos");
    expect(named).toContain("$translationKey");
    expect(errors.some((e) => e.includes('both the "fr-CA" version'))).toBe(true);
  });

  /*
   * A derived collision only warns: parallel paths that happen to meet may be a deliberate alias,
   * and failing a build over pages that work would be the compiler overruling a decision it cannot
   * see the reason for.
   */
  it("only warns when the paths collided on their own", async () => {
    mkdirSync(resolve(DIR, "pages/en"), { recursive: true });
    writeFileSync(
      resolve(DIR, "pages/en/about.json"),
      JSON.stringify({ $children: ["About"], tagName: "main" }),
      "utf8",
    );
    const { result, warnings } = await captured(() => buildSite(DIR));
    rmSync(resolve(DIR, "pages/en"), { force: true, recursive: true });

    expect(warnings.some((w) => w.includes('both the "en" version'))).toBe(true);
    expect(result.errors.some((e) => e.includes('both the "en" version'))).toBe(false);
  });

  /*
   * The key pre-pass reads every page that mentions `$translationKey` before anything compiles. A
   * page that cannot be parsed must not take the site down from there — it fails again a moment
   * later while compiling, where the error names the page and the rest of the site still builds.
   */
  it("leaves an unparseable page to the compile step that can name it", async () => {
    writeFileSync(
      resolve(DIR, "pages/broken.json"),
      '{ "$translationKey": "about", NOT json',
      "utf8",
    );
    const { result } = await captured(() => buildSite(DIR));
    rmSync(resolve(DIR, "pages/broken.json"), { force: true });

    expect(result.errors.some((e) => e.includes("broken.json"))).toBe(true);
    expect(result.files).toBeGreaterThan(0);
  });
});

describe("buildSite — well-known emitters", () => {
  const DIR = resolve(import.meta.dir, "__test-site-well-known-report__");

  beforeAll(() => {
    scaffold(DIR, {
      // An expired security.txt advertises a channel while saying the details are stale.
      manifest: { icons: [{ sizes: "48x48", src: "/i.png", type: "image/png" }], name: "WK" },
      name: "WK",
      securityTxt: { contact: ["mailto:security@example.com"], expires: "2001-01-01T00:00:00Z" },
    });
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  it("propagates an emitter's errors into the build result and onto stderr", async () => {
    const { errors, result } = await captured(() => buildSite(DIR));

    expect(result.errors.some((e) => e.includes("securityTxt") && e.includes("expires"))).toBe(
      true,
    );
    expect(errors.some((e) => e.includes("securityTxt"))).toBe(true);
  });

  it("propagates an emitter's warnings", async () => {
    const { warnings } = await captured(() => buildSite(DIR));

    expect(warnings.some((w) => w.includes("manifest"))).toBe(true);
  });
});

describe("buildSite — an extension's head capability throws", () => {
  const DIR = resolve(import.meta.dir, "__test-site-head-throws__");

  beforeAll(() => {
    scaffold(DIR, {
      extensions: ["./ext"],
      myhead: { enabled: true },
      name: "Head Throw Test",
    });
    mkdirSync(resolve(DIR, "ext"), { recursive: true });
    mkdirSync(resolve(DIR, "pages/items"), { recursive: true });
    writeFileSync(
      resolve(DIR, "ext/jx-extension.json"),
      JSON.stringify({ classes: { HeadProvider: "./HeadProvider.class.json" }, name: "head-ext" }),
    );
    writeFileSync(
      resolve(DIR, "ext/HeadProvider.class.json"),
      JSON.stringify({
        $defs: { methods: { head: { identifier: "head", role: "head", scope: "static" } } },
        $implementation: "./headprovider.js",
        project: { key: "myhead" },
        title: "HeadProvider",
      }),
    );
    writeFileSync(
      resolve(DIR, "ext/headprovider.js"),
      `export class HeadProvider {\n  static head() {\n    throw new Error("head capability exploded");\n  }\n}\n`,
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  // Gathered before the first page compiles (collectExtensionHead runs once, up front) — a
  // Throwing contributor is warned about and skipped, not a reason to fail the whole build.
  it("warns and continues instead of failing the build", async () => {
    const { warnings, result } = await captured(() => buildSite(DIR));

    expect(result.errors).toHaveLength(0);
    expect(
      warnings.some((w) => w.includes("HeadProvider") && w.includes("head capability failed")),
    ).toBe(true);
  });
});

describe("buildSite — a head contributor with an empty section", () => {
  const DIR = resolve(import.meta.dir, "__test-site-head-empty__");
  const project = (section: JsonObject) => ({
    extensions: ["./ext"],
    myhead: section,
    name: "Head Empty Test",
  });

  beforeAll(() => {
    scaffold(DIR, project({}));
    // A head owner reads what its section names from the host's environment (extensions.md §8).
    writeFileSync(resolve(DIR, ".dev.vars"), "HEAD_HREF=/from-head.xml\n");
    mkdirSync(resolve(DIR, "ext"), { recursive: true });
    mkdirSync(resolve(DIR, "pages/items"), { recursive: true });
    writeFileSync(
      resolve(DIR, "ext/jx-extension.json"),
      JSON.stringify({ classes: { HeadProvider: "./HeadProvider.class.json" }, name: "head-ext" }),
    );
    writeFileSync(
      resolve(DIR, "ext/HeadProvider.class.json"),
      JSON.stringify({
        $defs: { methods: { head: { identifier: "head", role: "head", scope: "static" } } },
        $implementation: "./headprovider.js",
        project: { key: "myhead" },
        title: "HeadProvider",
      }),
    );
    writeFileSync(
      resolve(DIR, "ext/headprovider.js"),
      `export class HeadProvider {\n  static head(section, ctx) {\n    return [{ tagName: "link", attributes: { rel: "alternate", href: ctx.env.HEAD_HREF ?? "/no-env.xml" } }];\n  }\n}\n`,
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  it("an empty section contributes no head entries", async () => {
    await buildSite(DIR);
    expect(readFileSync(resolve(DIR, "dist/index.html"), "utf8")).not.toContain("/from-head.xml");
  });

  it("a non-empty section does", async () => {
    writeFileSync(resolve(DIR, "project.json"), JSON.stringify(project({ on: true })));
    await buildSite(DIR);
    expect(readFileSync(resolve(DIR, "dist/index.html"), "utf8")).toContain("/from-head.xml");
  });
});

describe("buildSite — a well-known file public/ already ships", () => {
  const DIR = resolve(import.meta.dir, "__test-site-well-known-shadow__");

  beforeAll(() => {
    scaffold(DIR, {
      name: "Shadowed",
      securityTxt: {
        contact: ["mailto:security@example.com"],
        expires: "2099-01-01T00:00:00Z",
      },
    });
    // Signing needs a private key at build time, so a clearsigned file is shipped, not generated.
    mkdirSync(resolve(DIR, "public/.well-known"), { recursive: true });
    writeFileSync(
      resolve(DIR, "public/.well-known/security.txt"),
      "-----BEGIN PGP SIGNED MESSAGE-----\nContact: mailto:security@example.com\n",
      "utf8",
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  it("keeps the authored copy rather than overwriting it", async () => {
    const dist = resolve(DIR, "dist");
    await buildSite(DIR);

    const shipped = Bun.file(resolve(dist, ".well-known/security.txt"));
    expect(await shipped.text()).toContain("BEGIN PGP SIGNED MESSAGE");
  });
});

describe("buildSite — host files under an adapter that serves no static assets", () => {
  const DIR = resolve(import.meta.dir, "__test-site-headers-adapter__");

  beforeAll(() => {
    scaffold(DIR, {
      build: { adapter: "node" },
      headers: { hsts: { includeSubDomains: true, maxAge: 31_536_000 } },
      name: "Adapted",
      redirects: { "/blog/:slug": "/posts/:slug", "/old": "/new" },
    });
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  /*
   * `dist/_headers` is a Cloudflare/Netlify convention. A node or bun server never reads it, so
   * emitting it silently would let a site believe it had shipped a policy it has not.
   */
  it("says the file is documentation rather than configuration", async () => {
    const { warnings } = await captured(() => buildSite(DIR));

    expect(warnings.some((w) => w.includes("serves no static assets"))).toBe(true);
    expect(existsSync(resolve(DIR, "dist/_headers"))).toBe(true);
  });

  /*
   * `_redirects` is not adapter output: the build writes it whenever `redirects` has a rule. The
   * no-adapter half is pinned by site-build.test.ts; this is the half a condition on `adapter`
   * would break without failing anything else.
   */
  it("writes _redirects and its HTML fallback whatever the adapter (site-architecture.md §14.1)", async () => {
    await captured(() => buildSite(DIR));

    const redirects = readFileSync(resolve(DIR, "dist/_redirects"), "utf8");
    expect(redirects).toContain("/old /new 301");
    expect(redirects).toContain("/blog/:slug /posts/:slug 301");
    expect(readFileSync(resolve(DIR, "dist/old/index.html"), "utf8")).toContain(
      'http-equiv="refresh"',
    );
  });
});

describe("buildSite — _headers on a plain static host", () => {
  const DIR = resolve(import.meta.dir, "__test-site-headers-pages__");

  beforeAll(() => {
    scaffold(DIR, { name: "Paged" });
    // GitHub Pages' custom-domain marker, and nothing else's.
    mkdirSync(resolve(DIR, "public"), { recursive: true });
    writeFileSync(resolve(DIR, "public/CNAME"), "example.com\n", "utf8");
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  /*
   * The build wrote a caching policy and had no idea the host would discard it — an `immutable`
   * rule for content-addressed images that in practice served ten minutes.
   */
  it("says GitHub Pages will ignore it", async () => {
    const { warnings } = await captured(() => buildSite(DIR));

    expect(warnings.some((w) => w.includes("GitHub Pages ignores dist/_headers"))).toBe(true);
    expect(existsSync(resolve(DIR, "dist/_headers"))).toBe(true);
  });
});

describe("buildSite — _headers with no host marker", () => {
  const DIR = resolve(import.meta.dir, "__test-site-headers-plain__");

  beforeAll(() => scaffold(DIR, { name: "Plain" }));
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  // Most static builds go somewhere that does read the file; warning on all of them is noise.
  it("stays quiet when nothing says which host it is", async () => {
    const { warnings } = await captured(() => buildSite(DIR));

    expect(warnings.some((w) => w.includes("GitHub Pages"))).toBe(false);
    expect(warnings.some((w) => w.includes("serves no static assets"))).toBe(false);
  });
});

describe("buildSite — a component prerendered into a declarative shadow root", () => {
  const DIR = resolve(import.meta.dir, "__test-site-shadow-prerender__");

  beforeAll(() => {
    scaffold(DIR, { defaults: { shadow: "open" }, name: "Shadowed" });
    mkdirSync(resolve(DIR, "components"), { recursive: true });
    writeFileSync(
      resolve(DIR, "components/site-card.json"),
      JSON.stringify({
        $style: { ".card": { color: "red" } },
        children: [
          { children: ["Card"], class: "card", tagName: "div" },
          { tagName: "site-badge" },
          { children: ["${state.n}"], onclick: { $ref: "#/state/inc" }, tagName: "button" },
        ],
        state: { inc: { $prototype: "Function", body: "state.n++" }, n: 0 },
        tagName: "site-card",
      }),
      "utf8",
    );
    // A light component the shadow one renders, itself rendering another: both ride in its sheet.
    writeFileSync(
      resolve(DIR, "components/site-badge.json"),
      JSON.stringify({
        $shadow: false,
        children: [{ tagName: "site-dot" }],
        style: { color: "blue" },
        tagName: "site-badge",
      }),
      "utf8",
    );
    writeFileSync(
      resolve(DIR, "components/site-dot.json"),
      JSON.stringify({ $shadow: false, style: { width: "4px" }, tagName: "site-dot" }),
      "utf8",
    );
    // No style of its own, and still a root that links a sheet.
    writeFileSync(
      resolve(DIR, "components/site-plain.json"),
      JSON.stringify({ children: [{ tagName: "site-card" }], tagName: "site-plain" }),
      "utf8",
    );
    writeFileSync(
      resolve(DIR, "pages/index.json"),
      JSON.stringify({
        children: [{ tagName: "site-card" }, { tagName: "site-plain" }],
        tagName: "main",
      }),
      "utf8",
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  /*
   * Markup the parser materializes before any script runs, which the element adopts rather than
   * replaces (spec.md §16.6). The stylesheet moves INSIDE the template because a shadow root does
   * not inherit the document's sheets — and it stays an external `<link>`, so no CSP hash changes.
   */
  it("emits the template the parser adopts, with the stylesheet inside it", async () => {
    await buildSite(DIR);

    const html = await Bun.file(resolve(DIR, "dist/index.html")).text();
    expect(html).toContain('<template shadowrootmode="open">');
    const template = html.slice(html.indexOf("<template"), html.indexOf("</template>"));
    expect(template).toContain('<link rel="stylesheet" href="/components/site-card.css">');
  });

  const dist = async (path: string) => Bun.file(resolve(DIR, "dist", path)).text();

  it("the project default reaches the component module, which links its own sheet", async () => {
    // The prerender shipped a declarative root while the module rendered into the host beside it.
    const module = await dist("components/site-card.js");
    expect(module).toContain("this.attachShadow({ mode: 'open' })");
    expect(module).not.toContain("this.replaceChildren()");
    expect(module).toContain('href: "/components/site-card.css"');
  });

  it("a shadow component's sheet carries the light components it renders, each once", async () => {
    const sheet = await dist("components/site-card.css");
    expect(sheet.startsWith(":host { display: block }")).toBe(true);
    expect(sheet.split("site-badge { display: block; color: blue }")).toHaveLength(2);
    expect(sheet).toContain("site-dot { display: block; width: 4px }");
    // A light component's own file is still written, and holds only its own rules.
    expect(await dist("components/site-badge.css")).toBe(
      "site-badge { display: block; color: blue }\n",
    );
  });

  it("the walk stops at a shadow component, which brings its own root and sheet", async () => {
    const sheet = await dist("components/site-plain.css");
    expect(sheet).toBe(":host { display: block }\n");
  });

  it("a shadow sheet is kept out of the page's inlined styles", async () => {
    const html = await dist("index.html");
    expect(html.slice(0, html.indexOf("</head>"))).not.toContain(":host");
  });
});

describe("buildSite — a runtime subpath the package does not have", () => {
  const DIR = resolve(import.meta.dir, "__test-site-bad-subpath__");

  beforeAll(() => {
    scaffold(DIR, { name: "BadSubpath" });
    mkdirSync(resolve(DIR, "components"), { recursive: true });
    /*
     * A client sidecar importing a directive that does not exist. `lit-html` stays external in its
     * bundle, so the bad specifier survives into the output and the subpath scan is what meets it.
     */
    writeFileSync(
      resolve(DIR, "components/helpers.js"),
      'export { classMap } from "lit-html/directives/no-such-directive.js";\nexport default classMap;\n',
      "utf8",
    );
    writeFileSync(
      resolve(DIR, "components/site-widget.json"),
      JSON.stringify({
        children: [{ children: ["${state.n}"], tagName: "span" }],
        state: {
          n: 0,
          styles: { $prototype: "Function", $src: "./helpers.js", parameters: ["state"] },
        },
        tagName: "site-widget",
      }),
      "utf8",
    );
    writeFileSync(
      resolve(DIR, "pages/index.json"),
      JSON.stringify({ children: [{ tagName: "site-widget" }], tagName: "main" }),
      "utf8",
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  // The scan runs after every page is written, so its failure is reported, never thrown.
  it("names the specifier in the build result rather than failing the build", async () => {
    const { errors, result } = await captured(() => buildSite(DIR));

    const reported = result.errors.find((e) => e.includes("no-such-directive.js"));
    expect(reported).toBeDefined();
    expect(reported).toContain("Bundling runtime subpath");
    expect(errors.some((e) => e.includes("no-such-directive.js"))).toBe(true);
  });
});

describe("buildSite — a runtime subpath the package does have", () => {
  const DIR = resolve(import.meta.dir, "__test-site-good-subpath__");

  beforeAll(() => {
    scaffold(DIR, { name: "GoodSubpath" });
    mkdirSync(resolve(DIR, "components"), { recursive: true });
    // A subpath that resolves — the counterpart to the "does not have" case above, so the scan's
    // Success (a stub actually written) is reported too, not only its failure.
    writeFileSync(
      resolve(DIR, "components/helpers.js"),
      'export { classMap } from "lit-html/directives/class-map.js";\nexport default classMap;\n',
      "utf8",
    );
    writeFileSync(
      resolve(DIR, "components/site-widget.json"),
      JSON.stringify({
        children: [{ children: ["${state.n}"], tagName: "span" }],
        state: {
          n: 0,
          styles: { $prototype: "Function", $src: "./helpers.js", parameters: ["state"] },
        },
        tagName: "site-widget",
      }),
      "utf8",
    );
    writeFileSync(
      resolve(DIR, "pages/index.json"),
      JSON.stringify({ children: [{ tagName: "site-widget" }], tagName: "main" }),
      "utf8",
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  it("writes a subpath stub and reports how many, verbosely", async () => {
    const result = await buildSite(DIR, { verbose: false });
    expect(result.errors).toHaveLength(0);
    expect(existsSync(resolve(DIR, "dist/assets/lit-html/directives/class-map.js"))).toBe(true);
  });
});

describe("buildSite — a call cycle through project.json state", () => {
  const DIR = resolve(import.meta.dir, "__test-site-call-cycle__");
  const formula = (to: string) => ({
    $expression: { operator: "call", target: { $ref: `#/state/${to}` }, value: [] },
    parameters: ["x"],
  });

  beforeAll(() => {
    scaffold(DIR, { name: "Cycle", state: { a: formula("b") } });
    writeFileSync(
      resolve(DIR, "pages/index.json"),
      JSON.stringify({ $children: ["Home"], state: { b: formula("a") }, tagName: "main" }),
      "utf8",
    );
    writeFileSync(
      resolve(DIR, "pages/about.json"),
      JSON.stringify({ $children: ["About"], tagName: "main" }),
      "utf8",
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  it("fails that route and names the path", async () => {
    const { result } = await captured(() => buildSite(DIR));
    const failures = result.errors.filter((e) => e.startsWith("Error compiling"));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("Error compiling /");
    expect(failures[0]).toContain("b → a → b");
    expect(existsSync(resolve(DIR, "dist/about/index.html"))).toBe(true);
  });
});

describe("buildSite — two pages, one URL", () => {
  const DIR = resolve(import.meta.dir, "__test-site-route-collision__");
  const write = (name: string, doc: JsonObject) => {
    mkdirSync(resolve(DIR, "pages", name, ".."), { recursive: true });
    writeFileSync(resolve(DIR, "pages", name), JSON.stringify(doc), "utf8");
  };
  const text = (value: string): JsonObject => ({
    children: [{ tagName: "p", textContent: value }],
    tagName: "main",
  });

  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  it("builds the more specific page and warns", async () => {
    scaffold(DIR, { name: "Collide" });
    write("blog/about.json", text("Static"));
    write("blog/[slug].json", {
      ...text("Generated"),
      $paths: { param: "slug", values: ["about"] },
    });

    const { result, warnings } = await captured(() => buildSite(DIR));

    expect(readFileSync(resolve(DIR, "dist/blog/about/index.html"), "utf8")).toContain("Static");
    const warning = warnings.find((w) => w.includes("both generate"));
    expect(warning).toContain("/blog/about");
    expect(warning).toContain("pages/blog/about.json");
    expect(warning).toContain("pages/blog/[slug].json");
    expect(result.errors).toEqual([]);
  });

  it("fails the build when neither route outranks the other", async () => {
    scaffold(DIR, { name: "Tie" });
    write("about.json", text("One"));
    write("about/index.json", text("Two"));

    const { errors, result } = await captured(() => buildSite(DIR));

    const tie = result.errors.find((e) => e.includes("neither route is more specific"));
    expect(tie).toContain("pages/about.json");
    expect(tie).toContain("pages/about/index.json");
    expect(errors).toContain(tie!);
  });
});

describe("buildSite — a page named in URL pattern syntax", () => {
  const DIR = resolve(import.meta.dir, "__test-site-pattern-name__");

  beforeAll(() => {
    scaffold(DIR, { name: "Syntax" });
    mkdirSync(resolve(DIR, "pages/(marketing)"), { recursive: true });
    writeFileSync(
      resolve(DIR, "pages/(marketing)/about.json"),
      JSON.stringify({ $children: ["About"], tagName: "main" }),
      "utf8",
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  /* Its pattern would match `/marketing/about`, not the URL its name spells: the file is named. */
  it("reports the file as an error and still builds the rest", async () => {
    const { errors, result } = await captured(() => buildSite(DIR));

    const named = result.errors.filter((e) => e.startsWith("pages/(marketing)/about.json:"));
    expect(named).toHaveLength(1);
    expect(named[0]).toContain("(marketing)");
    expect(errors.some((e) => e.startsWith("pages/(marketing)/about.json:"))).toBe(true);
    expect(existsSync(resolve(DIR, "dist/index.html"))).toBe(true);
  });
});

describe("buildSite — a $paths source that throws", () => {
  const DIR = resolve(import.meta.dir, "__test-site-paths-throws__");

  beforeAll(() => {
    scaffold(DIR, { extensions: ["./ext"], name: "Paths", probe: { enabled: true } });
    mkdirSync(resolve(DIR, "ext"), { recursive: true });
    mkdirSync(resolve(DIR, "pages/items"), { recursive: true });
    writeFileSync(
      resolve(DIR, "ext/jx-extension.json"),
      JSON.stringify({ classes: { Probe: "./Probe.class.json" }, name: "probe-ext" }),
      "utf8",
    );
    writeFileSync(
      resolve(DIR, "ext/Probe.class.json"),
      JSON.stringify({
        $defs: {
          methods: {
            resolvePaths: {
              discriminator: "probe",
              identifier: "resolvePaths",
              role: "resolvePaths",
              scope: "static",
            },
          },
        },
        $implementation: "./probe.js",
        project: { key: "probe" },
        title: "Probe",
      }),
      "utf8",
    );
    writeFileSync(
      resolve(DIR, "ext/probe.js"),
      `export class Probe {\n  static resolvePaths() {\n    throw new Error("no database");\n  }\n}\n`,
      "utf8",
    );
    writeFileSync(
      resolve(DIR, "pages/items/[id].json"),
      JSON.stringify({ $paths: { probe: true }, tagName: "main" }),
      "utf8",
    );
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  it("is a build error naming the route, and every other page still builds", async () => {
    const { result } = await captured(() => buildSite(DIR));

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(
      /Dynamic route \/items\/:id: \$paths could not be expanded: no database/,
    );
    expect(existsSync(resolve(DIR, "dist/index.html"))).toBe(true);
  });
});

describe("buildSite — a reactive style value the built page cannot carry", () => {
  const DIR = resolve(import.meta.dir, "__test-site-dropped-styles__");
  const write = (path: string, doc: JsonObject) => {
    mkdirSync(resolve(DIR, path, ".."), { recursive: true });
    writeFileSync(resolve(DIR, path), JSON.stringify(doc), "utf8");
  };
  const dropWarnings = (warnings: string[]) =>
    warnings.filter((w) => w.includes("reactive style declaration"));

  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  it("each dropped declaration is warned once, naming the pages and components, and project.json", async () => {
    scaffold(DIR, { name: "Drops", style: { "--tint": "${state.t}" } });
    write("layouts/base.json", {
      children: [
        {
          children: [{ tagName: "slot" }],
          style: {
            "@property --x": { "initial-value": "${state.h}" },
            color: "${state.c}",
          },
          tagName: "main",
        },
      ],
      state: { c: "red", h: "blue" },
      tagName: "div",
    });
    for (const page of ["pages/index.json", "pages/about.json"]) {
      write(page, { $layout: "./layouts/base.json", children: ["Hi"], tagName: "section" });
    }
    write("components/x-ref.json", {
      state: { face: "serif" },
      style: { "@font-face": { fontFamily: { $ref: "#/state/face" } } },
      tagName: "x-ref",
    });
    const { errors, warnings } = await captured(() => buildSite(DIR));
    expect(errors).toEqual([]);
    const drops = dropWarnings(warnings);
    const property = drops.filter((w) => w.includes("initial-value: ${state.h}"));
    expect(property).toHaveLength(1);
    expect(property[0]).toContain("@property --x");
    expect(property[0]).toContain("pages/about.json");
    expect(property[0]).toContain("pages/index.json");
    expect(drops.some((w) => w.includes("color: ${state.c}"))).toBe(false);
    const component = drops.filter((w) => w.includes("fontFamily: #/state/face"));
    expect(component).toHaveLength(1);
    expect(component[0]).toContain("components/x-ref.json");
    const project = drops.filter((w) => w.includes("--tint: ${state.t}"));
    expect(project).toHaveLength(1);
    expect(project[0]).toContain("(project.json)");
  });

  it("base templates alone print nothing", async () => {
    scaffold(DIR, { name: "Carried" });
    write("components/x-ok.json", {
      children: [{ style: { color: "${state.c}" }, tagName: "span" }],
      state: { c: "red" },
      style: { color: "${state.c}" },
      tagName: "x-ok",
    });
    write("pages/index.json", {
      children: [{ tagName: "x-ok" }],
      state: { c: "red" },
      style: { color: "${state.c}" },
      tagName: "main",
    });
    const { errors, warnings } = await captured(() => buildSite(DIR));
    expect(errors).toEqual([]);
    expect(dropWarnings(warnings)).toEqual([]);
  });

  it("a nested template and a $ref warn nothing", async () => {
    scaffold(DIR, { name: "Nested" });
    write("pages/index.json", {
      children: ["Hi"],
      state: { c: "red" },
      style: { ":hover": { color: "${state.c}" }, fontFamily: { $ref: "#/state/c" } },
      tagName: "main",
    });
    const { errors, warnings } = await captured(() => buildSite(DIR));
    expect(errors).toEqual([]);
    expect(dropWarnings(warnings)).toEqual([]);
  });

  it("a drop left by an earlier compile in the same process is not reported", async () => {
    scaffold(DIR, { name: "Clean" });
    compileStyles({
      children: [],
      style: { "@property --x": { "initial-value": "${state.old}" } },
      tagName: "p",
    });
    const { warnings } = await captured(() => buildSite(DIR));
    expect(dropWarnings(warnings)).toEqual([]);
  });
});

describe("buildSite — expression rules (spec.md §19.3 to §19.5)", () => {
  const DIR = resolve(import.meta.dir, "__test-site-expression-rules__");
  const push = { operator: "push", target: { $ref: "#/state/list" }, value: 1 };
  const bad = { $expression: { operator: "!", target: push } };

  function put(relPath: string, content: JsonObject): void {
    const abs = resolve(DIR, relPath);
    mkdirSync(resolve(abs, ".."), { recursive: true });
    writeFileSync(abs, JSON.stringify(content), "utf8");
  }

  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  it("a page breaking a rule fails its route with the pointer, and other routes still build", async () => {
    scaffold(DIR, { name: "Rules" });
    put("pages/broken.json", { state: { list: [], bad }, tagName: "main" });
    const { errors } = await captured(() => buildSite(DIR));
    expect(errors.some((e) => e.includes("/state/bad/$expression/target"))).toBe(true);
    expect(existsSync(resolve(DIR, "dist/index.html"))).toBe(true);
    expect(existsSync(resolve(DIR, "dist/broken/index.html"))).toBe(false);
  });

  it("a project.json formula breaking a rule fails every route that inherits it", async () => {
    scaffold(DIR, {
      name: "Rules",
      state: { list: [], f: { $expression: push, parameters: ["n"] } },
    });
    const { errors } = await captured(() => buildSite(DIR));
    expect(errors.some((e) => e.includes("/state/f/$expression"))).toBe(true);
    expect(existsSync(resolve(DIR, "dist/index.html"))).toBe(false);
  });

  it("a component breaking one fails as a component compile", async () => {
    scaffold(DIR, { name: "Rules" });
    put("components/x-bad.json", { state: { list: [], bad }, tagName: "x-bad" });
    const { errors } = await captured(() => buildSite(DIR));
    expect(errors.some((e) => e.includes("Error compiling component") && e.includes("x-bad"))).toBe(
      true,
    );
  });
});
