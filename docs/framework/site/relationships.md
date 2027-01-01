---
title: "Relationships"
description: "Link content entries to each other with #/content references: to-one and to-many fields, stored ids, and build-time resolution."
spec:
  - relationships.md#1
  - relationships.md#2
  - relationships.md#4
code:
  - extensions/parser/src/content-loader.ts
  - extensions/connector/src/include.ts
  - packages/schema/src/reference-view.ts
---

# Relationships

> **Studio writes this format for you.** The [content-type builder](/docs/studio/projects/content-types) creates reference fields visually, and this page documents the schema they produce and how references resolve at build time.

A relationship links one content entry to another: a blog post to its author, a product to its tags. You declare it once, in the field's JSON Schema inside the `content` section of the project file. That single declaration drives validation, build-time resolution, and Studio's entry pickers.

## The reference form

A reference field's schema points at the target content type with a `#/content/<type>` pointer:

```json
{
  "content": {
    "authors": { "source": "./content/authors/", "format": "Markdown" },
    "blog": {
      "source": "./content/blog/",
      "format": "Markdown",
      "schema": {
        "type": "object",
        "properties": {
          "title": { "type": "string" },
          "author": { "$ref": "#/content/authors" }
        }
      }
    }
  }
}
```

Cardinality is expressed with plain JSON Schema; there is no separate relationship syntax:

| Cardinality | Field schema                                                 |
| ----------- | ------------------------------------------------------------ |
| To-one      | `{ "$ref": "#/content/authors" }`                            |
| To-many     | `{ "type": "array", "items": { "$ref": "#/content/tags" } }` |

## What entries store

Entries store the target's **entry id**: a string for to-one, an array of strings for to-many. For a Markdown collection the id is the entry's filename, so a post in `content/blog/` referencing `content/authors/jane-doe.md` looks like:

```yaml
---
title: My Post
author: jane-doe
tags: [intro, tooling]
---
```

Anything else, such as a number, an object or an empty string, fails the field's validation: the build prints a warning naming the entry and the field.

## Resolution

References resolve when content loads, at build and in the dev server and in Studio preview alike. The stored id is replaced in place with the full referenced entry, so by the time a page sees the data, `author` is no longer `"jane-doe"` but the whole author entry (`id`, `data`, body). Templates walk straight through:

```json
{ "tagName": "span", "textContent": "${state.post.data.author.data.name}" }
```

For a to-many field, each id in the array is replaced by its entry the same way.

An id that matches no entry in the target type is left untouched, and the raw string stays in the data. Guard templates accordingly, or keep ids and filenames in sync. An entry that the target type's `exclude` or [`where`](/docs/framework/site/content-collections#choosing-which-files-are-entries) leaves out does not exist as far as relationships are concerned, so a reference to it is unresolved in the same way. A reference to an entry the target type [holds back](/docs/framework/site/content-collections#holding-entries-back) is treated the same way in a production build, so a published page never carries a held entry's fields.

## Beyond content

The same reference form generalizes: a pointer targets any project section whose extension declares it referenceable, as `#/<sectionKey>/<name>`. A pointer into any other section, or into a section whose extension the project does not enable, fails validation, and `jx validate` and your editor report it. File-based content resolves at load time as described above; connection-backed table sections (from the connector extension) store the id in a column and resolve at request time instead. The id is written as a string even for a table that numbers its rows (`"1"`). Between two tables on the same connection that column is a real foreign key, so deleting the referenced row clears the reference in every row that pointed at it. One direction is disallowed outright: a **content** schema cannot reference a **table** section, because content is loaded once at build time while table rows are live, so model that association from the table side. Loading warns about a content schema field that points at a table (or any other section outside `content`), naming the type and field, and leaves the stored value as it is.

A table field that points at a content type comes back, when a query or entry names it in `include`, as the entry's `id` and `data`: its frontmatter, with the entry's own references left as ids. A baked page and a live fetch return the same object. For a localized collection the default locale's translation is the one returned. `include` hands every frontmatter field of the referenced entry to anyone the table's `read` rule admits, including fields no page renders (an author's `email`, say), so keep private data out of content that tables reference. A to-many content reference stays a list of ids.

## Related

- [Content collections](/docs/framework/site/content-collections): defining content types and their schemas
- [Content types in Studio](/docs/studio/projects/content-types): building these schemas visually
- [References](/docs/framework/concepts/references): `$ref` inside documents, a different mechanism
