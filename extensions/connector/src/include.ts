/**
 * Include — one `?include=` expansion for every path that reads a table (specs/relationships.md
 * §2).
 *
 * The `/_jx/data` routes and `TableQuery`/`TableEntry` resolved under node both call
 * {@link expandIncludes}, so a baked page and a live fetch return the same rows. To-one table refs
 * and junction to-manys read the database; a to-one content ref reads the reference view the host
 * hands the data mount (`references`, specs/extensions.md §11). A to-many content field is not
 * expanded and keeps its id array.
 *
 * @module @jxsuite/connector/include
 * @docs framework/site/relationships
 */

import { isFunction, isString } from "@jxsuite/schema/guards";
import { fromStorage, idKey, planTable, typedId } from "./columns.ts";
import type { ReferencedEntry, ReferenceView } from "@jxsuite/schema/reference-view";
import type { Kysely } from "kysely";
import type { TablePlan } from "./columns.ts";
import type { SqlDialect } from "@jxsuite/schema/format-registry";
import type { DynamicDatabase, DynamicRow, SqlValue } from "./query.ts";
import type { TableDef } from "./types.ts";

/** A reference view, or a function the host calls (once per expansion) to produce one. */
export type ReferenceSource = ReferenceView | (() => ReferenceView | Promise<ReferenceView>);

/** Resolve a {@link ReferenceSource}; an absent source is an empty view. */
async function resolveSource(references: ReferenceSource | undefined): Promise<ReferenceView> {
  return isFunction(references) ? references() : (references ?? {});
}

/**
 * The field names an `include` value names: a comma-separated string or an array of strings,
 * trimmed, empties dropped.
 *
 * @param {string | readonly string[] | null | undefined} raw
 * @returns {string[]}
 */
export function includeFields(raw: string | readonly string[] | null | undefined): string[] {
  const parts = isString(raw) ? raw.split(",") : (raw ?? []);
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/**
 * A row as the read path returns it: the stored columns `fromStorage` decodes, plus one member per
 * `?include=` field holding the referenced row (to-one) or rows (to-many).
 */
export interface PayloadRow {
  [field: string]: SqlValue | PayloadRow | PayloadRow[] | ReferencedEntry;
}

/**
 * Expand `?include=` fields: to-one table refs, to-one content refs (read from the reference view
 * the host hands over) and to-many junctions. A to-many content field keeps its id array.
 */
export async function expandIncludes(
  db: Kysely<DynamicDatabase>,
  plan: TablePlan,
  tables: Record<string, TableDef>,
  kind: SqlDialect,
  fields: string[],
  rows: DynamicRow[],
  references?: ReferenceSource,
): Promise<PayloadRow[]> {
  if (fields.length === 0 || rows.length === 0) {
    return rows;
  }
  // Expansions land on copies, so every lookup below reads the stored columns of `rows`.
  const expanded = rows.map((stored) => {
    const payload: PayloadRow = { ...stored };
    return { payload, stored };
  });
  for (const field of fields) {
    const spec = plan.columns.find((c) => c.field === field && c.ref !== null && !c.manyRef);
    if (spec) {
      // The find above admits only reference columns, so `ref` is set.
      const { name, section } = spec.ref!;
      if (section !== "data") {
        const view = await resolveSource(references);
        const entries = view[section]?.[name] ?? [];
        const byId = new Map(entries.map((entry) => [entry.id, entry]));
        for (const { payload, stored } of expanded) {
          const key = idKey(stored[spec.column]);
          payload[field] = (key === null ? undefined : byId.get(key)) ?? null;
        }
        continue;
      }
      const target = spec.references;
      if (!target || !tables[target.table]) {
        // Unknown and cross-connection references are left unexpanded.
        continue;
      }
      const targetPlan = planTable(target.table, tables[target.table]!, tables, kind);
      const lookup = (value: SqlValue | undefined) =>
        value === null || value === undefined ? undefined : typedId(target.idType, value);
      const ids = [
        ...new Set(
          rows.flatMap((r) => {
            const key = lookup(r[spec.column]);
            return key === undefined ? [] : [key];
          }),
        ),
      ];
      if (ids.length === 0) {
        continue;
      }
      const targets = await db
        .selectFrom(targetPlan.table)
        .selectAll()
        .where("id", "in", ids)
        .execute();
      const byId = new Map(targets.map((t) => [idKey(t.id), fromStorage(targetPlan.columns, t)]));
      for (const { payload, stored } of expanded) {
        const key = idKey(lookup(stored[spec.column]));
        payload[field] = key === null ? null : (byId.get(key) ?? null);
      }
      continue;
    }

    const junction = plan.junctions.find((j) => j.field === field);
    if (junction && tables[junction.targetTable]) {
      const targetPlan = planTable(
        junction.targetTable,
        tables[junction.targetTable]!,
        tables,
        kind,
      );
      /* Every row here came off this table's own SELECT, so its `id` (the primary key) is always
         present and never null, unlike the optional FK column read above. */
      const rowIds = rows.flatMap((r) => (r.id === undefined ? [] : [r.id]));
      const links = await db
        .selectFrom(junction.table)
        .selectAll()
        .where(junction.sourceColumn, "in", rowIds)
        .execute();
      // SELECT * returns every junction column, so a link's target column is always present.
      const targetIds = [
        ...new Set(
          links.flatMap((l) => {
            const targetId = l[junction.targetColumn];
            return targetId === undefined ? [] : [targetId];
          }),
        ),
      ];
      const targets =
        targetIds.length > 0
          ? await db.selectFrom(targetPlan.table).selectAll().where("id", "in", targetIds).execute()
          : [];
      const byId = new Map(targets.map((t) => [idKey(t.id), fromStorage(targetPlan.columns, t)]));
      for (const { payload, stored } of expanded) {
        const mine = links.filter((l) => idKey(l[junction.sourceColumn]) === idKey(stored.id));
        payload[field] = mine.flatMap((l) => {
          const target = byId.get(idKey(l[junction.targetColumn]));
          return target === undefined ? [] : [target];
        });
      }
    }
  }
  return expanded.map(({ payload }) => payload);
}
