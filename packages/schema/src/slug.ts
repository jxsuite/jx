/**
 * How a typed name becomes a path segment, in one place: page, template, entry and collection
 * files, content routes, component tags, project folders and settings entry keys all come from
 * here.
 *
 * Pure string logic with no `node:` imports.
 *
 * @module @jxsuite/schema/slug
 * @license MIT
 * @docs framework/site/content-collections
 */

/**
 * Turn text into one URL path segment: Latin diacritics folded away, `&` read as "and", apostrophes
 * dropped, everything that is not a letter or digit collapsed to single hyphens.
 *
 * Letters and digits of every script are kept, so a Japanese or Cyrillic title still yields a slug
 * made of its own words. Diacritics are folded only on a Latin base letter, because in Devanagari
 * or Thai the same Unicode category carries vowels, and folding those would spell a different word.
 * `&` becoming `and` is deliberate: `Git & Dev Tools` should read `git-and-dev-tools`, which is
 * what a person writes by hand, instead of the `git-dev-tools` a plain strip would produce.
 *
 * @param {string} text
 * @returns {string} The slug, or `""` when the text holds no letter or digit
 */
export function slugifySegment(text: string): string {
  return text
    .normalize("NFKD")
    .replaceAll(/(?<=\p{Script=Latin})\p{M}+/gu, "")
    .normalize("NFC")
    .replaceAll("&", " and ")
    .replaceAll(/['’]/g, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/g, "");
}

/**
 * {@link slugifySegment} for a new file or branch name, with what only says how a character is drawn
 * taken out first: a variation selector, a keycap, a mark with no letter under it. An emoji would
 * otherwise leave an invisible character as the name. Content routes keep {@link slugifySegment}, so
 * no published URL moves.
 *
 * @param {string} text
 * @returns {string} The slug, or `""` when the text holds no letter or digit
 */
export function slugifyFileName(text: string): string {
  return slugifySegment(
    text
      .replaceAll(/[\p{Variation_Selector}\p{Me}]/gu, "")
      .replaceAll(/(?<![\p{L}\p{N}\p{M}])\p{M}+/gu, ""),
  );
}

/** Latin letters that carry no separable diacritic, spelled out in ASCII. */
const ASCII_SPELLINGS = new Map([
  ["æ", "ae"],
  ["ð", "d"],
  ["ø", "o"],
  ["þ", "th"],
  ["đ", "d"],
  ["ħ", "h"],
  ["ı", "i"],
  ["ł", "l"],
  ["œ", "oe"],
  ["ß", "ss"],
]);

/**
 * {@link slugifySegment} for a name that only takes `a-z`, digits and hyphens: a custom element tag,
 * a repository or package name, a database table.
 *
 * @param {string} text
 * @returns {string} The slug, or `""` when the text holds no Latin letter or digit
 */
export function slugifyAscii(text: string): string {
  return slugifySegment(text)
    .replaceAll(/[æðøþđħıłœß]/g, (letter) => ASCII_SPELLINGS.get(letter) ?? letter)
    .replaceAll(/[^a-z\d]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
}

/** The folder name a project gets when its own name holds nothing a repository would accept. */
const DEFAULT_PROJECT_SLUG = "my-site";

/**
 * The folder, repository and package name for a project name. A name in another script still gets
 * one; only a blank name gets `""`.
 *
 * @param {string} name
 * @returns {string}
 */
export function projectSlug(name: string): string {
  return name.trim() === "" ? "" : slugifyAscii(name) || DEFAULT_PROJECT_SLUG;
}
