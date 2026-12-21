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

  test("tables it has no use for are stepped over", async () => {
    const extra: [string, number[]][] = [["glyf", [1, 2, 3, 4]]];
    for (const build of [woffFont, woff2Font]) {
      const info = await parseFont(build({ extra }));
      expect(info?.title).toBe("Test Sans");
    }
  });

  test("the Windows spelling of a name wins over the Unicode and Macintosh ones", async () => {
    const info = await parseFont(
      sfntFont({
        names: {},
        records: [
          [0, 1, "Unicode Sans"],
          [3, 1, "Windows Sans"],
          [1, 1, "Mac Sans"],
        ],
      }),
    );
    expect(info?.title).toBe("Windows Sans");
  });

  test("a cmap with no subtable it reads still names the font", async () => {
    const bytes = new Uint8Array(sfntFont());
    const data = new DataView(bytes.buffer);
    // The first table record is `cmap`; its one subtable's format becomes 0.
    const cmap = data.getUint32(12 + 8);
    data.setUint16(cmap + data.getUint32(cmap + 8), 0);
    const info = await parseFont(bytes.buffer);
    expect(info).toEqual({ sample: "Aa", specimen: LATIN_SPECIMEN, title: "Test Sans" });
  });

  test("a WOFF 2.0 collection, or a table length that never ends, is null", async () => {
    const collection = new Uint8Array(woff2Font());
    collection.set(new TextEncoder().encode("ttcf"), 4);
    expect(await parseFont(collection.buffer)).toBeNull();
    // The first directory entry is flags, a four-byte tag, then its length.
    const endless = new Uint8Array(woff2Font());
    endless.fill(0xff, 53, 58);
    expect(await parseFont(endless.buffer)).toBeNull();
  });

  test("what is not a font, or names no family, is null", async () => {
    expect(await parseFont(new TextEncoder().encode("not really a font").buffer)).toBeNull();
    expect(await parseFont(new ArrayBuffer(2))).toBeNull();
    // A well-formed directory with neither table in it.
    expect(await parseFont(new ArrayBuffer(12))).toBeNull();
    expect(await parseFont(sfntFont({ names: { 3: "id only" } }))).toBeNull();
  });
});
