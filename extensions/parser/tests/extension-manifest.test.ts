/**
 * Extension-package surface tests (specs/extensions.md §4–§5): the jx-extension.json manifest
 * validates against the generated extension-manifest schema, every referenced class descriptor
 * exists, and both shipped schema fragments are standalone-valid 2020-12 documents that compile
 * with the shipped field-union default registered.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { isClassFilePath } from "@jxsuite/schema/document-scripts";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import { parseClassFile } from "@jxsuite/schema/jxn";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";

const require = createRequire(import.meta.url);

const MANIFEST_PATH = resolve(import.meta.dir, "../jx-extension.json");

/** The value at `keys` under `value`, or `undefined` where a step is not an object: `?.` for JSON. */
function at(value: JsonValue | undefined, ...keys: string[]): JsonValue | undefined {
  let current = value;
  for (const key of keys) {
    current = isJsonObject(current) ? current[key] : undefined;
  }
  return current;
}

function objectOf(value: JsonValue | undefined, label: string): JsonObject {
  if (!isJsonObject(value)) {
    throw new Error(`${label} is not a JSON object`);
  }
  return value;
}

function stringOf(value: JsonValue | undefined, label: string): string {
  if (!isString(value)) {
    throw new Error(`${label} is not a string`);
  }
  return value;
}

function loadJson(path: string): JsonObject {
  const text = readFileSync(path, "utf8");
  const parsed: JsonValue = JSON.parse(
    isClassFilePath(path) ? JSON.stringify(parseClassFile(text, path)) : text,
  );
  return objectOf(parsed, path);
}

const manifest = loadJson(MANIFEST_PATH);
const manifestClasses = objectOf(manifest.classes, "manifest.classes");

/** An ajv instance with the shipped core + field-union defaults registered (standalone validation). */
function makeAjv() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  ajv.addSchema(loadJson(require.resolve("@jxsuite/schema/schemas/project.core.schema.json")));
  ajv.addSchema(loadJson(require.resolve("@jxsuite/schema/schemas/project.fields.schema.json")));
  return ajv;
}

describe("jx-extension.json manifest", () => {
  test("validates against the extension-manifest schema", () => {
    const schema = loadJson(require.resolve("@jxsuite/schema/extension-manifest.schema.json"));
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    expect(validate(manifest)).toBe(true);
  });

  test("carries the package name and is wired through package.json", () => {
    const pkg = loadJson(resolve(import.meta.dir, "../package.json"));
    expect(manifest.name).toBe(pkg.name);
    expect(pkg.jx).toBe("./jx-extension.json");
    expect(at(pkg, "exports", "./jx-extension.json")).toBe("./jx-extension.json");
    expect(at(pkg, "exports", "./Content.class.jxn")).toBe("./src/Content.class.jxn");
    expect(at(pkg, "exports", "./content-loader")).toBe("./src/content-loader.ts");
    expect(at(pkg, "exports", "./schemas/project.fragment.schema.json")).toBeDefined();
    expect(at(pkg, "exports", "./schemas/document.fragment.schema.json")).toBeDefined();
    expect(pkg.files).toContain("jx-extension.json");
    expect(pkg.files).toContain("schemas/");
  });

  test("every classes entry points at an existing descriptor", () => {
    expect(Object.keys(manifestClasses).toSorted()).toEqual([
      "Content",
      "ContentCollection",
      "ContentEntry",
      "Csv",
      "Markdown",
      "MarkdownCollection",
    ]);
    for (const [name, ref] of Object.entries(manifestClasses)) {
      const classPath = resolve(dirname(MANIFEST_PATH), stringOf(ref, `manifest.classes.${name}`));
      expect(existsSync(classPath)).toBe(true);
    }
  });

  test("schema fragments exist at the declared paths", () => {
    const projectPath = resolve(
      dirname(MANIFEST_PATH),
      stringOf(at(manifest, "schemas", "project"), "manifest.schemas.project"),
    );
    const documentPath = resolve(
      dirname(MANIFEST_PATH),
      stringOf(at(manifest, "schemas", "document"), "manifest.schemas.document"),
    );
    expect(existsSync(projectPath)).toBe(true);
    expect(existsSync(documentPath)).toBe(true);
  });
});

describe("project fragment", () => {
  const fragment = loadJson(resolve(import.meta.dir, "../schemas/project.fragment.schema.json"));

  test("is a standalone-valid 2020-12 document contributing `content`", () => {
    expect(fragment.$id).toBe("https://jxsuite.com/schema/ext/parser/project/v1");
    expect(fragment.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(Object.keys(objectOf(fragment.properties, "fragment.properties"))).toEqual(["content"]);
    expect(() => makeAjv().compile(fragment)).not.toThrow();
  });

  test("accepts a content section with field schemas and relationship refs", () => {
    const validate = makeAjv().compile(fragment);
    const section = {
      content: {
        posts: {
          $elements: ["post-card", { $ref: "./card.class.json" }],
          format: "Markdown",
          schema: {
            properties: {
              author: { $ref: "#/content/authors" },
              tags: { items: { $ref: "#/content/tags" }, type: "array" },
              title: { type: "string" },
            },
            required: ["title"],
            type: "object",
          },
          source: "./content/posts/",
        },
        settings: {},
      },
    };
    expect(validate(section)).toBe(true);
  });

  test("declares the options a new content type needs first, then the vault options", () => {
    /* Studio's Content Types form renders a type's options in the order the schema declares them,
       so the order is user-facing: the four every type has stay where they were, and the options
       for publishing a folder of notes come after them. Alphabetical order once pushed `schema`,
       the one field a first-time author edits, below the fold of the tutorial's screenshots. */
    const typeProperties = objectOf(
      at(fragment, "properties", "content", "additionalProperties", "properties"),
      "content.additionalProperties.properties",
    );
    expect(Object.keys(typeProperties)).toEqual([
      "$elements",
      "format",
      "schema",
      "source",
      "exclude",
      "where",
      "hold",
      "idField",
      "route",
      "indexRoute",
      "links",
      "alerts",
      "store",
    ]);
  });

  test("accepts hold rules, including the clock, and refuses a rule that cannot mean anything", () => {
    const validate = makeAjv().compile(fragment);
    const valid = (hold: JsonValue) =>
      validate({ content: { kb: { format: "Markdown", hold, source: "./kb" } } });
    expect(
      valid([
        { label: "Draft", when: { draft: true } },
        { label: "Pending", when: { review: { $nin: ["approved"] } } },
        { label: "Scheduled", when: { publishDate: { $gt: { $now: true } } } },
        { label: "Expired", when: { expiryDate: { $lte: "2026-01-01" } } },
      ]),
    ).toBe(true);
    expect(valid([{ when: { draft: true } }])).toBe(false);
    expect(valid([{ label: "", when: { draft: true } }])).toBe(false);
    expect(valid([{ label: "Draft" }])).toBe(false);
    expect(valid([{ label: "Draft", when: {} }])).toBe(false);
    expect(valid([{ label: "Draft", when: { $or: [] } }])).toBe(false);
    expect(valid([{ label: "Draft", when: { a: { $gt: { $now: false } } } }])).toBe(false);
    expect(valid([{ extra: 1, label: "Draft", when: { draft: true } }])).toBe(false);
    expect(valid({ label: "Draft", when: { draft: true } })).toBe(false);
  });

  test("accepts the whole alerts option as a boolean and a where filter with a literal object", () => {
    const validate = makeAjv().compile(fragment);
    const type = (extra: JsonObject) => ({
      content: { kb: { format: "Markdown", source: "./kb", ...extra } },
    });
    expect(validate(type({ alerts: false }))).toBe(true);
    expect(validate(type({ alerts: true }))).toBe(true);
    expect(validate(type({ alerts: { NOTE: "doc-note", INFO: true } }))).toBe(true);
    expect(validate(type({ alerts: "yes" }))).toBe(false);
    expect(validate(type({ where: { meta: { a: 1 } } }))).toBe(true);
    expect(validate(type({ where: { status: { $ne: "draft" } } }))).toBe(true);
    expect(validate(type({ where: { $or: [] } }))).toBe(false);
    expect(validate(type({ where: { status: { $regex: "x" } } }))).toBe(false);
  });

  test("rejects malformed entries and field schemas", () => {
    const validate = makeAjv().compile(fragment);
    expect(validate({ content: { posts: 42 } })).toBe(false);
    expect(validate({ content: { posts: { source: 7 } } })).toBe(false);
    expect(
      validate({
        content: { posts: { schema: { properties: { bad: { junk: 1 } } }, source: "./c/" } },
      }),
    ).toBe(false);
    expect(validate({ content: { posts: { $elements: [{ notRef: true }] } } })).toBe(false);
  });
});

describe("document fragment", () => {
  const fragment = loadJson(resolve(import.meta.dir, "../schemas/document.fragment.schema.json"));

  test("is a standalone-valid 2020-12 document with $defs.ContentPathsSource", () => {
    expect(fragment.$id).toBe("https://jxsuite.com/schema/ext/parser/document/v1");
    expect(at(fragment, "$defs", "ContentPathsSource")).toBeDefined();
    expect(() => makeAjv().compile(fragment)).not.toThrow();
  });

  test("ContentPathsSource requires contentType and admits param/field", () => {
    const ajv = makeAjv();
    ajv.addSchema(fragment);
    const validate = ajv.compile({
      $ref: "https://jxsuite.com/schema/ext/parser/document/v1#/$defs/ContentPathsSource",
    });
    expect(validate({ contentType: "blog" })).toBe(true);
    expect(validate({ contentType: "blog", field: "id", param: "slug" })).toBe(true);
    expect(validate({ param: "slug" })).toBe(false);
    expect(validate({ contentType: 42 })).toBe(false);
  });
});
