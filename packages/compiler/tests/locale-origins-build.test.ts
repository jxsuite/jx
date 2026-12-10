/**
 * `i18n.routing: "origin"` end to end (site-architecture.md §13.8): one deployable site root per
 * locale, each carrying its own pages without the prefix, a copy of everything the locales share,
 * and a sitemap, `robots.txt`, canonical links and alternates that all name its own origin.
 */

import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isString } from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";
import { buildSite } from "../src/site/site-build";

const TMP = resolve(import.meta.dir, "__test-site-origins__");

const ORIGINS = {
  ar: "https://ar.stories.example",
  en: "https://stories.example",
  es: "https://es.stories.example",
};

/** The two-locale projects' map: an origin for a locale the project does not declare is refused. */
const TWO_ORIGINS = { en: ORIGINS.en, es: ORIGINS.es };

function write(path: string, value: JsonValue | string) {
  const abs = resolve(TMP, path);
  mkdirSync(resolve(abs, ".."), { recursive: true });
  writeFileSync(abs, isString(value) ? value : JSON.stringify(value), "utf8");
}

function read(path: string): string {
  return readFileSync(resolve(TMP, "dist", path), "utf8");
}

/** A page that prints what its state says about where it is. */
function page(title: string, extra: JsonValue[] = []): JsonValue {
  return {
    children: ["url=${$page.url} site=${$site.url}", ...extra],
    tagName: "main",
    title,
  };
}

function project(i18n: JsonValue, rest: Record<string, JsonValue> = {}) {
  write(
    "project.json",
    JSON.stringify({ build: { outDir: "./dist" }, i18n, name: "Stories", ...rest }),
  );
}

describe("buildSite — one site root per locale origin", () => {
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    project({
      defaultLocale: "en",
      locales: ["en", "es", "ar"],
      origins: ORIGINS,
      routing: "origin",
    });
    write("components/site-badge.json", { tagName: "site-badge", textContent: "badge" });
    write(
      "pages/en/index.json",
      page("Home", [
        { attributes: { href: "/en/about/" }, tagName: "a", textContent: "about" },
        { attributes: { href: "/es/" }, tagName: "a", textContent: "español" },
        { tagName: "site-badge" },
      ]),
    );
    write("pages/en/about.json", page("About"));
    write(
      "pages/es/index.json",
      page("Inicio", [
        { attributes: { href: "/es/about/" }, tagName: "a", textContent: "acerca" },
        { attributes: { href: "/en/about/" }, tagName: "a", textContent: "english" },
        { attributes: { href: "/contact/" }, tagName: "a", textContent: "contacto" },
      ]),
    );
    write("pages/es/about.json", page("Acerca"));
    write("pages/es/404.json", page("No encontrado"));
    write("pages/ar/index.json", page("الرئيسية"));
    write(
      "pages/404.json",
      page("Not found", [{ attributes: { href: "/en/" }, tagName: "a", textContent: "home" }]),
    );
    write("public/robots.txt", "User-agent: *\nDisallow: /drafts/\n");
    write("public/favicon.txt", "icon");
    ({ errors } = await buildSite(TMP, { verbose: false }));
  }, 60_000);

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("builds without errors", () => {
    expect(errors).toEqual([]);
  });

  it("leaves dist/ holding the locale roots and nothing else", () => {
    expect(readdirSync(resolve(TMP, "dist")).toSorted()).toEqual(["ar", "en", "es"]);
  });

  it("writes each locale's pages into its root without the prefix", () => {
    expect(read("en/index.html")).toContain("url=/ site=https://stories.example");
    expect(read("en/about/index.html")).toContain("url=/about site=https://stories.example");
    expect(read("es/index.html")).toContain("url=/ site=https://es.stories.example");
    expect(read("es/about/index.html")).toContain("url=/about site=https://es.stories.example");
    expect(existsSync(resolve(TMP, "dist/es/es"))).toBe(false);
  });

  it("gives every root a copy of what the locales share", () => {
    for (const root of ["en", "es", "ar"]) {
      expect(existsSync(resolve(TMP, `dist/${root}/components/site-badge.js`))).toBe(true);
      expect(read(`${root}/favicon.txt`)).toBe("icon");
      expect(existsSync(resolve(TMP, `dist/${root}/.nojekyll`))).toBe(true);
    }
  });

  it("keeps a locale's own not-found page and fills in the shared one elsewhere", () => {
    expect(read("es/404.html")).toContain("No encontrado");
    expect(read("en/404.html")).toContain("Not found");
    expect(read("ar/404.html")).toContain("Not found");
    /* The not-found page has no canonical URL on any origin, and no alternates: no locale's 404 is
       served at a URL of its own, so each one would name a page that answers 404. */
    for (const root of ["en", "es", "ar"]) {
      const notFound = read(`${root}/404.html`);
      expect(notFound).not.toContain('rel="canonical"');
      expect(notFound).not.toContain("hreflang");
    }
  });

  it("compiles the shared not-found page for each root's own locale and origin", () => {
    const en = read("en/404.html");
    expect(en).toContain('lang="en"');
    expect(en).toContain("url=/404 site=https://stories.example");
    // `/en/` is the English origin's `/`, which is where the "home" link has to go.
    expect(en).toContain('href="/"');
    const ar = read("ar/404.html");
    expect(ar).toContain('lang="ar"');
    expect(ar).toContain("url=/404 site=https://ar.stories.example");
    expect(ar).toContain('href="https://stories.example/"');
  });

  it("publishes route-table links onto origins: own locale as a path, others absolute", () => {
    const es = read("es/index.html");
    expect(es).toContain('href="/about/"');
    expect(es).toContain('href="https://stories.example/about/"');
    // An unprefixed link is the page's own origin's already, and is left as written.
    expect(es).toContain('href="/contact/"');
    const en = read("en/index.html");
    expect(en).toContain('href="/about/"');
    expect(en).toContain('href="https://es.stories.example/"');
  });

  it("names each page canonically on its own origin", () => {
    expect(read("es/about/index.html")).toContain(
      '<link href="https://es.stories.example/about/" rel="canonical"',
    );
    expect(read("en/index.html")).toContain(
      '<link href="https://stories.example/" rel="canonical"',
    );
  });

  it("advertises a complete, absolute set of alternates with x-default on the default origin", () => {
    const html = read("es/about/index.html");
    const links = [...html.matchAll(/<link href="([^"]+)" hreflang="([^"]+)"/g)].map(
      (m) => `${m[2]} ${m[1]}`,
    );
    expect(links.toSorted()).toEqual([
      "en https://stories.example/about/",
      "es https://es.stories.example/about/",
      "x-default https://stories.example/about/",
    ]);
    // The home page exists in all three languages, and each lists all three and itself.
    const home = read("ar/index.html");
    for (const href of Object.values(ORIGINS)) {
      expect(home).toContain(`<link href="${href}/" hreflang=`);
    }
  });

  it("writes each root a sitemap of its own pages on its own origin", () => {
    const es = read("es/sitemap.xml");
    expect(es).toContain("<loc>https://es.stories.example/</loc>");
    expect(es).toContain("<loc>https://es.stories.example/about/</loc>");
    expect(es).not.toContain("<loc>https://stories.example");
    expect(es).not.toContain("404");
    expect(es).toContain(
      '<xhtml:link rel="alternate" hreflang="en" href="https://stories.example/about/"/>',
    );
    const ar = read("ar/sitemap.xml");
    expect(ar).toContain("<loc>https://ar.stories.example/</loc>");
    expect(ar).not.toContain("about");
  });

  it("points each root's robots.txt at its own sitemap, keeping the author's rules", () => {
    const robots = read("es/robots.txt");
    expect(robots).toContain("Disallow: /drafts/");
    expect(robots).toContain("Sitemap: https://es.stories.example/sitemap.xml");
    expect(read("en/robots.txt")).toContain("Sitemap: https://stories.example/sitemap.xml");
  });

  it("serves the right-to-left locale its direction from its own root", () => {
    expect(/<html[^>]*dir="rtl"/.test(read("ar/index.html"))).toBe(true);
  });
});

describe("buildSite — locale roots rebuilt without clean", () => {
  const ORIGIN_I18N = {
    defaultLocale: "en",
    locales: ["en", "es"],
    origins: TWO_ORIGINS,
    routing: "origin",
  };

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    project(ORIGIN_I18N);
    write("components/x-b.json", { tagName: "x-b", textContent: "version-one" });
    write("pages/en/index.json", page("Home", [{ tagName: "x-b" }]));
    write("pages/es/index.json", page("Inicio", [{ tagName: "x-b" }]));
    write("pages/es/404.json", page("No encontrado"));
    write("pages/404.json", page("Not found"));
    await buildSite(TMP, { verbose: false });

    write("components/x-b.json", { tagName: "x-b", textContent: "version-two" });
    write("pages/es/nuevo.json", page("Nuevo"));
    write("public/robots.txt", "User-agent: *\n");
    await buildSite(TMP, { clean: false, verbose: false });
  }, 60_000);

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("replaces last build's shared files in every root", () => {
    for (const root of ["en", "es"]) {
      const component = read(`${root}/components/x-b.js`);
      expect(component).toContain("version-two");
      expect(component).not.toContain("version-one");
    }
  });

  it("regenerates each root's sitemap rather than keeping the last one", () => {
    expect(read("es/sitemap.xml")).toContain("<loc>https://es.stories.example/nuevo/</loc>");
    expect(read("es/robots.txt")).toBe(
      "User-agent: *\n\nSitemap: https://es.stories.example/sitemap.xml\n",
    );
  });

  it("keeps each locale's not-found page its own", () => {
    expect(read("es/404.html")).toContain("No encontrado");
    expect(read("en/404.html")).toContain("Not found");
  });
});

describe("buildSite — what finishes each locale root", () => {
  let errors: string[] = [];
  const warnings: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    project(
      { defaultLocale: "en", locales: ["en", "es"], origins: TWO_ORIGINS, routing: "origin" },
      {
        redirects: { "/about": "/", "/old/": "/about/" },
        serviceWorker: { offlineFallback: "/", precache: ["/missing.txt"] },
      },
    );
    write("pages/en/index.json", page("Home"));
    write("pages/en/about.json", page("About"));
    write("pages/es/index.json", page("Inicio"));
    write("public/sitemap.xml", "<urlset>authored</urlset>");
    const warn = spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      ({ errors } = await buildSite(TMP, { verbose: false }));
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  }, 60_000);

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("keeps the sitemap public/ supplies in every root", () => {
    expect(read("en/sitemap.xml")).toBe("<urlset>authored</urlset>");
    expect(read("es/sitemap.xml")).toBe("<urlset>authored</urlset>");
  });

  it("builds the service worker in every root and reports each of its messages once", () => {
    expect(existsSync(resolve(TMP, "dist/en/sw.js"))).toBe(true);
    expect(existsSync(resolve(TMP, "dist/es/sw.js"))).toBe(true);
    expect(errors.filter((e) => e.includes('"/missing.txt"'))).toHaveLength(1);
    expect(warnings.filter((w) => w.includes("is the offline fallback"))).toHaveLength(1);
  });

  it("checks redirects against the paths pages are published at, and copies them to every root", () => {
    // `/about` is the English page's published path, so the redirect collides with it.
    expect(warnings.filter((w) => w.includes('redirect "/about" collides'))).toHaveLength(1);
    expect(warnings.some((w) => w.includes('"/old/" collides'))).toBe(false);
    for (const root of ["en", "es"]) {
      expect(read(`${root}/_redirects`)).toContain("/old/ /about/ 301");
      expect(existsSync(resolve(TMP, `dist/${root}/old/index.html`))).toBe(true);
    }
  });
});

describe("buildSite — an origin-routed site on the cloudflare-pages adapter", () => {
  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("negotiates no root, so no root needs a worker", async () => {
    rmSync(TMP, { force: true, recursive: true });
    project(
      { defaultLocale: "en", locales: ["en", "es"], origins: TWO_ORIGINS, routing: "origin" },
      { build: { adapter: "cloudflare-pages", outDir: "./dist" } },
    );
    write("pages/en/index.json", page("Home"));
    write("pages/es/index.json", page("Inicio"));
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors).toEqual([]);
    expect(readdirSync(resolve(TMP, "dist")).toSorted()).toEqual(["en", "es"]);
    for (const root of ["en", "es"]) {
      expect(existsSync(resolve(TMP, `dist/${root}/index.html`))).toBe(true);
      expect(existsSync(resolve(TMP, `dist/${root}/_worker.js`))).toBe(false);
      expect(existsSync(resolve(TMP, `dist/${root}/_routes.json`))).toBe(false);
    }
  }, 60_000);
});

describe("buildSite — an origin-routed site built for one origin", () => {
  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    project({
      defaultLocale: "en",
      locales: ["en", "es"],
      origins: TWO_ORIGINS,
      routing: "origin",
    });
    write("pages/en/index.json", page("Home"));
    write(
      "pages/es/index.json",
      page("Inicio", [{ attributes: { href: "/es/about/" }, tagName: "a", textContent: "acerca" }]),
    );
    write("pages/es/about.json", page("Acerca"));
  }, 60_000);

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("keeps the prefixed tree and the links as written, the way jx dev serves it", async () => {
    const { errors } = await buildSite(TMP, { localeRoots: false, verbose: false });
    expect(errors).toEqual([]);
    const es = read("es/index.html");
    expect(es).toContain('href="/es/about/"');
    /* The default's production origin is not the one origin this is served from, so it is not
       filled in as `url`: no canonical, alternate or sitemap names `/es/about/` on the English
       domain, which serves no such page. */
    expect(es).toContain("url=/es site=");
    expect(es).not.toContain("https://stories.example");
    expect(read("es/about/index.html")).not.toContain('rel="canonical"');
    expect(existsSync(resolve(TMP, "dist/sitemap.xml"))).toBe(false);
  });
});

describe("buildSite — origin routing refuses what it cannot publish", () => {
  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("names every page outside the locale tree as an error", async () => {
    rmSync(TMP, { force: true, recursive: true });
    project({
      defaultLocale: "en",
      locales: ["en", "es"],
      origins: TWO_ORIGINS,
      routing: "origin",
    });
    write("pages/en/index.json", page("Home"));
    write("pages/es/index.json", page("Inicio"));
    write("pages/stray.json", page("Stray"));
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors).toEqual([
      'i18n.routing is "origin", but 1 route(s) sit outside the locale tree and have no origin ' +
        "to be published on: /stray. Move them under pages/<locale>/.",
    ]);
  }, 60_000);

  it("reports a project url that is not the default locale's origin", async () => {
    rmSync(TMP, { force: true, recursive: true });
    project(
      { defaultLocale: "en", locales: ["en", "es"], origins: TWO_ORIGINS, routing: "origin" },
      { url: "https://elsewhere.example" },
    );
    write("pages/en/index.json", page("Home"));
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toStartWith('url: "https://elsewhere.example" must be the default locale');
  }, 60_000);
});
