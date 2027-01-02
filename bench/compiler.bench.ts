import { readFileSync } from "node:fs";
import { test } from "vitest";
import { compileStaticPage } from "../packages/compiler/src/targets/compile-static.ts";
import { parseJxn } from "@jxsuite/schema/jxn";
import type { JxDocument } from "@jxsuite/schema/types";

/** Read a committed example document, relative to this file. */
function loadDoc(path: string): JxDocument {
  return parseJxn(readFileSync(new URL(path, import.meta.url), "utf8"), path);
}

const examplesPage = loadDoc("../examples/pages/index.jxn");

/** A stateful component, compiled with its dynamic subtrees emitted as island modules. */
const counterPage = loadDoc("../examples/components/counter.jxn");

/** A synthetic static page: 200 styled cards, each a heading, a paragraph and a link. */
const largePage: JxDocument = {
  children: Array.from({ length: 200 }, (_, i) => ({
    children: [
      { tagName: "h2", textContent: `Card ${i}` },
      { tagName: "p", textContent: `Body text for card number ${i}.` },
      { attributes: { href: `/cards/${i}` }, tagName: "a", textContent: "Read more" },
    ],
    style: { ":hover": { boxShadow: "0 2px 4px #0003" }, borderRadius: "8px", padding: "1rem" },
    tagName: "article",
  })),
  tagName: "main",
};

const opts = { title: "Bench" };

test("compiler/static", async ({ bench }) => {
  await bench.compare(
    bench("compileStaticPage examples index", () => {
      compileStaticPage(examplesPage, opts);
    }),

    bench("compileStaticPage counter islands", () => {
      compileStaticPage(counterPage, opts);
    }),

    bench("compileStaticPage 200 cards", () => {
      compileStaticPage(largePage, opts);
    }),
  );
});
