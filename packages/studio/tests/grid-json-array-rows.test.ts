import { installMockPlatform, resetStudioState } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import { createCollectionSource, PATH_FIELD } from "../src/grid/sources/content-source";
import { setFormats } from "../src/format/format-host";
import { closeAllTabs } from "../src/workspace/workspace";

const STAFF = "content/people/staff.json";
const STAFF_TEXT = '[{ "id": "ann", "name": "Ann" }, { "id": "bob", "name": "Bob" }]\n';

/** A folder holding one entry file and one array file, which the build loads as two entries. */
function peopleSetup(format: "json" | undefined) {
  const { state } = installMockPlatform(
    {},
    { "content/people/jane.json": '{ "name": "Jane" }\n', [STAFF]: STAFF_TEXT },
  );
  resetStudioState({
    projectConfig: {
      content: { people: { ...(format && { format }), schema: {}, source: "./content/people/" } },
    },
  });
  return state;
}

beforeEach(() => {
  closeAllTabs();
  setFormats([]);
});

describe.each([
  ["names no format", undefined],
  ["names the json format", "json"],
] as const)("a JSON array file in a folder that %s", (_label, format) => {
  test("is not a row", async () => {
    peopleSetup(format);
    const { rows } = await createCollectionSource("people").rows();
    expect(rows.map((row) => row.key)).toEqual(["content/people/jane.json"]);
  });

  test("adds no column or backing path, and is not reported as unreadable", async () => {
    peopleSetup(format);
    const source = createCollectionSource("people");
    const columns = await source.columns();
    expect(columns.map((column) => column.field)).toEqual([PATH_FIELD, "name"]);
    expect([...source.backingPaths!().keys()]).toEqual(["content/people/jane.json"]);
    expect(source.unreadable()).toEqual([]);
  });

  test("keeps its entries when every listed row is deleted", async () => {
    const state = peopleSetup(format);
    const source = createCollectionSource("people");
    const { rows } = await source.rows();
    await source.commit({
      cells: [],
      deletes: rows.map((row) => ({ rowKey: row.key })),
      inserts: [],
    });
    expect(state.files.has("content/people/jane.json")).toBe(false);
    expect(state.files.get(STAFF)).toBe(STAFF_TEXT);
  });

  test("refuses a cell edit addressed to it", async () => {
    const state = peopleSetup(format);
    const result = await createCollectionSource("people").commit({
      cells: [{ baseline: null, field: "name", rowKey: STAFF, value: "X" }],
      deletes: [],
      inserts: [],
    });
    expect(result.cells).toHaveLength(1);
    expect(result.cells[0]!.ok).toBe(false);
    expect(state.files.get(STAFF)).toBe(STAFF_TEXT);
  });

  test("is not overwritten by a new row at its path", async () => {
    const state = peopleSetup(format);
    const result = await createCollectionSource("people").commit({
      cells: [],
      deletes: [],
      inserts: [{ cells: { [PATH_FIELD]: "staff.json", name: "Sam" }, tempKey: "t" }],
    });
    expect(result.inserts).toHaveLength(1);
    expect(result.inserts[0]).toMatchObject({ error: `${STAFF} already exists`, ok: false });
    expect(state.files.get(STAFF)).toBe(STAFF_TEXT);
  });
});
