/**
 * Csv — CSV content format for Jx
 *
 * RFC 4180-style CSV parsing with schema-driven type coercion, packaged as a Jx format-extension
 * class. `parse` and `rewrite` are pure and browser-safe; `discover`, `load`, and instance
 * `resolve` touch the filesystem (or fetch remote URLs) and dynamically import node modules so the
 * module itself stays importable in the browser.
 *
 * There is no `serialize`, and there will not be one: a collection is a data source entries are
 * loaded FROM, and re-emitting one would mean choosing a quoting style, a line ending and a column
 * order the author already chose. `rewrite` is the narrower promise that covers the case that
 * actually needed it — a rename repairing a reference a row names (specs/extensions.md §8).
 *
 * @module @jxsuite/parser/csv
 * @license MIT
 */

import type { ValueEdit } from "@jxsuite/schema/format-registry";
import type { ContentTypeSchema } from "@jxsuite/schema/types";
import type { ContentLoaderEntry } from "./types.ts";

// ─── CSV parser (minimal, spec-compliant) ────────────────────────────────────

/** One field of a CSV source: where its text is, and what it says. */
interface CsvField {
  /** Offsets of the field's raw text within the source, delimiting commas excluded. */
  start: number;
  end: number;
  /** Unquoted. Padding outside the quotes is trimmed; what is inside them is as written. */
  value: string;
}

/**
 * Split CSV source into rows of fields. A quote opens a quoted run only where a field starts (after
 * any padding), so the inch mark in `5" pipe` is text. A blank line is a row of one empty field,
 * except at the end of the file, where a trailing newline leaves only whitespace behind.
 */
function scanRows(csv: string): CsvField[][] {
  const rows: CsvField[][] = [];
  let row: CsvField[] = [];
  let rowStart = 0;
  let fieldStart = 0;
  let value = "";
  /** The quoted part of `value`, which no trim may reach: `[from, to)`. */
  let from = -1;
  let to = -1;
  let inQuotes = false;

  const endField = (end: number) => {
    const read =
      from === -1
        ? value.trim()
        : value.slice(0, from).trimStart() + value.slice(from, to) + value.slice(to).trimEnd();
    row.push({ end, start: fieldStart, value: read });
    value = "";
    from = -1;
  };

  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i]!;
    if (inQuotes) {
      if (ch !== '"') {
        value += ch;
      } else if (csv[i + 1] === '"') {
        value += '"';
        i += 1;
      } else {
        inQuotes = false;
        to = value.length;
      }
    } else if (ch === '"' && from === -1 && value.trim() === "") {
      inQuotes = true;
      from = value.length;
    } else if (ch === ",") {
      endField(i);
      fieldStart = i + 1;
    } else if (ch === "\n" || (ch === "\r" && csv[i + 1] === "\n")) {
      endField(i);
      rows.push(row);
      row = [];
      if (ch === "\r") {
        i += 1;
      }
      rowStart = i + 1;
      fieldStart = rowStart;
    } else {
      value += ch;
    }
  }
  if (csv.slice(rowStart).trim()) {
    if (inQuotes) {
      to = value.length;
    }
    endField(csv.length);
    rows.push(row);
  }
  return rows;
}

/**
 * Parse a CSV string into an array of objects using the first row as headers. Handles quoted fields
 * with commas and newlines.
 */
export function parseCSV(csv: string): Record<string, string>[] {
  const [header, ...body] = scanRows(csv);
  if (!header) {
    return [];
  }
  return body.map((fields) => {
    const obj: Record<string, string> = {};
    for (const [j, name] of header.entries()) {
      obj[name.value.trim()] = fields[j]?.value ?? "";
    }
    return obj;
  });
}

// ─── Cell-level rewriting ────────────────────────────────────────────────────

/**
 * One authored value to replace, wherever a data cell holds exactly it. `from` is the cell value as
 * `parse` produced it: unquoted, and trimmed outside any quotes. Kept under its own name for
 * importers of this module.
 */
export type { ValueEdit as CsvEdit } from "@jxsuite/schema/format-registry";

/**
 * Write `value` into the space a field's raw text occupied, keeping that field's own conventions.
 *
 * Padding survives because it is the author's, and quoting survives for the same reason — a column
 * written `"a","b"` stays quoted even when the new value would not need it. A value that WOULD be
 * misread unquoted (a comma, a quote, a newline, or padding of its own) is quoted regardless, which
 * is the only case where the output style is not simply the input's.
 */
function encodeField(raw: string, value: string): string {
  const lead = raw.slice(0, raw.length - raw.trimStart().length);
  const trail = raw.slice(raw.trimEnd().length);
  const core = raw.trim();
  const wasQuoted = core.length >= 2 && core.startsWith('"') && core.endsWith('"');
  const mustQuote = /["\r\n,]/.test(value) || value.trim() !== value;
  return lead + (wasQuoted || mustQuote ? `"${value.replaceAll('"', '""')}"` : value) + trail;
}

/**
 * Replace authored cell values in CSV source text, preserving every other byte.
 *
 * The `rewrite` capability (specs/extensions.md §8), and deliberately narrower than `serialize`. A
 * CSV collection is a data source entries are loaded FROM, not a document Jx round-trips, so it has
 * no serializer and never will — quoting style, line endings and column order are the author's and
 * the loader has no opinion about any of them. But the rename refactor does not need a document
 * back; it needs one cell's text changed. Without that, renaming a file a CSV row names updated
 * every other reference and reported this one as a remainder the author had to repair by hand
 * (issue 246).
 *
 * Matching is on the WHOLE cell value as {@link parseCSV} produced it, never on a substring:
 * `hero.jpg` must not rewrite the middle of `my-hero.jpg`. The HEADER row is never touched — it
 * names columns rather than files, `parse` does not expose it as a value, and an edit derived from
 * `parse` output therefore cannot legitimately name it.
 *
 * @param source - The CSV file's original text
 * @param edits - Authored values to replace
 * @returns The source with exactly those cells rewritten
 */
export function rewriteCSV(source: string, edits: readonly ValueEdit[]): string {
  const replacements = new Map<string, string>();
  for (const edit of edits) {
    if (edit.from !== edit.to) {
      replacements.set(edit.from, edit.to);
    }
  }
  if (replacements.size === 0) {
    return source;
  }
  let out = "";
  let cursor = 0;
  for (const field of scanRows(source).slice(1).flat()) {
    const to = replacements.get(field.value);
    if (to === undefined) {
      continue;
    }
    out += source.slice(cursor, field.start);
    out += encodeField(source.slice(field.start, field.end), to);
    cursor = field.end;
  }
  return out + source.slice(cursor);
}

// ─── Type coercion ───────────────────────────────────────────────────────────

export interface CsvOptions {
  /** Content type schema — drives per-column type coercion. */
  schema?: ContentTypeSchema;
  /** Column used as entry id. Default fallback chain: id → sku → slug → Slug → row index. */
  idField?: string;
}

/**
 * Coerce raw CSV row strings to typed values per the schema. - number: strips currency
 * symbols/commas; null for empty cells - boolean: "true" → true, everything else → false - array:
 * comma-split, trimmed, empties dropped
 */
export function coerceCSVRows(
  rows: Record<string, string>[],
  schema?: ContentTypeSchema,
  idField?: string,
): ContentLoaderEntry[] {
  return rows.map((row, i) => {
    const data: ContentLoaderEntry["data"] = { ...row };
    if (schema?.properties) {
      for (const [key, def] of Object.entries(schema.properties)) {
        if (!(key in data)) {
          continue;
        }
        if (def.type === "number") {
          const raw = String(data[key] ?? "").trim();
          if (raw === "") {
            data[key] = null;
          } else {
            const cleaned = raw.replaceAll(/[$€£¥,\s]/g, "");
            const n = Number(cleaned);
            data[key] = Number.isNaN(n) ? null : n;
          }
        } else if (def.type === "boolean") {
          data[key] = String(data[key] ?? "").trim() === "true";
        } else if (def.type === "array") {
          const raw = String(data[key] ?? "").trim();
          data[key] =
            raw === ""
              ? []
              : raw
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean);
        }
      }
    }
    /*
     * SAFETY: each candidate is a cell copied from `row`, so a string, unless the schema typed that
     * column as number, boolean or array and the loop above coerced it. An id column typed that way
     * would put its coerced value here as the entry id (see the coercion rules in the doc comment).
     */
    const id =
      (idField ? (data[idField] as string | undefined) : undefined) ??
      (data.id as string | undefined) ??
      (data.sku as string | undefined) ??
      (data.slug as string | undefined) ??
      (data.Slug as string | undefined) ??
      String(i);
    return { body: null, data, id };
  });
}

// ─── Csv format class ────────────────────────────────────────────────────────

/**
 * CSV format-extension class. Satisfies the Jx external class contract ($prototype + instance
 * resolve) and the format capability contract (static parse / discover / load).
 *
 * @example
 *   { "$prototype": "Csv", "$src": "@jxsuite/parser/Csv.class.json", "src": "./products.csv" }
 */
export class Csv {
  config: { src: string; basePath?: string } & CsvOptions;

  constructor(config: { src: string; basePath?: string } & CsvOptions) {
    this.config = config;
  }

  /** Parse CSV source text into content entries (pure, browser-safe). */
  static parse(source: string, options: CsvOptions = {}): ContentLoaderEntry[] {
    return coerceCSVRows(parseCSV(source), options.schema, options.idField);
  }

  /**
   * Replace authored cell values, preserving every other byte (pure, browser-safe).
   *
   * The `rewrite` capability. Csv declares it and deliberately declares no `serialize`: rows are
   * loaded, not round-tripped, so there is no document to write back — but one cell's text can be
   * changed without inventing an opinion about quoting, line endings or column order. See
   * {@link rewriteCSV}.
   */
  static rewrite(source: string, edits: readonly ValueEdit[] = []): string {
    return rewriteCSV(source, edits);
  }

  /** List .csv entry files for a content-type source (file path or directory). */
  static async discover(source: string, options: { baseDir?: string } = {}): Promise<string[]> {
    const { existsSync, readdirSync } = await import("node:fs");
    const { resolve, extname } = await import("node:path");
    const resolved = options.baseDir ? resolve(options.baseDir, source) : resolve(source);

    if (extname(resolved)) {
      return existsSync(resolved) ? [resolved] : [];
    }
    try {
      return readdirSync(resolved, { recursive: true })
        .filter((f) => String(f).endsWith(".csv"))
        .map((f) => resolve(resolved, String(f)));
    } catch {
      return [];
    }
  }

  /** Load one CSV source (file path or http(s) URL) into content entries. */
  static async load(path: string, options: CsvOptions = {}): Promise<ContentLoaderEntry[]> {
    if (path.startsWith("http://") || path.startsWith("https://")) {
      const response = await fetch(path);
      if (!response.ok) {
        throw new Error(
          `Failed to fetch CSV from ${path}: ${response.status} ${response.statusText}`,
        );
      }
      return Csv.parse(await response.text(), options);
    }
    const { readFileSync } = await import("node:fs");
    return Csv.parse(readFileSync(path, "utf8"), options);
  }

  /** Runtime on-demand access: load the configured source. */
  async resolve(): Promise<ContentLoaderEntry[]> {
    const { src, basePath, ...options } = this.config;
    if (src.startsWith("http://") || src.startsWith("https://")) {
      return Csv.load(src, options);
    }
    const { resolve } = await import("node:path");
    const filePath = basePath ? resolve(basePath, src) : resolve(src);
    return Csv.load(filePath, options);
  }
}
