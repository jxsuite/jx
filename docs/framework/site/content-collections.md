---
title: "Content collections"
description: "The content section of project.json: sources, formats, entry ids, ContentCollection queries, ContentEntry lookups, and schema validation."
spec:
  - site-architecture.md#6
  - site-architecture.md#9.3
  - parser.md#3.2
  - parser.md#9.2
  - parser.md#9.3
  - parser.md#9.4
  - parser.md#9.5
  - parser.md#9.6
code:
  - extensions/parser/src/content-loader.ts
  - extensions/parser/src/dates.ts
  - extensions/parser/src/content.ts
  - extensions/parser/src/content-rules.ts
  - packages/schema/src/content-query.ts
  - extensions/parser/src/content-routes.ts
  - packages/schema/src/slug.ts
  - extensions/parser/src/content-links.ts
  - extensions/parser/src/walk.ts
  - extensions/parser/src/md.ts
---

# Content collections

> **Studio writes this format for you.** The [content-type builder](/docs/studio/projects/content-types) edits the `content` section visually, and entries show up in [the Content workspace](/docs/studio/projects/browse), where they are written inside their template with their fields as a schema-driven form.
>
> It also enforces the collection's format where you create files: **New File…** in a collection's folder is **New Entry**, and in a subfolder of it the format picker is locked to the collection's extension. See [Creating a file](/docs/studio/interface#creating-a-file).

Content collections are the data layer for content-driven sites: they turn folders of Markdown, JSON, or CSV files into typed, queryable data with JSON Schema validation. Each collection is a **content type**, declared in the `content` section of the project file.

Formats other than JSON come from extension packages, so a site using Markdown or CSV content enables the parser in the project file: `"extensions": ["@jxsuite/parser"]`.

## Defining a content type

```json
{
  "content": {
    "blog": {
      "source": "./content/blog/",
      "format": "Markdown",
      "schema": {
        "type": "object",
        "properties": { "title": { "type": "string" }, "pubDate": { "type": "string" } },
        "required": ["title", "pubDate"]
      }
    }
  }
}
```

Each definition takes these keys, and only `source` is usually needed:

- **`source`**: a directory of entry files, a single file containing many entries (one CSV or JSON file), or an `https://` URL. jxsuite.com's `docs` type points outside the project entirely (`"source": "../../docs"`) to publish this documentation from the repo.
- **`format`**: the name of a format class provided by an enabled extension (`"Markdown"`, `"Csv"`); `"json"` is the only built-in. When omitted, the format is worked out from each file's extension: in a folder, `.json` files and files an enabled format claims are entries, and everything else is left alone. Remote sources require an explicit `format`, and need a format that supports remote loading (such as `Csv`). If a remote source cannot be read, the build fails and names it. The dev server and Studio show the last copy they loaded and log the error.
- **`store`**: an [external store](/docs/framework/site/external-stores#content-from-a-store) the entries are in. `source` is then a path in that store.
- **`$elements`**: components available inside entries as directives, e.g. jxsuite.com registers `doc-note` and `doc-tip` for these docs. See [Jx Markdown](/docs/framework/site/jx-markdown).
- **`schema`**: a JSON Schema every entry's data must satisfy.
- **`exclude`** and **`where`**: which files are entries at all. See [Choosing which files are entries](#choosing-which-files-are-entries).
- **`idField`**, **`route`** and **`indexRoute`**: what each entry is called and where it lives. See [Ids and routes](#ids-and-routes).
- **`links`**: how a relative link to an entry with no page is reported. See [Links between entries](#links-between-entries).
- **`alerts`**: which component renders a `> [!NOTE]` callout, or `false` for none. See [Callouts](/docs/framework/site/jx-markdown#callouts).

In a CSV file, a value keeps what its quotes hold, spaces and line breaks included. A bare value is trimmed, as are header names. A quote opens a quoted value only where the value starts, so `5" pipe` is read as written.

An option name that is one typo away from a real one (`excludes`, `wher`, `idfield`) is a build error that names the one you meant, because these options keep things out of a site and a filter that is silently ignored publishes what it was written to hide. A key that resembles no option is ignored, with a warning.

## Entry ids

Every entry has an `id`, derived from the filesystem:

- **Flat directories**: the filename without extension: `content/blog/hello-world.md` → `hello-world`.
- **Nested directories**: a path-based id with `/` separators: `docs/framework/site/routing.md` → `framework/site/routing`, with a trailing `/index` or `/README` stripped, so `docs/studio/README.md` is `studio`. A `README.md` directly in the source folder keeps the id `README`. Path-based ids pair naturally with `[...param]` catch-all routes. See [Routing](/docs/framework/site/routing).
- **JSON files**: an array file yields one entry per item (each item's `id` field, or an indexed fallback); an object file is a single entry named after the file.

Ids keep the case and spaces of the file name exactly as written: `Linux/Swap Configuration.md` is the id `Linux/Swap Configuration`. They are stable for as long as the file keeps its name and place. They are also not pretty URLs, which is why a collection that publishes files named for people sets an `idField` or a `route` (below) rather than renaming files.

## Choosing which files are entries

By default every file under the source is an entry. Two options narrow that, and both are plain data: a project file is read by Studio, the dev server and CI, so a filter that ran code would make each of them run your project's text.

```json
{
  "content": {
    "kb": {
      "source": "../..",
      "format": "Markdown",
      "exclude": ["internal/**", "Sites/**", "STYLE.md", ".*/**", "**/node_modules/**"],
      "where": { "publish": true, "status": { "$ne": "draft" } }
    }
  }
}
```

**`exclude`** is a list of glob patterns, relative to the source folder, for files that are never read.

| Pattern              | Excludes                                                                             |
| -------------------- | ------------------------------------------------------------------------------------ |
| `STYLE.md`           | that file at the source root only                                                    |
| `**/README.md`       | every `README.md`, at any depth                                                      |
| `internal/**`        | everything below `internal/`, however deep                                           |
| `drafts/`            | the same as `drafts/**`                                                              |
| `.*/**`              | every dot folder at the root, such as `.obsidian`                                    |
| `**/node_modules/**` | a `node_modules` folder anywhere                                                     |
| `{notes,scratch}/**` | either folder                                                                        |
| `internal`           | the folder `internal` (a bare name with no extension) as well as a file of that name |

`*` and `?` stop at a slash, `**` crosses folders, and a dotfile is an ordinary file, so a pattern that should skip `.obsidian` says so. A folder that a pattern excludes whole is never opened, which keeps a vault that sits next to a website's `node_modules` quick to build. Patterns cannot be negated (`!keep.md` is an error), cannot climb out of the source (`../x` is an error), and a pattern with an unclosed `{` or an invalid `[...]` class is an error that names the pattern. A segment may carry at most four `*` wildcards.

Excluded files are not served either. A directory source is also published at `/content/<type>` so that images and downloads beside the notes have a URL, and a type that declares `exclude`, `where` or `route` serves nothing that `exclude` names, nothing whose path has a dot segment (`.git`, `.env`, `.obsidian`) and no Markdown document. A note that refers to one of those gets a warning and the reference stays as written, so a published note cannot pull a private file into the site.

**`where`** keeps only the entries whose frontmatter passes. Every key is a frontmatter field, keys combine with AND, and a value is either a literal to equal or an operator object.

| Operator                          | Keeps an entry when the field                                      |
| --------------------------------- | ------------------------------------------------------------------ |
| `true`, `"review"`, `3`           | equals that value exactly (`"true"` is not `true`)                 |
| `{ "$ne": "draft" }`              | is anything else, or absent                                        |
| `{ "$in": ["review", "stable"] }` | is one of the values                                               |
| `{ "$nin": ["draft"] }`           | is none of them, or absent                                         |
| `{ "$exists": true }`             | is set (an empty YAML key counts as not set)                       |
| `{ "$gte": "2026-01-01" }`        | is at or after a date, number or string (`$gt`, `$lt`, `$lte` too) |

A plain value also matches an array that contains it, so `{ "tags": "frappe" }` keeps every entry tagged `frappe`. A dotted key such as `meta.public` reaches into nested data. A value that is an array, or an object with no `$` keys, is compared whole. There is no OR: a site that needs "either" declares two content types. An operator the filter does not know is a build error that names the key, and so is a malformed pattern. A filter that removes every entry, or an `exclude` that leaves no file at all, prints a warning, so a mistake in the filter does not publish an empty site without a word.

`where` is not the `filter` of a `ContentCollection`. `where` runs once, when the collection loads, and decides what exists; `filter` runs on a page and chooses among what exists, with the rule form `{ "field": "tags", "op": "contains", "value": "frappe" }` or the shorthand `{ "category": "Frappe" }`. The two differ on arrays on purpose: `where: { "tags": "frappe" }` matches an entry whose `tags` array contains `frappe`, while the shorthand `filter` compares with `==`, which an array never equals, so use the `contains` op to match inside an array on a page.

An entry that fails `where`, and a file that matches `exclude`, are gone for every consumer at once: they are not validated, so their missing frontmatter never warns, and they never appear in `ContentCollection` or `ContentEntry` results, `$paths` expansion, the sitemap, the [search index](/docs/framework/site/search), a [feed](/docs/framework/site/feeds), or a [relationship](/docs/framework/site/relationships). Files are read in sorted order (by name, folder by folder), so a collection loads in the same order on every machine. A symlinked folder is followed, as it always was, so a monorepo can mount shared documentation into a collection; a link back into a folder the walk is already inside is skipped. Symlinks in a source are trusted like any other file in it. A file that cannot be read, such as one with invalid YAML frontmatter, fails the build with its path, and `exclude` is how a folder of templates stays out.

## Holding entries back

`hold` keeps an entry out of a production build while authors can still see and edit it. Jx gives no field a meaning of its own: `draft: true` means nothing until a rule says so. You name your own fields in the schema and say what they imply:

```json
{
  "content": {
    "work": {
      "source": "./content/work/",
      "format": "Markdown",
      "hold": [
        { "label": "Draft", "when": { "draft": true } },
        {
          "label": "Pending client review",
          "when": { "client_review": { "$nin": ["approved", "not-needed"] } }
        },
        { "label": "Scheduled", "when": { "publishDate": { "$gt": { "$now": true } } } },
        { "label": "Expired", "when": { "expiryDate": { "$lte": { "$now": true } } } }
      ]
    }
  }
}
```

An entry is held when **any** rule matches, and the first match names why. `when` has the same grammar as `where`, and `label` is the words Studio and the build report show. A type with no `hold` holds nothing.

| Where it runs                | Held entries                                                                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| `jx build`                   | Left out when the type loads, so pages, `$paths`, queries, search, feeds and the sitemap all agree |
| `jx build --include-held`    | Kept, for a preview deploy                                                                         |
| `jx dev` and Studio's canvas | Kept                                                                                               |

Leaving entries out is the default, so a build script that forgets a flag cannot publish one. Only a clean build is clean of them, though: `jx dev` builds held entries into the same `dist/`, and `jx build --no-clean` does not delete a page already there. A reference to a held entry stays its id, with a warning, so a published page never carries a held entry's fields. The build log says what it held and why:

```text
Content type "work": holding 2 from this build: pet-food.md (Pending client review), launch.md (Scheduled)
```

A kept entry carries its rule's label as `_meta.hold`, so a page can draw a chip: `${state.entry._meta.hold ?? ''}`.

Each filter answers one question: `where` decides what exists for everyone, `hold` decides what authors can see and production cannot, and a `ContentCollection`'s `filter` is one page's query.

### Publishing on a date

`{ "$now": true }` is the moment the rule is evaluated. It works with `$gt`, `$gte`, `$lt` and `$lte`, in `where` as well as `when`. A date range is two rules, as in the example above.

- **A date alone is the start of that day in UTC.** A date-time with no offset is the local time of the machine running the build. Both are how ECMAScript's `Date.parse` reads them. Write a full timestamp with an offset for an exact moment: `2026-12-01T09:00:00-05:00`.
- **A missing field does not match,** so an entry with no `publishDate` is not scheduled.
- **A value that is not a date fails closed.** A mistyped `publishDate` holds the entry rather than publishing it early.

:::doc-warning
Pages are prerendered, so a date takes effect at the first build after it: a scheduled entry stays unpublished, and an expired page stays up, until the next build. To publish on a schedule, run a build on a schedule, such as a deploy hook on a timer.
:::

## Ids and routes

Two more options say what an entry is called and where it lives.

**`idField`** takes a frontmatter field name and uses its value as the id: `"idField": "slug"` makes `slug: bench-operations` the id of that entry. An entry without the field keeps its path id and a warning says so, and so does one whose value could not be a folder name (`../../x`, or a backslash). Two entries with the same id are reported with both file names, because a lookup by id finds only the first. A folder holding both a `README.md` and an `index.md` gives the folder's id to the `index.md`, as it always had, and the README keeps `Folder/README`.

**`route`** is a template for the entry's URL (`indexRoute`, below, is its counterpart for a folder's README). It is the one place that URL is decided, and the pages `$paths` generates, the links between entries, the sitemap, the search index and feeds all read it.

```json
"route": "/kb/{category:slug}/{slug}/"
```

| Placeholder                    | Value                                                         |
| ------------------------------ | ------------------------------------------------------------- |
| `{id}`                         | the entry id                                                  |
| `{dir}`                        | the file's folder, relative to the source (empty at the root) |
| `{file}`                       | the file name without its extension                           |
| `{category}`, `{meta.section}` | a frontmatter field (dotted paths reach into nested data)     |

A transform follows a colon and they chain: `{category:slug}`, `{title:lower}`. `slug` lowercases, folds accents, reads `&` as "and" (so `Git & Dev Tools` becomes `git-and-dev-tools`), drops apostrophes, turns other punctuation into single hyphens, and keeps letters of every script. `lower`, `upper` and `raw` (no change) are the others. A value that cannot be turned into a path segment, such as a missing field, or one holding `.`, `..`, a backslash, `?`, `#` or `%` under the `raw` transform, leaves the entry without a route and a warning names the file; so does an entry whose route another entry already holds, and the first one wins. When more than three entries fail for the same reason (a placeholder naming a field no note has), one line gives the reason, the count and a few files. An entry with no route is left out of the collection, so the sitemap, the search index, a feed and every listing agree on the same set of pages. Whether the built URL ends in a slash follows `build.trailingSlash`, whatever the template ends with.

A folder's `README.md` or `index.md` stands for the folder, and `indexRoute` says where it goes:

```json
"route": "/kb/{category:slug}/{slug}/",
"indexRoute": "/kb/{dir:slug}/"
```

With that, `Frappe/README.md` is the section page `/kb/frappe/`, and `WordPress/Gravity Forms/README.md` is `/kb/wordpress/gravity-forms/`. Without `indexRoute`, a README is routed like any other entry.

With a `route`, a dynamic page needs no parameter name. The compiler hands the page's own URL pattern to the content type, so one `$paths` serves whichever page shape you choose:

```json
{
  "$paths": { "contentType": "kb" },
  "state": { "page": { "$prototype": "ContentEntry", "contentType": "kb" } }
}
```

That page can be `pages/kb/[...path].json`, which serves every route under `/kb/`, or `pages/kb/[category]/[slug].json` plus `pages/kb/[category].json` for articles and section pages. A route that no dynamic page of the project produces (a `route` of `/kb/{id:slug}/` with only a `[category]/[slug]` page, so the entries at other depths have no page) is reported once, with a few of the routes, because links to those entries were rewritten to them. A `ContentEntry` with no `id` is bound to the entry whose route is the page's own URL. Name `param` or `field` in `$paths` and you get the older meaning instead: one parameter, valued by the id or that field.

Each entry also carries what the loader worked out: `_meta.path` is its file relative to the source, and, when there is a route, `_meta.route` and `_meta.url` are its path and its link target (`/kb/frappe/bench-operations/`). A listing page links to an entry with `${item._meta.url}`.

## Links between entries

A document written for an editor links to its neighbors by file: `[Swap](../Linux/Swap%20Configuration.md)`. On the built site that has to be the neighbor's URL, so a content type with a `route` rewrites those links once the whole collection has loaded.

- The path is resolved from the entry's own folder, with `%20` and other escapes decoded and `..` followed, and it never leaves the source folder: a link that climbs out of it is not rewritten and is reported.
- A link to a folder (`../Frappe/`) goes to that folder's `README.md` or `index.md`.
- A `?query` is kept, and a `#fragment` becomes the heading id the page carries, so `Note.md#Heading%20Text` (Obsidian's spelling) and `#heading-text` both land on the heading. A `#Heading%20Text` link within the same page is fixed the same way.
- External links, `mailto:` and `tel:` links and absolute paths are left exactly as written.
- A link to a file that is not an entry, such as a PDF, is followed to the URL the collection publishes it at (`/content/<type>/files/report.pdf`), the same remap an image's `src` gets. A link to a folder with no README or index, and one to an attachment the type does not publish, is shown as plain text and reported.
- A link to an entry that is excluded, filtered out, has no route, or does not exist is shown as plain text, so the site never publishes a dead link, and the build names the file and the target. Names are compared in composed Unicode, so a link typed with a decomposed `é` finds a file saved with a composed one.

```text
Content links: "kb": "Frappe/Bench Operations.md" links to "Draft%20Recipe.md", which is not published (left out by where.status); it renders as plain text.
```

The `links` option sets how loud that is: `"warn"` (the default) prints each one, `"error"` fails the build with every broken link in one message, and `"ignore"` says nothing. The link is text in all three. A `warn` build names the first 25 and counts the rest, so a cause that sits outside the links (a route template naming a missing field leaves every entry unrouted) does not bury itself. Links are only rewritten when the type declares a `route`, so a collection without one behaves as it always did. [Obsidian vault as content](/docs/framework/site/obsidian-vault) walks through all of this on a real vault.

## Media beside your content

Entries reference images the way any markdown editor expects, relative to the file itself:

```markdown
![A diagram of the pipeline](./images/diagram.png)
```

Keep the images in the collection directory (`content/blog/images/diagram.png`), and the entry reads correctly in VS Code, Obsidian, GitHub, and on the built site alike. When the collection loads, that reference is remapped to the collection's own URL, `/content/blog/images/diagram.png`, which the build copies into `dist/` and the dev server serves straight from the source file. It works even when the source lives outside the project.

An entry can also name an image by its published address: your project's `url` followed by the collection's URL, such as `https://example.com/content/blog/images/diagram.png`. When that file is in the collection directory, the reference is remapped exactly like the relative one, so the build still optimizes and copies it. When the file is not on disk, the address is left as written and the image loads from the published site. Use this form when a collection's images are not committed beside its entries, as with build outputs: a relative path would show nothing to someone reading the source, and the published address does. These docs reference their screenshots this way.

The collection's name is part of that URL, so keep it to ASCII letters, digits, `-`, `_`, `.` and `~`. A collection named anything else (`my posts`, say) still loads, but its images get no URL: their references stay as written, and the build warns, naming the collection.

Only files an entry actually references are published; unreferenced siblings and the entry files themselves never reach `dist/`. A type that declares `exclude`, `where` or `route` also refuses what its own rules leave out (see [Choosing which files are entries](#choosing-which-files-are-entries)), whichever way a page refers to it.

:::doc-note
Remapping applies to element `src`/`poster` values and to frontmatter fields your schema declares as `"format": "uri-reference"` (that's also what gives Studio a [media picker](/docs/studio/projects/media) for the field). A path that doesn't resolve to a real file beside the entry is left exactly as written, with a build warning naming the entry, so root-relative paths into `public/` keep working unchanged.
:::

## Querying with ContentCollection

Pages read a collection through a `state` entry with `$prototype: "ContentCollection"`:

```json
{
  "state": {
    "posts": {
      "$prototype": "ContentCollection",
      "contentType": "blog",
      "filter": { "draft": false },
      "sort": { "field": "pubDate", "order": "desc" },
      "limit": 10
    }
  }
}
```

- **`filter`**: either a shorthand object (each key must equal its value, as above) or an array of rules: `{ "field": "tags", "op": "contains", "value": "intro" }`. Operators: `==`, `!=`, `>`, `<`, `>=`, `<=`, `contains`, `not contains`, `empty`, `not empty`. Use `"field": "id"` to match the entry id.
- **`sort`**: a rule or array of rules, `{ "field": "pubDate", "order": "desc" }`; `asc` is the default.
- **`limit`**: maximum number of entries. To split a long list across numbered pages, see [Paging a list](/docs/framework/site/routing#paging-a-list).

A query can reach further than one flat type:

- **Several types.** `contentType` can be a list, `["post", "episode"]`. Their entries become one list, filtered, sorted and cut together, so a sort by date interleaves them.
- **Fields inside fields.** A rule's `field`, in `filter` and in `sort`, can be a dotted path through the entry's data: `author.name`, or `terms.category.slug`. Where the path crosses a list it collects the value from every item, so `{ "field": "terms.category.slug", "op": "contains", "value": "bible" }` keeps the entries that have `bible` among their categories. A path that finds nothing has no value, and a field with no value contains nothing, so `not contains` keeps that entry.
- **Values from the page.** A rule's `value` can be a reference: `{ "$ref": "#/$params/tag" }` is the route's `tag` parameter, and `{ "$ref": "#/state/post/data/url" }` reads an entry declared earlier in the page's `state`, such as the `ContentEntry` a single page renders. So a tag page lists its own tag's posts, and a post's "related" list can share its series while leaving the post itself out with `!=`. A reference that finds nothing has no value.

Studio's form for a collection offers one type and the type's top-level fields; write a list of types or a dotted path in the JSON.

On a multi-language site, a type whose `source` has a `{locale}` directory lists only the page's own language, before the filter, sort and limit apply. See [content in one directory per locale](/docs/framework/site/i18n#content-in-one-directory-per-locale).

The result is an array of entries, rendered with a [repeater](/docs/framework/concepts/lists):

```json
{
  "tagName": "ul",
  "children": {
    "$prototype": "Array",
    "items": { "$ref": "#/state/posts" },
    "map": { "tagName": "li", "textContent": "${item.data.title}" }
  }
}
```

## Single entries with ContentEntry

`$prototype: "ContentEntry"` fetches one entry by id, usually bound to a route parameter:

```json
{
  "state": {
    "post": {
      "$prototype": "ContentEntry",
      "contentType": "blog",
      "id": { "$ref": "#/$params/slug" }
    }
  }
}
```

By default `id` matches the entry id; set `"field"` to match a data field instead (e.g. `"field": "sku"` to look up a product by SKU).

A resolved entry has this shape:

```json
{
  "id": "hello-world",
  "data": { "title": "Hello World", "pubDate": "2024-01-15" },
  "body": "# Hello\n\nThis is my first post.",
  "$children": [{ "tagName": "h1", "textContent": "Hello" }]
}
```

Frontmatter and data fields live under `data` (`${state.post.data.title}`); for Markdown entries, `body` is the raw source and `$children` is the parsed Jx tree, rendered with `"children": "${state.post.$children ?? []}"`. The entry's content is rendered as written. A `${…}` in a post, such as a code sample about templates, stays text: only the page's own templates are evaluated. Inside a repeater over the collection, the same form reads the row: `"children": "${item.$children ?? []}"`.

A field an entry does not have writes nothing. If an entry leaves out `cover`, or writes `cover:` with no value, then `"src": "${state.post.data.cover}"` gives that page's image no `src` at all, and `"textContent": "${state.post.data.author}"` is empty. A `$head` tag whose `content` or `href` reads it is left off the page, and an address written as empty text (`cover: ""`) is treated the same on a built page. This holds when the expression is the whole value and only reads a path. With text around it, as in `"By ${state.post.data.author}"`, write a fallback (`${state.post.data.author ?? ''}`) or make the field required.

Markdown headings in `$children` carry automatic anchor `id`s: the heading text lowercased, punctuation stripped, spaces hyphenated, with `-2`, `-3` suffixes deduplicating repeats in document order. The entry's table of contents (`_meta.toc`: `depth`, `text`, `id` per heading) uses the same ids, so TOC links, search results, and hand-written `#fragment` URLs all land on the rendered section.

For languages outside English, **letters outside ASCII are kept**: a Japanese or Russian heading gets an anchor made of its own words rather than falling back to an empty `section`. The marks written on a letter are kept with it, so Hindi vowel signs and Hebrew points stay in the anchor (a link written before they were kept needs the new spelling), while an emoji and its variation selector are dropped. An accented heading gets **one** anchor whichever way it was typed. Because `é` as a single character and `e` with a combining accent look identical, text is normalized before the id is built. Anchors for plain-ASCII headings are unchanged, so existing links still work.

`_meta.wordCount` and `_meta.readingTime` count **words as the language defines them**, not runs of text between spaces. A Japanese or Thai article has no spaces between its words and used to count as one word, and therefore as one minute to read however long it was. Reading time is word count at 200 words per minute; that rate is a single honest constant rather than a per-language table, so treat it as an estimate for prose in any script.

Fenced code blocks in `$children` arrive syntax-highlighted: recognized languages become token spans carrying `--shiki-light`/`--shiki-dark` color variables that follow the site's [color scheme](/docs/framework/concepts/color-schemes). See [Jx Markdown](/docs/framework/site/jx-markdown) for the language set.

## Schema validation

Every entry is validated against its content type's `schema` when collections load, at build time and on the dev server alike. Missing required fields and type mismatches are reported with the content type and entry id, so a bad frontmatter key fails loudly instead of rendering an empty spot. The same schema drives Studio's [frontmatter forms](/docs/studio/editing/frontmatter) and the content-type builder's field editor.

## Dates

Declare a date field with `format`, and the loader normalizes it, whichever format or source the entry came from, so sorting and filtering work:

```json
{
  "properties": {
    "pubDate": { "type": "string", "format": "date" },
    "updated": { "type": "string", "format": "date-time" }
  }
}
```

| `format`      | Stored as                          |
| ------------- | ---------------------------------- |
| `"date"`      | `2025-03-04`                       |
| `"date-time"` | `2025-03-04T16:00:00Z`, always UTC |

Date-times are converted to UTC because otherwise they don't sort: `2025-03-04T01:00:00+02:00` looks _later_ than `2025-03-04T00:00:00Z` as text and is actually two hours _earlier_. If you need the original offset back, as an events collection meaning "7pm local" would, it's kept at `_meta.rawDates`.

You can write a `Date` from YAML, a full RFC 3339 timestamp, or a bare `YYYY-MM-DD`. Anything else is left exactly as you wrote it and reported as a warning naming the entry and field:

```text
Content dates: "blog/my-post" field "pubDate" is "03/04/2025", which is not an
unambiguous date. Write it as YYYY-MM-DD — a form like "03/04/2025" means two
different days depending on who reads it, so it is left as authored rather than guessed.
```

:::doc-note
Without a `format`, a date is just a string. `MarkdownCollection`'s default sort compares text, which works for `YYYY-MM-DD` and not for timestamps with offsets. Declare the field in a content type and the loader handles it.
:::

Every entry loaded from a file also carries `_meta.mtime`, the file's last modification time (`2025-03-04T16:00:00Z`). Each row of a CSV file, or item of a JSON array, shares its file's time. Feeds use it when an entry has no date, and the sitemap dates a page generated from the entry by it. An entry from a remote `https://` source has no file, so it has no `_meta.mtime`.

A date made from a field an entry does not have, such as `${new Date(state.entry.data.date).toLocaleDateString()}`, writes nothing rather than `Invalid Date`.

## When a file is broken

A message about a content file names the file, and the line when there is one to name. Your file is never changed by it.

- The build stops on a JSON file with a syntax error, a JSON file or list item that is not an object, front matter that is not valid YAML, and a CSV quote that never closes. An unclosed quote would put every later row inside one cell.
- The build warns and goes on about a CSV column named twice, a row with more or fewer values than the header, a value a `number` or `boolean` column cannot hold, and front matter that opens with `---` and never closes, whose fields are then read as body text.

## Relationships

A schema field can reference another content type:

```json
{ "author": { "$ref": "#/content/authors" } }
```

An entry then stores the target's id (`author: jane-doe` in frontmatter), and loading resolves it to the full entry, so templates read `${state.post.data.author.data.name}`. Array fields whose `items` carry the `$ref` are to-many. Resolution rules, editing support, and modeling patterns are covered in [Relationships](/docs/framework/site/relationships).

## Upgrading

Three behaviors changed for a content type that declares none of the new options, because the old behavior lost data or contradicted itself. They are marked as a breaking change in the release notes.

- **Callouts are on.** A blockquote that begins `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]` renders as a callout. To keep the old blockquote, set `"alerts": false` on the type.
- **A `README.md` in a folder has the folder's id.** `docs/sub/README.md` is the entry `docs/sub`, as `docs/sub/index.md` always was, so its URL under a path-based route moves from `/docs/sub/README/` to `/docs/sub/`. A folder holding both keeps `index.md` as the folder and the README keeps `docs/sub/README`. A README directly in the source keeps the id `README`. Set `idField` to pin ids to a frontmatter field.
- **`${...}` in Markdown text is text.** A fence that showed a template literal, a shell `${HOME}` or a `${{ secrets.X }}` used to be evaluated and lose the code. It is now left exactly as written, and so are image descriptions and callout titles. A link's `href` is still read as a template.

Files are also discovered in sorted order now, so the first of two entries that claim one id or route is the same on every machine. Symlinked folders are still followed.

## Related

- [Obsidian vault as content](/docs/framework/site/obsidian-vault): publishing a folder of notes as it is
- [Routing](/docs/framework/site/routing): generating one page per entry with `$paths`
- [Jx Markdown](/docs/framework/site/jx-markdown): the entry format for prose content
- [the project file](/docs/framework/site/project-json): where the `content` section lives
