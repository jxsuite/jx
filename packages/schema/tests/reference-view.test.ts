import { describe, expect, test } from "bun:test";
import { relationshipRefSchema } from "../defs/field-schema.schema.ts";
import {
  buildReferenceView,
  findReferencedEntry,
  parseRelationshipPointer,
  relationshipTargets,
} from "../src/reference-view.ts";
import type { ContentFieldValue, ContentLoaderEntry, ProjectConfig } from "../types.ts";

const entry = (
  id: string,
  data: Record<string, ContentFieldValue | undefined>,
  locale?: string,
): ContentLoaderEntry => ({
  $children: ["child"],
  _meta: locale === undefined ? { route: "/x" } : { locale, route: "/x" },
  body: "body text",
  data,
  id,
});

const targets = [{ name: "authors", section: "content" }];

describe("parseRelationshipPointer", () => {
  test("accepts the RelationshipRef grammar and nothing else", () => {
    const pattern = new RegExp(relationshipRefSchema.properties.$ref.pattern);
    expect(parseRelationshipPointer("#/content/authors")).toEqual({
      name: "authors",
      section: "content",
    });
    expect(pattern.exec("#/content/authors")?.[0]).toBe("#/content/authors");
    for (const sample of ["#/$defs/X", "#/content", "content/x", "#/a/b/c"]) {
      expect(parseRelationshipPointer(sample)).toBeNull();
      expect(pattern.test(sample)).toBe(false);
    }
    expect(parseRelationshipPointer(42)).toBeNull();
  });
});

describe("relationshipTargets", () => {
  test("collects to-one and to-many pointers from a section, once each", () => {
    const section = {
      comments: {
        schema: {
          properties: {
            author: { $ref: "#/content/authors" },
            editors: { items: { $ref: "#/content/authors" }, type: "array" },
            note: { $ref: "not a pointer" },
            owner: { $ref: "#/data/users" },
            plain: { type: "string" },
          },
        },
      },
    };
    expect(relationshipTargets(section)).toEqual([
      { name: "authors", section: "content" },
      { name: "users", section: "data" },
    ]);
    expect(relationshipTargets("x")).toEqual([]);
    expect(relationshipTargets([{ $ref: "#/content/a" }])).toEqual([
      { name: "a", section: "content" },
    ]);
  });
});

describe("buildReferenceView", () => {
  test("keeps id and data and drops body, $children and _meta", () => {
    const loaded = { content: new Map([["authors", [entry("jane", { name: "Jane" })]]]) };
    const view = buildReferenceView(targets, loaded);
    expect(view).toEqual({ content: { authors: [{ data: { name: "Jane" }, id: "jane" }] } });
  });

  test("nested references collapse to ids, so a cyclic graph serializes", () => {
    const a = entry("a", { friends: [], name: "A" });
    const b = entry("b", { best: a, friends: [a], name: "B" });
    a.data.friends = [b];
    const view = buildReferenceView(targets, { content: new Map([["authors", [a, b]]]) });
    expect(() => JSON.stringify(view)).not.toThrow();
    expect(view.content?.authors?.[1]?.data).toEqual({ best: "a", friends: ["a"], name: "B" });
    expect(view.content?.authors?.[0]?.data.friends).toEqual(["b"]);
  });

  test("a localized collection keeps one entry per id, the default locale's, else the first", () => {
    const loaded = {
      content: new Map([
        [
          "authors",
          [
            entry("jane", { name: "Jane fr" }, "fr"),
            entry("jane", { name: "Jane en" }, "en"),
            entry("jane", { name: "Jane de" }, "de"),
            entry("sam", { name: "Sam fr" }, "fr"),
            entry("sam", { name: "Sam de" }, "de"),
          ],
        ],
      ]),
    };
    const config: ProjectConfig = { i18n: { defaultLocale: "en", locales: ["en", "fr", "de"] } };
    const names = (view: ReturnType<typeof buildReferenceView>) =>
      view.content?.authors?.map((e) => e.data.name);
    expect(names(buildReferenceView(targets, loaded, config))).toEqual(["Jane en", "Sam fr"]);
    expect(names(buildReferenceView(targets, loaded, null))).toEqual(["Jane fr", "Sam fr"]);
    expect(names(buildReferenceView(targets, loaded))).toEqual(["Jane fr", "Sam fr"]);
  });

  test("an unloaded section, an unknown name, or a value that is not entries is skipped", () => {
    const loaded = {
      content: { authors: "nope", bad: [{ data: {}, id: 1 }], empty: [] },
      data: { users: { connection: "main" } },
    };
    const view = buildReferenceView(
      [
        { name: "authors", section: "content" },
        { name: "missing", section: "content" },
        { name: "bad", section: "content" },
        { name: "empty", section: "content" },
        { name: "users", section: "data" },
        { name: "x", section: "nowhere" },
      ],
      loaded,
    );
    expect(view).toEqual({ content: { empty: [] } });
  });

  test("a Map and a plain record load alike", () => {
    const fromMap = buildReferenceView(targets, {
      content: new Map([["authors", [entry("jane", { name: "Jane" })]]]),
    });
    const fromRecord = buildReferenceView(targets, {
      content: { authors: [{ data: { name: "Jane" }, id: "jane" }] },
    });
    expect(fromMap).toEqual(fromRecord);
    expect(fromMap.content?.authors).toHaveLength(1);
  });
});

describe("findReferencedEntry", () => {
  test("finds by id and misses with undefined", () => {
    const view = { content: { authors: [{ data: { name: "Jane" }, id: "jane" }] } };
    const target = { name: "authors", section: "content" };
    expect(findReferencedEntry(view, target, "jane")?.data.name).toBe("Jane");
    expect(findReferencedEntry(view, target, "ghost")).toBeUndefined();
    expect(findReferencedEntry(view, { name: "x", section: "content" }, "jane")).toBeUndefined();
  });
});
