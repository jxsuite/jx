/**
 * Markdown — the markdown format-extension class for Jx
 *
 * Single class carrying every format capability:
 *
 * - Static `parse` (markdown source → Jx document) — browser-safe
 * - Static `serialize` (Jx document → markdown source) — browser-safe
 * - Static `discover` / `load` (compile-time content access) — node-only, dynamic imports
 * - Instance `resolve` (runtime on-demand access for `$prototype: "Markdown"` state)
 *
 * The node-only capabilities dynamically import `node:fs` / `./md.ts` inside the method so this
 * module stays importable in the browser (studio calls parse/serialize in-process).
 *
 * @module @jxsuite/parser/markdown
 * @license MIT
 */

import { compileExclude } from "./content-rules.ts";
import { frontmatterErrorLine, unclosedFrontmatter } from "./source-lines.ts";
import { transpileJxMarkdown } from "./transpile.ts";
import { serializeJxMarkdown } from "./serialize.ts";
import type { SerializeOptions } from "./serialize.ts";
import type { JsonValue, JxDocument } from "@jxsuite/schema/types";
import type { ContentLoaderEntry, MarkdownFileResult } from "./types.ts";

export interface MarkdownLoadOptions {
  /** Options for the MarkdownDirective plugin (allowedNames, prefix, ...). */
  directiveOptions?: unknown;
  /** Enable remark-directive parsing. Implied by directiveOptions. */
  directives?: boolean;
  /**
   * Resolved content-source root directory. When set, entries in subdirectories get path-based ids
   * (`studio/canvas` for `studio/canvas.md`, `/index` stripped); files directly at the root keep
   * basename ids.
   */
  sourceRoot?: string;
  /**
   * The content type's `alerts` option: alert type → custom element, or `false` to leave GitHub
   * alerts (`> [!NOTE]`) as plain blockquotes. Absent renders the built-in callout markup.
   */
  alerts?: JsonValue;
  /** Told of each `[!type]` marker whose type is not enabled (it stays a blockquote). */
  onUnknownAlert?: (type: string) => void;
  /**
   * Read the frontmatter and leave the body unparsed: the entry comes back without `$children` and
   * without the `_meta` fields read from the body (`excerpt`, `toc`, `readingTime`, `wordCount`).
   * The content loader asks for this when a host loads a collection lazily, and loads the file
   * again without it once the entry is actually returned (specs/extensions.md §8).
   */
  deferBody?: boolean;
}

/** Options for {@link Markdown.discover}. */
export interface MarkdownDiscoverOptions {
  /** Directory the `source` is relative to. */
  baseDir?: string;
  /**
   * Glob patterns, relative to the source directory, for files (and whole directories) to leave
   * out. A directory every file of which is excluded is not read at all.
   */
  exclude?: readonly string[];
}

/**
 * Markdown format class. Satisfies the Jx external class contract ($prototype + instance resolve)
 * and the format capability contract (static parse / serialize / discover / load).
 *
 * @example
 *   { "$prototype": "Markdown", "$src": "@jxsuite/parser/Markdown.class.json", "src": "./post.md" }
 */
export class Markdown {
  config: { src: string; basePath?: string } & MarkdownLoadOptions;

  constructor(config: { src: string; basePath?: string } & MarkdownLoadOptions) {
    this.config = config;
  }

  /** Transpile Jx Markdown source into a complete Jx JSON document (browser-safe). */
  static parse(source: string): JxDocument {
    try {
      return transpileJxMarkdown(source);
    } catch (error) {
      // The YAML parser names a reason and no line of the file.
      const line = frontmatterErrorLine(source);
      if (line === null) {
        throw error;
      }
      // Not `errorMessage`: Node loads this module, and cannot follow the schema package there.
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`line ${line}: ${reason}`, { cause: error });
    }
  }

  /** Serialize a Jx document to markdown source (browser-safe). See SerializeOptions. */
  static serialize(doc: JxDocument, options?: SerializeOptions): string {
    return serializeJxMarkdown(doc, options);
  }

  /**
   * List .md entry files for a content-type source (file path or directory).
   *
   * A directory is walked in sorted order, so the entries of a collection come back in the same
   * order on every machine. The platform's own directory order is whatever the filesystem happens
   * to return, which made an unsorted listing differ between a laptop and CI.
   */
  static async discover(source: string, options: MarkdownDiscoverOptions = {}): Promise<string[]> {
    const { existsSync } = await import("node:fs");
    const { resolve, extname } = await import("node:path");
    const { walkFiles } = await import("./walk.ts");
    const resolved = options.baseDir ? resolve(options.baseDir, source) : resolve(source);

    if (extname(resolved)) {
      return existsSync(resolved) ? [resolved] : [];
    }
    return walkFiles(
      resolved,
      (name) => name.toLowerCase().endsWith(".md"),
      compileExclude(options.exclude),
    );
  }

  /** Load one markdown file into a content entry (frontmatter → data, body preserved). */
  static async load(
    path: string,
    options: MarkdownLoadOptions = {},
  ): Promise<ContentLoaderEntry[]> {
    const { processMarkdown, readFrontmatter } = await import("./md.ts");
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(path, "utf8");
    if (unclosedFrontmatter(source)) {
      console.warn(
        `${path}:1: the front matter opens with "---" and never closes, so its fields were read ` +
          `as body text. Add a line with "---" after the last field.`,
      );
    }
    const _meta: ContentLoaderEntry["_meta"] = {};
    if (options.deferBody) {
      const { frontmatter, slug } = readFrontmatter(source, path, options.sourceRoot);
      return [{ _meta, body: source, data: frontmatter, id: slug }];
    }
    const result = processMarkdown(source, path, {
      ...(options.directives !== undefined && { directives: options.directives }),
      ...(options.directiveOptions !== undefined && {
        directiveOptions: options.directiveOptions,
      }),
      ...(options.sourceRoot !== undefined && { sourceRoot: options.sourceRoot }),
      ...(options.alerts !== undefined && { alerts: options.alerts }),
      ...(options.onUnknownAlert !== undefined && { onUnknownAlert: options.onUnknownAlert }),
    });
    // `processMarkdown` always derives all four, so every entry carries them.
    _meta.excerpt = result.$excerpt;
    _meta.toc = result.$toc;
    _meta.readingTime = result.$readingTime;
    _meta.wordCount = result.$wordCount;
    return [
      {
        $children: result.$children,
        _meta,
        body: source,
        data: result.frontmatter,
        id: result.slug,
      },
    ];
  }

  /** Runtime on-demand access: parse the configured markdown file. */
  async resolve(): Promise<MarkdownFileResult> {
    const { processMarkdown } = await import("./md.ts");
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const { src, basePath, ...processorConfig } = this.config;
    const filePath = basePath ? resolve(basePath, src) : resolve(src);
    const source = readFileSync(filePath, "utf8");
    return processMarkdown(source, filePath, processorConfig);
  }
}
