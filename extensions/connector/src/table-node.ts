/**
 * Table-node — direct-database resolution for TableQuery/TableEntry under node/Bun.
 *
 * The dev server's resolve proxy and compiler-timing SSG bakes land here (browsers fetch /_jx/data
 * instead — see table-state.ts). The connection resolves through the first-party provider map
 * (`resolveDialect`); sqlite connections are additively auto-synced before the first read so a
 * fresh project queries cleanly. Errors propagate — the state classes turn them into warnings +
 * empty results. `include` expands as the `/_jx/data` routes do (include.ts).
 */

import { isBoolean, isNumber, isString } from "@jxsuite/schema/guards";
import { Kysely } from "kysely";
import { buildReferenceView } from "@jxsuite/schema/reference-view";
import { fromStorage, planTable, typedId } from "./columns.ts";
import { resolveDialect } from "./connectors.ts";
import { syncTables } from "./ddl.ts";
import { expandIncludes, includeFields } from "./include.ts";
import { applyFilter, applySort, columnForField, normalizeFilter, normalizeSort } from "./query.ts";
import { tablesForConnection } from "./provider-utils.ts";
import type { TablePlan } from "./columns.ts";
import type { PathParams, ProjectSectionData, SqlDialect } from "@jxsuite/schema/format-registry";
import type { JsonValue, ProjectConfig } from "@jxsuite/schema/types";
import type { HostEnv } from "./provider-utils.ts";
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
  kind: SqlDialect;
  tables: Record<string, TableDef>;
  tableName: string;
  /** The named table's definition, already checked to exist. */
  tableDef: TableDef;
}

/**
 * Open the table's connection, auto-syncing local sqlite databases additively.
 *
 * @param {TableNodeConfig} config
 * @param {Record<string, unknown>} [hostEnv] - The host's environment; replaces `process.env`
 */
async function openTable(config: TableNodeConfig, hostEnv?: HostEnv): Promise<OpenedTable> {
  const project = config._project ?? {};
  const projectConfig = project.config ?? {};
  const tables = projectConfig.data ?? project.data ?? {};
  const tableName = config.table ?? "";
  const tableDef = tables[tableName];
  if (!tableDef) {
    throw new Error(`unknown table "${tableName}" (no data section entry)`);
  }
  const env =
    project.root === undefined
      ? { ...(hostEnv ?? process.env) }
      : { ...(hostEnv ?? process.env), JX_PROJECT_ROOT: project.root };
  const { dialect, type } = await resolveDialect(tableDef.connection, projectConfig, env);
  const db = new Kysely<DynamicDatabase>({ dialect });
  const connection = projectConfig.connections?.[tableDef.connection];
  if (connection?.provider === "sqlite") {
    // Additive-only and idempotent — a fresh local database materializes on first read.
    await syncTables(db, tablesForConnection(tables, tableDef.connection), { dialect: type });
  }
  return { db, kind: type, tableDef, tableName, tables };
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

/** A `$paths` source naming a data table (extensions.md §8): one route per row. */
export interface TablePathsSource {
  table: string;
  /** The route parameter to fill (default "id"). */
  param?: string;
  /** The column providing the value (default "id"); a reference field reads its `<field>_id`. */
  field?: string;
  /** Rows to include, in the content filter grammar `TableQuery` takes. */
  filter?: JsonValue;
}

/** What the host hands `resolvePaths`: the `data` section, the project, and its environment. */
export interface TablePathsContext {
  data?: Record<string, TableDef>;
  projectConfig?: ConnectionsConfig & { data?: Record<string, TableDef> };
  root?: string;
  env?: HostEnv;
}

/**
 * Expand a table `$paths` source into one route-parameter object per row whose `field` value is
 * present. A table keeping `timestamps` dates each route by the row's `updated_at`
 * (`_meta.mtime`).
 *
 * @param {TablePathsSource} pathsDef
 * @param {TablePathsContext} ctx
 * @returns {Promise<PathParams[]>}
 */
export async function tablePathEntries(
  pathsDef: TablePathsSource,
  ctx: TablePathsContext,
): Promise<PathParams[]> {
  const { table } = pathsDef;
  if (!isString(table) || table === "") {
    throw new Error("$paths.table must name a data table");
  }
  const param = pathsDef.param ?? "id";
  const field = pathsDef.field ?? "id";
  const project: TableProjectContext = {};
  if (ctx.projectConfig !== undefined) {
    project.config = ctx.projectConfig;
  }
  if (ctx.data !== undefined) {
    project.data = ctx.data;
  }
  if (ctx.root !== undefined) {
    project.root = ctx.root;
  }
  const { db, kind, tableDef, tables } = await openTable({ _project: project, table }, ctx.env);
  try {
    const plan = planTable(table, tableDef, tables, kind);
    const column = columnForField(field, plan.columns);
    const qb = applyFilter(
      db.selectFrom(table).selectAll(),
      normalizeFilter(pathsDef.filter),
      plan.columns,
    );
    const entries: PathParams[] = [];
    for (const raw of await qb.execute()) {
      const row = fromStorage(plan.columns, raw);
      const value = row[column];
      if (value === null || value === undefined || value === "") {
        continue;
      }
      // A route parameter is substituted as text, so a value no JSON form covers reads as its text.
      const routeValue =
        isString(value) || isNumber(value) || isBoolean(value) ? value : String(value);
      const mtime = row["updated_at"];
      entries.push(
        plan.timestamps && isString(mtime) && mtime !== ""
          ? { [param]: routeValue, _meta: { mtime } }
          : { [param]: routeValue },
      );
    }
    return entries;
  } finally {
    await db.destroy();
  }
}
