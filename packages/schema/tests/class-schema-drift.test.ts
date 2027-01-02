/**
 * Class-schema drift guard (specs/extensions.md §6–§12): the generated class schema must track
 * format-registry's admission blocks and capability roles. Fails the moment a capability role or
 * admission block is added to the registry without a matching schema update — plus an integration
 * net: every shipped extension class in the repo must validate.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { CLASS_METHOD_ROLES } from "../defs/class-def.schema";
import { EXTENSION_CAPABILITIES } from "../src/format-registry";
import { isClassFilePath } from "../src/document-scripts";
import { isJsonObject, isString } from "../src/guards";
import { parseClassFile } from "../src/jxn";
import {
  MEDIA_TYPE_BY_EXTENSION,
  mediaTypeEssence,
  parseMediaType,
  servedMediaType,
} from "../src/media-type";
import { generateClassSchema, validateClass, validateWithSchema } from "../src/schema";

describe("class schema ↔ format-registry drift guard", () => {
  test("every registry capability role is a schema method role", () => {
    for (const capability of EXTENSION_CAPABILITIES) {
      expect(CLASS_METHOD_ROLES).toContain(capability);
    }
  });

  test("the generated class schema carries the full role enum", () => {
    const schema = generateClassSchema();
    const roleEnum = schema.$defs.ClassMethodDef.properties.role.enum;
    expect([...roleEnum]).toEqual([...CLASS_METHOD_ROLES]);
  });

  test("the admission-block property set matches the registry blocks", () => {
    const schema = generateClassSchema();
    // Format-registry dispatches on exactly these descriptor blocks (ClassDefLike).
    expect(schema.properties.format).toEqual({ $ref: "#/$defs/FormatDef" });
    expect(schema.properties.project).toEqual({ $ref: "#/$defs/ProjectBlockDef" });
    expect(schema.properties.server).toEqual({ $ref: "#/$defs/ServerBlockDef" });
    expect(schema.properties.connector).toEqual({ $ref: "#/$defs/ConnectorBlockDef" });
    // Required keys mirror the ProjectBlock/ServerBlock/ConnectorBlock interfaces.
    expect([...schema.$defs.ProjectBlockDef.required]).toEqual(["key"]);
    expect([...schema.$defs.ServerBlockDef.required]).toEqual(["basePath"]);
    expect([...schema.$defs.ConnectorBlockDef.required]).toEqual(["provider", "kind"]);
    // ConnectorBlock is open ([key: string]: unknown) — a closed schema re-rejects providers.
    expect(Object.entries(schema.$defs.ConnectorBlockDef)).not.toContainEqual([
      "additionalProperties",
      false,
    ]);
  });

  test("the connector block declares exactly the keys a host reads", async () => {
    const defs = generateClassSchema().$defs;
    expect(Object.keys(defs.ConnectorBlockDef.properties).toSorted()).toEqual([
      "entrySchema",
      "kind",
      "local",
      "module",
      "provider",
      "section",
    ]);
    const { valid } = await validateClass({
      $prototype: "Class",
      title: "Acme",
      connector: { provider: "acme", kind: "sqlite", serve: "@acme/worker" },
    });
    expect(valid).toBe(true);
  });

  test("a server block's stateClasses are distinct class titles", async () => {
    const isValid = async (stateClasses: string[]) => {
      const { valid } = await validateClass({
        $prototype: "Class",
        server: { basePath: "/_jx/mail", stateClasses },
        title: "Mail",
      });
      return valid;
    };
    const verdicts = await Promise.all(
      [["EmailConnection", "SendEmail"], ["Send Email"], ["SendEmail", "SendEmail"]].map(
        (classes) => isValid(classes),
      ),
    );
    expect(verdicts).toEqual([true, false, false]);
  });

  test("every shipped extension class validates against the class schema", async () => {
    const extensionsDir = resolve(import.meta.dir, "../../../extensions");
    const classFiles: string[] = [];
    for (const ext of readdirSync(extensionsDir)) {
      const srcDir = join(extensionsDir, ext, "src");
      let names: string[];
      try {
        names = readdirSync(srcDir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (isClassFilePath(name)) {
          classFiles.push(join(srcDir, name));
        }
      }
    }
    expect(classFiles.length).toBeGreaterThan(25);
    for (const file of classFiles) {
      const doc: unknown = parseClassFile(readFileSync(file, "utf8"), file);
      if (!isJsonObject(doc)) {
        throw new Error(`${file} is not a JSON object`);
      }
      const { errors, valid } = await validateClass(doc);
      if (!valid) {
        throw new Error(`${file} failed class-schema validation: ${JSON.stringify(errors)}`);
      }
      // A `.ts` name here (compiler.md §5.4) fails under Node, which loads the built `.js`.
      if (isString(doc.$implementation)) {
        expect(doc.$implementation).toEndWith(".js");
      }
    }
  });

  /** The spec.md §12.4 example, verbatim: edit the two together. */
  const SPEC_12_4_EXAMPLE = String.raw`{
  "$schema": "https://jxsuite.com/schema/class/v1",
  "$id": "WeatherForecast",
  "$prototype": "Class",
  "title": "WeatherForecast",
  "description": "Fetches weather data for a location",
  "$defs": {
    "parameters": {
      "location": { "identifier": "location", "type": { "type": "string" }, "description": "City and state" },
      "days": { "identifier": "days", "type": { "type": "integer", "default": 3 } }
    },
    "fields": {
      "forecasts": { "role": "field", "identifier": "forecasts", "type": { "type": "array" } }
    },
    "methods": {
      "resolve": {
        "identifier": "resolve",
        "role": "method",
        "$prototype": "Function",
        "returnType": {
          "type": "array",
          "items": { "$ref": "#/$defs/returnTypes/ForecastDay" }
        }
      }
    },
    "returnTypes": {
      "ForecastDay": {
        "type": "object",
        "properties": {
          "date": { "type": "string" },
          "high": { "type": "number" },
          "low": { "type": "number" }
        }
      }
    }
  },
  "$implementation": "./weather.js"
}`;

  /** Every class file in the shipped extensions. */
  function shippedClassFiles(): string[] {
    const extensionsDir = resolve(import.meta.dir, "../../../extensions");
    return readdirSync(extensionsDir).flatMap((ext) => {
      const srcDir = join(extensionsDir, ext, "src");
      let names: string[];
      try {
        names = readdirSync(srcDir);
      } catch {
        return [];
      }
      return names.filter((n) => n.endsWith(".class.json")).map((n) => join(srcDir, n));
    });
  }

  test("no shipped class method declares returns", () => {
    for (const file of shippedClassFiles()) {
      const doc: unknown = parseClassFile(readFileSync(file, "utf8"), file);
      const defs = isJsonObject(doc) && isJsonObject(doc.$defs) ? doc.$defs : {};
      const methods = isJsonObject(defs.methods) ? defs.methods : {};
      for (const [name, method] of Object.entries(methods)) {
        if (isJsonObject(method) && "returns" in method) {
          throw new Error(`${file} method ${name} declares returns; the key is returnType`);
        }
      }
    }
  });

  test("the spec.md 12.4 example validates against the class schema", async () => {
    const doc: unknown = JSON.parse(SPEC_12_4_EXAMPLE);
    if (!isJsonObject(doc)) {
      throw new Error("the example is not a JSON object");
    }
    const { errors, valid } = await validateClass(doc);
    expect(errors).toBeNull();
    expect(valid).toBe(true);
  });

  /*
   * Two statements of the same fact that live in files which cannot import each other: a format
   * class is JSON, and a static file server has no format registry to consult. So a `.md` served
   * off disk and a `.md` dispatched through the registry could quietly come to disagree about which
   * markdown they are — which is the whole point of RFC 7763's `variant`. This is the join.
   */
  test("the served media type for an extension matches the class that claims it", () => {
    const classFile = resolve(import.meta.dir, "../../../extensions/parser/src/Markdown.class.jxn");
    const classDoc: unknown = parseClassFile(readFileSync(classFile, "utf8"), classFile);
    const format = isJsonObject(classDoc) ? classDoc.format : undefined;
    const declared =
      isJsonObject(format) && isString(format.mediaType) ? format.mediaType : undefined;
    const served = MEDIA_TYPE_BY_EXTENSION[".md"];

    expect(mediaTypeEssence(declared)).toBe(mediaTypeEssence(served));
    // The variant is the parameter that carries the flavour, so equal essences are not enough.
    expect(parseMediaType(declared)?.parameters.variant).toBe(
      parseMediaType(served)?.parameters.variant,
    );
  });

  test("the parser's declared markdown type is served byte-for-byte as the core table's .md entry", () => {
    const classFile = resolve(import.meta.dir, "../../../extensions/parser/src/Markdown.class.jxn");
    const classDoc: unknown = parseClassFile(readFileSync(classFile, "utf8"), classFile);
    const format = isJsonObject(classDoc) ? classDoc.format : undefined;
    const declared =
      isJsonObject(format) && isString(format.mediaType) ? format.mediaType : undefined;
    expect(servedMediaType(declared)).toBe(MEDIA_TYPE_BY_EXTENSION[".md"]);
  });

  test("validateWithSchema validates against an arbitrary self-contained schema", async () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      properties: { name: { type: "string" } },
      required: ["name"],
      type: "object",
    };
    const ok = await validateWithSchema({ name: "ok" }, schema);
    expect(ok.valid).toBe(true);
    const bad = await validateWithSchema({}, schema);
    expect(bad.valid).toBe(false);
    expect(bad.errors).not.toBeNull();
  });
});
