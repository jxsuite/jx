/**
 * Which places of a collection page draw a field of the entry being written (studio.md §22.5), and
 * the marks the canvas edits those places by.
 *
 * The page is a template and the entry is what fills it, so every place a value appears should lead
 * back to its field. Four marks say so, each an attribute the frame reads on a press:
 *
 * - {@link ENTRY_FIELD_ATTR} on an element whose text is one field, typed in place;
 * - The same on a `<span>` made for each field of a text that mixes fields with literal words;
 * - {@link ENTRY_PROPS_ATTR} on a component instance, for the props it draws as its own text;
 * - {@link ENTRY_MEDIA_ATTR} on whatever draws a picture field, which a press replaces.
 *
 * A field is named by its path in the entry's data (`title`, `specs.0.label`). Inside a list the
 * path holds `${$map.index}`, which the runtime fills row by row.
 *
 * An expression that computes something (`'$' + price`, a lookup, two fields joined) has no field
 * to write back to and is left alone.
 *
 * @docs studio/projects/browse
 */

import {
  isMappedArray,
  isNodeObject,
  isNonNullObject,
  isRef,
  isString,
  templateExpressions,
} from "@jxsuite/schema/guards";
import { STATE_POINTER } from "../ui/state-pointer";
import { ENTRY_FIELD_ATTR, ENTRY_MEDIA_ATTR, ENTRY_PROPS_ATTR } from "../utils/edit-display";
import type { JsonObject, JxDocumentValue, JxMutableNode } from "@jxsuite/schema/types";

/** What the walk needs to know about the entry. */
export interface EntryMarkOptions {
  /** The state key of the page's `ContentEntry`. */
  root: string;
  /** The fields that hold a picture (`format: "image"`). */
  imageFields: ReadonlySet<string>;
  /** The entry's fields as they stand, so only text is offered for typing. */
  fields: Readonly<Record<string, JxDocumentValue | undefined>>;
}

/** A template that draws one field, between literal words (either may be empty). */
interface Binding {
  path: string;
  prefix: string;
  suffix: string;
}

const NAME = String.raw`[A-Za-z_$][\w$]*`;
const STEPS = String.raw`((?:\??\.${NAME})*)`;

/** An empty fallback (`?? ""`) is plumbing: the binding reads as the field it guards. */
const FALLBACK_RE = /\s*(?:\?\?|\|\|)\s*(?:""|'')\s*$/u;

/** `item.label` or `$map.item.label`: a field of a list row. */
const ROW_RE = new RegExp(String.raw`^(?:\$map\??\.)?item${STEPS}$`, "u");

const steps = (tail: string): string[] => tail.split(/\??\./u).filter(Boolean);

/**
 * The list field a repeater draws its rows from, or null when it draws something else (a
 * collection, a computed list).
 */
function listFieldOf(items: JxDocumentValue | undefined, root: string): string | null {
  const text = isRef(items)
    ? items.$ref.replace(/^#\//u, "").replaceAll("/", ".")
    : isString(items)
      ? (/^\$\{(.*)\}$/su.exec(items)?.[1] ?? "")
      : "";
  const match = new RegExp(String.raw`^state\??\.${root}\??\.data${STEPS}$`, "u").exec(
    text.replace(/\s*\?\?\s*\[\s*\]\s*$/u, "").trim(),
  );
  const path = match ? steps(match[1]!) : [];
  return path.length > 0 ? path.join(".") : null;
}

/** The field path one expression reads, or null for anything that is not plainly one field. */
function pathOf(expr: string, options: EntryMarkOptions, list: string | null): string | null {
  const text = expr.replace(FALLBACK_RE, "").trim();
  const entry = new RegExp(String.raw`^state\??\.${options.root}\??\.data${STEPS}$`, "u").exec(
    text,
  );
  if (entry) {
    const path = steps(entry[1]!);
    return path.length > 0 ? path.join(".") : null;
  }
  const row = list === null ? null : ROW_RE.exec(text);
  return row ? [list, "${$map.index}", ...steps(row[1]!)].join(".") : null;
}

/** A `$ref` value written as the template it reads the same as. */
function asTemplate(value: JxDocumentValue | undefined): string | null {
  if (isString(value)) {
    return value.includes("${") ? value : null;
  }
  if (isRef(value) && /^(?:#\/)?(?:state|\$map)\//u.test(value.$ref)) {
    return `\${${value.$ref.replace(/^#\//u, "").replaceAll("/", ".")}}`;
  }
  return null;
}

/** The one field a template draws, with the words around it, or null. */
function bindingOf(
  value: JxDocumentValue | undefined,
  options: EntryMarkOptions,
  list: string | null,
): Binding | null {
  const template = asTemplate(value);
  if (template === null) {
    return null;
  }
  const [only, ...more] = templateExpressions(template);
  if (!only || more.length > 0) {
    return null;
  }
  const path = pathOf(only.expr, options, list);
  const prefix = template.slice(0, only.start);
  const suffix = template.slice(only.end);
  // An escape in the literal words is not the text they render as, so nothing could be matched back.
  return path === null || `${prefix}${suffix}`.includes("\\") ? null : { path, prefix, suffix };
}

/**
 * Whether the field behind `path` can take typed text: a row's field (checked again on write), or a
 * field that is text or not yet set. A number or a date renders as text but is not one.
 */
function takesText(path: string, options: EntryMarkOptions): boolean {
  if (path.includes(".")) {
    return true;
  }
  const value = options.fields[path];
  return value === undefined || value === null || isString(value);
}

/** The fields a mixed text draws, split into its words and one marked span per field, or null. */
function splitText(
  template: string,
  node: JxMutableNode,
  options: EntryMarkOptions,
  list: string | null,
): (JxMutableNode | string)[] | null {
  const parts = templateExpressions(template);
  if (parts.length === 0 || template.includes("\\")) {
    return null;
  }
  const out: (JxMutableNode | string)[] = [];
  let at = 0;
  for (const { start, end, expr } of parts) {
    const path = pathOf(expr, options, list);
    if (path === null || !takesText(path, options)) {
      return null;
    }
    if (start > at) {
      out.push(template.slice(at, start));
    }
    const span: JxMutableNode = {
      attributes: { [ENTRY_FIELD_ATTR]: path },
      tagName: "span",
      textContent: template.slice(start, end),
    };
    if (node.$__layout) {
      span.$__layout = node.$__layout;
    }
    out.push(span);
    at = end;
  }
  if (at < template.length) {
    out.push(template.slice(at));
  }
  return out;
}

function mark(node: JxMutableNode, attribute: string, value: string): void {
  node.attributes = { ...node.attributes, [attribute]: value };
}

/** Mark one element's own text, props and picture. */
function markNode(node: JxMutableNode, options: EntryMarkOptions, list: string | null): void {
  const { textContent } = node;
  const children = Array.isArray(node.children) ? node.children : [];
  const text = bindingOf(textContent, options, list);
  if (text && !text.prefix && !text.suffix) {
    if (takesText(text.path, options)) {
      mark(node, ENTRY_FIELD_ATTR, text.path);
    }
  } else if (isString(textContent) && children.length === 0 && !isString(node.tagName)) {
    // A node with no tag of its own cannot hold spans.
  } else if (isString(textContent) && children.length === 0) {
    const split = splitText(textContent, node, options, list);
    if (split) {
      delete node.textContent;
      node.children = split;
    }
  }

  /* SAFETY: `$props` is a document object, so its values are document values. */
  const props = isNodeObject(node.$props) ? (node.$props as JsonObject) : {};
  const drawn: string[] = [];
  let picture: string | null = null;
  for (const [name, value] of Object.entries(props)) {
    const binding = bindingOf(value, options, list);
    if (!binding) {
      continue;
    }
    if (options.imageFields.has(binding.path)) {
      picture ??= binding.prefix || binding.suffix ? null : binding.path;
    } else if (takesText(binding.path, options)) {
      drawn.push(
        [
          name,
          binding.path,
          encodeURIComponent(binding.prefix),
          encodeURIComponent(binding.suffix),
        ].join("|"),
      );
    }
  }
  if (drawn.length > 0) {
    mark(node, ENTRY_PROPS_ATTR, drawn.join("&"));
  }

  /* SAFETY: an `<img>` may say `src` beside its tag as well as under `attributes`; the property is a
     document value either way. */
  const { src } = node as { src?: JxDocumentValue };
  for (const value of [node.attributes?.src, src]) {
    const binding = bindingOf(value, options, list);
    if (binding && !binding.prefix && !binding.suffix && options.imageFields.has(binding.path)) {
      picture ??= binding.path;
    }
  }
  if (picture !== null) {
    mark(node, ENTRY_MEDIA_ATTR, picture);
  }
}

/**
 * Mark every place `doc` draws a field of the entry, in place. `doc` is the page as the canvas read
 * it, already marked as locked template (`markLayoutNodes`), and the walk marks the rows of its
 * repeaters as template too, so a press on a row is never read as a press on the entry's own body.
 */
export function markEntryFields(doc: JxMutableNode, options: EntryMarkOptions): void {
  const walk = (
    node: JxMutableNode,
    list: string | null,
    layout: JxMutableNode["$__layout"],
  ): void => {
    if (!isNonNullObject(node)) {
      return;
    }
    if (isMappedArray(node)) {
      /* SAFETY: `isMappedArray` established the repeater, whose `items` and `map` these are. */
      const rows = node as { items?: JxDocumentValue; map?: JxMutableNode };
      if (isNonNullObject(rows.map)) {
        walk(rows.map!, listFieldOf(rows.items, options.root), layout);
      }
      return;
    }
    node.$__layout ??= layout;
    const own = node.$__layout;
    const { children } = node;
    markNode(node, options, list);
    if (isMappedArray(children)) {
      /* SAFETY: a repeater as the whole of `children`, which `walk` reads as one before anything. */
      walk(children as JxMutableNode, list, own);
    } else if (Array.isArray(children) && node.children === children) {
      for (const child of children) {
        if (!isString(child)) {
          /* SAFETY: a member of `children` that is not a string is a node or a repeater. */
          walk(child as JxMutableNode, list, own);
        }
      }
    }
  };
  walk(doc, null, doc.$__layout);
}

/** The entry fields a page's queries filter by: a change to one asks for the lists again. */
export function queriedFields(doc: JxMutableNode, root: string): Set<string> {
  const out = new Set<string>();
  const prefix = `${STATE_POINTER}${root}/data/`;
  const walk = (value: JxDocumentValue | undefined): void => {
    if (Array.isArray(value)) {
      for (const member of value) {
        walk(member);
      }
    } else if (isRef(value)) {
      if (value.$ref.startsWith(prefix)) {
        out.add(value.$ref.slice(prefix.length).split("/")[0]!);
      }
    } else if (isNodeObject(value)) {
      for (const member of Object.values(value)) {
        /* SAFETY: a document object's values are document values. */
        walk(member as JxDocumentValue);
      }
    }
  };
  walk(doc.state);
  return out;
}
