/**
 * Specs/schema.md §3.2 lists the keys `projectConfigSchema` declares. This is the join between the
 * two, since a spec cannot import the schema: a key added, renamed or removed on either side fails
 * here until the other names it.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { projectConfigSchema } from "../defs/project-config.schema.ts";
import { generateProjectSchema } from "../src/schema.ts";

interface Described {
  description?: string;
  $ref?: string;
}

interface ListEntry {
  keys: string[];
  subKeys: string[] | null;
}

const spec = readFileSync(resolve(import.meta.dir, "../../../specs/schema.md"), "utf8");

/** The lines of §3.2, up to the next heading. Throws when the heading is gone. */
function section32(markdown: string): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.startsWith("### 3.2 "));
  if (start === -1) {
    throw new Error("specs/schema.md has no '### 3.2 ' heading");
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("### ") || line.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

const names = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? "");

/** One entry per ``- `key`, `key` — text`` bullet; `subKeys` from its first all-backtick group. */
function readList(section: string): ListEntry[] {
  const entries: ListEntry[] = [];
  for (const line of section.split("\n")) {
    const match = /^- ((?:`[^`]+`)(?:, `[^`]+`)*) — (.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const group = /\(((?:`[^`]+`)(?:, `[^`]+`)*)\)/.exec(match[2] ?? "");
    entries.push({ keys: names(match[1] ?? ""), subKeys: group ? names(group[1] ?? "") : null });
  }
  return entries;
}

const declared = new Map(Object.entries(projectConfigSchema.properties));
const entries = readList(section32(spec));

describe("schema.md §3.2 and projectConfigSchema", () => {
  test("the section lists every top-level key the schema declares, and no other", () => {
    const listed = entries.flatMap((entry) => entry.keys);
    const declaredKeys = [...declared.keys()];
    const missing = declaredKeys.filter((key) => !listed.includes(key));
    const undeclared = listed.filter((key) => !declaredKeys.includes(key));
    expect({ missing, undeclared }).toEqual({ missing: [], undeclared: [] });
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.toSorted()).toEqual(declaredKeys.toSorted());
  });

  test("a sub-key list, where the section gives one, is complete", () => {
    for (const entry of entries) {
      if (!entry.subKeys) {
        continue;
      }
      expect(entry.keys).toHaveLength(1);
      const key = entry.keys[0] ?? "";
      const node = Object.fromEntries(Object.entries(declared.get(key) ?? {}));
      const subs = Object.keys(node["properties"] ?? {}).toSorted();
      expect([key, entry.subKeys.toSorted()]).toEqual([key, subs]);
    }
    for (const key of ["defaults", "build", "i18n"]) {
      expect(entries.find((entry) => entry.keys.includes(key))?.subKeys).not.toBeNull();
    }
  });

  test("every top-level key carries a description, directly or on the definition it references", () => {
    const schema = generateProjectSchema();
    const defs = new Map<string, Described>(Object.entries(schema.$defs));
    const properties = new Map<string, Described>(Object.entries(schema.properties));
    for (const [key, node] of properties) {
      const ref = /^#\/\$defs\/(.+)$/.exec(node.$ref ?? "");
      const target = ref ? defs.get(ref[1] ?? "") : node;
      expect([key, (target?.description ?? "").length > 0]).toEqual([key, true]);
    }
  });

  test("the list reader splits a bullet into its keys and its sub-key list", () => {
    const fixture = [
      "- `name`, `url` — metadata",
      "- `build` — output (`outDir`, `format`); see (site-architecture.md §14.1.1)",
      "- `images` — the `ImageConfig` definition",
      "not a bullet",
    ].join("\n");
    expect(readList(fixture)).toEqual([
      { keys: ["name", "url"], subKeys: null },
      { keys: ["build"], subKeys: ["outDir", "format"] },
      { keys: ["images"], subKeys: null },
    ]);
    expect(() => section32("## 3. nothing")).toThrow();
    expect(section32("### 3.2 x\nbody")).toBe("body");
  });
});
