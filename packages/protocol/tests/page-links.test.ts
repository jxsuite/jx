import { describe, expect, test } from "bun:test";
import { pageLinkRest } from "../src/ref-paths.ts";
import { rewriteDocRefs } from "../src/refs.ts";
import type { RemapCtx } from "../src/ref-paths.ts";
import type { JsonValue } from "@jxsuite/schema/types";

const move = (from: string, to: string, folderFiles: string[] = []): RemapCtx => ({
  docNewDir: "/p/components",
  docOldDir: "/p/components",
  newAbs: `/p/${to}`,
  oldAbs: `/p/${from}`,
  folderFiles,
  root: "/p",
});

const linked = (href: string, ctx: RemapCtx): JsonValue => {
  const doc = { attributes: { href }, tagName: "a" };
  rewriteDocRefs(doc, ctx);
  return doc.attributes.href;
};

describe("links to a page that moves", () => {
  const renamed = move("pages/about.md", "pages/story.md");

  test("follow its new address, keeping the slash, query and anchor", () => {
    expect(linked("/about/", renamed)).toBe("/story/");
    expect(linked("/about", renamed)).toBe("/story");
    expect(linked("/about/#team", renamed)).toBe("/story/#team");
    expect(linked("/about?ref=nav", renamed)).toBe("/story?ref=nav");
  });

  test("leave other addresses alone", () => {
    expect(linked("/about-us", renamed)).toBe("/about-us");
    expect(linked("about", renamed)).toBe("about");
    expect(linked("https://example.com/about", renamed)).toBe("https://example.com/about");
    expect(linked("/", move("pages/index.md", "pages/old.md"))).toBe("/");
  });

  test("follow a move into a folder, and into a folder's index", () => {
    expect(linked("/about", move("pages/about.md", "pages/company/about.md"))).toBe(
      "/company/about",
    );
    expect(linked("/about", move("pages/about.md", "pages/company/index.md"))).toBe("/company");
  });

  test("follow a renamed folder of pages, its index included only when it has one", () => {
    const renamedBlog = move("pages/blog", "pages/news", ["first.md", "index.md"]);
    expect(linked("/blog/first/", renamedBlog)).toBe("/news/first/");
    expect(linked("/blog", renamedBlog)).toBe("/news");
    expect(linked("/blog", move("pages/blog", "pages/news", ["first.md"]))).toBe("/blog");
    expect(linked("/blog/anything", move("pages/blog", "pages/news", ["[slug].json"]))).toBe(
      "/news/anything",
    );
  });

  test("leave an asset or feed under a renamed folder's prefix alone", () => {
    const renamedBlog = move("pages/blog", "pages/news", ["first.md"]);
    expect(linked("/blog/photo.png", renamedBlog)).toBe("/blog/photo.png");
    expect(linked("/blog/feed.xml", renamedBlog)).toBe("/blog/feed.xml");
  });

  test("are not rewritten into a dynamic or private folder", () => {
    for (const to of ["pages/[cat]", "pages/_shop"]) {
      expect(linked("/shop/a", move("pages/shop", to, ["a.md"]))).toBe("/shop/a");
    }
  });

  test("follow a folder's catch-all page, and count only pages among its files", () => {
    const docs = move("pages/docs", "pages/help", ["[...path].json", "notes.txt", "_draft.md"]);
    expect(linked("/docs/a/b/c", docs)).toBe("/help/a/b/c");
    expect(linked("/docs/notes", move("pages/docs", "pages/help", ["notes.txt"]))).toBe(
      "/docs/notes",
    );
  });

  test("are not matched under a folder that routes nowhere", () => {
    expect(pageLinkRest("/[lang]/a", "pages/[lang]", ["a.md"])).toBeNull();
    expect(pageLinkRest("/_parts/a", "pages/_parts", ["a.md"])).toBeNull();
    expect(pageLinkRest("/other/a", "pages/blog", ["a.md"])).toBeNull();
  });

  test("keep a percent-encoded link encoded", () => {
    expect(linked("/my%20page", move("pages/my page.md", "pages/our page.md"))).toBe("/our%20page");
  });

  test("reach a prop named href through its default", () => {
    const doc = { state: { href: { default: "/about", type: "string" } } };
    rewriteDocRefs(doc, renamed);
    expect(doc.state.href.default).toBe("/story");
  });

  test("reach link props of a component, and their declared defaults", () => {
    const doc = {
      attributes: { "props.cta2Href": "/about/" },
      state: { ctaHref: { default: "/about", type: "string" } },
    };
    rewriteDocRefs(doc, renamed);
    expect(doc.attributes["props.cta2Href"]).toBe("/story/");
    expect(doc.state.ctaHref.default).toBe("/story");
  });

  test("are not a dynamic page's, or a page's that left pages/", () => {
    expect(linked("/post", move("pages/[slug].json", "pages/post.json"))).toBe("/post");
    expect(linked("/about", move("pages/about.md", "content/about.md"))).toBe("/about");
    expect(pageLinkRest("/about", "components/about.jxn")).toBeNull();
  });
});
