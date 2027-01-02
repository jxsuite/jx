/**
 * An entry that leaves a field out, or writes the key with no value, on the built page and after
 * the page's module has run (compiler.md §8.1): nothing is written for it, never the words "null"
 * or "undefined", and no image or link attribute is left bound to nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Window } from "happy-dom";
import { buildSite } from "../src/site/site-build";

const DIR = resolve(import.meta.dir, "__test-site-missing-fields__");

function write(path: string, content: string) {
  const file = resolve(DIR, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function scaffold() {
  rmSync(DIR, { force: true, recursive: true });
  write(
    "project.json",
    JSON.stringify({
      content: {
        work: {
          format: "Markdown",
          schema: {
            properties: { title: { type: "string" } },
            required: ["title"],
            type: "object",
          },
          source: "./content/work/",
        },
      },
      extensions: ["@jxsuite/parser"],
      name: "Missing",
      url: "https://example.com",
    }),
  );
  write("content/work/bare.md", "---\ntitle: Bare\n---\n\nBody.\n");
  write(
    "content/work/empty.md",
    "---\ntitle: Empty\nauthor:\ncover:\ndate:\nlink:\n---\n\nBody.\n",
  );
  write(
    "content/work/full.md",
    "---\ntitle: Full\nauthor: Ada\ncover: /a.jpg\ndate: May 1\nlink: /about/\n---\n\nBody.\n",
  );
  write("content/work/quoted.md", '---\ntitle: Quoted\ncover: ""\nlink: ""\n---\n\nBody.\n');
  write(
    "components/work-note.json",
    JSON.stringify({
      children: [{ tagName: "p", textContent: "${state.note}" }],
      state: { note: { default: "" } },
      tagName: "work-note",
    }),
  );
  write(
    "pages/live.json",
    JSON.stringify({
      children: [
        { id: "text", tagName: "p", textContent: "${state.note}" },
        { children: ["${state.note}"], id: "child", tagName: "p" },
        { id: "titled", tagName: "p", title: "${state.note}" },
        {
          onclick: { $prototype: "Function", body: "state.note = 'later'" },
          tagName: "button",
          textContent: "Go",
        },
      ],
      state: { note: null },
      tagName: "div",
    }),
  );
  write(
    "pages/work/[slug].json",
    JSON.stringify({
      $head: [
        {
          attributes: { content: "${state.entry.data.cover}", property: "og:image" },
          tagName: "meta",
        },
        { attributes: { href: "${state.entry.data.link}", rel: "author" }, tagName: "link" },
      ],
      $paths: { contentType: "work", field: "id", param: "slug" },
      children: [
        { id: "bio", innerHTML: "${state.entry.data.author}", tagName: "div" },
        { $props: { note: "${state.entry.data.author}" }, tagName: "work-note" },
        { id: "who", tagName: "span", textContent: "${state.entry.data.who.name}" },
        {
          id: "posted",
          tagName: "span",
          textContent: "${new Date(state.entry.data.date).toLocaleDateString('en-US')}",
        },
        { children: ["${new Date(state.entry.data.date)}"], id: "posted-child", tagName: "span" },
        {
          children: {
            $prototype: "Array",
            items: [{ name: "undated" }],
            map: { tagName: "li", textContent: "${new Date(item.date).toLocaleDateString()}" },
          },
          id: "rows",
          tagName: "ul",
        },
        {
          children: {
            $prototype: "Array",
            items: [{ when: "Invalid Date" }],
            map: { tagName: "li", textContent: { $ref: "$map/item/when" } },
          },
          id: "read-rows",
          tagName: "ul",
        },
        { tagName: "h1", textContent: "${state.entry.data.title}" },
        { id: "author", tagName: "span", textContent: "${state.entry.data.author}" },
        { children: ["${state.entry.data.date}"], id: "date", tagName: "time" },
        {
          attributes: { alt: "", src: "${state.entry.data.cover}" },
          tagName: "img",
        },
        { id: "prop-image", src: "${state.entry.data.cover}", tagName: "img" },
        {
          attributes: { href: "${state.entry.data.link}" },
          id: "more",
          tagName: "a",
          textContent: "More",
        },
      ],
      state: {
        entry: {
          $prototype: "ContentEntry",
          $src: "@jxsuite/parser/ContentEntry.class.json",
          contentType: "work",
          field: "id",
          id: { $ref: "#/$params/slug" },
        },
      },
      tagName: "article",
    }),
  );
}

/** A built page's markup in a fresh window, with its module (if any) run. */
async function open(path: string) {
  const dir = resolve(DIR, "dist", path);
  const html = readFileSync(resolve(dir, "index.html"), "utf8");
  const win = new Window({ url: `https://example.com/${path}/` });
  Object.assign(globalThis, {
    CustomEvent: win.CustomEvent,
    Element: win.Element,
    Event: win.Event,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    document: win.document,
    window: win.window,
  });
  win.document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  if (html.includes("./app.js")) {
    await import(resolve(dir, "app.js"));
  }
  return { document: win.document, html };
}

/** The built entry page as a visitor ends up with it. */
async function visit(slug: string) {
  const { document, html } = await open(`work/${slug}`);
  return {
    authorLink: /<link[^>]*rel="author"[^>]*>/.exec(html)?.[0] ?? null,
    propSrc: document.querySelector("#prop-image")!.getAttribute("src"),
    author: document.querySelector("#author")!.textContent,
    date: document.querySelector("#date")!.textContent,
    href: document.querySelector("#more")!.getAttribute("href"),
    src: document.querySelector("img")!.getAttribute("src"),
    text: document.body.textContent,
    ogImage: /<meta[^>]*og:image[^>]*>/.exec(html)?.[0] ?? null,
    who: document.querySelector("#who")!.textContent,
  };
}

describe("a built entry page with fields missing", () => {
  let errors: string[] = [];

  beforeAll(async () => {
    scaffold();
    ({ errors } = await buildSite(DIR));
  });
  afterAll(() => rmSync(DIR, { force: true, recursive: true }));

  it("builds cleanly", () => {
    expect(errors).toEqual([]);
  });

  it("writes no address for one written as empty text", async () => {
    const page = await visit("quoted");
    expect([page.src, page.propSrc, page.href, page.ogImage, page.authorLink]).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("writes nothing where a page's own script reads a value that is not there", async () => {
    const { document, html } = await open("live");
    expect(html).toContain("data-bind");
    expect(document.querySelector("#text")!.textContent).toBe("");
    expect(document.querySelector("#child")!.textContent).toBe("");
    expect(document.querySelector("#titled")!.getAttribute("title")).toBeNull();
  });

  it.each([["bare"], ["empty"]])("%s writes nothing for what it lacks", async (slug) => {
    const page = await visit(slug);
    expect(page.ogImage).toBeNull();
    expect(page.who).toBe("");
    expect(page.author).toBe("");
    expect(page.date).toBe("");
    expect(page.src).toBeNull();
    expect(page.propSrc).toBeNull();
    expect(page.authorLink).toBeNull();
    expect(page.href).toBeNull();
    expect(page.text).not.toMatch(/\b(?:null|undefined)\b/);
  });

  it.each([["bare"], ["empty"]])("%s ships no binding for what it lacks", (slug) => {
    const html = readFileSync(resolve(DIR, "dist/work", slug, "index.html"), "utf8");
    expect(html).not.toContain("data-bind");
  });

  it.each([["bare"], ["empty"]])("%s hands a component no words for a missing prop", (slug) => {
    const html = readFileSync(resolve(DIR, "dist/work", slug, "index.html"), "utf8");
    const note = /<work-note[^>]*>[\s\S]*?<\/work-note>/.exec(html)?.[0] ?? "";
    expect(note).toContain("<p");
    expect(note.replaceAll(/<[^>]*>/g, "").trim()).toBe("");
  });

  it("writes nothing for a date made from a field the entry lacks", async () => {
    const { document, html } = await open("work/bare");
    expect(document.querySelector("#posted")!.textContent).toBe("");
    expect(document.querySelector("#posted-child")!.textContent).toBe("");
    expect(document.querySelector("#rows li")!.textContent).toBe("");
    expect(document.querySelector("#read-rows li")!.textContent).toBe("");
    expect(html).not.toContain("Invalid Date");
  });

  it("writes the fields an entry does have", async () => {
    const page = await visit("full");
    expect(readFileSync(resolve(DIR, "dist/work/full/index.html"), "utf8")).toContain(">Ada</p>");
    expect(page.author).toBe("Ada");
    expect(page.date).toBe("May 1");
    expect(page.src).toBe("/a.jpg");
    expect(page.href).toBe("/about/");
  });
});
