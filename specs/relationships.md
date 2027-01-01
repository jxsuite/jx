# Jx Relationships Specification

## References Between Named Entries Across Extension Sections

**Version:** 0.1.9-draft\
**Status:** Partial\
**Updated:** 2027-01-01\
**License:** MIT

Companion to [extensions.md](./extensions.md) §5/§9. Defines the standard field types for relationships between data — content entries, dynamic table rows, and any future `referenceable` section — so a comment can belong to a product, an author to a post, an order line to a product row.

---

## 1. The reference form

Relationship metadata lives **in the field's JSON Schema inside the section value in `project.json`** — one source of truth read by content validation and resolution, connector DDL, and studio pickers.

A reference names its target with a unified pointer over any section whose owning class declares `project.referenceable: true`:

```
#/<sectionKey>/<entryName>
```

| Cardinality | Field schema                                                        | Example                                                              |
| ----------- | ------------------------------------------------------------------- | -------------------------------------------------------------------- |
| to-one      | `{ "$ref": "#/<sectionKey>/<name>" }`                               | `"author": { "$ref": "#/content/authors" }`                          |
| to-many     | `{ "type": "array", "items": { "$ref": "#/<sectionKey>/<name>" } }` | `"tags": { "type": "array", "items": { "$ref": "#/content/tags" } }` |

Cardinality is expressed JSON-Schema-natively: a bare `$ref` is to-one; an array of refs is to-many. There is no separate relationship DSL.

The core schema publishes the shape as `$defs.RelationshipRef` (`@jxsuite/schema/schemas/project.core.schema.json`) and includes it in the default field-union resource (`https://jxsuite.com/schema/project/fields/v2`); the generated per-project entry schema re-embeds that resource with the effective union — which is how relationship fields become valid everywhere field schemas recurse (content frontmatter schemas, table column schemas) without any fragment knowing the full union (extensions.md §5.3). In that entry schema a field's `$ref` must point into a referenceable section the project enables (extensions.md §9), whichever member of the union the field matches, so `jx validate` and editors report a pointer into any other section.

**Stored values** are entry identifiers: the target section's entry `id` (string) for to-one, an array of ids for to-many. An integer-id table's `id` is written as its decimal string (`"1"`); the column that stores it is typed to match (§2).

---

## 2. Semantics matrix

> **Status: Implemented.** content → content is `resolveContentTypeRefs` (`extensions/parser/src/content-loader.ts`) inside `Content.projectData`, which also warns on a content schema pointer into any other section. table → table ships in the connector: a to-one `<field>_id` column is typed like its target's `id` and carries a foreign key (`planTable` in `extensions/connector/src/columns.ts`, `syncTables` in `extensions/connector/src/ddl.ts`). `?include=` is expanded by one function, `expandIncludes` (`extensions/connector/src/include.ts`), for the `/_jx/data` routes and for `TableQuery` and `TableEntry` resolved under node (`extensions/connector/src/table-node.ts`), by a second `SELECT … WHERE id IN` rather than a join. Its content lookups read the reference view (`packages/schema/src/reference-view.ts`) that the dev server (`packages/server/src/jx-mounts.ts`) and the site build (`packages/compiler/src/site/site-build.ts`) hand the data mount, and that the node path builds from `_project`.

Resolution behavior depends on the domains on each side. "content" means a file-based section loaded at build/dev time (parser); "table" means a connection-backed section served at request time (connector).

| From → To         | Storage                                                                        | Resolution                                                                                                                                                                                                                                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| content → content | id string / id array in frontmatter                                            | Load-time substitution inside the parser's `projectData`: the id (or each array element) is replaced with the referenced entry object. Applies identically at build, dev serve, and studio preview.                                                                                                                                                       |
| table → content   | FK column stores the content entry id (`text`; no DB-level FK)                 | Request-time: data routes accept `?include=<field,...>`; the mount resolves the entry from the reference view its host builds from `_project.content`. v1 supports `include` for to-one only; a to-many content field keeps its id array.                                                                                                                 |
| table → table     | FK column `<field>_id`, typed like the target's id; a real foreign key (below) | Request-time, for a target on the same connection: `?include=` expands to-one by a second query on the referenced ids, and to-many uses a junction table (§3). A target on another connection is stored as an id and not expanded (below).                                                                                                                |
| content → table   | —                                                                              | **Disallowed statically.** Content is loaded at build time; table rows are live. The parser warns on a content schema field whose pointer names any section other than `content`, naming the content type, field and pointer, and leaves the stored value as is. Model the association from the table side, or query dynamically with `TableQuery` state. |

A to-one reference into a table on the same connection is stored in a `<field>_id` column typed like the target's `id` (`text` for `uuid`, `integer` for `integer`) and declared `REFERENCES <target> (id) ON DELETE SET NULL`, on `CREATE TABLE` and on the additive `ADD COLUMN` alike, so deleting the target row clears the reference. D1 and Postgres enforce the key, and so does the local SQLite stand-in, which opens every database with foreign keys on; a write naming a missing row is refused. Additive sync never alters an existing column: a reference column whose type or key differs from this is reported as drift and still resolves on `?include=`. A reference into a table on another connection has no key and no join to use: it is stored like a content id and is not expanded, and a to-many into one is a JSON id list rather than a junction (§3).

`include` reads the same on every path: the data routes and a `TableQuery` or `TableEntry` resolved under node (a compiler-timing bake, the dev server's resolve proxy) return the same rows. A table → content target is `{ id, data }`: the entry's frontmatter without its body, its own references left as ids, and for a localized collection the default locale's translation. The host hands the data mount the entries of every content type its section points at, as the `references` mount option (extensions.md §11): the site build inlines them into the generated worker, and the dev server builds them from the project context its resolve proxy loads.

---

## 3. Junction tables (table ↔ table to-many)

A to-many reference between two tables on the same connection is materialized by the connector's DDL sync as an auto-managed junction table:

- **Name:** `${sourceTable}_${fieldName}`.
- **Columns:** `${sourceTable}_id`, `${targetTable}_id` (suffix `_2` on the target column for self-references), typed to match each table's id type.
- **Keys:** composite primary key over both columns; index on the target column.
- Managed additively like all connector DDL: created when missing, never dropped. **Renaming a to-many field orphans its junction table** (additive sync cannot see the rename); the old junction is reported as drift, not deleted.

---

## 4. Validation

> **Status: Partial.** The connector enforces the value shape on every `/_jx/data` write (`validateRow` in `extensions/connector/src/validate.ts`, called from `insertRow` and `updateRow` in `extensions/connector/src/worker.ts`), and the parser checks content existence at load time (`resolveContentTypeRefs`), but it reports a dangling id as a warning naming the entry, field and target and leaves the id in place, which is what site-architecture.md §6.4 specifies rather than the validation error the second bullet names. The parser reports a value or to-many element that is not a non-empty string as a content validation warning. Not built: `/_jx/data` writes check the shape only, never that the referenced row or content entry exists.

- Reference fields must hold a string (to-one) or an array of strings (to-many); anything else fails entry validation.
- **Intra-section and content-to-content existence** is checked at load time by the parser (it holds all loaded sections): a dangling id is a validation error naming the field and target.
- **Table-side existence** (a row referencing a content entry or another row) is checked by the connector at write time.
- Cross-extension validation hooks beyond these are deferred.

---

## 5. Studio picker

> **Status: Partial.** `reference` is one of `FIELD_TYPES` (`packages/studio/src/settings/schema-field-ui.ts`), and a to-one `#/content/<type>` field gets an entry picker in the schema form (`referenceTarget` in `packages/studio/src/ui/schema-form.ts`) and in the grid (`kindForProp` in `packages/studio/src/grid/schema-columns.ts`, `referenceTargetType` in `packages/studio/src/grid/cell-popovers.ts`), both fed by `listCollectionEntryIds` rather than a `#/$context/<sectionKey>` enumeration. Not built: the target pickers (`targetsFor` in `packages/studio/src/ui/form-controls.ts`, and `packages/studio/src/settings/defs-editor.ts`) list content types only, ungrouped, and always write `#/content/<name>`; there is no single/multiple toggle, so an array-of-refs field reads as a plain `array`; and no value editor handles a to-many field or a data-table target.

The studio's field editor (`schema-field-ui`) exposes a `reference` field type:

- **Target picker** enumerates the entries of every `referenceable` contribution, grouped by section label (from each extension's `project` block), and writes the chosen `#/<sectionKey>/<name>` pointer.
- **Cardinality toggle** (single / multiple) wraps or unwraps the `array`/`items` form.
- Value editors for reference fields present entry pickers populated from the resolved section data (`#/$context/<sectionKey>` enumeration).

## 6. Standards Alignment

External standards this specification binds itself to. Vocabulary and cell grammar: [`standards.md`](./standards.md).

| Standard                                                            | Class        | Binds | Evidence                                                                                   | Note                                                                                                                                                                                                                 |
| ------------------------------------------------------------------- | ------------ | ----- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [JSON Schema 2020-12](https://json-schema.org/draft/2020-12/schema) | **Adopted**  | §1    | packages/schema/defs/field-schema.schema.ts, packages/schema/tests/project-schemas.test.ts | Cardinality is expressed with the standard's own vocabulary — a bare `$ref` is to-one, `{"type":"array","items":{"$ref":…}}` is to-many — so a relationship needs no keyword the standard does not already have.     |
| [RFC 6901](https://www.rfc-editor.org/rfc/rfc6901)                  | **Borrowed** | §1    | packages/schema/schemas/project.core.schema.json                                           | `#/<sectionKey>/<entryName>` takes JSON Pointer's shape and points into the resolved project sections rather than into the containing document, so it is not a pointer any conformant implementation could evaluate. |

## Changelog

- **0.1.9-draft** (2027-01-01) — §4: the parser reports a reference value that is not an entry id.
- **0.1.8-draft** (2026-12-04) — §2: include resolves a table's content references from a reference view the host hands the data mount, TableQuery and TableEntry expand include under node as the data routes do, and the parser warns on a content schema pointer outside the content section.
- **0.1.7-draft** (2026-12-04) — §1: the generated entry schema accepts a relationship pointer only into a referenceable section the project enables.
- **0.1.6-draft** (2026-12-04) — Table to table: a to-one reference column is typed like its target's id and carries a foreign key that clears on delete, enforced on every shipped dialect, so an include onto an integer-id table resolves; existing columns are reported as drift, never altered, and a reference into another connection's table is stored without a key, a join or a junction.
- **0.1.5-draft** (2026-09-29) — Census against the code: §2, §4 and §5 gained Partial markers for to-one includes onto integer-id tables, includes on the node path, table-to-content includes, foreign-key constraints, the content-to-table warning, reference value and write-time existence checks, and the Studio pickers' content-only, to-one scope.
- **0.1.4-draft** (2026-08-15) — Add §6 Standards Alignment: JSON Schema 2020-12 for cardinality, and the JSON Pointer shape the reference form borrows.
- **0.1.3-draft** (2026-07-22) — Proper spec versioning (`05c12d47`).
- **0.1.2-draft** (2026-07-22) — Machine-readable spec status vocabulary + generated status page (`dd415a70`).
- **0.1.1-draft** (2026-07-08) — Shipped schema fragments + per-project schema emitters (`2d9d790d`).
- **0.1.0-draft** (2026-07-08) — Extensions v2 framework + docs (`9662bbf0`).

---

_Jx Relationships Specification v0.1.9-draft_
