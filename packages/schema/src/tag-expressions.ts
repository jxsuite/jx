/**
 * The chosen-tag lint: a tag expression is read once, when its element is created (`spec.md`
 * §19.6), so a value the same document writes later cannot change the tag.
 *
 * Both `jx validate` and Studio judge a document through {@link findTagExpressionDefects}, so the
 * two cannot disagree. The mutating set is read from the schema's own operator defs for the same
 * reason. The lint is advisory: the document still renders, with the tag the first read chose.
 *
 * @docs framework/concepts/expressions
 */

import {
  assignmentOperatorSchema,
  noArgMethodSchema,
  oneArgMethodSchema,
  spliceMethodSchema,
} from "../defs/expression-node.schema";
import {
  bodyReturnsValue,
  isJsonObject,
  isMappedArray,
  isString,
  isTagExpression,
  isTemplateString,
  maskCode,
} from "./guards";
import type { PopoverPath } from "./overlays";
import type { JsonObject, JsonValue, JxElement, JxTagExpression } from "../types";

/** Every rule this module can report. */
export type TagExpressionRule = "tag-discriminant-written" | "tag-discriminant-late";

/** One finding about one element's tag expression and one pointer it reads. */
export interface TagExpressionDefect {
  rule: TagExpressionRule;
  /** The element whose tag is chosen. */
  path: PopoverPath;
  /** The pointer the discriminant reads. */
  pointer: string;
  /** Where the first overlapping write is, or `null` for a pending request. */
  writtenAt: PopoverPath | null;
  message: string;
  detail: string;
  severity: "warn";
}

/** The operators and methods that change what they target. */
const MUTATING: ReadonlySet<string> = new Set([
  ...assignmentOperatorSchema.enum,
  ...noArgMethodSchema.enum,
  ...oneArgMethodSchema.enum,
  spliceMethodSchema.const,
]);

/** The array methods a string body can call to change `state`, which the operator defs do not name. */
const BODY_MUTATORS: ReadonlySet<string> = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
]);

const DOCS = "See docs/framework/concepts/expressions.";

/** What the walks accept: a document, a tag expression, or any JSON inside one. */
type Walkable = JsonValue | JxElement | JxTagExpression | undefined;

/** A pointer split into its scheme and unescaped segments. */
interface Pointer {
  scheme: "state" | "map";
  segments: string[];
}

/** Read a `$ref` string as a pointer, or `null` for any scheme this lint does not compare. */
function pointerPath(ref: string): Pointer | null {
  let scheme: Pointer["scheme"];
  let rest: string;
  if (ref.startsWith("#/state/")) {
    scheme = "state";
    rest = ref.slice("#/state/".length);
  } else if (ref.startsWith("$map/")) {
    scheme = "map";
    rest = ref.slice("$map/".length);
  } else {
    return null;
  }
  const segments = rest
    .split("/")
    .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"));
  return { scheme, segments };
}

/** A pointer back to its string form. */
function pointerText(pointer: Pointer): string {
  const body = pointer.segments
    .map((segment) => segment.replaceAll("~", "~0").replaceAll("/", "~1"))
    .join("/");
  return pointer.scheme === "state" ? `#/state/${body}` : `$map/${body}`;
}

/** Whether either path is a segment-wise prefix of the other. */
function overlaps(a: string[], b: string[]): boolean {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/** Every `$ref` string in an operand tree. */
function operandRefs(operand: Walkable, into: string[] = []): string[] {
  if (Array.isArray(operand)) {
    for (const member of operand) {
      operandRefs(member, into);
    }
  } else if (isJsonObject(operand)) {
    for (const [key, member] of Object.entries(operand)) {
      if (key === "$ref" && isString(member)) {
        into.push(member);
      } else {
        operandRefs(member, into);
      }
    }
  }
  return into;
}

/** A `state` member chain in a body: its literal keys, where it ends and whether a call follows. */
const CHAIN =
  /(?<![\w$])state((?:\s*(?:\?\.|\.)\s*[A-Za-z_$][\w$]*|\s*\[\s*(?:"[^"\n]*"|'[^'\n]*')\s*\])+)/g;
const STEP = /(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)|\[\s*(?:"([^"\n]*)"|'([^'\n]*)')\s*\]/g;
const ASSIGNS = /^\s*(?:(?:[-+*/%&|^]|\*\*|<<|>>>?|&&|\|\||\?\?)?=(?![=>])|\+\+|--)/;

/** One chain found in a body. */
interface Chain {
  segments: string[];
  called: boolean;
  written: boolean;
}

/** Every `state` member chain in `text`, read from the code with strings and comments masked. */
function chainsIn(text: string): Chain[] {
  const code = maskCode(text);
  const chains: Chain[] = [];
  for (const match of code.matchAll(CHAIN)) {
    const start = match.index;
    const end = start + match[0].length;
    // The mask keeps every offset, so the original text holds the keys the mask blanked.
    const original = text.slice(start, end);
    const segments: string[] = [];
    for (const step of original.slice("state".length).matchAll(STEP)) {
      segments.push(step[1] ?? step[2] ?? step[3] ?? "");
    }
    const after = code.slice(end);
    const before = code.slice(0, start);
    chains.push({
      called: /^\s*\(/.test(after),
      segments,
      written: ASSIGNS.test(after) || /(?:\+\+|--)\s*$/.test(before) || /\bdelete\s+$/.test(before),
    });
  }
  return chains;
}

/** The state paths a string body or template reads. A called member is a call, not a read of it. */
function bodyReads(text: string): string[][] {
  const reads: string[][] = [];
  for (const chain of chainsIn(text)) {
    const segments = chain.called ? chain.segments.slice(0, -1) : chain.segments;
    if (segments.length > 0) {
      reads.push(segments);
    }
  }
  return reads;
}

/** The state paths a string body changes: assigned, updated, deleted, or an array method's receiver. */
function bodyWrites(text: string): string[][] {
  const writes: string[][] = [];
  for (const chain of chainsIn(text)) {
    const last = chain.segments.at(-1);
    if (chain.called && last !== undefined && BODY_MUTATORS.has(last)) {
      if (chain.segments.length > 1) {
        writes.push(chain.segments.slice(0, -1));
      }
    } else if (chain.written) {
      writes.push(chain.segments);
    }
  }
  return writes;
}

/** The text inside every `${}` of a template string. */
function templateHoles(template: string): string {
  return [...template.matchAll(/\$\{([^}]*)\}/g)].map((hole) => hole[1]).join(" ; ");
}

/** The reads of one computed state entry, or `null` when the entry is not computed. */
function computedReads(entry: JsonValue | undefined): Pointer[] | null {
  if (isString(entry)) {
    return isTemplateString(entry)
      ? bodyReads(templateHoles(entry)).map((segments) => ({ scheme: "state", segments }))
      : null;
  }
  if (!isJsonObject(entry)) {
    return null;
  }
  if (isJsonObject(entry.$expression)) {
    const { operator } = entry.$expression;
    if (isString(operator) && MUTATING.has(operator)) {
      return null;
    }
    return operandRefs(entry.$expression)
      .map((ref) => pointerPath(ref))
      .filter((pointer) => pointer !== null);
  }
  if (entry.$prototype === "Function" && isString(entry.body) && bodyReturnsValue(entry.body)) {
    return bodyReads(entry.body).map((segments) => ({ scheme: "state", segments }));
  }
  return null;
}

/** A tag expression and where it sits. */
interface TagSite {
  path: PopoverPath;
  repeater: string | null;
  refs: string[];
}

/** A write and where it sits. */
interface Write {
  pointer: Pointer;
  path: PopoverPath;
  repeater: string | null;
}

/** What one walk of the document found. */
interface Collected {
  sites: TagSite[];
  writes: Write[];
  /** Each repeater's own `items` pointer, by repeater path. */
  items: Map<string, Pointer>;
}

/** Walk `value` once, recording tag sites and writes in document order. */
function collect(
  value: Walkable,
  path: PopoverPath,
  repeater: string | null,
  sink: Collected,
): void {
  if (Array.isArray(value)) {
    for (const [index, member] of value.entries()) {
      collect(member, [...path, index], repeater, sink);
    }
    return;
  }
  if (!isJsonObject(value)) {
    return;
  }
  let scope = repeater;
  if (isMappedArray(value)) {
    scope = path.join("/");
    const ref = isJsonObject(value.items) ? value.items.$ref : undefined;
    const items = isString(ref) ? pointerPath(ref) : null;
    if (items?.scheme === "state") {
      sink.items.set(scope, items);
    }
  }
  noteNode(value, path, scope, sink);
  for (const [key, member] of Object.entries(value)) {
    collect(member, [...path, key], scope, sink);
  }
}

/** Record what one object is: a tag site, a mutating node, or a Function with a writing body. */
function noteNode(
  node: JsonObject,
  path: PopoverPath,
  scope: string | null,
  sink: Collected,
): void {
  if (isTagExpression(node.tagName)) {
    sink.sites.push({ path, refs: operandRefs(node.tagName.$expression), repeater: scope });
  }
  const { target } = node;
  if (isString(node.operator) && MUTATING.has(node.operator) && isJsonObject(target)) {
    const pointer = isString(target.$ref) ? pointerPath(target.$ref) : null;
    if (pointer !== null) {
      sink.writes.push({ path, pointer, repeater: scope });
    }
  }
  if (node.$prototype === "Function" && isString(node.body)) {
    for (const segments of bodyWrites(node.body)) {
      sink.writes.push({ path, pointer: { scheme: "state", segments }, repeater: scope });
    }
  }
}

/** The reads of a tag site, closed over computed state entries to a fixpoint. */
function readSet(site: TagSite, state: JsonObject): Pointer[] {
  const reads = new Map<string, Pointer>();
  const queue = site.refs.map((ref) => pointerPath(ref)).filter((pointer) => pointer !== null);
  const visited = new Set<string>();
  for (let pointer = queue.shift(); pointer !== undefined; pointer = queue.shift()) {
    const key = pointerText(pointer);
    if (!reads.has(key)) {
      reads.set(key, pointer);
    }
    const entry = pointer.scheme === "state" ? pointer.segments[0] : undefined;
    if (entry !== undefined && !visited.has(entry)) {
      visited.add(entry);
      queue.push(...(computedReads(state[entry]) ?? []));
    }
  }
  return [...reads.values()];
}

/** The first write, in document order, that changes what `read` reads for a tag at `site`. */
function firstWrite(read: Pointer, site: TagSite, found: Collected): Write | undefined {
  if (read.scheme === "state") {
    return found.writes.find(
      (write) =>
        write.pointer.scheme === "state" && overlaps(write.pointer.segments, read.segments),
    );
  }
  const items = site.repeater === null ? undefined : found.items.get(site.repeater);
  return found.writes.find((write) =>
    write.pointer.scheme === "map"
      ? write.repeater === site.repeater && overlaps(write.pointer.segments, read.segments)
      : items !== undefined && overlaps(write.pointer.segments, items.segments),
  );
}

/**
 * Every element in `doc` whose chosen tag reads a pointer the same document writes, or a request
 * that has not settled by the time the element is created.
 *
 * Writes through an alias, and writes a `$src` module makes, are not seen.
 *
 * @param doc - The document to check.
 * @returns One finding per element and read pointer, in document order.
 */
export function findTagExpressionDefects(doc: JxElement): TagExpressionDefect[] {
  const found: Collected = { items: new Map(), sites: [], writes: [] };
  collect(doc, [], null, found);
  const state = isJsonObject(doc.state) ? doc.state : {};
  const defects: TagExpressionDefect[] = [];
  for (const site of found.sites) {
    for (const read of readSet(site, state)) {
      const pointer = pointerText(read);
      const write = firstWrite(read, site, found);
      if (write !== undefined) {
        defects.push({
          detail: `It is written at ${write.path.join("/") || "the document root"}. Choose the tag from a value nothing writes, or swap content with a $switch. ${DOCS}`,
          message: `This tag is chosen once, when the element is created, but \`${pointer}\` is written later in this document`,
          path: site.path,
          pointer,
          rule: "tag-discriminant-written",
          severity: "warn",
          writtenAt: write.path,
        });
      }
      const entry = read.scheme === "state" ? state[read.segments[0] ?? ""] : undefined;
      if (isJsonObject(entry) && entry.$prototype === "Request" && entry.timing !== "compiler") {
        defects.push({
          detail: `Its response arrives after the element is created, so the element keeps the tag a pending request selects. Give the request timing "compiler", or choose the tag from a value that is settled. ${DOCS}`,
          message: `This tag is chosen once, when the element is created, but \`${pointer}\` is a request that has not settled by then`,
          path: site.path,
          pointer,
          rule: "tag-discriminant-late",
          severity: "warn",
          writtenAt: null,
        });
      }
    }
  }
  return defects;
}
