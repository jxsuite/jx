import { expect, test } from "bun:test";
import type { SectionProvider } from "@jxsuite/schema/format-registry";
import { leftoverKeys, providerForm } from "../src/settings/provider-fields";

const bucket: SectionProvider = {
  entrySchema: { properties: { bucket: { type: "string" } }, required: ["bucket"], type: "object" },
  label: "Bucket",
  provider: "bucket",
  testable: false,
};
/** A provider that narrows one of the section's keys and has no use for another. */
const folder: SectionProvider = {
  entrySchema: {
    properties: { address: false, folder: { type: "string" }, serve: { enum: ["site"] } },
    type: "object",
  },
  label: "Folder",
  provider: "folder",
  testable: false,
};
const providers = [bucket, folder];
const schema = {
  properties: {
    address: { type: "string" },
    provider: { type: "string" },
    serve: { enum: ["store", "site"] },
  },
  type: "object",
};

test("the section's keys follow the provider's, as the provider describes them", () => {
  const plain = providerForm(schema, {}, providers, "bucket");
  expect(Object.keys(plain.schema.properties!)).toEqual(["provider", "bucket", "address", "serve"]);
  const narrowed = providerForm(schema, {}, providers, "folder").schema.properties!;
  expect(Object.keys(narrowed)).toEqual(["provider", "folder", "serve"]);
  expect(narrowed.serve).toEqual({ enum: ["site"] });
});

test("naming another provider drops the last one's keys and those the next refuses", () => {
  const entry = { address: "https://x.example", bucket: "b", provider: "bucket", serve: "site" };
  expect(leftoverKeys(entry, "folder", schema, providers)).toEqual(["address", "bucket"]);
  const next = { folder: "f", provider: "folder", serve: "site" };
  expect(leftoverKeys(next, "bucket", schema, providers)).toEqual(["folder"]);
});
