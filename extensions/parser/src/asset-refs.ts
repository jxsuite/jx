/**
 * Asset-refs — the media references an entry makes, found and rewritten in place (specs/parser.md
 * §9.2).
 *
 * What a reference becomes depends on where the collection is: a file on the type's asset mount, or
 * a file in an external store. Which references there are does not, so that is here once.
 */

import { isNonNullObject, isString } from "@jxsuite/schema/guards";
import type { ContentTypeSchema, JxElement } from "@jxsuite/schema/types";
import type { ContentNodes } from "./inert.ts";
import type { ContentLoaderEntry } from "./types.ts";

/** Node keys whose value is a media reference the rewrite may remap. */
const ASSET_KEYS = ["src", "poster"] as const;

/** Why a content-relative reference was left as written. */
export type RefProblem = "missing" | "refused";

/** Told of a reference that names a file the collection does not publish. */
export type RefReporter = (value: string, problem: RefProblem) => void;

/** What one document's reference becomes, or null to leave it as written. */
export type AssetRewriter = (value: string, onProblem: RefReporter) => string | null;

/** A value that is already a URL, a template, or a fragment — never a content-relative file. */
export function isNonRelativeRef(value: string): boolean {
  return (
    value === "" ||
    value.startsWith("/") ||
    value.startsWith("#") ||
    value.includes("${") ||
    /^[a-z][\w+.-]*:/i.test(value)
  );
}

/** Rewrite media references on one node and its children, in place. */
function rewriteNodeAssets(
  node: JxElement | string | ContentNodes | undefined,
  rewrite: (value: string) => string | null,
) {
  if (Array.isArray(node)) {
    for (const child of node) {
      rewriteNodeAssets(child, rewrite);
    }
    return;
  }
  if (!isNonNullObject(node)) {
    return;
  }
  const { attributes } = node;
  for (const key of ASSET_KEYS) {
    // The node's own property first, then its attribute of the same name.
    for (const holder of [node, attributes]) {
      const value = holder?.[key];
      if (holder && isString(value)) {
        const rewritten = rewrite(value);
        if (rewritten) {
          holder[key] = rewritten;
        }
      }
    }
  }
  const { children } = node;
  if (Array.isArray(children)) {
    for (const child of children) {
      rewriteNodeAssets(child, rewrite);
    }
  }
}

/** The warning for one asset reference an entry makes that its collection will not publish. */
function assetProblemReporter(typeName: string, entry: ContentLoaderEntry): RefReporter {
  return (value, problem) =>
    console.warn(
      problem === "missing"
        ? `Content type "${typeName}": entry "${entry.id}" references missing asset "${value}"`
        : `Content type "${typeName}": entry "${entry.id}" references "${value}", which the ` +
            `collection does not publish (it is excluded, hidden or a document), so the ` +
            `reference is left as written`,
    );
}

/** The fields a content type's schema declares to hold a media path, alone or in a list. */
function uriFieldsOf(schema: ContentTypeSchema | undefined): string[] {
  /* A field's schema is project.json data, so one that is not an object (a `null` left by an edit)
     declares nothing rather than failing the load. */
  return Object.entries(schema?.properties ?? {}).flatMap(([field, def]) =>
    isNonNullObject(def) &&
    (def.format === "uri-reference" || def.items?.format === "uri-reference")
      ? [field]
      : [],
  );
}

/**
 * Rewrite the media references of one document's entries, in place: those in the body, and those in
 * the frontmatter fields the schema declares `"format": "uri-reference"`.
 */
export function rewriteEntryRefs(
  entries: readonly ContentLoaderEntry[],
  rewrite: AssetRewriter,
  typeName: string,
  schema?: ContentTypeSchema,
): void {
  const uriFields = uriFieldsOf(schema);
  for (const entry of entries) {
    const onProblem = assetProblemReporter(typeName, entry);
    rewriteBodyRefs(entry, rewrite, typeName);

    for (const field of uriFields) {
      const value = entry.data[field];
      if (isString(value)) {
        entry.data[field] = rewrite(value, onProblem) ?? value;
      } else if (Array.isArray(value)) {
        entry.data[field] = value.map((item) =>
          isString(item) ? (rewrite(item, onProblem) ?? item) : item,
        );
      }
    }
  }
}

/**
 * The body half of {@link rewriteEntryRefs}. Separate because a body loaded later (a lazily loaded
 * collection's deferred entry) gets this pass on its own, after its frontmatter had the other half
 * at load.
 */
export function rewriteBodyRefs(
  entry: ContentLoaderEntry,
  rewrite: AssetRewriter,
  typeName: string,
): void {
  const onProblem = assetProblemReporter(typeName, entry);
  for (const child of entry.$children ?? []) {
    rewriteNodeAssets(child, (value) => rewrite(value, onProblem));
  }
}
