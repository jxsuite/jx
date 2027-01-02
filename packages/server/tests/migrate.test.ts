/** `jx migrate`: every notation a reference is written in, and what is left alone. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { migrateProject, runMigrate, withMigration } from "../src/migrate.ts";

const OLD = "@acme/maps/Map.class.json";
const NEW = "@acme/maps/Map.class.jxn";

let root: string;

function write(path: string, text: string): void {
  const absolute = resolve(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, text);
}

function read(path: string): string {
  return readFileSync(resolve(root, path), "utf8");
}

/** Install an extension whose manifest names `moved`. */
function install(moved?: Record<string, string>): void {
  write(
    "node_modules/@acme/maps/package.json",
    JSON.stringify({
      exports: {
        "./Map.class.jxn": "./Map.class.jxn",
        "./jx-extension.json": "./jx-extension.json",
      },
      name: "@acme/maps",
    }),
  );
  write("node_modules/@acme/maps/Map.class.jxn", "class Map\n");
  // `JSON.stringify` leaves an undefined member out, which is a manifest that names no moves.
  const manifest = { classes: { Map: "./Map.class.jxn" }, moved, name: "@acme/maps" };
  write("node_modules/@acme/maps/jx-extension.json", JSON.stringify(manifest));
}

beforeEach(() => {
  // Inside the workspace, so the parser resolves the way a real project's does.
  root = mkdtempSync(join(import.meta.dir, ".migrate-"));
  write("package.json", JSON.stringify({ name: "fixture" }));
  write(
    "project.jxn",
    `project Fixture\n\nextensions "@acme/maps" "@jxsuite/parser"\n\n// Kept.\nimports Map="${OLD}"\n`,
  );
  install({ "./Map.class.json": "./Map.class.jxn" });
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("migrateProject", () => {
  test("repairs the project file, JSON, Jx Notation, classes and Markdown", async () => {
    const page = { state: { map: { $prototype: "Map", $src: OLD } }, tagName: "main" };
    write("pages/a.json", `${JSON.stringify(page, null, 2)}\n`);
    write(
      "pages/b.jxn",
      `main {\n    state {\n        // Why.\n        map $prototype=Map $src="${OLD}"\n    }\n}\n`,
    );
    write("components/Mine.class.json", JSON.stringify({ extends: { $ref: OLD }, title: "Mine" }));
    write(
      "pages/c.md",
      `---\nstate:\n  map:\n    $prototype: Map\n    $src: "${OLD}"\n---\n\n# Hi\n`,
    );
    write("pages/plain.json", '{"tagName":"main"}');

    const plain = read("pages/plain.json");
    const rows = await migrateProject(root);
    expect(rows.map((row) => [row.path, row.changes.length, row.problem])).toEqual([
      ["components/Mine.class.json", 1, null],
      ["pages/a.json", 1, null],
      ["pages/b.jxn", 1, null],
      ["pages/c.md", 1, null],
      ["project.jxn", 1, null],
    ]);
    for (const { path } of rows) {
      const text = read(path);
      expect(text).toContain(NEW);
      expect(text).not.toContain(OLD);
    }
    expect(read("project.jxn")).toContain("// Kept.");
    expect(read("pages/b.jxn")).toContain("// Why.");
    expect(read("pages/plain.json")).toBe(plain);
    // Running it again finds nothing.
    expect(await migrateProject(root)).toEqual([]);
  });

  test("a dry run reports and writes nothing", async () => {
    const before = read("project.jxn");
    const rows = await migrateProject(root, { dryRun: true });
    expect(rows[0]?.changes).toEqual([{ from: OLD, to: NEW }]);
    expect(read("project.jxn")).toBe(before);
  });

  test("prose naming the old path is not a reference", async () => {
    write("pages/a.json", JSON.stringify({ tagName: "p", textContent: OLD }));
    const rows = await migrateProject(root);
    expect(rows.map((row) => row.path)).toEqual(["project.jxn"]);
    expect(read("pages/a.json")).toContain(OLD);
  });

  test("a document that does not parse is named and left alone", async () => {
    write("pages/bad.json", `{"$src": "${OLD}"`);
    const rows = await migrateProject(root);
    const bad = rows.find((row) => row.path === "pages/bad.json");
    expect(bad?.problem).not.toBeNull();
    expect(read("pages/bad.json")).toBe(`{"$src": "${OLD}"`);
  });

  test("an extension that has moved nothing changes nothing", async () => {
    install();
    expect(await migrateProject(root)).toEqual([]);
  });
});

describe("the file's own text", () => {
  const front = `---\nstate:\n  map:\n    $src: '${OLD}'\n---\n\n`;

  test("only the path changes, however the rest is laid out", async () => {
    write("pages/c.md", `${front}::::::div{id="x"}\nHi\n::::::\n`);
    await migrateProject(root);
    expect(read("pages/c.md")).toBe(`${front.replace(OLD, NEW)}::::::div{id="x"}\nHi\n::::::\n`);
  });

  test("a page that also names the old path in prose keeps its prose", async () => {
    write("pages/c.md", `${front}Once it was ${OLD}.\n`);
    await migrateProject(root);
    const text = read("pages/c.md");
    expect(text).toContain(NEW);
    expect(text).toContain(`Once it was ${OLD}`);
  });
});

describe("withMigration", () => {
  test("adds what it repaired to the package operation's result", async () => {
    write("pages/bad.json", `{"$src": "${OLD}"`);
    const result = await withMigration(root, { log: "x", ok: true });
    expect(result).toMatchObject({
      log: "x",
      migrated: { files: ["project.jxn"], problems: [{ path: "pages/bad.json" }], references: 1 },
      ok: true,
    });
  });

  test("leaves a failed operation alone, and a project with nothing to repair", async () => {
    const failed = { ok: false };
    expect(await withMigration(root, failed)).toBe(failed);
    install();
    const fine = { ok: true };
    expect(await withMigration(root, fine)).toBe(fine);
  });

  test("its own failure does not fail the operation", async () => {
    write("project.jxn", "name {");
    const result = await withMigration(root, { ok: true });
    expect(result.ok).toBe(true);
    expect(result.migrated?.problems[0]?.path).toBe("");
  });
});

describe("runMigrate", () => {
  test("prints each file and its paths", async () => {
    const lines: string[] = [];
    expect(await runMigrate(["--root", root, "--dry-run"], (line) => lines.push(line))).toBe(0);
    expect(lines).toEqual(["project.jxn would change", `  ${OLD} → ${NEW}`]);
    lines.length = 0;
    expect(await runMigrate([root], (line) => lines.push(line))).toBe(0);
    expect(lines[0]).toBe("project.jxn");
    lines.length = 0;
    expect(await runMigrate([root], (line) => lines.push(line))).toBe(0);
    expect(lines[0]).toStartWith("Nothing to migrate");
  });

  test("exits 1 while a file still names an old path, and when there is no project", async () => {
    write("pages/bad.json", `{"$src": "${OLD}"`);
    expect(await runMigrate([root], () => {})).toBe(1);
    write("project.jxn", "name {");
    expect(await runMigrate([root], () => {})).toBe(1);
  });

  test("refuses a flag it does not know", async () => {
    expect(await runMigrate(["--force"], () => {})).toBe(2);
  });
});
