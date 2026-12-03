/**
 * Structured-data.ts — Search appearance's Schema.org form, as pure functions over a `$head` array.
 *
 * The build serializes an object `textContent` under `attributes: { type: "application/ld+json" }`
 * (site-architecture.md §8.5); this module reads and writes exactly that shape and nothing else,
 * which is why {@link isStructuredDataEntry} looks at `attributes` alone, as the build does. What
 * the form offers is `data/structured-data-meta.json`: a reviewer edits the types without reading
 * code.
 *
 * **The form edits one block and keeps the rest.** The first page `$head` entry whose `textContent`
 * is a plain object with an offered `@type` and no `@graph` is the one edited; every other JSON-LD
 * block, and every property the table does not model, is named and left as authored
 * (site-architecture.md §8.6).
 *
 * **Writes are copy-on-write.** The block's `textContent` is cloned, the clone edited, and a new
 * entry assigned at the same index, as `upsertMeta` assigns a new entry: a markdown page hands the
 * mutator a shallow copy of frontmatter `$head`, and a JSON page hands over a reactive proxy that
 * `structuredClone` refuses.
 *
 * @docs studio/editing/frontmatter
 */

import structuredDataMeta from "../../data/structured-data-meta.json";
import { jsonClone } from "../utils/studio-utils";
import type { HeadLayers } from "./head-panel";
import type { SeoWarningView } from "../surfaces/seo";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue, JxHeadEntry, JxMutableNode } from "@jxsuite/schema/types";

/** The media type that makes a `<script>` a JSON-LD block. */
export const LD_JSON = "application/ld+json";

/** How a property is drawn: `choice` is the only enumerated one, the rest take any text. */
export type StructuredKind = "text" | "multiline" | "url" | "date" | "media" | "choice";

/** One field of a type: a dotted path into the block, and how its row is drawn. */
export interface StructuredProperty {
  path: string;
  label: string;
  kind: StructuredKind;
  options?: { value: string; label: string }[];
}

/** What a consumer needs of a type, and where that was read (Schema.org itself requires nothing). */
export interface StructuredRequirements {
  source: string;
  read: string;
  consumer?: string;
  required: string[];
}

/** One offered type, with `extends` already resolved. */
export interface StructuredDataType {
  type: string;
  label: string;
  objects: Record<string, string>;
  properties: StructuredProperty[];
  requirements: StructuredRequirements;
}

interface RawType {
  type: string;
  label: string;
  extends?: string;
  objects?: Record<string, string>;
  properties?: StructuredProperty[];
  requirements?: StructuredRequirements;
}

/* SAFETY: `data/structured-data-meta.json` is this module's own catalog, and the table test in
   `tests/structured-data.test.ts` pins every type to this shape. */
const RAW_TYPES = structuredDataMeta.types as RawType[];

/** The context every block this form writes carries. */
const CONTEXT = structuredDataMeta.context;

function resolveType(raw: RawType): StructuredDataType {
  const parent = raw.extends ? RAW_TYPES.find((t) => t.type === raw.extends) : undefined;
  const base = parent ? resolveType(parent) : null;
  return {
    label: raw.label,
    objects: { ...base?.objects, ...raw.objects },
    properties: [...(base?.properties ?? []), ...(raw.properties ?? [])],
    requirements: raw.requirements ?? base?.requirements ?? { read: "", required: [], source: "" },
    type: raw.type,
  };
}

/** The offered types, in the table's order, with `extends` resolved. */
export const STRUCTURED_DATA_TYPES: readonly StructuredDataType[] = RAW_TYPES.map((raw) =>
  resolveType(raw),
);

/** One offered type by its `@type`, or `undefined`. */
export function structuredDataType(type: string): StructuredDataType | undefined {
  return STRUCTURED_DATA_TYPES.find((t) => t.type === type);
}

type HeadSlot = JxHeadEntry | null | undefined;
const isPlain = isJsonObject;

/**
 * Whether an entry is a JSON-LD block: a `<script>` whose `attributes.type` is the JSON-LD media
 * type. A top-level `type` is not read, because the build never renders one (site-architecture.md
 * §8.5).
 */
export function isStructuredDataEntry(entry: HeadSlot): boolean {
  if (entry?.tagName !== "script") {
    return false;
  }
  const type = entry.attributes?.type;
  return isString(type) && type.trim().toLowerCase() === LD_JSON;
}

/** The `@type` names of a node, joined, or `""`. */
function typeNames(node: JsonValue | undefined): string {
  if (!isPlain(node)) {
    return "";
  }
  const type = node["@type"];
  if (Array.isArray(type)) {
    return type.filter((t) => isString(t)).join(", ");
  }
  return isString(type) ? type : "";
}

/**
 * A block named for a reader: its `@type` (joined when an array), the node types of an `@graph` or
 * of a top-level array, or `JSON-LD` for text and for anything with no type.
 */
export function structuredLabel(entry: HeadSlot): string {
  const content: JsonValue | undefined = entry?.textContent;
  let names: string[] = [];
  if (Array.isArray(content)) {
    names = content.map((node: JsonValue) => typeNames(node));
  } else if (isPlain(content)) {
    const graph = content["@graph"];
    names = Array.isArray(graph) ? graph.map((node) => typeNames(node)) : [typeNames(content)];
  }
  const joined = names.filter(Boolean).join(", ");
  return joined === "" ? "JSON-LD" : joined;
}

/** A block named for the aside list, which also says what kind of container it is. */
function blockLabel(entry: HeadSlot): string {
  const content = entry?.textContent;
  if (isString(content)) {
    return "JSON-LD text";
  }
  if (isPlain(content) && Array.isArray(content["@graph"])) {
    return `@graph: ${structuredLabel(entry)}`;
  }
  return structuredLabel(entry);
}

/** The edited block: its index, content and offered type, or `null` when the page has none. */
function findEdited(
  head: readonly HeadSlot[],
): { index: number; content: JsonObject; type: StructuredDataType } | null {
  for (const [index, entry] of head.entries()) {
    const content = entry?.textContent;
    if (isStructuredDataEntry(entry) && isPlain(content) && !("@graph" in content)) {
      const kind = content["@type"];
      const type = isString(kind) ? structuredDataType(kind) : undefined;
      if (type) {
        return { content, index, type };
      }
    }
  }
  return null;
}

type Resolved = { state: "ok"; value: JsonValue | undefined } | { state: "blocked"; at: string };

/** Walk a dotted path through plain objects; a non-object in the way blocks it, naming where. */
function resolvePath(content: JsonObject, path: string): Resolved {
  const segments = path.split(".");
  let node: JsonValue | undefined = content;
  for (const [i, segment] of segments.entries()) {
    if (node === undefined) {
      return { state: "ok", value: undefined };
    }
    if (!isPlain(node)) {
      return { at: segments.slice(0, i).join("."), state: "blocked" };
    }
    node = node[segment];
  }
  if (isPlain(node) || Array.isArray(node)) {
    return { at: path, state: "blocked" };
  }
  return { state: "ok", value: node };
}

/** What the form needs to draw the page's block. */
export interface StructuredBlockRead {
  /** Index of the edited entry in `$head`, or `null`. */
  index: number | null;
  /** The edited block's `@type`, or `""`. */
  type: string;
  /** Every drawable path's current text (`""` when absent). */
  values: Record<string, string>;
  /** Modelled paths whose authored shape differs, so the form draws no row for them. */
  blocked: string[];
  /** Properties the table does not model, plus the keys that block a modelled path. */
  kept: string[];
  /** One label per JSON-LD entry the form does not edit. */
  others: string[];
}

/** Properties of `content` the table does not draw, as the kept list names them. */
function keptPaths(
  content: JsonObject,
  type: StructuredDataType,
  blockedAt: Set<string>,
): string[] {
  const modelled = new Set(type.properties.map((p) => p.path));
  const prefixes = new Set(
    type.properties.flatMap((p) =>
      p.path
        .split(".")
        .slice(0, -1)
        .map((_, i, a) => a.slice(0, i + 1).join(".")),
    ),
  );
  const kept: string[] = [];
  const walk = (node: JsonObject, base: string): void => {
    for (const [key, value] of Object.entries(node)) {
      const path = base === "" ? key : `${base}.${key}`;
      if (key === "@type" || (base === "" && key === "@context")) {
        continue;
      }
      if (modelled.has(path) || blockedAt.has(path)) {
        continue;
      }
      if (prefixes.has(path) && isPlain(value)) {
        walk(value, path);
      } else {
        kept.push(path);
      }
    }
  };
  walk(content, "");
  return kept;
}

/** Read the page's `$head` for the form. */
export function readStructuredData(head: readonly HeadSlot[]): StructuredBlockRead {
  const edited = findEdited(head);
  const others: string[] = [];
  for (const [index, entry] of head.entries()) {
    if (!isStructuredDataEntry(entry) || index === edited?.index) {
      continue;
    }
    const content = entry?.textContent;
    const offered =
      isPlain(content) && !("@graph" in content) && structuredDataType(typeNames(content));
    others.push(offered ? `a second ${typeNames(content)} block` : blockLabel(entry));
  }
  if (!edited) {
    return { blocked: [], index: null, kept: [], others, type: "", values: {} };
  }
  const values: Record<string, string> = {};
  const blocked: string[] = [];
  const blockedAt = new Set<string>();
  for (const property of edited.type.properties) {
    const resolved = resolvePath(edited.content, property.path);
    if (resolved.state === "blocked") {
      blocked.push(property.path);
      blockedAt.add(resolved.at);
      values[property.path] = "";
    } else {
      values[property.path] =
        resolved.value === undefined || resolved.value === null ? "" : String(resolved.value);
    }
  }
  const kept = [...blockedAt, ...keptPaths(edited.content, edited.type, blockedAt)];
  return { blocked, index: edited.index, kept, others, type: edited.type.type, values };
}

/** Every JSON-LD block the page inherits, each with the layer that supplies it. */
export function inheritedStructuredData(layers: HeadLayers): { label: string; donor: string }[] {
  const found: { label: string; donor: string }[] = [];
  const take = (entries: readonly HeadSlot[], donor: string): void => {
    for (const entry of entries) {
      if (isStructuredDataEntry(entry)) {
        found.push({ donor, label: blockLabel(entry) });
      }
    }
  };
  take(layers.site, "Site head");
  for (const level of layers.layouts) {
    take(level.entries, level.name ?? "the layout");
  }
  return found;
}

function headOf(doc: JxMutableNode): JxHeadEntry[] {
  doc.$head ??= [];
  return doc.$head;
}

/**
 * Choose the page's block type. `""` removes the edited block; another offered type rewrites
 * `@type` only (every property stays); with no block, one is appended in the shape the build
 * serializes.
 */
export function setStructuredType(doc: JxMutableNode, type: string): void {
  if (type !== "" && !structuredDataType(type)) {
    throw new RangeError(`"${type}" is not a structured-data type the form offers`);
  }
  const edited = findEdited(doc.$head ?? []);
  if (type === "") {
    if (edited) {
      headOf(doc).splice(edited.index, 1);
    }
    return;
  }
  const head = headOf(doc);
  if (edited) {
    head[edited.index] = {
      ...head[edited.index]!,
      textContent: { ...jsonClone(edited.content), "@type": type },
    };
    return;
  }
  head.push({
    attributes: { type: LD_JSON },
    tagName: "script",
    textContent: { "@context": CONTEXT, "@type": type },
  });
}

/** Whether an object holds nothing but its `@type`. */
function onlyType(node: JsonObject): boolean {
  return Object.keys(node).every((k) => k === "@type");
}

/**
 * Set one property of the edited block (`""` deletes the leaf and prunes any object left holding
 * only `@type`). A no-op with no edited block; a path the type does not declare, or one the
 * authored shape blocks, throws.
 */
export function setStructuredValue(doc: JxMutableNode, path: string, value: string): void {
  const edited = findEdited(doc.$head ?? []);
  if (!edited) {
    return;
  }
  if (!edited.type.properties.some((p) => p.path === path)) {
    throw new RangeError(`"${path}" is not a property of ${edited.type.type}`);
  }
  if (resolvePath(edited.content, path).state === "blocked") {
    throw new RangeError(`"${path}" is authored in a shape the form does not edit`);
  }
  const content = jsonClone(edited.content);
  const segments = path.split(".");
  const chain: JsonObject[] = [content];
  let node = content;
  for (const [i, segment] of segments.slice(0, -1).entries()) {
    let next = node[segment];
    if (!isPlain(next)) {
      if (value === "") {
        break;
      }
      const prefix = segments.slice(0, i + 1).join(".");
      // The table's own test pins that every nested path's parent names its `@type`.
      const made = { "@type": edited.type.objects[prefix] ?? "Thing" };
      node[segment] = made;
      next = made;
    }
    node = next;
    chain.push(node);
  }
  const leaf = segments.at(-1)!;
  if (value === "") {
    if (chain.length === segments.length) {
      delete node[leaf];
    }
    for (let i = chain.length - 1; i > 0; i--) {
      if (onlyType(chain[i]!)) {
        delete chain[i - 1]![segments[i - 1]!];
      }
    }
  } else {
    node[leaf] = value;
  }
  const head = headOf(doc);
  head[edited.index] = { ...head[edited.index]!, textContent: content };
}

/** `startDate` → `start date`. */
function humanize(path: string): string {
  return (path.split(".").at(-1) ?? path).replaceAll(/([A-Z])/g, " $1").toLowerCase();
}

/**
 * The structured-data warnings: text that is not JSON (once), then one per empty property the
 * edited block's type requires of the consumer the table names. An object path is present when it
 * holds any property besides `@type`.
 */
export function structuredDataWarnings(head: readonly HeadSlot[]): SeoWarningView[] {
  const warnings: SeoWarningView[] = [];
  const invalid = head.some((entry) => {
    const content = entry?.textContent;
    if (!isStructuredDataEntry(entry) || !isString(content) || content.includes("${")) {
      return false;
    }
    try {
      JSON.parse(content);
      return false;
    } catch {
      return true;
    }
  });
  if (invalid) {
    warnings.push({
      field: "ld+json",
      id: "structured-data-invalid",
      message: "A structured-data block is not valid JSON, so search engines ignore it.",
    });
  }
  const edited = findEdited(head);
  if (edited) {
    const { consumer, required } = edited.type.requirements;
    for (const path of required) {
      let node: JsonValue | undefined = edited.content;
      for (const key of path.split(".")) {
        node = isPlain(node) ? node[key] : undefined;
      }
      const present = isPlain(node)
        ? !onlyType(node)
        : node !== undefined && node !== null && String(node).trim() !== "";
      if (!present) {
        warnings.push({
          field: `${edited.type.type}.${path}`,
          id: `structured-data-${path}-missing`,
          message: `${edited.type.label} structured data has no ${humanize(path)}, which ${consumer ?? "its consumer"} requires.`,
        });
      }
    }
  }
  return warnings;
}
