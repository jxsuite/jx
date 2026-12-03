/**
 * Table-node — direct-database resolution for TableQuery/TableEntry under node/Bun.
 *
 * The dev server's resolve proxy and compiler-timing SSG bakes land here (browsers fetch /_jx/data
 * instead — see table-state.ts). The connection resolves through the first-party provider map
 * (`resolveDialect`); sqlite connections are additively auto-synced before the first read so a
 * fresh project queries cleanly. Errors propagate — the state classes turn them into warnings +
 * empty results. `include` expands as the `/_jx/data` routes do (include.ts).
 */

import { isNumber } from "@jxsuite/schema/guards";
import { Kysely } from "kysely";
import { buildReferenceView } from "@jxsuite/schema/reference-view";
import { fromStorage, planTable, typedId } from "./columns.ts";
import { resolveDialect } from "./connectors.ts";
import { syncTables } from "./ddl.ts";
import { expandIncludes, includeFields } from "./include.ts";
import { applyFilter, applySort, normalizeFilter, normalizeSort } from "./query.ts";
import { tablesForConnection } from "./provider-utils.ts";
import type { SqlDialectKind, TablePlan } from "./columns.ts";
import type { ProjectSectionData } from "@jxsuite/schema/format-registry";
import type { JsonValue, ProjectConfig } from "@jxsuite/schema/types";
import type { ConnectionsConfig } from "./connectors.ts";
import type { PayloadRow } from "./include.ts";
import type { DynamicDatabase } from "./query.ts";
import type { TableQueryDef } from "./table-shared.ts";
import type { TableDef } from "./types.ts";

/** The project context hosts inject under `_project`: its config, root, and data section. */
export interface TableProjectContext {
  config?: ConnectionsConfig & { data?: Record<string, TableDef>; i18n?: ProjectConfig["i18n"] };
  root?: string;
  data?: Record<string, TableDef>;
  /**
   * Loaded file-based sections (`content` is a `Map<type, entries>`), for `include` of content
   * refs.
   */
  content?: ProjectSectionData;
}

/** The `_project`-bearing config shape hosts inject into state classes. */
export interface TableNodeConfig extends TableQueryDef {
  id?: JsonValue;
  _project?: TableProjectContext;
}

interface OpenedTable {
  db: Kysely<DynamicDatabase>;
  kind: SqlDialectKind;
  tables: Record<string, TableDef>;
  tableName: string;
}

/** Open the table's connection, auto-syncing local sqlite databases additively. */
async function openTable(config: TableNodeConfig): Promise<OpenedTable> {
  const project = config._project ?? {};
  const projectConfig = project.config ?? {};
  const tables = projectConfig.data ?? project.data ?? {};
  const tableName = config.table ?? "";
  const tableDef = tables[tableName];
  if (!tableDef) {
    throw new Error(`unknown table "${tableName}" (no data section entry)`);
  }
  const env = { ...process.env };
  if (project.root !== undefined) {
    env["JX_PROJECT_ROOT"] = project.root;
  }
  const { dialect, type } = await resolveDialect(tableDef.connection, projectConfig, env);
  const db = new Kysely<DynamicDatabase>({ dialect });
  const connection = projectConfig.connections?.[tableDef.connection];
  if (connection?.provider === "sqlite") {
    // Additive-only and idempotent — a fresh local database materializes on first read.
    await syncTables(db, tablesForConnection(tables, tableDef.connection), { dialect: type });
  }
  return { db, kind: type, tableName, tables };
}

/** The reference view for `include`, built lazily from the loaded project content. */
function referencesOf(config: TableNodeConfig, plan: TablePlan) {
  return () =>
    buildReferenceView(
      plan.columns.flatMap((column) => (column.ref ? [column.ref] : [])),
      { content: config._project?.content },
      config._project?.config,
    );
}

/**
 * Query a table with the def's filter/sort/limit/offset (the content grammar).
 *
 * @param {TableNodeConfig} config
 * @returns {Promise<PayloadRow[]>}
 */
export async function queryTable(config: TableNodeConfig): Promise<PayloadRow[]> {
  const { db, kind, tables, tableName } = await openTable(config);
  try {
    const plan = planTable(tableName, tables[tableName]!, tables, kind);
    let qb = db.selectFrom(tableName).selectAll();
    qb = applyFilter(qb, normalizeFilter(config.filter), plan.columns);
    qb = applySort(qb, normalizeSort(config.sort), plan.columns);
    if (isNumber(config.limit) && config.limit > 0) {
      qb = qb.limit(config.limit);
    }
    if (isNumber(config.offset) && config.offset > 0) {
      qb = qb.limit(config.limit ?? 100_000_000).offset(config.offset);
    }
    const rows = await qb.execute();
    return await expandIncludes(
      db,
      plan,
      tables,
      kind,
      includeFields(config.include),
      rows.map((row) => fromStorage(plan.columns, row)),
      referencesOf(config, plan),
    );
  } finally {
    await db.destroy();
  }
}

/**
 * Fetch one row by id, or null.
 *
 * @param {TableNodeConfig} config
 * @param {string} id
 * @returns {Promise<PayloadRow | null>}
 */
export async function getEntry(config: TableNodeConfig, id: string): Promise<PayloadRow | null> {
  const { db, kind, tables, tableName } = await openTable(config);
  try {
    const plan = planTable(tableName, tables[tableName]!, tables, kind);
    const key = typedId(plan.idType, id);
    if (key === undefined) {
      return null;
    }
    const row = await db.selectFrom(tableName).selectAll().where("id", "=", key).executeTakeFirst();
    if (!row) {
      return null;
    }
    const [expanded] = await expandIncludes(
      db,
      plan,
      tables,
      kind,
      includeFields(config.include),
      [fromStorage(plan.columns, row)],
      referencesOf(config, plan),
    );
    return expanded ?? null;
  } finally {
    await db.destroy();
  }
}
