/**
 * The scripts and stylesheets a written page loads when it opens.
 *
 * A page kept for offline use is inert without them: its markup shows, and no component in it runs.
 * Read from the finished files, so the answer is what shipped rather than what some emission site
 * believed it wrote.
 *
 * @docs framework/site/deployment
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { importMapEntriesInHtml, isPrefixSpecifier } from "./client-runtime.ts";

/** Stands for the site's own origin, whatever host serves it. */
const ORIGIN = "http://page.invalid";

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/giu;
const LINK = /<link\b([^>]*)>/giu;
/** `@import "x"`, `@import url(x)` and `@import url("x")`. */
const CSS_IMPORT = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/giu;
/** `import "x"` and `… from "x"`. A dynamic `import()` is not part of opening the page. */
const STATIC_IMPORT = /(?:\bfrom|\bimport)\s*["']([^"']+)["']/gu;

function attribute(attrs: string, name: string): string | undefined {
  return new RegExp(`(?:^|\\s)${name}="([^"]*)"`, "iu").exec(attrs)?.[1]?.replaceAll("&amp;", "&");
}

function siteUrl(url: string, from: string): URL | null {
  const resolved = URL.canParse(url, from) ? new URL(url, from) : null;
  return resolved?.origin === ORIGIN ? resolved : null;
}

/**
 * The file a request path is served from, or null for one this build did not write. An encoded
 * separator survives URL parsing, so a decoded path can climb out of `outDir`, and one that does is
 * never read.
 */
function writtenFile(path: string, outDir: string): string | null {
  const root = resolve(outDir);
  let file: string;
  try {
    file = resolve(root, `.${decodeURIComponent(path)}`);
  } catch {
    return null;
  }
  return file.startsWith(root + sep) && existsSync(file) && statSync(file).isFile() ? file : null;
}

/**
 * The URLs, without the deployment base, of every script, static import and stylesheet a page
 * loads, each once and in the order found. A query string is kept, because the browser asks the
 * cache for the whole URL. One that names another origin, or no file this build wrote, is left
 * out.
 *
 * @param {string} html - The finished page
 * @param {string} url - The page's own site-absolute URL, without the base
 * @param {string} outDir
 * @param {string} base - The deployment base its URLs carry, with no trailing slash
 * @returns {string[]}
 */
export function pageDependencies(html: string, url: string, outDir: string, base = ""): string[] {
  const imports = new Map(importMapEntriesInHtml(html));
  // The longest matching prefix wins, as in the browser.
  const prefixes = [...imports.keys()]
    .filter((key) => isPrefixSpecifier(key))
    .toSorted((a, b) => b.length - a.length);
  const pageUrl = `${ORIGIN}${base}${url}`;
  const pending: (URL | null)[] = [];

  const queueImports = (source: string, from: string): void => {
    for (const [, specifier = ""] of source.matchAll(STATIC_IMPORT)) {
      const prefix = prefixes.find((key) => specifier.startsWith(key));
      const mapped =
        imports.get(specifier) ??
        (prefix === undefined
          ? undefined
          : `${imports.get(prefix)}${specifier.slice(prefix.length)}`);
      if (mapped !== undefined) {
        pending.push(siteUrl(mapped, pageUrl));
      } else if (/^\.{0,2}\//u.test(specifier)) {
        // Any other bare name is one the browser refuses too.
        pending.push(siteUrl(specifier, from));
      }
    }
  };

  for (const [, attrs = ""] of html.matchAll(LINK)) {
    if (/^(?:stylesheet|modulepreload)$/iu.test(attribute(attrs, "rel") ?? "")) {
      pending.push(siteUrl(attribute(attrs, "href") ?? "", pageUrl));
    }
  }
  for (const [, attrs = "", body = ""] of html.matchAll(SCRIPT)) {
    const src = attribute(attrs, "src");
    if (src !== undefined) {
      pending.push(siteUrl(src, pageUrl));
    } else if (attribute(attrs, "type") === "module") {
      queueImports(body, pageUrl);
    }
  }

  const found = new Set<string>();
  for (const target of pending) {
    if (target === null || !target.pathname.startsWith(`${base}/`)) {
      continue;
    }
    const path = target.pathname.slice(base.length);
    const request = `${path}${target.search}`;
    const file = found.has(request) ? null : writtenFile(path, outDir);
    if (file === null) {
      continue;
    }
    found.add(request);
    if (path.endsWith(".js")) {
      queueImports(readFileSync(file, "utf8"), target.href);
    } else if (path.endsWith(".css")) {
      for (const [, sheet = ""] of readFileSync(file, "utf8").matchAll(CSS_IMPORT)) {
        pending.push(siteUrl(sheet, target.href));
      }
    }
  }
  return [...found];
}
