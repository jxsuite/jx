/**
 * `declaredGlyph` and `formatIcon` (extensions.md §10): an extension-declared icon is a key into
 * the Jx UI kit's glyph manifest, and a name the kit does not ship is treated as undeclared.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { declaredGlyph, formatIcon, setFormats } from "../src/format/format-host";
import type { StudioFormat } from "../src/format/format-host";

function format(name: string, extensions: string[], icon?: string): StudioFormat {
  return {
    capabilities: {},
    documentKinds: ["content"],
    exportTarget: false,
    extensions,
    mediaType: null,
    name,
    remote: false,
    studio: icon === undefined ? null : { icon },
  };
}

let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  setFormats([]);
});

describe("declaredGlyph", () => {
  test("answers a name the kit ships", () => {
    expect(declaredGlyph("file-md", 'Format "X"')).toBe("file-md");
    expect(warn).not.toHaveBeenCalled();
  });

  test("treats a name the kit lacks as undeclared and warns once", () => {
    const answers = [
      declaredGlyph("no-such-glyph-a", 'Format "X"'),
      declaredGlyph("no-such-glyph-a", 'Format "X"'),
    ];
    expect(answers).toEqual([undefined, undefined]);
    expect(warn).toHaveBeenCalledTimes(1);
    const said = String(warn.mock.calls[0]![0]);
    expect(said).toContain('Format "X"');
    expect(said).toContain("no-such-glyph-a");
    expect(said).toContain("treating it as undeclared (extensions.md §10)");
  });

  test("ignores a missing or empty value silently", () => {
    expect([declaredGlyph(undefined, "o"), declaredGlyph("", "o")]).toEqual([undefined, undefined]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("formatIcon", () => {
  test("answers the first claiming format whose glyph resolves", () => {
    setFormats([
      format("A", [".md"], "no-such-glyph-b"),
      format("B", [".md"], "file-md"),
      format("C", [".md"], "file-csv"),
    ]);
    expect(formatIcon("notes/readme.md")).toBe("file-md");
  });

  test("matches the extension case-insensitively", () => {
    setFormats([format("B", [".md"], "file-md")]);
    expect(formatIcon("README.MD")).toBe("file-md");
  });

  test("is undefined for .json, an unclaimed extension and a name with no dot", () => {
    setFormats([format("B", [".md"], "file-md")]);
    expect(formatIcon("a.json")).toBeUndefined();
    expect(formatIcon("a.xyz")).toBeUndefined();
    expect(formatIcon("license")).toBeUndefined();
    expect(formatIcon("pages.v2/readme")).toBeUndefined();
  });
});
