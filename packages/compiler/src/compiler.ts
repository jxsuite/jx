/**
 * Jx-compiler.js — Compiler orchestrator
 *
 * Routes Jx documents to the appropriate compilation target:
 *
 * - `$prototype: "Class"` → compile-class.js (ES class module, compiler.md §5.6)
 * - Fully static, and the root needs no module → compile-static.js (plain HTML/CSS, zero JS)
 * - Custom element (-) → compile-element.js (lit-html web component)
 * - Dynamic (standard) → compile-client.js (pre-rendered HTML + reactive bindings)
 *
 * Usage (CLI): `bun packages/compiler/src/compile-cli.js <source.json> [output.html]`
 *
 * @license MIT
 * @version 3.0.0
 */

import { erasedDocument } from "./erased.ts";
import { readFileSync } from "node:fs";
import {
  DEFAULT_LIT_HTML_SRC,
  DEFAULT_REACTIVITY_SRC,
  compileStyles,
  createDroppedStyleReport,
  escapeHtml,
  isDynamic,
  observedAttributeNames,
  pageImportMap,
  tagNameToClassName,
  assertExpressionRules,
  takeDroppedReactiveStyles,
  carryStyleHandles,
  buildComponentCSS,
  escapeStyleText,
  inlineStyleSources,
} from "./shared.ts";

import { emitElementModule } from "./targets/compile-element.ts";
import { compileStaticPage } from "./targets/compile-static.ts";
import { compileClient } from "./targets/compile-client.ts";
import { isClassDef, isString } from "@jxsuite/schema/guards";
import { isNativeDocumentPath, parseNativeDocument } from "@jxsuite/schema/jxn";
import type { JxDocument, JxPrototypeDef, JxStyle } from "@jxsuite/schema/types";
import type { FormatRegistry } from "@jxsuite/schema/format-registry";

// Re-exports for consumers
export { isDynamic } from "./shared.ts";
export { compileSiteServer } from "./targets/compile-server.ts";
export { compileElement, compileElementPage } from "./targets/compile-element.ts";
export { compileElementPack, writeElementPack } from "./targets/compile-pack.ts";
export type { ElementPack, ElementPackOptions } from "./targets/compile-pack.ts";
export { compileClient } from "./targets/compile-client.ts";

// ─── Entry ────────────────────────────────────────────────────────────────────

export interface CompileOptions {
  title?: string;
  reactivitySrc?: string;
  litHtmlSrc?: string;
  /**
   * The build's whole import map, prefix keys included. A page that writes its own map writes this
   * one, so a compiled module's package subpath (`lit-html/directives/repeat.js`) resolves there
   * (compiler.md §12). Without it the page maps the two sources above.
   */
  runtimeImports?: Record<string, string>;
  projectStyle?: JxStyle | null;
  /**
   * The file the page's own module is written to, relative to the page. A site build names it where
   * two pages share a directory. Default `app.js`, or `<tagName>.js` for a custom-element page.
   */
  modulePath?: string;
  /** The URL the page loads that module from, when it is not `./<modulePath>`. */
  moduleSrc?: string;
  formats?: FormatRegistry;
  /** Rewrite Function-def `$src` specifiers to served URLs (see CompileElementOptions). */
  rewriteSrc?: (specifier: string) => string;
  /**
   * The URL a `timing: "client"` external class's module is served at (compiler.md §3, §12). A site
   * build supplies it; without it such an entry is a compile error.
   */
  resolveClass?: (def: JxPrototypeDef) => string;
  /**
   * The route prefix a `timing: "server"` entry posts to, deployment base included
   * (`serverRoutePrefix`). Default `"/_jx/server"`, for a site served from its origin root.
   */
  serverBaseUrl?: string;
  /**
   * Inject the color-scheme pre-paint script when `$media` declares a pure scheme query (default
   * true). The site pipeline disables this and injects via the merged <head> instead.
   */
  prePaintScheme?: boolean;
  /**
   * The page language the site pipeline passes alongside the other options. No compile target reads
   * it today: the document's own `lang` is what reaches the emitted markup.
   */
  lang?: string;
  /**
   * Generated case tag to the module specifier (relative to the page module) that defines it. A
   * site build supplies it so a lowered external `$switch` case loads its module on first use.
   */
  caseModules?: ReadonlyMap<string, string>;
  /** A page with nothing for its module to do gets none (compiler.md §2.1). The site build sets it. */
  dropInertModule?: boolean;
}

/** The page-target options {@link compile} forwards only when its caller set them. */
interface PageTargetOverrides {
  prePaintScheme?: false;
  rewriteSrc?: (specifier: string) => string;
}

/**
 * Compile a Jx document to HTML (+ optional JS module files).
 *
 * Routing, first match wins: 0. Root `$prototype` is `"Class"` → ES class module (compiler.md §5.6)
 *
 * 1. Not dynamic, and the root neither declares `formAssociated: true` nor is a custom element that
 *    declares `observedAttributes` → static HTML/CSS, zero JS 2. tagName contains hyphen → custom
 *    element (lit-html) 3. Otherwise → pre-rendered HTML with reactive bindings
 *
 * @param {string | JxDocument} sourcePath - Path to .json file, URL, or raw document object
 * @param {CompileOptions} [opts]
 * @returns {Promise<{
 *   html: string;
 *   files: { path: string; content: string; tagName?: string }[];
 * }>}
 */
export async function compile(sourcePath: string | JxDocument, opts: CompileOptions = {}) {
  const {
    title = "Jx App",
    reactivitySrc = DEFAULT_REACTIVITY_SRC,
    litHtmlSrc = DEFAULT_LIT_HTML_SRC,
    projectStyle = null,
  } = opts;

  let raw: JxDocument;
  if (isString(sourcePath)) {
    const source = readFileSync(sourcePath, "utf8");
    if (isNativeDocumentPath(sourcePath)) {
      raw = parseNativeDocument(source, sourcePath);
    } else {
      const { extname } = await import("node:path");
      const ext = extname(sourcePath).toLowerCase();
      const entry = opts.formats?.byExtension(ext, "parse");
      if (!entry) {
        const { unknownFormatError } = await import("./site/format-host.ts");
        throw unknownFormatError(sourcePath, ext);
      }
      raw = await entry.parseDocument(source);
    }
  } else {
    raw = sourcePath;
  }
  // Function bodies as JavaScript before anything analyses them (spec.md §23.1).
  const unerased = raw;
  raw = erasedDocument(unerased, isString(sourcePath) ? sourcePath : "the document");
  // The erased copy is a new tree that keeps none of the style handles minted before this call.
  // Carry them over, so a slot child keeps the class its rule names.
  carryStyleHandles(unerased, raw);

  // Route 0: a class document (`$prototype: "Class"`, whatever the file is called) → JS class module
  if (isClassDef(raw)) {
    const { compileClassJson } = await import("./targets/compile-class.js");
    const jsContent = compileClassJson(raw);
    // Beside the source and never over it: the extension, and a `.class` before it, become `.js`.
    const outputPath = isString(sourcePath)
      ? sourcePath.replace(/(\.class)?\.[^./\\]+$/, ".js")
      : `${raw.title}.js`;
    return { files: [{ content: jsContent, path: outputPath }], html: "" };
  }

  assertExpressionRules(raw);

  /* Route 1: Fully static → plain HTML/CSS. A form-associated element is never one: only its
     class joins it to a form (spec.md §16.11). Nor is a custom element that declares
     `observedAttributes`: only its module hears an attribute change (spec.md §16.5). Both are asked
     of the root alone, the only place either is declared. */
  const observesAttributes =
    isString(raw.tagName) && raw.tagName.includes("-") && observedAttributeNames(raw).length > 0;
  if (!isDynamic(raw) && raw.formAssociated !== true && !observesAttributes) {
    // The static target emits no module, so it takes no runtime source and no `$src` rewriter.
    const staticOptions: Parameters<typeof compileStaticPage>[1] = { projectStyle, title };
    if (opts.prePaintScheme === false) {
      staticOptions.prePaintScheme = false;
    }
    return compileStaticPage(raw, staticOptions);
  }

  // Route 2: Custom element tagName (contains hyphen) → lit-html web component
  if (raw.tagName && raw.tagName.includes("-")) {
    const { tagName } = raw;
    const className = tagNameToClassName(tagName);
    const moduleContent = emitElementModule(
      raw,
      className,
      [],
      opts.rewriteSrc,
      null,
      opts.serverBaseUrl,
      [],
      opts.resolveClass,
      null,
      opts.caseModules,
    );
    const modulePath = opts.modulePath ?? `${tagName}.js`;
    const moduleFile = {
      content: moduleContent,
      path: modulePath,
      tagName,
    };
    const styleBlock = compileStyles(raw, raw.$media ?? {}, projectStyle);
    /* The page's host element carries no style handle, so the reactive declarations of its own
       style are rules keyed on the tag, as a site's component stylesheet writes them; the module
       sets the variables they read (spec.md §9.1). */
    const hostBlock =
      inlineStyleSources(raw.style, tagName, { host: "light" }).length > 0
        ? `<style>\n${escapeStyleText(buildComponentCSS(tagName, raw.style, null, raw.$media ?? {}))}</style>`
        : "";

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  ${pageImportMap({ litHtmlSrc, reactivitySrc, runtimeImports: opts.runtimeImports })}
  ${styleBlock}${hostBlock}
</head>
<body>
  <${tagName}></${tagName}>
  <script type="module" src="${opts.moduleSrc ?? `./${modulePath}`}"></script>
</body>
</html>`;

    return { files: [moduleFile], html };
  }

  // Route 3: Dynamic with standard tagName → pre-rendered HTML + reactive bindings
  const clientOptions: Parameters<typeof compileClient>[1] = {
    litHtmlSrc,
    projectStyle,
    reactivitySrc,
    ...pageTargetOverrides(opts),
    title,
  };
  if (opts.serverBaseUrl !== undefined) {
    clientOptions.serverBaseUrl = opts.serverBaseUrl;
  }
  if (opts.resolveClass !== undefined) {
    clientOptions.resolveClass = opts.resolveClass;
  }
  if (opts.runtimeImports !== undefined) {
    clientOptions.runtimeImports = opts.runtimeImports;
  }
  if (opts.dropInertModule !== undefined) {
    clientOptions.dropInertModule = opts.dropInertModule;
  }
  if (opts.caseModules !== undefined) {
    clientOptions.caseModules = opts.caseModules;
  }
  if (opts.modulePath !== undefined) {
    clientOptions.modulePath = opts.modulePath;
  }
  if (opts.moduleSrc !== undefined) {
    clientOptions.moduleSrc = opts.moduleSrc;
  }
  return compileClient(raw, clientOptions);
}

/**
 * The `prePaintScheme` and `rewriteSrc` options a page target receives, each present only when the
 * caller set it, so the target's own default applies otherwise.
 */
function pageTargetOverrides(opts: CompileOptions): PageTargetOverrides {
  const overrides: PageTargetOverrides = {};
  if (opts.prePaintScheme === false) {
    overrides.prePaintScheme = false;
  }
  if (opts.rewriteSrc) {
    overrides.rewriteSrc = opts.rewriteSrc;
  }
  return overrides;
}

// ─── CLI ──────────────────────────────────────────────────────────────────────

/**
 * @param {string} src
 * @param {string} [out]
 */
export async function runCli(src: string, out?: string) {
  takeDroppedReactiveStyles();
  const result = await compile(src);
  const dropped = createDroppedStyleReport();
  dropped.note(src);
  for (const message of dropped.messages()) {
    console.warn(message);
  }
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  if (out) {
    writeFileSync(out, result.html, "utf8");
    console.error(`Written to ${out}`);
    const outDir = dirname(out);
    for (const f of result.files) {
      const filePath = join(outDir, f.path);
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, f.content, "utf8");
      console.error(`Written to ${filePath}`);
    }
  } else {
    process.stdout.write(result.html);
  }
}
