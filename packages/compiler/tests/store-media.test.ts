/** External stores in a site build (specs/storage.md §4, §6, §7). */

import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { StoreError } from "@jxsuite/schema/asset-store";
import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";
import { embedXmp } from "@jxsuite/site/xmp-containers";
import { writeMediaRecord } from "@jxsuite/site/xmp-packet";
import {
  fakeSource,
  imageMetadata,
  installFakeBinding,
  processImage,
  resetFakeSource,
} from "./_fake-binding";
import { FakeStore } from "./_fake-store.ts";

installFakeBinding();

const { buildSite } = await import("../src/site/site-build.ts");
const { StoreFocalPoints } = await import("../src/site/store-focus.ts");
const { StoreMedia } = await import("../src/site/store-media.ts");
const { variantRecipe, variantWidths } = await import("../src/site/image-optimizer.ts");
const { _testResetNpmCacheBase, _testSetNpmCacheBase, getImageCacheDir } =
  await import("../src/site/image-cache.ts");

const TMP = mkdtempSync(join(tmpdir(), "jx-store-media-"));
let count = 0;
let root = "";
let store: FakeStore;
let stores: FakeStore[];

declare global {
  // oxlint-disable-next-line no-var -- how the project's own extension reaches this suite's stores
  var __jxTestStores: (() => FakeStore[]) | undefined;
}

function write(path: string, content: string | JsonObject) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, isString(content) ? content : JSON.stringify(content));
}

const read = (path: string) => readFileSync(join(root, "dist", path), "utf8");
/** A build that has nothing to report. */
async function build() {
  const { errors } = await buildSite(root);
  expect(errors).toEqual([]);
}
const page = (...children: JsonObject[]) =>
  write("pages/index.json", { children, tagName: "main" });
const img = (src: string, extra: JsonObject = {}): JsonObject => ({
  attributes: { alt: "A deck", src, ...extra },
  tagName: "img",
});

function project(extra: JsonObject = {}) {
  write("project.json", {
    build: { outDir: "./dist" },
    extensions: ["./ext"],
    images: { formats: ["avif", "jpeg"], widths: [320, 640] },
    name: "Stores",
    storage: { media: { provider: "fake" } },
    ...extra,
  });
}

beforeEach(() => {
  count += 1;
  root = join(TMP, `site-${count}`);
  _testSetNpmCacheBase(join(TMP, `cache-${count}`));
  resetFakeSource();
  imageMetadata.mockClear();
  processImage.mockClear();
  store = new FakeStore(join(root, ".cache"));
  stores = [store];
  globalThis.__jxTestStores = () => stores;
  write("ext/jx-extension.json", { classes: { Shelf: "./Shelf.class.json" }, name: "shelf" });
  write("ext/Shelf.class.json", {
    $defs: {
      methods: { emit: { role: "emit" }, stores: { role: "stores" } },
    },
    $implementation: "./shelf.js",
    $prototype: "Class",
    project: { key: "storage" },
    title: "Shelf",
  });
  write(
    "ext/shelf.js",
    `export class Shelf {
      static stores() { return globalThis.__jxTestStores(); }
      static emit() {
        return [
          { content: '{"image":"/storage/media/feed.pdf"}', path: "/feed.json" },
          { content: new Uint8Array([1]), path: "/raw.bin" },
        ];
      }
    }`,
  );
  store.files.set("feed.pdf", "feed");
  project();
  page();
});

afterAll(() => {
  _testResetNpmCacheBase();
  globalThis.__jxTestStores = undefined;
  rmSync(TMP, { force: true, recursive: true });
});

describe("a store that serves its own files", () => {
  test("an image names stored sizes, and a second build with no cache downloads no original", async () => {
    store.files.set("spring/deck (1).jpg", "photo");
    page(img("/storage/media/spring/deck%20(1).jpg"));
    await build();

    const html = read("index.html");
    const recipe = variantRecipe("avif", 65);
    expect(html).toContain('<picture style="display: contents">');
    expect(html).toMatch(
      new RegExp(
        `https://media\\.example/site/_jx/variants/[0-9a-f]+-800x600/deck%20%281%29-320-${recipe}\\.avif 320w`,
      ),
    );
    expect(html).toMatch(
      /src="https:\/\/media\.example\/site\/_jx\/variants\/[^"]+-640-\w+\.jpeg"/,
    );
    expect(html).toContain('width="800"');
    expect(html).not.toContain("/storage/media");
    expect(existsSync(join(root, "dist/images/_optimized"))).toBe(true);
    expect(store.asked()).toContain("put spring/deck (1).jpg");

    // Another machine: nothing cached, and the sizes already in the store.
    _testSetNpmCacheBase(join(TMP, `cold-${count}`));
    processImage.mockClear();
    await build();
    expect(store.asked()).toEqual([
      "stat spring/deck (1).jpg",
      // Its header alone, for a focal point.
      "read spring/deck (1).jpg",
      "find spring/deck (1).jpg",
    ]);
    expect(processImage).not.toHaveBeenCalled();
    expect(read("index.html")).toBe(html);
  });

  test("changed settings make only new sizes, and the old ones are passed over", async () => {
    store.files.set("a.jpg", "photo");
    page(img("/storage/media/a.jpg"));
    await buildSite(root);
    project({ images: { formats: ["jpeg"], quality: { jpeg: 50 }, widths: [320] } });
    await buildSite(root);
    const built = read("index.html");
    expect(built).toContain(`-320-${variantRecipe("jpeg", 50)}.jpeg 320w`);
    expect(built).not.toContain(".avif");
  });

  test("a PNG written where JPEG was asked answers for it the next time", async () => {
    store.files.set("logo.png", "logo");
    fakeSource.width = 640;
    page(img("/storage/media/logo.png"));
    processImage.mockImplementationOnce(async ({ hashes, outDir, stem }) => {
      mkdirSync(outDir, { recursive: true });
      const variants = [320, 640].flatMap((width) =>
        (["avif", "png"] as const).map((format) => {
          const fileName = `${stem}-${width}-${hashes[format === "png" ? "jpeg" : format]}.${format}`;
          writeFileSync(join(outDir, fileName), "");
          return { fileName, format, width };
        }),
      );
      return await Promise.resolve({ original: { ...fakeSource }, variants });
    });
    await buildSite(root);
    expect(read("index.html")).toContain('type="image/png"');
    store.asked();
    await buildSite(root);
    expect(store.asked()).toEqual(["stat logo.png", "find logo.png"]);
  });

  test("other media gets the public address and its revision, and a fragment is kept", async () => {
    store.files.set("a&b's.pdf", "pdf");
    store.files.set("clip.mp4", "clip");
    page(
      { attributes: { href: "/storage/media/a&b's.pdf#page=2" }, tagName: "a" },
      { innerHTML: '<a href="/storage/media/a&amp;b&#39;s.pdf?old=1">x</a>', tagName: "div" },
      { attributes: { src: "/storage/media/clip.mp4" }, tagName: "video" },
      { style: { background: "url(/storage/media/clip.mp4)" }, tagName: "div" },
    );
    await build();
    const html = read("index.html");
    const pdf = /https:\/\/media\.example\/site\/a%26b%27s\.pdf\?v=[0-9a-f]+/;
    expect(html).toMatch(new RegExp(`href="${pdf.source}#page=2"`));
    expect(html).toMatch(new RegExp(`href="${pdf.source}"`));
    expect(html).toMatch(/url\(["']?https:\/\/media\.example\/site\/clip\.mp4\?v=/);
    expect(html).not.toContain("/storage/");
  });

  test("a font is copied into the site, away from the redirected prefix", async () => {
    store.files.set("fonts/Body.woff2", "font");
    project({
      $head: [
        {
          attributes: { as: "font", href: "/storage/media/fonts/Body.woff2", rel: "preload" },
          tagName: "link",
        },
      ],
    });
    await buildSite(root);
    const [, path] = /href="(\/assets\/media-[0-9a-f]{8}\.woff2)"/.exec(read("index.html")) ?? [];
    expect(read(String(path))).toBe("font");
  });

  test("a redirect answers what a browser puts together, after the project's own rules", async () => {
    write("public/_redirects", "/old /new 301");
    project({ url: "https://example.com/base/" });
    await buildSite(root);
    await buildSite(root, { clean: false });
    expect(read("_redirects")).toBe(
      "/old /new 301\n/base/storage/media/* https://media.example/site/:splat 302\n",
    );
    write("public/_redirects", "/old /new 301\n");
    await buildSite(root);
    expect(read("_redirects")).toStartWith("/old /new 301\n/base/storage");
  });

  test("the policy admits the store's origin", async () => {
    project({ build: { headers: { security: { csp: true } }, outDir: "./dist" } });
    await buildSite(root);
    const built = read("_headers");
    expect(built).toContain("img-src 'self' data: https://media.example");
    expect(built).toContain("media-src 'self' https://media.example");
  });

  test("with the image pass off, an image keeps one address", async () => {
    store.files.set("a.jpg", "photo");
    page(img("/storage/media/a.jpg"));
    await buildSite(root, { optimizeImages: false });
    expect(read("index.html")).toMatch(/src="https:\/\/media\.example\/site\/a\.jpg\?v=/);
    expect(store.asked()).toEqual(["stat a.jpg", "read a.jpg"]);
  });

  test("an AVIF is served as it is", async () => {
    store.files.set("a.avif", "photo");
    page(img("/storage/media/a.avif"));
    await buildSite(root);
    expect(read("index.html")).toMatch(/src="https:\/\/media\.example\/site\/a\.avif\?v=/);
    expect(processImage).not.toHaveBeenCalled();
  });

  test("a component's module and its prerender name the same address", async () => {
    store.files.set("clip.mp4", "clip");
    store.files.set("tile.png", "tile");
    write("components/x-clip.json", {
      children: [{ attributes: { src: "/storage/media/clip.mp4" }, tagName: "video" }],
      state: { on: false },
      style: { background: "url('/storage/media/tile.png')" },
      tagName: "x-clip",
    });
    page({ tagName: "x-clip" });
    await build();
    const [address] =
      /https:\/\/media\.example\/site\/clip\.mp4\?v=\w+/.exec(read("index.html")) ?? [];
    expect(read("components/x-clip.js")).toContain(String(address));
    expect(read("components/x-clip.css")).toContain("https://media.example/site/tile.png?v=");
  });

  test("a gallery lists its folder rather than asking for each photo", async () => {
    store.pageSize = 3;
    const names = Array.from({ length: 8 }, (_, i) => `g/${i}.mp4`);
    for (const name of names) {
      store.files.set(name, name);
    }
    page(
      ...names.map((name) => ({ attributes: { src: `/storage/media/${name}` }, tagName: "video" })),
    );
    await buildSite(root);
    const asked = store.asked();
    expect(asked.filter((call) => call.startsWith("stat"))).toHaveLength(4);
    expect(asked.filter((call) => call === "list g")).toHaveLength(3);
  });
});

describe("an image's own focal point", () => {
  const focused = (x: number, y: number) =>
    embedXmp(
      Uint8Array.of(0xff, 0xd8, 0xff, 0xd9),
      "jpeg",
      writeMediaRecord(null, { alt: "", focus: { x, y }, tags: [] }),
    );
  const reads = () => store.asked().filter((call) => /^(read|get) /.test(call));
  const kept = () => join(getImageCacheDir(root), "focal-points.json");
  const keptPoints = () => JSON.parse(readFileSync(kept(), "utf8"));

  test("is asked of the store once, and never again while the file is the same", async () => {
    store.files.set("a.jpg", focused(0.25, 0.8));
    store.files.set("plain.jpg", Uint8Array.of(0xff, 0xd8, 0xff, 0xd9));
    page(img("/storage/media/a.jpg"), img("/storage/media/a.jpg"), img("/storage/media/plain.jpg"));
    await build();
    expect(read("index.html").match(/object-position: 25% 80%/g)).toHaveLength(2);
    expect(reads().filter((call) => call.startsWith("read"))).toEqual([
      "read a.jpg",
      "read plain.jpg",
    ]);
    // The sizes are in the store and the points, "none" too, are kept: no byte is asked for.
    await build();
    expect(read("index.html")).toContain("object-position: 25% 80%");
    expect(reads()).toEqual([]);

    // A changed file is asked about again, and what no page uses is dropped.
    store.files.set("a.jpg", focused(0.5, 0.1));
    page(img("/storage/media/a.jpg"));
    await build();
    expect(read("index.html")).toContain("object-position: 50% 10%");
    expect(keptPoints()).toEqual([[expect.stringContaining("a.jpg"), { x: 0.5, y: 0.1 }]]);
  });

  test("applies with the image pass off, and gives way to the author's", async () => {
    project({ images: { optimize: false } });
    store.files.set("a.jpg", focused(0.25, 0.8));
    page(img("/storage/media/a.jpg"), {
      ...img("/storage/media/a.jpg?v=2"),
      style: { objectPosition: "top" },
    });
    await build();
    const html = read("index.html");
    expect(html.match(/object-position: 25% 80%/g)).toHaveLength(1);
    expect(html).toContain("object-position: top");
    expect(reads()).toEqual(["read a.jpg"]);
  });

  test("is nothing for damaged metadata or a format that holds none", async () => {
    store.files.set("odd.jpg", "not a jpeg");
    store.files.set(
      "bad.jpg",
      embedXmp(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9), "jpeg", "<rdf:RDF><unclosed"),
    );
    store.files.set("deck.avif", "avif");
    page(...["odd.jpg", "bad.jpg", "deck.avif"].map((name) => img(`/storage/media/${name}`)));
    await build();
    expect(read("index.html")).not.toContain("object-position");
    expect(store.asked()).not.toContain("read deck.avif");
  });

  test("a store that does not answer fails the build", async () => {
    store.files.set("a.jpg", focused(0.25, 0.8));
    store.unreadable = new StoreError("unavailable", "The bucket did not answer.");
    page(img("/storage/media/a.jpg"));
    const { errors } = await buildSite(root);
    expect(errors.join("\n")).toContain("The bucket did not answer.");
  });

  test("a kept file that is not one is not believed, and a failed build forgets nothing", async () => {
    store.files.set("a.jpg", focused(0.25, 0.8));
    page(img("/storage/media/a.jpg"));
    await build();
    const [[key]] = keptPoints();
    writeFileSync(kept(), "{");
    await build();
    writeFileSync(
      kept(),
      JSON.stringify([
        [key, { x: 7, y: "x" }],
        ["other", null],
      ]),
    );
    page(img("/storage/media/a.jpg"), img("/storage/media/gone.jpg"));
    const { errors } = await buildSite(root);
    expect(errors).toHaveLength(1);
    expect(read("index.html")).toContain("object-position: 25% 80%");
    expect(keptPoints()).toEqual([
      ["other", null],
      [key, { x: 0.25, y: 0.8 }],
    ]);
  });

  test("a file with no revision is asked about in every build", async () => {
    const points = new StoreFocalPoints(root);
    store.files.set("a.jpg", focused(0.25, 0.8));
    const entry = { ...(await store.stat("a.jpg"))!, revision: "" };
    expect(await points.of(store, entry)).toEqual({ x: 0.25, y: 0.8 });
    points.save(true);
    expect(existsSync(kept())).toBe(false);
  });
});

describe("a connection that cannot write", () => {
  const optimized = /\/images\/_optimized\/a-320-[0-9a-f]{8}\.avif/;

  test("keeps new sizes in the site, and says so once", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    store.writes = false;
    store.files.set("a.jpg", "photo");
    store.files.set("b.jpg", "other");
    page(img("/storage/media/a.jpg"), img("/storage/media/b.jpg"));
    await build();
    const [path] = optimized.exec(read("index.html")) ?? [];
    const kept = join(root, "dist", String(path));
    expect(existsSync(kept)).toBe(true);
    expect(store.asked().filter((call) => call.startsWith("put"))).toEqual([]);
    const said = warn.mock.calls.filter(([message]) => String(message).includes("does not let"));
    expect(said).toHaveLength(1);
    warn.mockRestore();
  });

  test("is also found by its first refusal", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    store.refuses = new StoreError("denied", "no");
    store.files.set("a.jpg", "photo");
    page(img("/storage/media/a.jpg"));
    await build();
    expect(read("index.html")).toMatch(optimized);
    warn.mockRestore();
  });

  test("a store that fails instead stops the build", async () => {
    store.refuses = new StoreError("unavailable", "the service is down");
    store.files.set("a.jpg", "photo");
    page(img("/storage/media/a.jpg"));
    const { errors } = await buildSite(root);
    expect(errors.join("\n")).toContain("the service is down");
  });
});

describe("a store the site carries", () => {
  beforeEach(() => {
    store.delivery = "site";
  });

  test("sizes and originals are copied, and a cold build fetches the sizes alone", async () => {
    store.files.set("a.jpg", "photo");
    store.files.set("my file.pdf", "pdf");
    page(img("/storage/media/a.jpg"), {
      attributes: { href: "/storage/media/my%20file.pdf" },
      tagName: "a",
    });
    await build();
    const html = read("index.html");
    const sizes = [...html.matchAll(/\/images\/_optimized\/[^\s",]+/g)].map(([path]) => path);
    expect(sizes.length).toBeGreaterThan(3);
    for (const path of sizes) {
      expect(existsSync(join(root, "dist", path))).toBe(true);
    }
    expect(html).toContain('href="/storage/media/my%20file.pdf"');
    expect(read("storage/media/my file.pdf")).toBe("pdf");
    expect(read("storage/media/feed.pdf")).toBe("feed");
    expect(existsSync(join(root, "dist/storage/media/a.jpg"))).toBe(false);
    expect(existsSync(join(root, "dist/_redirects"))).toBe(false);

    store.asked();
    _testSetNpmCacheBase(join(TMP, `cold-${count}`));
    await buildSite(root);
    expect(read("index.html")).toBe(html);
    expect(store.asked()).not.toContain("get a.jpg");
  });

  test('with "variants": "site" the store holds no size', async () => {
    store.variants = "site";
    store.files.set("a.jpg", "photo");
    page(img("/storage/media/a.jpg"));
    await buildSite(root);
    expect(read("index.html")).toMatch(/\/images\/_optimized\/a-320-/);
    expect(store.asked().filter((call) => /^(find|put)/.test(call))).toEqual([]);
  });

  test("a URL completed in the browser, and a mention of no file, are reported", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    write("components/x-pick.json", {
      children: [
        { attributes: { src: "/storage/media/${state.name}.mp4" }, tagName: "video" },
        { tagName: "p", textContent: "/storage/media/none.pdf" },
      ],
      state: { name: "a" },
      tagName: "x-pick",
    });
    page({ tagName: "x-pick" }, { attributes: { src: "/storage/media/${1}" }, tagName: "video" });
    await buildSite(root);
    const said = warn.mock.calls.map(([message]) => String(message)).join("\n");
    expect(said).toContain("is completed in the browser");
    expect(said).toContain('mentions /storage/media/none.pdf, and store "media" has no such file');
    warn.mockRestore();
  });
});

describe("references that name nothing", () => {
  test("a missing file and an undeclared store are errors naming the documents", async () => {
    write("public/storage/own/x.pdf", "mine");
    page(
      { attributes: { href: "/storage/media/gone.pdf" }, tagName: "a" },
      { attributes: { href: "/storage/other/x.pdf" }, tagName: "a" },
      { attributes: { href: "/storage/own/x.pdf" }, tagName: "a" },
      { attributes: { href: "/storage/media/" }, tagName: "a" },
    );
    write("pages/two.json", {
      children: [{ attributes: { href: "/storage/media/gone.pdf" }, tagName: "a" }],
      tagName: "main",
    });
    const { errors } = await buildSite(root);
    expect(errors).toEqual([
      '/storage/media/gone.pdf (in pages/index.json, pages/two.json): store "media" has no file "gone.pdf".',
      '/storage/other/x.pdf (in pages/index.json): project.json declares no store named "other".',
    ]);
  });

  test("a refused definition is one error, not one per reference", async () => {
    globalThis.__jxTestStores = () => {
      throw new StoreError("config", "bad store");
    };
    page({ attributes: { href: "/storage/media/x.pdf" }, tagName: "a" });
    const { errors } = await buildSite(root);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("bad store");
    const media = new StoreMedia([store], { cache: null, complete: false, projectRoot: root });
    expect(await media.file("/storage/other/x.pdf", "a page")).toBeNull();
    expect(media.problems().errors).toEqual([]);
  });

  test("nothing else is published under a store's prefix", async () => {
    write("pages/storage/media/index.json", { tagName: "main" });
    write("public/storage/media/x.txt", "x");
    const { errors } = await buildSite(root);
    expect(errors).toEqual([
      expect.stringContaining("The page at /storage/media"),
      expect.stringContaining("public/storage/media is under"),
    ]);
  });

  test("a build that encodes nothing refuses to make sizes", async () => {
    store.files.set("a.jpg", "photo");
    const media = new StoreMedia([store], { cache: null, complete: true, projectRoot: root });
    const file = await media.file("/storage/media/a.jpg", "a page");
    const config = {
      formats: ["jpeg"],
      lazyLoad: true,
      optimize: true,
      quality: {},
      widths: [320],
    };
    await expect(media.image(file!, config)).rejects.toThrow("variant cache");
  });
});

describe("social images", () => {
  const card = (content: string, extra: JsonObject = {}) =>
    project({
      $head: [
        { attributes: { content, property: "og:image" }, tagName: "meta" },
        { attributes: { content: "1", property: "og:image:width" }, tagName: "meta" },
      ],
      url: "https://example.com",
      ...extra,
    });

  test("a copy is kept with the sizes and its size stated without the original", async () => {
    store.files.set("card.jpg", "card");
    fakeSource.width = 2400;
    fakeSource.height = 1200;
    card("https://example.com/storage/media/card.jpg");
    await buildSite(root);
    const built = read("index.html");
    expect(built).toMatch(
      /content="https:\/\/media\.example\/site\/_jx\/variants\/[^"]+-1200-\w+\.jpeg"/,
    );
    expect(built).toContain('content="1200" property="og:image:width"');
    expect(built).toContain('content="600" property="og:image:height"');
    store.asked();
    await buildSite(root);
    expect(store.asked()).toEqual(["stat card.jpg", "find card.jpg"]);
  });

  test("a store the site carries gives an absolute address on the site", async () => {
    store.delivery = "site";
    store.files.set("card.jpg", "card");
    card("/storage/media/card.jpg");
    await buildSite(root);
    expect(read("index.html")).toContain('content="https://example.com/images/_optimized/card-');
  });

  test("with the pass off it is published as it is, and the author's size kept", async () => {
    store.files.set("card.jpg", "card");
    card("/storage/media/card.jpg", { images: { optimize: false } });
    await buildSite(root);
    const built = read("index.html");
    expect(built).toMatch(/content="https:\/\/media\.example\/site\/card\.jpg\?v=/);
    expect(built).toContain('content="1" property="og:image:width"');
    store.delivery = "site";
    await buildSite(root);
    expect(read("index.html")).toContain('content="https://example.com/storage/media/card.jpg"');
    expect(read("storage/media/card.jpg")).toBe("card");
  });

  test("Cloudflare resizes the store's address", async () => {
    store.files.set("card.png", "card");
    store.files.set("card.webp", "card");
    for (const [name, format] of [
      ["card.png", ""],
      ["card.webp", ",format=jpeg"],
    ]) {
      card(`/storage/media/${name}`, { images: { service: "cloudflare" } });
      await buildSite(root);
      expect(read("index.html")).toContain(
        `content="https://example.com/cdn-cgi/image/width=1200,quality=80,fit=scale-down${format}/https://media.example/site/${name}?v=`,
      );
    }
  });
});

describe('images.service: "cloudflare"', () => {
  beforeEach(() => {
    project({ images: { service: "cloudflare", widths: [320] } });
    store.files.set("a.jpg", "photo");
    page(img("/storage/media/a.jpg"));
  });

  test("the store's address is the source, and no size is stored", async () => {
    await buildSite(root);
    expect(read("index.html")).toMatch(
      /srcset="\/cdn-cgi\/image\/width=320,[^/]+\/https:\/\/media\.example\/site\/a\.jpg\?v=\w+ 320w"/,
    );
    expect(store.asked()).toEqual(["stat a.jpg", "read a.jpg"]);
  });

  test("a store the site carries is resized from its copy", async () => {
    store.delivery = "site";
    await buildSite(root);
    const built = read("index.html");
    expect(built).toContain("/storage/media/a.jpg?v=");
    expect(built).toContain('width="800"');
    expect(read("storage/media/a.jpg")).toBe("photo");
    imageMetadata.mockResolvedValueOnce({ format: "jpeg", height: 0, width: 0 });
    write("pages/index.json", { children: [img("/storage/media/a.jpg")], tagName: "main" });
    await buildSite(root);
    expect(read("index.html")).not.toContain('width="800"');
  });
});

test("the widths a build expects are the encoder's (its own tests' cases)", () => {
  expect(variantWidths(1000, [320, 640, 1280])).toEqual([320, 640, 1000]);
  expect(variantWidths(640, [320, 640, 1280])).toEqual([320, 640]);
  expect(variantWidths(100, [320, 640])).toEqual([100]);
  expect(variantWidths(3840, [640, 320, 1920])).toEqual([320, 640, 1920]);
  expect(variantWidths(500, [])).toEqual([500]);
  expect(variantWidths(500, [0])).toEqual([500]);
});
