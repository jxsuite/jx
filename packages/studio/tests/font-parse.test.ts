/** What a font file is called and which letters it has — `src/files/font-parse.ts`. */
import { describe, expect, test } from "bun:test";
import { LATIN_SPECIMEN, parseFont } from "../src/files/font-parse";
import { sfntFont, woff2Font, woffFont } from "./_font-fixture";

describe("parseFont", () => {
  test.each([
    ["OpenType", sfntFont],
    ["WOFF", woffFont],
    ["WOFF 2.0", woff2Font],
  ])("reads %s", async (_label, build) => {
    expect(await parseFont(build())).toEqual({
      sample: "Aa",
      specimen: LATIN_SPECIMEN,
      title: "Test Sans",
    });
  });

  test("a style other than Regular follows the family, the typographic names first", async () => {
    const info = await parseFont(
      sfntFont({ names: { 1: "Test Sans Black", 2: "Regular", 16: "Test Sans", 17: "Black" } }),
    );
    expect(info?.title).toBe("Test Sans Black");
  });

  test("a variable font is not named for its default instance's weight", async () => {
    const upright = await parseFont(
      sfntFont({ names: { 1: "Test Sans ExtraLight", 2: "Regular" }, variable: true }),
    );
    expect(upright?.title).toBe("Test Sans");
    const italic = await parseFont(
      woff2Font({ names: { 1: "Test Sans", 2: "Light Italic" }, variable: true }),
    );
    expect(italic?.title).toBe("Test Sans Italic");
  });

  test("a subset is named and sampled by the script it holds", async () => {
    for (const cmap of [4, 12] as const) {
      const info = await parseFont(sfntFont({ chars: "AБб", cmap }));
      expect(info?.title).toBe("Test Sans · Cyrillic");
      expect(info?.sample).toBe("Бб");
    }
  });

  test("a font of none of the listed scripts is sampled from its own characters", async () => {
    const info = await parseFont(sfntFont({ chars: "\u{E001}\u{E000}\u{E002}", cmap: 12 }));
    expect(info).toEqual({
      sample: "\u{E000}\u{E001}",
      specimen: "\u{E000} \u{E001} \u{E002}",
      title: "Test Sans",
    });
    const empty = await parseFont(sfntFont({ chars: "" }));
    expect(empty?.sample).toBe("Aa");
  });

  test("a Macintosh name record is read a byte a character", async () => {
    const info = await parseFont(sfntFont({ platform: 1 }));
    expect(info?.title).toBe("Test Sans");
  });

  test("what is not a font, or names no family, is null", async () => {
    expect(await parseFont(new TextEncoder().encode("not really a font").buffer)).toBeNull();
    expect(await parseFont(new ArrayBuffer(2))).toBeNull();
    expect(await parseFont(sfntFont({ names: { 3: "id only" } }))).toBeNull();
  });
});
