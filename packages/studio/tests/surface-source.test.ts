/** A gate's finding has to open the `.jxn` file at the line it names, which is what this holds. */
import { describe, expect, test } from "bun:test";
import { surfaceSource } from "../scripts/lib/surface-source";

const FILE = `/- kdl-version 2
$id Probe

div part=root {
    style {
        color "#123456"
        "&:hover" {
            fontSize "12px"
        }
    }
    span class=one
    span {
        b class=two
    }
}
`;

/** The `.jxn` line of the one place the JSON text holds `needle`. */
function lineFor(needle: string): number {
  const { lineOf, text } = surfaceSource(FILE);
  const at = text.split("\n").findIndex((line) => line.includes(needle));
  expect(at, needle).toBeGreaterThanOrEqual(0);
  return lineOf(at + 1);
}

describe("surfaceSource", () => {
  test("spells the document as indented JSON", () => {
    expect(JSON.parse(surfaceSource(FILE).text)).toMatchObject({
      $id: "Probe",
      style: { "&:hover": { fontSize: "12px" }, color: "#123456" },
      tagName: "div",
    });
  });

  test("a line of the JSON leads back to the line of the file it came from", () => {
    expect(lineFor('"color"')).toBe(6);
    expect(lineFor('"fontSize"')).toBe(8);
    expect(lineFor('"class": "one"')).toBe(11);
    expect(lineFor('"class": "two"')).toBe(13);
  });

  test("a line with no place of its own is its parent's, and the document's is the first", () => {
    expect(surfaceSource(FILE).lineOf(1)).toBe(1);
    expect(surfaceSource(FILE).lineOf(9999)).toBe(1);
  });
});
