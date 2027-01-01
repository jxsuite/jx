import "./with-dom.js";
import { describe, expect, test } from "bun:test";
import {
  findContentTypeSchema,
  friendlyNameToVar,
  inferInputType,
  isMediaFormat,
  varDisplayName,
} from "../src/utils/studio-utils";

// ─── isMediaFormat ───────────────────────────────────────────────────────────

/**
 * Two spellings for one thing, and both are real: `"uri-reference"` is JSON Schema's own and the
 * one the SPEC uses (it is what `rewriteEntryRefs` keys its asset rewrite on), while `"image"` is
 * Studio's shorthand for component props and settings schemas.
 *
 * They used to be accepted in DIFFERENT places, so which editor a field got depended on which panel
 * was asking: a frontmatter field declared the documented way got a plain text box while the same
 * declaration in the properties panel got a media picker.
 */
describe("isMediaFormat", () => {
  test("accepts both spellings", () => {
    expect(isMediaFormat("image")).toBe(true);
    expect(isMediaFormat("uri-reference")).toBe(true);
  });

  test("and nothing else", () => {
    for (const format of ["color", "date", "date-time", "uri", "", undefined, null, 0]) {
      expect(isMediaFormat(format)).toBe(false);
    }
  });
});

// ─── inferInputType ──────────────────────────────────────────────────────────

describe("inferInputType", () => {
  test("media, in either spelling", () => {
    expect(inferInputType({ format: "image" })).toBe("media");
    expect(inferInputType({ format: "uri-reference" })).toBe("media");
    expect(inferInputType({ $input: "media" })).toBe("media");
  });

  test("shorthand", () => {
    expect(inferInputType({ $shorthand: true })).toBe("shorthand");
  });

  test("button-group", () => {
    expect(inferInputType({ $input: "button-group" })).toBe("button-group");
  });

  test("color", () => {
    expect(inferInputType({ format: "color" })).toBe("color");
  });

  test("number-unit", () => {
    expect(inferInputType({ $units: ["px", "rem"] })).toBe("number-unit");
  });

  test("number", () => {
    expect(inferInputType({ type: "number" })).toBe("number");
  });

  test("select (enum)", () => {
    expect(inferInputType({ enum: ["a", "b"] })).toBe("select");
  });

  test("combobox (examples)", () => {
    expect(inferInputType({ examples: ["serif", "sans-serif"] })).toBe("combobox");
  });

  test("combobox (presets)", () => {
    expect(inferInputType({ presets: [{ label: "A", value: "a" }] })).toBe("combobox");
  });

  test("text (default)", () => {
    expect(inferInputType({ type: "string" })).toBe("text");
  });

  test("priority: shorthand > button-group > color > number-unit", () => {
    // Shorthand wins over everything
    expect(
      inferInputType({
        $input: "button-group",
        $shorthand: true,
        format: "color",
      }),
    ).toBe("shorthand");
    // Button-group wins over color
    expect(inferInputType({ $input: "button-group", format: "color" })).toBe("button-group");
    // Color wins over number-unit
    expect(inferInputType({ $units: ["px"], format: "color" })).toBe("color");
  });
});

// ─── friendlyNameToVar ──────────────────────────────────────────────────────

describe("friendlyNameToVar", () => {
  test("converts display name to CSS variable", () => {
    expect(friendlyNameToVar("Geometric Humanist", "--font-")).toBe("--font-geometric-humanist");
  });

  test("handles single word", () => {
    expect(friendlyNameToVar("Monospace", "--font-")).toBe("--font-monospace");
  });

  test("handles multiple spaces", () => {
    expect(friendlyNameToVar("Old  Style", "--font-")).toBe("--font-old-style");
  });

  test("strips special characters", () => {
    expect(friendlyNameToVar("Neo-Grotesque!", "--font-")).toBe("--font-neo-grotesque");
  });

  test("trims whitespace", () => {
    expect(friendlyNameToVar("  System UI  ", "--font-")).toBe("--font-system-ui");
  });

  test("returns empty string for empty input", () => {
    expect(friendlyNameToVar("", "--font-")).toBe("");
  });

  test("keeps accented letters, so two names that differ by an accent stay two", () => {
    expect(friendlyNameToVar("Café", "--color-")).toBe("--color-caf\u00E9");
    expect(friendlyNameToVar("Caf", "--color-")).toBe("--color-caf");
  });

  test("a decomposed accent is the same name as a precomposed one", () => {
    expect(friendlyNameToVar("Cafe\u0301", "--color-")).toBe("--color-caf\u00E9");
  });

  test("keeps the letters, digits and marks of every script", () => {
    expect(friendlyNameToVar("Основной Синий", "--color-")).toBe("--color-основной-синий");
    expect(friendlyNameToVar("本文", "--font-")).toBe("--font-本文");
    expect(friendlyNameToVar("हिन्दी", "--font-")).toBe("--font-हिन्दी");
  });

  test("drops an emoji with its invisible variation selector", () => {
    expect(friendlyNameToVar("Brand ✔️", "--color-")).toBe("--color-brand");
  });

  test("drops the selector and keycap from a keycap emoji, keeping its digit", () => {
    /* "1" + U+FE0F + U+20E3, the keycap one. */
    expect(friendlyNameToVar("1\uFE0F\u20E3 Install", "--color-")).toBe("--color-1-install");
  });

  test("returns empty string for a name with no letter or digit", () => {
    for (const name of ["!!!", "$$$", "- -", "\u0301", "🎨"]) {
      expect(friendlyNameToVar(name, "--color-")).toBe("");
    }
  });

  test("works with different prefixes", () => {
    expect(friendlyNameToVar("Primary Blue", "--color-")).toBe("--color-primary-blue");
  });
});

// ─── varDisplayName ─────────────────────────────────────────────────────────

describe("varDisplayName", () => {
  test("converts CSS variable back to display name", () => {
    expect(varDisplayName("--font-geometric-humanist", "--font-")).toBe("Geometric Humanist");
  });

  test("handles single word", () => {
    expect(varDisplayName("--font-monospace", "--font-")).toBe("Monospace");
  });

  test("roundtrips with friendlyNameToVar for single-cased names", () => {
    // VarDisplayName uses Title Case (\b\w), so acronyms like "UI" become "Ui"
    // This is fine — preset matching uses title directly, not reconstructed names
    const names = ["Geometric Humanist", "Old Style", "Classical Humanist"];
    for (const name of names) {
      const varName = friendlyNameToVar(name, "--font-");
      expect(varDisplayName(varName, "--font-")).toBe(name);
    }
  });

  test("title-cases each word (acronyms become title case)", () => {
    // "System UI" → --font-system-ui → "System Ui"
    expect(varDisplayName("--font-system-ui", "--font-")).toBe("System Ui");
  });

  test("capitalizes each word once, whatever letters are in it", () => {
    expect(varDisplayName("--color-crème-brûlée", "--color-")).toBe("Crème Brûlée");
    expect(varDisplayName("--color-été", "--color-")).toBe("Été");
  });

  test("returns original if prefix doesn't match", () => {
    expect(varDisplayName("--color-blue", "--font-")).toBe("Color Blue");
  });
});

// ─── findContentTypeSchema ───────────────────────────────────────────────────

/**
 * Which content type owns a document, and therefore which schema its frontmatter is edited against.
 *
 * A `{locale}` source is N directories and ONE content type — a translation is the same post, with
 * the same schema. The placeholder used to be compared literally, so `content/posts/{locale}` was
 * tested as a path prefix nobody has ever had and a translated entry showed no frontmatter fields
 * at all.
 */
describe("findContentTypeSchema", () => {
  const SCHEMA = { properties: { hero: { format: "uri-reference", type: "string" } } };
  const config = (source: string) => ({
    content: { posts: { format: "json", schema: SCHEMA, source } },
  });

  test("a plain directory source", () => {
    expect(findContentTypeSchema("content/posts/hello.json", config("./content/posts"))).toEqual({
      name: "posts",
      schema: SCHEMA,
    });
    expect(findContentTypeSchema("pages/index.json", config("./content/posts"))).toBeNull();
  });

  test("a localized source matches any locale directory under it", () => {
    const c = config("./content/posts/{locale}");
    expect(findContentTypeSchema("content/posts/fr/hello.json", c)?.name).toBe("posts");
    expect(findContentTypeSchema("content/posts/en-US/hello.json", c)?.name).toBe("posts");
  });

  test("and not the collection root, which holds no entries", () => {
    expect(
      findContentTypeSchema("content/posts/hello.json", config("./content/posts/{locale}")),
    ).toBeNull();
  });

  test("a single-file source is matched as a file, not as a prefix", () => {
    expect(findContentTypeSchema("data/site.json", config("./data/site.json"))?.name).toBe("posts");
  });

  test("an unregistered format falls back to the default content extension", () => {
    // `collectionForFile` answers `ext: null` and names the missing class; the FORM still has to
    // Decide whether this file is an entry, and the default content format is the only guess left.
    const cfg = {
      content: { posts: { format: "Nope", schema: SCHEMA, source: "./content/posts" } },
    };
    expect(findContentTypeSchema("content/posts/hello.json", cfg)?.name).toBe("posts");
    expect(findContentTypeSchema("content/posts/hello.md", cfg)).toBeNull();
  });

  test("no document and no content section answer nothing", () => {
    expect(findContentTypeSchema(null, config("./content/posts"))).toBeNull();
    expect(findContentTypeSchema("content/posts/a.json", {})).toBeNull();
  });
});
