import { beforeEach, describe, expect, mock, test } from "bun:test";

const success = mock((_message: string) => {});
const warn = mock((_message: string) => {});
void mock.module("../src/services/notify", () => ({ notify: { success, warn } }));
const { noteMigration } = await import("../src/packages/migration-note");

beforeEach(() => {
  success.mockClear();
  warn.mockClear();
});

describe("noteMigration", () => {
  test("says nothing when no document named a moved path", () => {
    noteMigration({ ok: true });
    expect([...success.mock.calls, ...warn.mock.calls]).toEqual([]);
  });

  test("counts what it rewrote", () => {
    noteMigration({ migrated: { files: ["a", "b"], problems: [], references: 3 }, ok: true });
    noteMigration({ migrated: { files: ["a"], problems: [], references: 1 }, ok: true });
    expect(success.mock.calls).toEqual([
      ["Updated 3 extension paths in 2 files."],
      ["Updated 1 extension path in 1 file."],
    ]);
  });

  test("names each document that still needs repair, and a pass that failed whole", () => {
    noteMigration({
      migrated: {
        files: [],
        problems: [
          { error: "bad JSON", path: "pages/a.json" },
          { error: "no project", path: "" },
        ],
        references: 0,
      },
      ok: true,
    });
    expect(success).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([
      ["pages/a.json still names an old extension path: bad JSON"],
      ["Could not update the project's extension paths: no project"],
    ]);
  });
});
