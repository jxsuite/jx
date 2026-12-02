/**
 * Class-schema.ts — the studio-facing schema of a `.class.json`, shared by the dev server and the
 * desktop app so both answer a plugin-schema request with the same shape.
 *
 * @docs extending/extensions/classes
 */

import { dirname, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { readPath } from "@jxsuite/runtime/pointer";
import { isJsonObject, isNonNullObject, isString } from "@jxsuite/schema/guards";
import { parseClassDef } from "@jxsuite/schema/parse";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import type { ClassJsonDef } from "./types.ts";

/**
 * The flat form-rendering schema the studio's renderSchemaFields() consumes. A JSON object first,
 * because it crosses the RPC bridge as one, and then the members {@link extractStudioSchema} writes.
 */
export type StudioSchema = JsonObject & {
  type?: string;
  description?: string;
  properties: Record<string, JsonObject>;
  required: string[];
  /**
   * What `resolve()` returns, as its class declares it (spec.md §12.3), with a local `$ref`
   * followed.
   */
  returnType?: JsonObject;
  format?: JsonValue;
  $studio?: JsonValue;
  capabilities?: Record<string, { identifier: string; timing: string[] }>;
};

/**
 * The `returnType` a class declares on one of its methods, with a top-level local `$ref` followed.
 *
 * Only a pointer into the same class document (`#/...`) is followed, and a reference already seen
 * ends the walk. A non-local reference is returned as declared; a local one that leads nowhere
 * yields nothing. Nested references stay as written.
 *
 * @param {ClassJsonDef} classDef
 * @param {string} [method] - The method name, `resolve` by default
 * @returns {JsonObject | undefined}
 */
export function resolveReturnType(
  classDef: ClassJsonDef,
  method = "resolve",
): JsonObject | undefined {
  let current: unknown = classDef.$defs?.methods?.[method]?.returnType;
  const seen = new Set<string>();
  while (isJsonObject(current) && isString(current.$ref) && current.$ref.startsWith("#/")) {
    if (seen.has(current.$ref)) {
      return undefined;
    }
    seen.add(current.$ref);
    /* SAFETY: a class document is parsed JSON, so every member readPath walks is a JSON value;
       ClassJsonDef only types the members the readers name. */
    current = readPath(classDef as JsonObject, current.$ref.slice(2));
  }
  return isJsonObject(current) ? current : undefined;
}

/**
 * Extract a studio-friendly schema from a .class.json definition. Transforms $defs.parameters and
 * $defs.fields into the flat { description, properties, required } shape that renderSchemaFields()
 * in the studio already consumes.
 *
 * @param {ClassJsonDef} classDef
 * @param {string} classJsonPath
 * @returns {StudioSchema}
 */
export function extractStudioSchema(classDef: ClassJsonDef, classJsonPath: string): StudioSchema {
  // If extends.$ref points to a parent, recursively merge
  let parentSchema = null;
  // `?.$ref` is undefined for a non-object `extends`, so a primitive never reaches resolve().
  if (classDef.extends?.$ref) {
    try {
      const parentPath = resolve(dirname(classJsonPath), classDef.extends.$ref);
      const parentContent = readFileSync(parentPath, "utf8");
      /* SAFETY: every ClassJsonDef member is optional and each one read here is either guarded
         (isNonNullObject on `type`, truthiness elsewhere) or relayed verbatim; a file the parse
         boundary refuses, or a non-object one, throws into the catch below or yields no members. */
      const parentDef = parseClassDef(parentContent, parentPath) as ClassJsonDef;
      parentSchema = extractStudioSchema(parentDef, parentPath);
    } catch {
      // Parent not found — proceed without inheritance
    }
  }

  const params = classDef.$defs?.parameters ?? {};
  const fields = classDef.$defs?.fields ?? {};
  const properties: Record<string, JsonObject> = {};
  const required: string[] = [];

  // Start with parent properties (child overrides)
  if (parentSchema?.properties) {
    Object.assign(properties, parentSchema.properties);
  }
  if (parentSchema?.required) {
    required.push(...parentSchema.required);
  }

  // Build properties from parameters (constructor config surface)
  for (const [key, param] of Object.entries(params)) {
    const id = param.identifier ?? key;
    const prop: JsonObject = {};
    if (isNonNullObject(param.type)) {
      Object.assign(prop, param.type);
    }
    if (param.description) {
      prop.description = param.description;
    }
    if (param.examples) {
      prop.examples = param.examples;
    }
    if (param.format) {
      prop.format = param.format;
    }
    properties[id] = prop;
  }

  // Build properties from fields (config-visible ones only)
  for (const [key, field] of Object.entries(fields)) {
    if (field.role !== "field") {
      continue;
    }
    if (field.access === "private") {
      continue;
    }
    const id = field.identifier ?? key;
    const prop: JsonObject = {};
    if (isNonNullObject(field.type)) {
      Object.assign(prop, field.type);
    }
    if (field.description) {
      prop.description = field.description;
    }
    if (field.default !== undefined) {
      prop.default = field.default;
    }
    if (field.initializer !== undefined && prop.default === undefined) {
      prop.default = field.initializer;
    }
    if (field.examples) {
      prop.examples = field.examples;
    }
    properties[id] = prop;
  }

  // Determine required from constructor parameters that have no default
  const ctorParams = classDef.$defs?.constructor?.parameters ?? [];
  const requiredSet = new Set<string>(required);
  for (const p of ctorParams) {
    const name = p.$ref ? p.$ref.split("/").pop() : (p.identifier ?? p.name);
    if (name && properties[name] && properties[name].default === undefined) {
      requiredSet.add(name);
    }
  }

  // Surface format-extension metadata: the format block, studio hints, and a
  // Capability summary ({ parse: { timing }, serialize: { timing }, ... }).
  const capabilityRoles = new Set(["parse", "serialize", "discover", "load"]);
  const capabilities: Record<string, { identifier: string; timing: string[] }> = {};
  const methods = classDef.$defs?.methods ?? {};
  for (const [key, method] of Object.entries(methods)) {
    if (method.role && capabilityRoles.has(method.role)) {
      capabilities[method.role] = {
        identifier: method.identifier ?? key,
        timing: method.timing ?? ["compiler", "server"],
      };
    }
  }

  // Optional members are added in this order, which is the key order the studio receives.
  const schema: StudioSchema = {
    properties,
    required: [...requiredSet],
  };
  const description = classDef.description ?? classDef.title;
  if (description !== undefined) {
    schema.description = description;
  }
  // A class with no `resolve()` of its own inherits the method, so it inherits the type.
  const returnType = classDef.$defs?.methods?.resolve
    ? resolveReturnType(classDef)
    : parentSchema?.returnType;
  if (returnType) {
    schema.returnType = returnType;
  }
  if (classDef.format) {
    schema.format = classDef.format;
  }
  if (classDef.$studio) {
    schema.$studio = classDef.$studio;
  }
  if (Object.keys(capabilities).length > 0) {
    schema.capabilities = capabilities;
  }
  return schema;
}
