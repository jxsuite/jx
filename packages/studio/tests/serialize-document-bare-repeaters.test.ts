/**
 * A `.jxn` page whose `children` is one mapped array, written as `.children { $array … }`, saves in
 * that object form. The editor works in the member form (`children: [{ $prototype: "Array" … }]`),
 * so the save restores what the file wrote (`tabs/bare-repeaters.ts`); without that, a design edit
 * elsewhere on the page wrote the repeater as a bare `$array` child, which reads back as a list.
 */
import "./harness";
import { describe, expect, test } from "bun:test";
import { parseJxn } from "@jxsuite/schema/jxn";
import type { JxMutableNode } from "@jxsuite/schema/types";
import { bootStudio, waitFor } from "./studio-shell-fixture";
import { toRaw } from "../src/reactivity";
import { normalizeDocument } from "../src/tabs/bare-repeaters";
import { serializeDocument } from "../src/files/serialize-document";
import { activeTab } from "../src/workspace/workspace";

const SITE = "/abs/museum-site";

/** The shape `packages/starters/sites/museum/pages/ar/index.jxn` draws its exhibition cards with. */
const PAGE = [
  "/- kdl-version 2",
  "",
  "main {",
  '    style padding="2rem"',
  "    div {",
  "        style {",
  "            display grid",
  '            gap "clamp(1rem, 2.5vw, 1.75rem)"',
  "        }",
  "        .children {",
  '            $array items=(ref)"#/state/shows" {',
  "                mu-exhibition-card {",
  "                    $props {",
  '                        title "${item.data.title}"',
  '                        locale "${$page.locale}"',
  "                    }",
  "                }",
  "            }",
  "        }",
  "    }",
  '    h1 "Shows"',
  "}",
  "",
].join("\n");

await bootStudio({
  overrides: {
    resolveSiteContext: async () => ({
      fileRelPath: "pages/ar/index.jxn",
      projectConfig: { name: "Museum" },
      sitePath: SITE,
    }),
  },
  seedFiles: { "pages/ar/index.jxn": PAGE, "project.json": '{ "name": "Museum" }' },
  url: `http://localhost/?project=${SITE}&file=pages/ar/index.jxn`,
});

await waitFor(() => activeTab.value?.id === "pages/ar/index.jxn");

/**
 * The page as a tab holds it once it has loaded: the file read, then normalized into the member
 * form with the record of what it wrote (`tabs/tab.ts` does both when a tab opens).
 */
function loadedPage() {
  const tab = activeTab.value!;
  /* SAFETY: PAGE is a `.jxn` document with one root element, which parseJxn reads as the JSON object
     a node is; the normalization below then works on it as the tab does on a read document. */
  const document = parseJxn(PAGE) as JxMutableNode;
  tab.doc.bareRepeaters = normalizeDocument(document);
  tab.doc.document = document;
  return tab;
}

describe("a .jxn page whose children is one mapped array", () => {
  test("loads with the repeater in the member form, recorded as the file wrote it", () => {
    const tab = loadedPage();
    expect(tab.doc.sourceFormat).toBe("jxn");
    expect(tab.doc.bareRepeaters).not.toBeNull();
    const root: unknown = structuredClone(toRaw(tab.doc.document));
    expect(root).toMatchObject({
      children: [{ children: [{ $prototype: "Array" }] }, { tagName: "h1" }],
    });
  });

  test("saves unchanged to the file's own text", async () => {
    expect(await serializeDocument(loadedPage())).toBe(PAGE);
  });

  test("a design edit elsewhere keeps the object form", async () => {
    const tab = loadedPage();
    tab.doc.document.style = { padding: "3rem" };
    const expected = PAGE.replace('padding="2rem"', 'padding="3rem"');
    const saved = await serializeDocument(tab);
    expect(saved).toBe(expected);
    expect(parseJxn(saved)).toEqual(parseJxn(expected));
  });
});
