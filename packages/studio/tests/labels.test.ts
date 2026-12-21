import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";
import { FRAMEWORK_KEY_LABELS, keyToLabel, keyToPhrase, propLabel } from "../src/utils/labels";

const FIXTURES = [
  "backgroundColor",
  "border-box",
  "cover_image",
  "zIndex",
  "imageURL",
  "URLPath",
  "innerHTML",
  "IndexedDB",
  "url",
  "baseUrl",
  "aria-label",
  "userId",
  "valid",
  "sqlite",
  "ids",
  "userIds",
  "imageURLs",
  "$handler",
  "Font Family",
];

describe("keyToLabel", () => {
  test("splits camelCase, kebab-case and snake_case into Title Case words", () => {
    expect(keyToLabel("backgroundColor")).toBe("Background Color");
    expect(keyToLabel("border-box")).toBe("Border Box");
    expect(keyToLabel("cover_image")).toBe("Cover Image");
    expect(keyToLabel("zIndex")).toBe("Z Index");
    expect(keyToLabel("top left")).toBe("Top Left");
  });

  test("keeps a run of capitals as one word", () => {
    expect(keyToLabel("imageURL")).toBe("Image URL");
    expect(keyToLabel("URLPath")).toBe("URL Path");
    expect(keyToLabel("innerHTML")).toBe("Inner HTML");
    expect(keyToLabel("IndexedDB")).toBe("Indexed DB");
  });

  test("uppercases a known abbreviation as a whole word only", () => {
    expect(keyToLabel("url")).toBe("URL");
    expect(keyToLabel("baseUrl")).toBe("Base URL");
    expect(keyToLabel("aria-label")).toBe("ARIA Label");
    expect(keyToLabel("userId")).toBe("User ID");
    expect(keyToLabel("valid")).toBe("Valid");
    expect(keyToLabel("sqlite")).toBe("Sqlite");
  });

  test("keeps a plural abbreviation's s lowercase", () => {
    expect(keyToLabel("ids")).toBe("IDs");
    expect(keyToLabel("userIds")).toBe("User IDs");
    expect(keyToLabel("imageURLs")).toBe("Image URLs");
  });

  test("names framework keys from the table and strips any other leading $", () => {
    for (const [key, label] of Object.entries(FRAMEWORK_KEY_LABELS)) {
      expect(keyToLabel(key)).toBe(label);
    }
    expect(keyToLabel("$handler")).toBe("Handler");
  });

  test("is idempotent and empty-safe", () => {
    for (const key of FIXTURES) {
      expect(keyToLabel(keyToLabel(key))).toBe(keyToLabel(key));
    }
    expect(keyToLabel("")).toBe("");
  });
});

describe("keyToPhrase", () => {
  test("lowercases every word but an abbreviation", () => {
    expect(keyToPhrase("trustedOrigins")).toBe("trusted origins");
    expect(keyToPhrase("userIds")).toBe("user IDs");
    expect(keyToPhrase("IndexedDB")).toBe("indexed DB");
    expect(keyToPhrase("$src")).toBe("source");
  });
});

describe("propLabel", () => {
  test("prefers $label, then title, then the key", () => {
    expect(propLabel({ $label: "ID" }, "id")).toBe("ID");
    expect(propLabel({ title: "Connection URL" }, "urlEnv")).toBe("Connection URL");
    expect(propLabel({}, "backgroundColor")).toBe("Background Color");
    expect(propLabel(null, "color")).toBe("Color");
    expect(propLabel({ $label: "", title: "Titled" }, "x")).toBe("Titled");
    expect(propLabel({ $label: "", title: "" }, "x")).toBe("X");
  });
});

const SMALL = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

function badLabel(label: string): boolean {
  if (label.endsWith("?")) {
    return false;
  }
  const words = label.split(/\s+/).filter(Boolean);
  return words.slice(1).some((w) => /^[a-z]/.test(w) && !SMALL.has(w));
}

function walk(node: JsonValue, found: string[]): void {
  if (Array.isArray(node)) {
    for (const n of node) {
      walk(n, found);
    }
    return;
  }
  if (!isJsonObject(node)) {
    return;
  }
  const props = isJsonObject(node["$props"]) ? node["$props"] : {};
  const attrs = isJsonObject(node["attributes"]) ? node["attributes"] : {};
  if (node["tagName"] === "jx-field") {
    const label = props["label"] ?? attrs["label"];
    if (isString(label)) {
      found.push(label);
    }
  }
  if (attrs["part"] === "field-label" && isString(node["textContent"])) {
    found.push(node["textContent"]);
  }
  for (const v of Object.values(node)) {
    walk(v, found);
  }
}

describe("hand-written labels", () => {
  test("every literal field label and metadata $label is Title Case", () => {
    const dir = join(import.meta.dir, "../src/surfaces");
    const bad: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      const found: string[] = [];
      const text = readFileSync(join(dir, file), "utf8");
      /* SAFETY: a surface document is JSON, so what it parses to is a JsonValue. */
      walk(JSON.parse(text) as JsonValue, found);
      for (const label of found.filter((l) => badLabel(l))) {
        bad.push(`${file}: ${label}`);
      }
    }
    const dataDir = join(import.meta.dir, "../data");
    for (const file of readdirSync(dataDir).filter((f) => f.endsWith("-meta.json"))) {
      const text = readFileSync(join(dataDir, file), "utf8");
      for (const [, label = ""] of text.matchAll(/"\$label": "([^"]*)"/g)) {
        if (badLabel(label)) {
          bad.push(`${file}: ${label}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
