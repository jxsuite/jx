/**
 * Schema → grid-column mapping and cell value coercion.
 *
 * Pure functions shared by every grid source: derive `GridColumn[]` from a content-type JSON Schema
 * (same field-type semantics as settings/schema-field-ui `detectFieldType`), infer columns by
 * sniffing rows when no schema exists (pages, schemaless CSV), and convert between typed cell
 * values and the strings that editors, clipboards, and CSV files traffic in. Coercion mirrors the
 * parser extension's `coerceCSVRows` (currency-stripped numbers, `"true"` booleans, comma-split
 * arrays) so grid edits round-trip identically to the runtime content loader.
 */
import { keyToLabel, propLabel } from "../utils/labels";
import {
  isBoolean,
  isJsonObject,
  isNonNullObject,
  isNumber,
  isString,
} from "@jxsuite/schema/guards";
import type { ContentTypeSchema, JsonValue } from "@jxsuite/schema/types";
import type { GridCellValue, GridColumn, GridColumnKind } from "./grid-source";
import type { JsonSchema } from "../ui/schema-form";
import { isMediaFormat } from "../utils/studio-utils";

/** JSON-Schema property as it appears in content-type schemas (superset of ui JsonSchema). */
interface PropSchema extends JsonSchema {
  $ref?: string;
  maxLength?: number;
}

const KIND_WIDTHS: Record<GridColumnKind, number> = {
  array: 220,
  boolean: 70,
  date: 130,
  enum: 140,
  image: 180,
  number: 110,
  readonly: 200,
  reference: 200,
  string: 180,
  text: 340,
};

/** Longest-string width clamp used for sampled string/enum columns. */
function clampWidth(maxLen: number): number {
  return Math.min(340, Math.max(90, Math.round(maxLen * 7.5)));
}

/** Field kind for one schema property — same dispatch as schema-field-ui's detectFieldType. */
export function kindForProp(prop: PropSchema): GridColumnKind {
  if (prop.$ref) {
    return "reference";
  }
  if (prop.enum !== undefined && Array.isArray(prop.enum)) {
    return "enum";
  }
  const format = prop.type === "array" ? undefined : prop.format;
  if (isMediaFormat(format)) {
    return "image";
  }
  if (format === "date" || format === "date-time") {
    return "date";
  }
  switch (prop.type) {
    case "number":
    case "integer": {
      return "number";
    }
    case "boolean": {
      return "boolean";
    }
    case "array": {
      return "array";
    }
    case "object": {
      // Nested objects have no inline editor — surfaced read-only for now.
      return "readonly";
    }
    default: {
      return (prop.maxLength ?? 0) > 200 || prop.format === "markdown" ? "text" : "string";
    }
  }
}

export interface ColumnsFromSchemaOptions {
  /** Field to pin as the identity column (frozen first, still editable unless readonly). */
  idField?: string | undefined;
  /** Extra fields to force read-only. */
  readonlyFields?: string[] | undefined;
}

/**
 * Map a content-type/JSON schema's properties to grid columns. Order: identity field first, then
 * required properties in declaration order, then the rest in declaration order.
 */
export function columnsFromSchema(
  schema: ContentTypeSchema | null | undefined,
  opts: ColumnsFromSchemaOptions = {},
): GridColumn[] {
  const props: [string, PropSchema][] = Object.entries(schema?.properties ?? {});
  const required = new Set(schema?.required);
  const readonly = new Set(opts.readonlyFields);

  const columns = props.map(([field, prop]): GridColumn => {
    const kind = readonly.has(field) ? "readonly" : kindForProp(prop);
    const enumLen = Array.isArray(prop.enum)
      ? Math.max(...prop.enum.map((v) => String(v).length), 4)
      : 0;
    return {
      editable: kind !== "readonly",
      field,
      kind,
      pk: field === opts.idField,
      required: required.has(field),
      schema: prop,
      title: propLabel(prop, field),
      widthHint: kind === "enum" ? clampWidth(enumLen + 3) : KIND_WIDTHS[kind],
    };
  });

  columns.sort((a, b) => {
    const rank = (c: GridColumn) => (c.pk ? 0 : c.required ? 1 : 2);
    const diff = rank(a) - rank(b);
    return diff === 0 ? 0 : diff;
  });
  return columns;
}

/**
 * Infer columns by sniffing row values (pages and schemaless CSV). Keys appear in first-seen order;
 * a column's kind is the narrowest type every non-empty sample value satisfies.
 */
export function inferColumnsFromRows(
  rows: Record<string, GridCellValue>[],
  sampleLimit = 50,
): GridColumn[] {
  const sample = rows.slice(0, sampleLimit);
  const fields: string[] = [];
  for (const row of sample) {
    for (const key of Object.keys(row)) {
      if (!fields.includes(key)) {
        fields.push(key);
      }
    }
  }

  return fields.map((field): GridColumn => {
    const values = sample.flatMap((row) => {
      const value = row[field];
      return value === null || value === undefined || value === "" ? [] : [value];
    });
    const kind = inferKind(values);
    const maxLen = Math.max(...values.map((v) => cellToText(v).length), field.length, 4);
    return {
      editable: true,
      field,
      kind,
      title: keyToLabel(field),
      widthHint: kind === "string" || kind === "text" ? clampWidth(maxLen) : KIND_WIDTHS[kind],
    };
  });
}

function inferKind(values: Exclude<GridCellValue, null>[]): GridColumnKind {
  if (values.length === 0) {
    return "string";
  }
  if (values.some((v) => Array.isArray(v))) {
    return "array";
  }
  const texts = values.map(String);
  if (values.every((v) => isBoolean(v)) || texts.every((t) => /^(true|false)$/i.test(t))) {
    return "boolean";
  }
  if (
    values.every((v) => isNumber(v)) ||
    texts.every((t) => t.trim() !== "" && !Number.isNaN(Number(t.replaceAll(/[$€£¥,\s]/g, ""))))
  ) {
    return "number";
  }
  if (texts.every((t) => /^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(t))) {
    return "date";
  }
  if (texts.some((t) => t.length > 200)) {
    return "text";
  }
  return "string";
}

// ─── Value coercion ───────────────────────────────────────────────────────────

/** Text typed or pasted into a number column that names no number: refused, never read as empty. */
export function isRefusedNumber(raw: JsonValue | undefined, col: GridColumn): boolean {
  return (
    col.kind === "number" &&
    isString(raw) &&
    raw.trim() !== "" &&
    coerceCellInput(raw, col) === null
  );
}

/** What the grid says when it refuses one. */
export function refusedNumberMessage(raw: JsonValue | undefined): string {
  return `"${String(raw)}" is not a number. The cell keeps its value.`;
}

/**
 * Coerce editor/clipboard input to the column's typed value. Empty input clears to null. Number and
 * array semantics mirror the parser extension's coerceCSVRows.
 */
export function coerceCellInput(raw: JsonValue | undefined, col: GridColumn): GridCellValue {
  if (raw === null || raw === undefined) {
    return null;
  }
  switch (col.kind) {
    case "number": {
      if (isNumber(raw)) {
        return Number.isFinite(raw) ? raw : null;
      }
      const cleaned = String(raw)
        .trim()
        .replaceAll(/[$€£¥,\s]/g, "");
      if (cleaned === "") {
        return null;
      }
      const n = Number(cleaned);
      return Number.isFinite(n) ? n : null;
    }
    case "boolean": {
      if (isBoolean(raw)) {
        return raw;
      }
      // A 1 copied from a database or spreadsheet means true too.
      return ["true", "1"].includes(String(raw).trim().toLowerCase());
    }
    case "array": {
      if (Array.isArray(raw)) {
        return raw.map(String);
      }
      const text = String(raw).trim();
      return text === ""
        ? []
        : text
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
    }
    case "reference": {
      // Relationship VALUES are plain target-entry ids ("jane-doe") — the $ref lives on the
      // Schema property, not in the data (specs/relationships.md; parser resolveContentTypeRefs).
      if (isJsonObject(raw) && "$ref" in raw) {
        const ref = raw.$ref;
        return isString(ref) && ref !== "" ? ref : null;
      }
      const text = String(raw).trim();
      return text === "" ? null : text;
    }
    default: {
      const text = String(raw);
      return text === "" ? null : text;
    }
  }
}

/** Plain-text projection of a cell value — display, clipboard, and CSV share it. */
export function cellToText(value: GridCellValue | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (Array.isArray(value)) {
    return value.join(", ");
  }
  if (isNonNullObject(value)) {
    return value.$ref;
  }
  return String(value);
}
