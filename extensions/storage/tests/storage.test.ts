import { describe, expect, test } from "bun:test";
import type { JsonObject } from "@jxsuite/schema/types";
import type { HostEnvironment, ImplementationExport } from "@jxsuite/schema/format-registry";
import type { StorageProvider, StoreConnection } from "../src/provider.ts";
import { Storage } from "../src/Storage.class.jxn";
import { MemoryBackend } from "./memory-provider.ts";

const opened: [StoreConnection, HostEnvironment][] = [];
const provider = (extra: Partial<StorageProvider> = {}) => {
  const statics: StorageProvider = {
    open: (connection, env) => {
      opened.push([connection, env]);
      return new MemoryBackend();
    },
    ...extra,
  };
  // SAFETY: a provider's static side, handed over as the host hands an implementation export.
  return statics as ImplementationExport & StorageProvider;
};

const connectors = { memory: provider(), private: provider({ publicUrls: false }) };
const stores = (section: JsonObject | null) =>
  Storage.stores(section, { connectors, env: { KEY: "k" }, root: "/nowhere" });
const publicUrl = "https://media.example.com/";

describe("Storage.stores", () => {
  test("applies the defaults, and opens nothing until a store is used", async () => {
    opened.length = 0;
    const [store] = stores({ media: { provider: "memory", publicUrl } });
    expect(store).toMatchObject({
      delivery: "store",
      name: "media",
      uploads: false,
      variants: "add",
    });
    expect(store!.publicUrl("a.jpg")).toBe("https://media.example.com/a.jpg");
    expect(opened).toEqual([]);
    await store!.capabilities();
    await store!.list("");
    expect(opened).toEqual([[{ $name: "media", provider: "memory", publicUrl }, { KEY: "k" }]]);
  });

  test("a provider with no public addresses is delivered from the site", () => {
    const [store] = stores({ drive: { maxWidth: 2560, provider: "private", uploads: true } });
    expect(store).toMatchObject({ delivery: "site", maxWidth: 2560, uploads: true });
    expect(() => stores({ drive: { delivery: "store", provider: "private" } })).toThrow(
      'Store "drive": "delivery" must be "site".',
    );
  });

  test("a section that is not a map of definitions declares nothing", () => {
    expect(stores(null)).toEqual([]);
    expect(stores({ media: "memory" })).toEqual([]);
  });

  test.each([
    [{ media: { provider: "memory" } }, 'needs "publicUrl"'],
    [{ media: { provider: "memory", publicUrl: "http://x.example" } }, "must use https"],
    [{ media: { provider: "nope", publicUrl } }, 'no enabled extension provides "nope" storage'],
    [
      { media: { provider: "memory", publicUrl, variants: "never" } },
      '"variants" must be "add" or',
    ],
    [{ media: { provider: "private", variants: 3 } }, '"variants" must be'],
    [{ media: { maxWidth: 0, provider: "memory", publicUrl } }, "whole number of pixels"],
    [{ media: { maxWidth: 1.5, provider: "memory", publicUrl } }, "whole number of pixels"],
    [{ "My Media": { provider: "memory", publicUrl } }, "part of its URLs"],
    [
      {
        a: { provider: "memory", publicUrl, uploads: true },
        b: { provider: "memory", publicUrl, uploads: true },
      },
      'Stores "a" and "b" both set "uploads"',
    ],
  ])("refuses %j", (section, message) => {
    expect(() => stores(section)).toThrow(message);
  });
});

describe("Storage.env", () => {
  test("names every variable a store reads, as a secret", () => {
    expect(
      Storage.env({ media: { keyEnv: "S3_KEY", otherEnv: "", provider: "memory" }, odd: 1 }),
    ).toEqual([{ description: 'Store "media" (keyEnv)', name: "S3_KEY", secret: true }]);
    expect(Storage.env(null)).toEqual([]);
  });
});

test("the head connects early to each address visitors load media from", () => {
  const link = {
    attributes: { href: "https://media.example", rel: "preconnect" },
    tagName: "link",
  };
  expect(
    Storage.head({
      again: { provider: "s3", publicUrl: "https://media.example/other" },
      copied: { delivery: "site", provider: "s3", publicUrl: "https://unused.example" },
      drive: { provider: "drive" },
      media: { provider: "s3", publicUrl: "https://media.example/site" },
      wrong: { provider: "s3", publicUrl: "media" },
    }),
  ).toEqual([link]);
  expect(Storage.head(null)).toEqual([]);
});
