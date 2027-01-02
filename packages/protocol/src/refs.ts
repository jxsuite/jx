/**
 * Refs.ts — pure document reference engine, shared by the rename refactor and the usage query.
 *
 * One structure-aware walk, two directions. {@link walkDocRefs} dispatches by JSON key and hands
 * every reference-bearing string to a visitor; whatever the visitor returns is written back, so a
 * visitor that always returns `null` is a pure reader. Three passes are built on it:
 *
 * - `rewriteDocRefs` — recompute every file-path reference across a rename (Pillar B).
 * - `rewriteTagName` — rename a custom-element tag wherever it is used (Pillar C).
 * - `countTagUses` — the same tag walk, counting instead of writing (the usage query).
 * - `collectTagUses` — the same tag walk again, counting every tag at once (the dependency graph).
 *
 * The walk dispatches by JSON key rather than searching strings, and mutates the passed document in
 * place — callers parse a fresh object per file, so this is safe. Precision comes from
 * `rewriteRef`'s resolve-and-compare gate in paths.ts: a reference is only rewritten (or counted as
 * a usage) when it actually resolves to the file in question.
 *
 * **A reference is not always a value.** Three of the four visit helpers offer a value under a
 * container-plus-position; {@link visitKeys} offers a map's KEYS, because `project.json`'s `copy`
 * map names the files it copies there. Everything downstream is unchanged — a key is renamed by the
 * same visitor returning the same kind of string — but the fourth shape had to exist before the
 * walk could see the reference at all (issue 242).
 *
 * The visitor seam is what stops the read side from being a second, drifting copy of the key list.
 * A new reference-bearing key added below is a key the usage count sees on the same commit.
 *
 * @docs studio/projects/pages-layouts-components
 */

import { CSS_URL_PATTERN } from "./project-state.ts";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import {
  looksLikeFileRef,
  refReadings,
  rewritePageLink,
  rewriteRef,
  URL_REF_TYPES,
} from "./ref-paths.ts";
import type { RemapCtx } from "./ref-paths.ts";

/** A single reference rewrite, for the rename report. */
export interface RefChange {
  refType: string;
  from: string;
  to: string;
}

export interface RewriteResult {
  doc: JsonValue;
  changes: RefChange[];
}

/** The outcome of {@link rewriteTagName}: the same document, and how many nodes were renamed. */
export interface TagRewriteResult {
  doc: JsonValue;
  count: number;
}

/**
 * One visit of a reference-bearing string.
 *
 * @param value - The raw authored reference, exactly as written.
 * @param refType - Which key carried it (`$ref`, `$layout`, `attr`, `imports`, `$elements`, `url`,
 *   `source`, `copy` for a map KEY naming a copied file, or `path` for a value matched by shape
 *   rather than by key name).
 * @param rootRelativeBare - Whether a bare value resolves against the project root (`$layout`,
 *   `copy`).
 * @returns A replacement string to write back, or `null` to leave the document untouched.
 */
export type RefVisitor = (
  value: string,
  refType: string,
  rootRelativeBare: boolean,
) => string | null;

/**
 * Keys whose string values are PROSE, and are therefore never offered to the shape fallback.
 *
 * A page that writes "see layouts/base.json" in its body text names a file without referencing it,
 * and rewriting that sentence during a rename would be vandalism. Almost every such string is
 * already excluded by the whitespace test in `looksLikeFileRef`; these two keys are where a
 * single-token one is plausible, and a whole-repo survey of file-shaped string values found
 * non-reference hits under no other key.
 */
const PROSE_KEYS = new Set(["textContent", "innerHTML"]);

/** A component prop that carries a link, by its name: `ctaHref`, `props.cta2Href`. */
const LINK_KEY_RE = /href$/iu;

/** Offer a link prop, or the default a prop declares for one, when it is a site-rooted address. */
function visitLinkProp(node: JsonObject, key: string, visit: RefVisitor): boolean {
  const value = node[key];
  const container = isJsonObject(value) ? value : node;
  const at = isJsonObject(value) ? "default" : key;
  const link = container[at];
  if (!isString(link) || !link.startsWith("/")) {
    return false;
  }
  visitScalar(container, at, "href", visit, false);
  return true;
}

/** Offer a scalar string reference under `key` to the visitor, writing back any replacement. */
function visitScalar(
  container: JsonObject,
  key: string,
  refType: string,
  visit: RefVisitor,
  rootRelativeBare: boolean,
): void {
  const value = container[key];
  if (!isString(value)) {
    return;
  }
  const out = visit(value, refType, rootRelativeBare);
  if (out !== null) {
    container[key] = out;
  }
}

/**
 * Offer every KEY of a map to the visitor, renaming in place and preserving insertion order.
 *
 * The fourth visit helper, and the only one whose reference is not a value. `project.json`'s `copy`
 * map names its sources in its keys (`{"assets/brochure.pdf": "brochure.pdf"}`), so a walk that
 * only ever offered values could not see them at all — renaming a copied file reported zero
 * references and rewrote nothing (issue 242).
 *
 * Order is preserved by rebuilding rather than by deleting one key and re-adding it: a plain
 * `delete` + set moves the renamed entry to the end, which is a diff on a file nobody edited. When
 * a rename collides with an existing key the later entry wins, exactly as an authored duplicate
 * would.
 */
function visitKeys(
  container: JsonObject,
  refType: string,
  visit: RefVisitor,
  rootRelativeBare: boolean,
): void {
  const entries = Object.entries(container);
  const renamed = entries.map(([key, value]): [string, JsonValue] => {
    const out = visit(key, refType, rootRelativeBare);
    return [out === null ? key : out, value];
  });
  if (renamed.every(([key], i) => key === entries[i]![0])) {
    return;
  }
  for (const [key] of entries) {
    delete container[key];
  }
  for (const [key, value] of renamed) {
    container[key] = value;
  }
}

/** Offer a string array member (e.g. an `$elements` entry) to the visitor. */
function visitIndexed(arr: JsonValue[], index: number, refType: string, visit: RefVisitor): void {
  const value = arr[index];
  if (!isString(value)) {
    return;
  }
  const out = visit(value, refType, false);
  if (out !== null) {
    arr[index] = out;
  }
}

/** Offer every `url(...)` target inside a CSS string to the visitor. */
function visitUrls(value: string, visit: RefVisitor): string {
  return value.replaceAll(CSS_URL_PATTERN, (match, quote: string, inner: string) => {
    const out = visit(inner.trim(), "url", false);
    return out === null ? match : `url(${quote}${out}${quote})`;
  });
}

/** Walk a `style` value tree, visiting `url(...)` in every string it contains. */
function walkStyle(node: JsonValue | undefined, visit: RefVisitor): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      const item = node[i];
      if (isString(item)) {
        const out = visitUrls(item, visit);
        if (out !== item) {
          node[i] = out;
        }
      } else {
        walkStyle(item, visit);
      }
    }
    return;
  }
  if (!isJsonObject(node)) {
    return;
  }
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (isString(value)) {
      const out = visitUrls(value, visit);
      if (out !== value) {
        node[key] = out;
      }
    } else {
      walkStyle(value, visit);
    }
  }
}

/**
 * Recursive document walk dispatching each reference-bearing key to `visit`.
 *
 * This is the single definition of "what counts as a reference" in a Jx document. Mutates `doc`
 * only where the visitor asks it to.
 */
export function walkDocRefs(node: JsonValue | undefined, visit: RefVisitor): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      walkDocRefs(item, visit);
    }
    return;
  }
  if (!isJsonObject(node)) {
    return;
  }
  for (const key of Object.keys(node)) {
    const value = node[key];
    switch (key) {
      case "$ref": {
        // File-path $ref only; state-scope refs (#/…, $map/…) are filtered by classifyRef.
        visitScalar(node, key, "$ref", visit, false);
        break;
      }
      case "$layout": {
        visitScalar(node, key, "$layout", visit, true);
        break;
      }
      case "$src":
      case "$implementation": {
        visitScalar(node, key, key, visit, false);
        break;
      }
      case "src": {
        visitScalar(node, key, "attr", visit, false);
        break;
      }
      case "href": {
        // A component's own `href` prop declares its default in an object.
        if (!visitLinkProp(node, key, visit)) {
          visitScalar(node, key, "href", visit, false);
        }
        break;
      }
      case "imports": {
        if (isJsonObject(value)) {
          for (const name of Object.keys(value)) {
            visitScalar(value, name, "imports", visit, false);
          }
        }
        break;
      }
      case "$elements": {
        if (Array.isArray(value)) {
          for (let i = 0; i < value.length; i += 1) {
            if (isString(value[i])) {
              visitIndexed(value, i, "$elements", visit);
            } else {
              walkDocRefs(value[i], visit);
            }
          }
        } else {
          walkDocRefs(value, visit);
        }
        break;
      }
      case "style": {
        walkStyle(value, visit);
        break;
      }
      case "copy": {
        /*
         * `project.json`'s declarative copy map (site-architecture.md §5). Its KEYS are project
         * files and its VALUES are destinations inside `outDir` — a directory the project does not
         * contain and a rename can never move. So the key is visited and the value deliberately is
         * not: offering the value to the shape fallback, which is what happened before, meant
         * renaming a file at the project root could rewrite an unrelated copy DESTINATION that
         * merely shared its name.
         */
        if (isJsonObject(value)) {
          visitKeys(value, "copy", visit, true);
        }
        break;
      }
      case "source": {
        /*
         * A content collection's source (site-architecture.md §6), which may name a single file
         * (`./content/listings.csv`) or a DIRECTORY (`./content/posts/`).
         *
         * Named rather than left to the shape fallback because a directory has no extension, and
         * the extension test is exactly what keeps that fallback from admitting every route and
         * bare word. Here the key is known and the value's shape is not diagnostic, so the value is
         * offered unconditionally and precision stays where it always was — the caller's
         * resolve-and-compare gate, which only matches a value resolving to the file or directory
         * in question. A remote `https://…` source is filtered by `classifyRef` before that.
         */
        visitScalar(node, key, "source", visit, false);
        break;
      }
      /*
       * Everything else, by SHAPE.
       *
       * The cases above are the keys that carry a reference BY NAME, and for years that list was
       * taken to be the whole of it. It is not: the commonest media reference in a real project is
       * a schema-typed component prop (`$props.bg`, `attributes["props.image"]`), and beside it sit
       * a content entry's frontmatter (`cover:`), a prop schema's `default`, `project.json`'s
       * `defaults.layout`, `poster`, `srcset` and `$head` meta `content`. Measured across the
       * committed starters, 73 of 101 files under `public/` were used and reported zero.
       *
       * Naming those keys one at a time would be the same mistake with a longer list — the next
       * extension to define a media-typed prop would reopen it. So an unrecognised string is
       * offered whenever it is SHAPED like a file, and precision stays where it already was: the
       * caller's resolve-and-compare gate, which only counts a value that resolves to the exact
       * file in question.
       */
      default: {
        if (LINK_KEY_RE.test(key) && visitLinkProp(node, key, visit)) {
          break;
        }
        if (isString(value)) {
          if (!PROSE_KEYS.has(key) && looksLikeFileRef(value)) {
            visitScalar(node, key, "path", visit, false);
          }
        } else if (Array.isArray(value)) {
          for (let i = 0; i < value.length; i += 1) {
            const item = value[i];
            if (isString(item)) {
              if (!PROSE_KEYS.has(key) && looksLikeFileRef(item)) {
                visitIndexed(value, i, "path", visit);
              }
            } else {
              walkDocRefs(item, visit);
            }
          }
        } else {
          walkDocRefs(value, visit);
        }
      }
    }
  }
}

/** Rewrite every file-path reference in `doc` for a rename described by `ctx`. Mutates `doc`. */
export function rewriteDocRefs(doc: JsonValue, ctx: RemapCtx): RewriteResult {
  const changes: RefChange[] = [];
  walkDocRefs(doc, (value, refType, rootRelativeBare) => {
    const urlRef = URL_REF_TYPES.has(refType);
    for (const reading of refReadings(value, urlRef)) {
      let out = rewriteRef(reading, ctx, rootRelativeBare, urlRef);
      if (out === null && refType === "href") {
        const link = rewritePageLink(reading.core, ctx);
        out = link === null ? null : link + reading.suffix;
      }
      if (out !== null) {
        changes.push({ from: value, refType, to: out });
        return out;
      }
    }
    return null;
  });
  return { changes, doc };
}

/**
 * Recursive tag walk: every object node carrying a string `tagName`, in document order. The one
 * traversal behind {@link rewriteTagName}, {@link countTagUses} and {@link collectTagUses}, so the
 * write side, the usage count and the dependency graph cannot disagree about what a use is.
 */
function walkTagNodes(node: JsonValue | undefined, visit: (node: JsonObject, tag: string) => void) {
  if (Array.isArray(node)) {
    for (const item of node) {
      walkTagNodes(item, visit);
    }
    return;
  }
  if (!isJsonObject(node)) {
    return;
  }
  if (isString(node.tagName)) {
    visit(node, node.tagName);
  }
  for (const key of Object.keys(node)) {
    walkTagNodes(node[key], visit);
  }
}

/**
 * With `newTag` set, every `tagName === oldTag` is rewritten; with `newTag` null, they are only
 * counted — the read side of the same traversal.
 */
function walkTags(
  node: JsonValue | undefined,
  oldTag: string,
  newTag: string | null,
  counter: { n: number },
): void {
  walkTagNodes(node, (found, tag) => {
    if (tag === oldTag) {
      if (newTag !== null) {
        found.tagName = newTag;
      }
      counter.n += 1;
    }
  });
}

/**
 * Rename a custom-element tag throughout `doc` — instance nodes (`<old-tag>`), mapped-list
 * `map.tagName`, and the component definition file's own root `tagName`. File references (`$ref`,
 * `$elements`, `cases`) are intentionally left to `rewriteDocRefs`, so the two passes compose.
 * Mutates `doc`.
 */
export function rewriteTagName(doc: JsonValue, oldTag: string, newTag: string): TagRewriteResult {
  const counter = { n: 0 };
  if (oldTag !== newTag) {
    walkTags(doc, oldTag, newTag, counter);
  }
  return { count: counter.n, doc };
}

/**
 * How many nodes in `doc` carry `tagName === tag`. Read-only; `doc` is never touched.
 *
 * A component's OWN definition file answers 1 for its root node, which is why the usage query skips
 * the definition file rather than subtracting one — a component may legitimately nest itself.
 */
export function countTagUses(doc: JsonValue, tag: string): number {
  const counter = { n: 0 };
  walkTags(doc, tag, null, counter);
  return counter.n;
}

/**
 * Every `tagName` in `doc` with its use count: {@link countTagUses} for all tags at once. Read-only.
 * `collectTagUses(doc).get(tag) ?? 0` equals `countTagUses(doc, tag)` for every tag, because both
 * are the same walk.
 */
export function collectTagUses(doc: JsonValue): Map<string, number> {
  const uses = new Map<string, number>();
  walkTagNodes(doc, (_node, tag) => {
    uses.set(tag, (uses.get(tag) ?? 0) + 1);
  });
  return uses;
}
