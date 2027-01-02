/** The package's own surface: manifest and class descriptor (specs/extensions.md §4, §12). */

import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import type { ExtensionManifest } from "@jxsuite/schema/extension-registry";
import { classDefFrom } from "@jxsuite/schema/format-registry";
import type { ClassDefLike } from "@jxsuite/schema/format-registry";
import { parseClassFile } from "@jxsuite/schema/jxn";
import type { JsonObject } from "@jxsuite/schema/types";
import { Drive } from "../src/Drive.class.jxn";

const require = createRequire(import.meta.url);
const ROOT = resolve(import.meta.dir, "..");
/* SAFETY: each file read here is one this repository ships, and the schema checks below are what
   hold it to the type it is read as. */
const read = <T>(path: string) => JSON.parse(readFileSync(resolve(ROOT, path), "utf8")) as T;
const ajv = () => new Ajv2020({ allErrors: true, strict: false, validateFormats: false });

const manifest = read<ExtensionManifest>("jx-extension.json");
const CLASS_FILE = "src/Drive.class.jxn";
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
  expect(Object.values(manifest.classes!)).toEqual([pkg.exports["./Drive.class.jxn"]!]);
});

test("the descriptor is a storage provider whose methods the class has", () => {
  expect(descriptor.connector).toMatchObject({
    kind: "storage",
    provider: "drive",
    section: "storage",
  });
  for (const name of Object.keys(descriptor.$defs!.methods!)) {
    expect(Object.hasOwn(Drive, name)).toBe(true);
  }
});

test("the entry schema takes a whole definition and asks for what a connection needs", () => {
  const validate = ajv().compile(descriptor.connector!.entrySchema!);
  const whole = { folder: "f", serviceAccountKeyEnv: "K" };
  expect(validate(whole)).toBe(true);
  // Neither means anything here: Drive's files are always copied into the site.
  expect(validate({ ...whole, delivery: "store" })).toBe(false);
  expect(validate({ ...whole, publicUrl: "https://x.example" })).toBe(false);
  for (const key of Object.keys(whole)) {
    expect(validate({ ...whole, [key]: undefined })).toBe(false);
  }
});
