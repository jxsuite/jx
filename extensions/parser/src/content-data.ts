/**
 * Content-data — how a reader gets entries out of the `content` section's loaded data.
 *
 * The section's data is a map of type name to entries, which the content loader's `ContentStore`
 * may fill on demand (specs/extensions.md §8). This module is the reading side alone, with no Node
 * imports, because `ContentCollection` and `ContentEntry` (content.ts) are bundled on their own and
 * must not pull the loader in with them.
 *
 * @module @jxsuite/parser/content-data
 * @docs extending/extensions/project-sections
 */

import { isString } from "@jxsuite/schema/guards";
import type { ContentLoaderEntry } from "./types.ts";

/**
 * The `content` section's loaded data as a reader sees it: a map of type name to entries. `load`
 * and `materialize` are optional so a plain map (one a host or a test built) reads the same way.
 */
export interface ContentSectionData extends ReadonlyMap<string, ContentLoaderEntry[]> {
  /** One type's entries, loading the type first if it has not been. */
  load?: (name: string) => Promise<ContentLoaderEntry[] | undefined>;
  /** Give these entries (and the entries they relate to) their bodies before they are returned. */
  materialize?: (entries: readonly (ContentLoaderEntry | null | undefined)[]) => Promise<void>;
  /** Load every type and every body, so a synchronous `get` sees the whole section. */
  complete?: () => Promise<void>;
}

/**
 * One type's entries from a section's data, loading the type first when the data loads lazily.
 *
 * @param {ContentSectionData | undefined} data - The section's loaded data
 * @param {string} name - Content type name
 * @returns {Promise<ContentLoaderEntry[] | undefined>} The entries, or undefined for no such type
 */
export async function entriesOf(
  data: ContentSectionData | undefined,
  name: string,
): Promise<ContentLoaderEntry[] | undefined> {
  return (await data?.load?.(name)) ?? data?.get(name);
}

/**
 * One content type's entries as a page in `locale` sees them (site-architecture.md §13.3).
 *
 * A `{locale}` type holds every language at once and two translations of one entry share an id, so
 * a page that read the whole list would draw each post once per language, or answer a lookup with
 * whichever language loaded first. Every reader that lists entries for one page (`ContentEntry`,
 * `ContentCollection`, `$paths` expansion) scopes through this one rule, so a page cannot list
 * Spanish posts while its own route was expanded from English ones.
 *
 * The rule applies only when the entries carry a locale: an unlocalized type is in no language, and
 * filtering it by the route's would empty it. A route with no locale (a project without `i18n`, or
 * a page outside the locale tree) sees every entry. Pass one type's entries at a time: whether a
 * list is localized is a fact about its type, and a mixed list would read as localized and drop the
 * unlocalized type's entries.
 *
 * @param {readonly ContentLoaderEntry[]} entries - One content type's entries
 * @param {string | null | undefined} locale - The canonical locale the route serves
 * @returns {ContentLoaderEntry[]} The entries that page sees
 */
export function entriesForLocale(
  entries: readonly ContentLoaderEntry[],
  locale: string | null | undefined,
): ContentLoaderEntry[] {
  const localized = entries.some((entry) => entry._meta?.locale !== undefined);
  return localized && isString(locale)
    ? entries.filter((entry) => entry._meta?.locale === locale)
    : [...entries];
}
