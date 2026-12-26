import { expect, test } from "bun:test";
import { childOf, parseXml, textOfChild } from "../src/kit.ts";

test("reads elements, entities, character data and prefixes", () => {
  const root = parseXml(
    `\uFEFF<?xml version="1.0"?>\n<!-- a > b --><D:r xmlns:D="DAV:" note="a > b">` +
      `<D:a>x &amp; &lt;y&gt; &#233;&#xE9; &quot;&apos;</D:a><D:b/><c a='1'/>` +
      `<d><![CDATA[<raw> &amp;]]></d></D:r>\n`,
  );
  expect(root?.name).toBe("r");
  expect(root?.children.map((child) => child.name)).toEqual(["a", "b", "c", "d"]);
  expect(textOfChild(root!, "a")).toBe(`x & <y> éé "'`);
  expect(textOfChild(root!, "d")).toBe("<raw> &amp;");
  expect(textOfChild(root!, "missing")).toBe("");
  expect(childOf(undefined, "a")).toBeUndefined();
});

test("an entity it does not know, or that names no character, is left as written", () => {
  expect(parseXml("<a>&nbsp;&#x110000;</a>")?.text).toBe("&nbsp;&#x110000;");
});

test.each([
  "",
  "plain text",
  "<a>",
  "<a></b>",
  "</a>",
  "<a/><b/>",
  "<a/>trailing",
  "<a",
  '<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>',
])("%j is not a document it reads", (source) => {
  expect(parseXml(source)).toBeNull();
});
