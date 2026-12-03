import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractStudioSchema, resolveReturnType } from "../src/class-schema.ts";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import type { ClassJsonDef } from "../src/types.ts";

/** A class document as the readers see it: every member optional, read as written. */
function classDoc(doc: JsonObject): ClassJsonDef {
  // SAFETY: a test fixture shaped as a class document; the reader guards every member it takes.
  return doc as ClassJsonDef;
}

/** A class whose `resolve` declares `returnType` and whose `$defs` carry the named extras. */
function classWith(returnType: JsonValue, extra: JsonObject = {}): ClassJsonDef {
  return classDoc({ $defs: { methods: { resolve: { returnType } }, ...extra } });
}

describe("resolveReturnType", () => {
  test("a plain returnType is returned as written", () => {
    expect(resolveReturnType(classWith({ type: "array" }))).toEqual({ type: "array" });
  });

  test("follows a local $ref into returnTypes", () => {
    const def = classWith(
      { $ref: "#/$defs/returnTypes/Rows" },
      { returnTypes: { Rows: { type: "array" } } },
    );
    expect(resolveReturnType(def)).toEqual({ type: "array" });
  });

  test("follows a chain of local refs and stops at a cycle", () => {
    const chain = classWith(
      { $ref: "#/$defs/returnTypes/A" },
      { returnTypes: { A: { $ref: "#/$defs/returnTypes/B" }, B: { type: "array" } } },
    );
    expect(resolveReturnType(chain)).toEqual({ type: "array" });
    const cycle = classWith(
      { $ref: "#/$defs/returnTypes/A" },
      {
        returnTypes: { A: { $ref: "#/$defs/returnTypes/B" }, B: { $ref: "#/$defs/returnTypes/A" } },
      },
    );
    expect(resolveReturnType(cycle)).toBeUndefined();
  });

  test("a non-local $ref is returned as declared, an unresolvable local one yields nothing", () => {
    expect(resolveReturnType(classWith({ $ref: "https://example.com/t.json" }))).toEqual({
      $ref: "https://example.com/t.json",
    });
    expect(resolveReturnType(classWith({ $ref: "#/$defs/returnTypes/Nope" }))).toBeUndefined();
  });

  test("a class with no resolve method has no returnType", () => {
    expect(resolveReturnType({})).toBeUndefined();
    expect(resolveReturnType(classDoc({ $defs: { methods: {} } }))).toBeUndefined();
  });

  test("another method can be named", () => {
    const def = classDoc({ $defs: { methods: { load: { returnType: { type: "array" } } } } });
    expect(resolveReturnType(def, "load")).toEqual({ type: "array" });
    expect(resolveReturnType(def)).toBeUndefined();
  });

  test("a returns key is not read", () => {
    const def = classDoc({ $defs: { methods: { resolve: { returns: { type: "array" } } } } });
    expect(resolveReturnType(def)).toBeUndefined();
  });
});

describe("extractStudioSchema returnType", () => {
  const dir = mkdtempSync(join(tmpdir(), "class-schema-"));
  mkdirSync(dir, { recursive: true });
  const write = (name: string, def: ClassJsonDef | JsonObject) => {
    writeFileSync(join(dir, name), JSON.stringify(def), "utf8");
    return join(dir, name);
  };
  const parent = write("Parent.class.json", classWith({ type: "array" }));
  const child = write("Child.class.json", { extends: { $ref: "./Parent.class.json" } });
  const own = write("Own.class.json", {
    ...classWith({ type: "object" }),
    extends: { $ref: "./Parent.class.json" },
  });

  test("a child with no resolve inherits its parent's returnType", () => {
    const def = classDoc(JSON.parse(readFileSync(child, "utf8")));
    expect(extractStudioSchema(def, child).returnType).toEqual({ type: "array" });
  });

  test("a child's own resolve wins over its parent's", () => {
    const def = classDoc(JSON.parse(readFileSync(own, "utf8")));
    expect(extractStudioSchema(def, own).returnType).toEqual({ type: "object" });
  });

  test("a parent declares its own, and a missing parent file is ignored", () => {
    const def = classDoc(JSON.parse(readFileSync(parent, "utf8")));
    expect(extractStudioSchema(def, parent).returnType).toEqual({ type: "array" });
    const orphan = classDoc({ extends: { $ref: "./Gone.class.json" } });
    expect(extractStudioSchema(orphan, join(dir, "x.class.json")).returnType).toBeUndefined();
    rmSync(dir, { force: true, recursive: true });
  });
});

describe("extractStudioSchema fields", () => {
  test("only config-visible fields become properties", () => {
    const def = classDoc({
      $defs: {
        fields: {
          cache: { access: "private", role: "field", type: { type: "string" } },
          helper: { role: "method", type: { type: "string" } },
          title: { role: "field", type: { type: "string" } },
        },
      },
    });
    expect(Object.keys(extractStudioSchema(def, "/x/Y.class.json").properties)).toEqual(["title"]);
  });
});
