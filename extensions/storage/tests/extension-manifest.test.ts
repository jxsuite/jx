/** The package's own surface: manifest, class descriptor and fragment (specs/extensions.md §4, §5). */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import type { ExtensionManifest } from "@jxsuite/schema/extension-registry";
import { classDefFrom } from "@jxsuite/schema/format-registry";
import type { ClassDefLike } from "@jxsuite/schema/format-registry";
import { parseClassFile } from "@jxsuite/schema/jxn";
import type { JsonObject } from "@jxsuite/schema/types";
import { Storage } from "../src/Storage.class.jxn";

const require = createRequire(import.meta.url);
const ROOT = resolve(import.meta.dir, "..");
/* SAFETY: each file read here is one this repository ships, and the schema checks below are what
   hold it to the type it is read as. */
const read = <T>(path: string) => JSON.parse(readFileSync(resolve(ROOT, path), "utf8")) as T;
const ajv = () => new Ajv2020({ allErrors: true, strict: false, validateFormats: false });

const manifest = read<ExtensionManifest>("jx-extension.json");
const CLASS_FILE = "src/Storage.class.jxn";
const classText = readFileSync(resolve(ROOT, CLASS_FILE), "utf8");
const descriptor: ClassDefLike = classDefFrom(parseClassFile(classText, CLASS_FILE));

test("the manifest is valid and names files the package exports", () => {
  const validate = ajv().compile(
    read<JsonObject>(require.resolve("@jxsuite/schema/extension-manifest.schema.json")),
  );
  expect(validate(manifest)).toBe(true);
  const pkg = read<{ name: string; exports: Record<string, string> }>("package.json");
  expect(manifest.name).toBe(pkg.name);
  for (const path of Object.values(pkg.exports)) {
    expect(existsSync(resolve(ROOT, path))).toBe(true);
  }
  expect(Object.values(manifest.classes!)).toEqual([
    pkg.exports["./Storage.class.jxn"]!,
    pkg.exports["./MediaFolders.class.jxn"]!,
  ]);
  expect(manifest.schemas!.project).toBe(pkg.exports["./schemas/project.fragment.schema.json"]);
});

test("the descriptor owns the section, and declares only methods the class has", () => {
  expect(descriptor.project?.key).toBe("storage");
  const methods = Object.entries(descriptor.$defs!.methods!);
  expect(methods.map(([, method]) => method.role).toSorted()).toEqual(["env", "head", "stores"]);
  for (const [name] of methods) {
    expect(Object.hasOwn(Storage, name)).toBe(true);
  }
});

describe("the project fragment", () => {
  const validate = ajv().compile(read<JsonObject>("schemas/project.fragment.schema.json"));

  test("accepts a definition, and a provider's keys beside the shared ones", () => {
    const media = { bucket: "b", delivery: "site", maxWidth: 2560, provider: "s3", uploads: true };
    expect(validate({ storage: { media } })).toBe(true);
  });

  test.each([
    [{ media: {} }],
    [{ "My Media": { provider: "s3" } }],
    [{ media: { delivery: "cdn", provider: "s3" } }],
    [{ media: { maxWidth: 0, provider: "s3" } }],
  ])("refuses %j", (storage) => {
    expect(validate({ storage })).toBe(false);
  });
});
