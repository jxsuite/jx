/**
 * Labels.ts: the one place Studio turns a key into the words an author reads.
 *
 * Light on purpose: the schema-driven form engine imports it, and `studio-utils` reaches the store.
 * Every label generated from a property, attribute, field, token or section key goes through
 * {@link keyToLabel} or {@link propLabel}.
 */

import { isString } from "@jxsuite/schema/guards";

/** Abbreviations that stay uppercase when they are a whole word of a key (lowercase members). */
export const LABEL_ABBREVIATIONS: ReadonlySet<string> = new Set([
  "api",
  "aria",
  "css",
  "html",
  "http",
  "https",
  "id",
  "json",
  "ltr",
  "rtl",
  "seo",
  "sql",
  "svg",
  "ui",
  "uri",
  "url",
  "uuid",
]);

/** Framework-internal keys and the friendly names Studio shows for them. */
export const FRAMEWORK_KEY_LABELS = {
  $export: "Export",
  $prototype: "Prototype",
  $src: "Source",
} as const;

function labelWord(word: string): string {
  const lower = word.toLowerCase();
  if (LABEL_ABBREVIATIONS.has(lower)) {
    return lower.toUpperCase();
  }
  if (lower.endsWith("s") && LABEL_ABBREVIATIONS.has(lower.slice(0, -1))) {
    return `${lower.slice(0, -1).toUpperCase()}s`;
  }
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function labelWords(key: string): string[] {
  const named = Object.entries(FRAMEWORK_KEY_LABELS).find(([k]) => k === key)?.[1];
  if (named !== undefined) {
    return [named];
  }
  const bare = key.startsWith("$") ? key.slice(1) : key;
  const words: string[] = [];
  for (const part of bare.split(/[-_\s]+/)) {
    for (const token of part.replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ")) {
      for (const word of token.replaceAll(/([A-Z]+)([A-Z](?!s$)[a-z])/g, "$1 $2").split(" ")) {
        if (word) {
          words.push(labelWord(word));
        }
      }
    }
  }
  return words;
}

/**
 * Title Case label for a key: camelCase, kebab-case, snake_case and spaced words, abbreviations
 * uppercase, framework keys named from {@link FRAMEWORK_KEY_LABELS}. Idempotent.
 */
export function keyToLabel(key: string): string {
  return labelWords(key).join(" ");
}

/**
 * The same words lowercased, for a sentence that names the field ("Add trusted origins"). An
 * abbreviation or a run of capitals keeps its case.
 */
export function keyToPhrase(key: string): string {
  return labelWords(key)
    .map((w) => (/^.[A-Z]/.test(w) ? w : w.toLowerCase()))
    .join(" ");
}

/** A label from metadata: a non-empty `$label`, then a non-empty schema `title`, then the key. */
export function propLabel(
  entry: { $label?: unknown; title?: unknown } | null | undefined,
  key: string,
): string {
  const label = entry?.$label;
  if (isString(label) && label) {
    return label;
  }
  const title = entry?.title;
  if (isString(title) && title) {
    return title;
  }
  return keyToLabel(key);
}
