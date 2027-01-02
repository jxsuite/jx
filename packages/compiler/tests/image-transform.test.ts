import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { embedXmp } from "@jxsuite/site/xmp-containers";
import { writeMediaRecord } from "@jxsuite/site/xmp-packet";
import type { ImageConfig } from "../src/site/image-optimizer.ts";
import type { JxStyle } from "@jxsuite/schema/types";

const TMP = resolve(tmpdir(), `jx-img-transform-test-${Date.now()}`);

function setup() {
  rmSync(TMP, { force: true, recursive: true });
  mkdirSync(TMP, { recursive: true });
  mkdirSync(join(TMP, "public/images"), { recursive: true });
  mkdirSync(join(TMP, "out"), { recursive: true });
  // Create a fake image file so existsSync returns true
  writeFileSync(join(TMP, "public/images/hero.png"), "fake-png-data");
  return TMP;
}

function teardown() {
  rmSync(TMP, { force: true, recursive: true });
}

// Mock dependencies
const mockManifest = {
  contentHash: "abcd1234",
  original: { format: "png", height: 800, width: 1200 },
  variants: [
    {
      absolutePath: "/tmp/fake-640.avif",
      format: "avif",
      outputPath: "/_optimized/hero-640-abc.avif",
      width: 640,
    },
    {
      absolutePath: "/tmp/fake-1200.avif",
      format: "avif",
      outputPath: "/_optimized/hero-1200-abc.avif",
      width: 1200,
    },
    {
      absolutePath: "/tmp/fake-640.webp",
      format: "webp",
      outputPath: "/_optimized/hero-640-abc.webp",
      width: 640,
    },
    {
      absolutePath: "/tmp/fake-1200.webp",
      format: "webp",
      outputPath: "/_optimized/hero-1200-abc.webp",
      width: 1200,
    },
  ],
};

void mock.module("../src/site/image-optimizer.js", () => ({
  buildSrcset: mock((variants: any[], format: string) => {
    const filtered = variants.filter((v: any) => v.format === format);
    if (filtered.length === 0) {
      return "";
    }
    return filtered.map((v: any) => `${v.outputPath} ${v.width}w`).join(", ");
  }),
  configHash: mock(() => "cfg12345"),
  contentHash: mock(() => "abcd1234"),
  getImageMetadata: mock(async () => ({
    format: "png",
    height: 800,
    width: 1200,
  })),
  processImage: mock(async () => mockManifest),
  variantUrl: mock((outputPath: string) => outputPath),
}));

void mock.module("../src/site/image-cache.js", () => ({
  cacheKey: mock(() => "abcd1234:cfg12345:hero"),
  getCached: mock(() => null),
  getImageCacheDir: mock((root: string) => `${root}/.cache/images`),
  setCached: mock(() => {}),
}));

const { transformImageNodes } = await import("../src/site/image-transform.js");
const { processImage, buildSrcset, getImageMetadata, variantUrl }: any =
  await import("../src/site/image-optimizer.js");
const { getCached, setCached }: any = await import("../src/site/image-cache.js");

const defaultConfig = {
  formats: ["avif", "webp"],
  lazyLoad: true,
  optimize: true,
  quality: { avif: 60, webp: 75 },
  sizes: "(max-width: 768px) 100vw, 50vw",
  widths: [640, 1200],
};

/**
 * The `<img>` a transform produced, whether or not it ended up inside a `<picture>`. A multi-format
 * image is wrapped (the sources carry the candidate lists); everything else stays a bare `<img>`.
 */
const imgOf = (node: any) => (node.tagName === "picture" ? node.children.at(-1) : node);
/** The `<source>` elements of a generated `<picture>`. */
const sourcesOf = (node: any) => (node.children ?? []).filter((c: any) => c.tagName === "source");

describe("image-transform", () => {
  beforeEach(() => {
    setup();
    // Reset mocks to default behavior
    getCached.mockReset();
    getCached.mockReturnValue(null);
    setCached.mockReset();
    processImage.mockReset();
    processImage.mockResolvedValue(mockManifest);
  });

  afterEach(() => {
    teardown();
  });

  describe("transformImageNodes", () => {
    test("returns empty imageRefs when config.optimize is false", async () => {
      const doc: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };
      const config = { ...defaultConfig, optimize: false };
      const cache = { entries: {}, version: 1 };

      const result = await transformImageNodes(doc, config, TMP, cache);
      expect(result.imageRefs.size).toBe(0);
    });

    /*
     * Two formats, so the node becomes a `<picture>`. A bare `<img srcset>` cannot say which
     * candidate is AVIF, so a browser that cannot decode AVIF would pick one anyway; `<source
     * type>` is the only markup that lets it decline.
     */
    test("wraps a multi-format image in a picture, one source per format", async () => {
      const doc: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      const result = await transformImageNodes(doc, defaultConfig, TMP, cache);

      expect(doc.tagName).toBe("picture");
      const sources = sourcesOf(doc);
      expect(sources.map((s: any) => s.attributes.type)).toEqual(["image/avif", "image/webp"]);
      expect(sources[0].attributes.srcset).toContain("/_optimized/hero-640-abc.avif 640w");
      expect(sources[0].attributes.srcset).toContain("/_optimized/hero-1200-abc.avif 1200w");
      expect(sources[1].attributes.srcset).toContain("/_optimized/hero-640-abc.webp 640w");
      expect(sources[0].attributes.sizes).toBe("(max-width: 768px) 100vw, 50vw");

      // The <img> is the fallback: the original src, no candidate list to mis-select from.
      const img = imgOf(doc);
      expect(img.attributes.src).toBe("/images/hero.png");
      expect(img.attributes.srcset).toBeUndefined();
      expect(img.attributes.sizes).toBeUndefined();
      expect(img.attributes.width).toBe("1200");
      expect(img.attributes.height).toBe("800");
      expect(img.attributes["data-jx-sized"]).toBe("");
      expect(img.attributes.loading).toBe("lazy");
      expect(img.attributes.decoding).toBe("async");
      expect(result.imageRefs.size).toBe(1);
    });

    test("a single configured format stays a bare img with a srcset", async () => {
      const doc: any = { attributes: { src: "/images/hero.png" }, tagName: "img" };

      await transformImageNodes(doc, { ...defaultConfig, formats: ["webp"] }, TMP, {
        entries: {},
        version: 1,
      });

      expect(doc.tagName).toBe("img");
      expect(doc.attributes.srcset).toContain("/_optimized/hero-640-abc.webp 640w");
      expect(doc.attributes.sizes).toBe("(max-width: 768px) 100vw, 50vw");
    });

    /*
     * `<picture>` is a wrapper element with no presentation of its own: a style authored on the
     * image describes the IMAGE, and leaving it on the wrapper would size the box rather than the
     * picture inside it.
     */
    test("a style authored on the image moves onto the img, not the picture", async () => {
      const doc: any = {
        attributes: { src: "/images/hero.png" },
        style: { borderRadius: "8px", width: "100%" },
        tagName: "img",
      };

      await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });

      expect(doc.tagName).toBe("picture");
      expect(doc.style).toBeUndefined();
      expect(imgOf(doc).style).toEqual({ borderRadius: "8px", width: "100%" });
    });

    test("an image inside a <picture> the author wrote keeps its author's sources", async () => {
      const doc: any = {
        children: [
          { attributes: { media: "(min-width: 600px)", srcset: "/wide.avif" }, tagName: "source" },
          { attributes: { src: "/images/hero.png" }, tagName: "img" },
        ],
        tagName: "picture",
      };

      await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });

      expect(doc.children.map((child: any) => child.tagName)).toEqual(["source", "img"]);
      expect(doc.children[1].attributes.srcset).toBeUndefined();
      expect(doc.children[1].attributes.src).toBe("/images/hero.png");
    });

    test("a slot name stays on the outermost element", async () => {
      const doc: any = {
        attributes: { slot: "media", src: "/images/hero.png" },
        tagName: "img",
      };

      await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });

      expect(doc.tagName).toBe("picture");
      expect(doc.attributes.slot).toBe("media");
      expect(imgOf(doc).attributes.slot).toBeUndefined();
    });

    // A rule keyed on the author's class or id describes the image, exactly as its `style` does.
    test("an authored className and id move onto the img, not the picture", async () => {
      const doc: any = {
        attributes: { src: "/images/hero.png" },
        className: "framed",
        id: "lead",
        tagName: "img",
      };

      await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });

      expect(doc.tagName).toBe("picture");
      expect("className" in doc).toBe(false);
      expect("id" in doc).toBe(false);
      expect(imgOf(doc).className).toBe("framed");
      expect(imgOf(doc).id).toBe("lead");
    });

    // A node with no attributes at all is still a node the transform has to be able to fill in.
    test("an img with no attributes object is given one rather than throwing", async () => {
      const doc: any = { src: "/images/hero.png", tagName: "img" };

      const result = await transformImageNodes(doc, defaultConfig, TMP, {
        entries: {},
        version: 1,
      });

      expect(doc.attributes).toBeDefined();
      expect(result).toBeDefined();
    });

    test("images.picture false keeps the bare img even with two formats", async () => {
      const doc: any = { attributes: { src: "/images/hero.png" }, tagName: "img" };

      await transformImageNodes(doc, { ...defaultConfig, picture: false }, TMP, {
        entries: {},
        version: 1,
      });

      expect(doc.tagName).toBe("img");
      expect(doc.attributes.srcset).toContain(".avif");
    });

    test("does not override existing width/height attributes", async () => {
      const doc: any = {
        attributes: { height: "300", src: "/images/hero.png", width: "400" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      expect(imgOf(doc).attributes.width).toBe("400");
      expect(imgOf(doc).attributes.height).toBe("300");
      expect(imgOf(doc).attributes["data-jx-sized"]).toBeUndefined();
    });

    test("does not add lazy loading when loading is eager", async () => {
      const doc: any = {
        attributes: { loading: "eager", src: "/images/hero.png" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      expect(imgOf(doc).attributes.loading).toBe("eager");
      expect(imgOf(doc).attributes.decoding).toBeUndefined();
    });

    /*
     * `fetchpriority="high"` marks the LCP image. Lazy-loading it would defeat the only lever an
     * author has over that metric, so the two never appear together.
     */
    test("does not add lazy loading when the author marked the image high priority", async () => {
      const doc: any = {
        attributes: { fetchpriority: "high", src: "/images/hero.png" },
        tagName: "img",
      };

      await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });

      const img = imgOf(doc);
      expect(img.attributes.fetchpriority).toBe("high");
      expect(img.attributes.loading).toBeUndefined();
      expect(img.attributes.decoding).toBeUndefined();
    });

    /*
     * The loading pass is not the optimizer. Turning variant generation off says nothing about
     * when the browser should fetch the image, and it used to be the static emitter — which knew
     * nothing about either setting — that decided.
     */
    test("still applies lazy loading when optimize is off", async () => {
      const doc: any = { attributes: { src: "/images/hero.png" }, tagName: "img" };

      await transformImageNodes(doc, { ...defaultConfig, optimize: false }, TMP, {
        entries: {},
        version: 1,
      });

      expect(doc.attributes.loading).toBe("lazy");
      expect(doc.attributes.decoding).toBe("async");
      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("does not add lazy loading when config.lazyLoad is false", async () => {
      const doc: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };
      const config = { ...defaultConfig, lazyLoad: false };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, config, TMP, cache);

      expect(doc.attributes.loading).toBeUndefined();
      expect(doc.attributes.decoding).toBeUndefined();
    });

    test("skips images with data-no-optimize", async () => {
      const doc: any = {
        attributes: { "data-no-optimize": "", src: "/images/hero.png" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("skips non-existent images", async () => {
      const doc: any = {
        attributes: { src: "/images/nonexistent.png" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("uses cached manifest when variants exist on disk", async () => {
      // Create fake variant files so existsSync returns true for cached variants
      const variantPath = join(TMP, "cached-variant.avif");
      writeFileSync(variantPath, "fake");

      const cachedManifest = {
        contentHash: "abcd1234",
        original: { format: "png", height: 600, width: 800 },
        variants: [
          {
            absolutePath: variantPath,
            format: "avif",
            outputPath: "/_optimized/x.avif",
            width: 640,
          },
        ],
      };

      getCached.mockReturnValue(cachedManifest);

      const doc: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      // ProcessImage should not have been called since cache hit
      expect(processImage).not.toHaveBeenCalled();
      expect(doc.attributes.width).toBe("800");
      expect(doc.attributes.height).toBe("600");
    });

    test("calls processImage when cached variants are missing from disk", async () => {
      // Return a cached manifest with a non-existent absolutePath
      const cachedManifest = {
        contentHash: "abcd1234",
        original: { format: "png", height: 600, width: 800 },
        variants: [
          {
            absolutePath: "/nonexistent/path.avif",
            format: "avif",
            outputPath: "/_optimized/x.avif",
            width: 640,
          },
        ],
      };

      getCached.mockReturnValue(cachedManifest);

      const doc: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      // Since cached variant doesn't exist on disk, processImage should NOT be called
      // Because the code only calls processImage when `!cached` (line 42)
      // When cached exists but files are missing, it falls through without re-processing
      // Actually re-reading: line 40 checks allExist - if not allExist it falls through
      // Line 42: if (!cached) logs; then lines 43-45 run unconditionally
      // So processImage IS called when cached exists but files are gone
      expect(processImage).toHaveBeenCalledWith(
        join(TMP, "public/images/hero.png"),
        `${TMP}/.cache/images`,
        defaultConfig,
        "hero",
      );
      // The fresh manifest replaces the stale entry under the same content/config key.
      expect(setCached).toHaveBeenCalledWith(
        cache,
        "abcd1234:cfg12345:hero",
        "/images/hero.png",
        mockManifest,
      );
    });

    test("reuses manifest from imageRefs for duplicate images", async () => {
      const doc: any = {
        children: [
          { attributes: { src: "/images/hero.png" }, tagName: "img" },
          { attributes: { src: "/images/hero.png" }, tagName: "img" },
        ],
        tagName: "div",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      // ProcessImage should only be called once for the same absolute path
      expect(processImage).toHaveBeenCalledTimes(1);
      // Both img nodes should be transformed
      expect(sourcesOf(doc.children[0])).toHaveLength(2);
      expect(sourcesOf(doc.children[1])).toHaveLength(2);
    });

    test("resolves relative (non-slash) src paths via projectRoot", async () => {
      // Create a file at TMP/images/photo.jpg (non-public-dir path)
      mkdirSync(join(TMP, "images"), { recursive: true });
      writeFileSync(join(TMP, "images/photo.jpg"), "fake-jpg-data");

      const doc: any = {
        attributes: { src: "images/photo.jpg" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      // Should resolve to TMP/images/photo.jpg and transform it
      expect(sourcesOf(doc)).toHaveLength(2);
      expect(processImage).toHaveBeenCalled();
    });

    test("uses first format when avif is not in formats list", async () => {
      const config = { ...defaultConfig, formats: ["webp"] };
      const doc: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, config, TMP, cache);

      // Should use webp since avif is not available
      expect(doc.attributes.srcset).toContain("webp");
    });

    test("does not set srcset when buildSrcset returns empty string", async () => {
      // Make buildSrcset return empty for the one configured format
      buildSrcset.mockReturnValueOnce("");

      const doc: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, { ...defaultConfig, formats: ["webp"] }, TMP, cache);

      expect(doc.attributes.srcset).toBeUndefined();
      // Dimensions survive: they prevent layout shift whether or not variants exist.
      expect(doc.attributes.width).toBe("1200");
    });

    test("preserves existing sizes attribute on img node", async () => {
      const doc: any = {
        attributes: { sizes: "100vw", src: "/images/hero.png" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      // The author's sizes moves onto the sources, which are what the browser now selects from.
      expect(sourcesOf(doc).map((s: any) => s.attributes.sizes)).toEqual(["100vw", "100vw"]);
      expect(imgOf(doc).attributes.sizes).toBeUndefined();
    });

    test("walks children recursively", async () => {
      const doc: any = {
        children: [
          {
            children: [{ attributes: { src: "/images/hero.png" }, tagName: "img" }],
            tagName: "section",
          },
        ],
        tagName: "div",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      expect(doc.children[0].children[0].tagName).toBe("picture");
      expect(sourcesOf(doc.children[0].children[0])).toHaveLength(2);
    });

    test("skips a non-object child (e.g. null) without crashing", async () => {
      const doc: any = {
        children: [null, { attributes: { src: "/images/hero.png" }, tagName: "img" }],
        tagName: "div",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      expect(doc.children[0]).toBeNull();
      expect(doc.children[1].tagName).toBe("picture");
    });

    test("transforms img tags embedded in innerHTML strings", async () => {
      const doc: any = {
        innerHTML: '<img src="/images/hero.png">',
        tagName: "div",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      expect(doc.innerHTML).toContain('<picture style="display: contents">');
      expect(doc.innerHTML).toContain('<source type="image/avif"');
      expect(doc.innerHTML).toContain('<source type="image/webp"');
      expect(doc.innerHTML).toContain('loading="lazy"');
      expect(doc.innerHTML).toContain('decoding="async"');
      expect(doc.innerHTML).toContain('width="1200" height="800" data-jx-sized');
      // The <img> fallback carries no candidate list, exactly as in the node path.
      expect(/<img[^>]*srcset=/.test(doc.innerHTML)).toBe(false);
    });

    test("handles img node with src on node directly (not in attributes)", async () => {
      const doc: any = {
        attributes: {},
        src: "/images/hero.png",
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);

      expect(sourcesOf(doc)).toHaveLength(2);
      expect(imgOf(doc).attributes.src).toBe("/images/hero.png");
      expect(doc.src).toBeUndefined();
    });

    test("an authored srcset leaves a node image to its author", async () => {
      const doc: any = {
        attributes: { src: "/images/hero.png", srcset: "/mine-640.png 640w" },
        tagName: "img",
      };

      await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });

      expect(processImage).not.toHaveBeenCalled();
      expect(doc.tagName).toBe("img");
      expect(doc.attributes.srcset).toBe("/mine-640.png 640w");
      expect(doc.attributes.loading).toBe("lazy");
      expect(doc.attributes.width).toBeUndefined();
    });

    /*
     * The pipeline reads and writes `attributes` only, and `wrapInPicture` moves `attributes` onto
     * the inner `<img>`. An image written with element properties is brought to that spelling first
     * (spec.md §8.1), so its `src` is the fallback the candidate list exists to have. Normalizing
     * it is the pipeline's job because the pipeline is what rewrites this image's markup.
     */
    test("normalizes a node-level src into attributes even with optimize off", async () => {
      const doc: any = { attributes: {}, src: "/images/hero.png", tagName: "img" };

      await transformImageNodes(doc, { ...defaultConfig, optimize: false }, TMP, {
        entries: {},
        version: 1,
      });

      expect(doc.attributes.src).toBe("/images/hero.png");
      expect(doc.src).toBeUndefined();
    });

    test("a node-level src and alt land on the picture's img", async () => {
      const doc: any = { alt: "Hero", role: "img", src: "/images/hero.png", tagName: "img" };

      await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });

      expect(doc.tagName).toBe("picture");
      expect(doc.alt).toBeUndefined();
      expect(doc.role).toBeUndefined();
      expect(doc.src).toBeUndefined();
      expect(imgOf(doc).attributes.alt).toBe("Hero");
      expect(imgOf(doc).attributes.role).toBe("img");
      expect(imgOf(doc).attributes.src).toBe("/images/hero.png");
    });

    test("a node-level width is lifted, so the dimensions are written once", async () => {
      const doc: any = { src: "/images/hero.png", tagName: "img", width: 300 };

      await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });

      expect(doc.width).toBeUndefined();
      // The author's width wins over the intrinsic pair, exactly as an `attributes.width` does.
      expect(imgOf(doc).attributes.width).toBe("300");
      expect(imgOf(doc).attributes.height).toBeUndefined();
    });

    test("an attributes entry beats the node-level property, and the node-level key is not left on the picture", async () => {
      const doc: any = {
        alt: "from the property",
        attributes: { alt: "from attributes", src: "/images/hero.png" },
        tagName: "img",
      };

      await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });

      expect(doc.tagName).toBe("picture");
      expect(doc.alt).toBeUndefined();
      expect(imgOf(doc).attributes.alt).toBe("from attributes");
    });

    test("a keyword boolean is lifted as its word, and a presence boolean as true", async () => {
      const doc: any = {
        attributes: { src: "/images/hero.png" },
        hidden: false,
        isMap: true,
        tagName: "img",
        translate: false,
      };

      await transformImageNodes(doc, { ...defaultConfig, optimize: false }, TMP, {
        entries: {},
        version: 1,
      });

      expect(doc.attributes.translate).toBe("no");
      expect(doc.attributes.ismap).toBe(true);
      // A value that writes no attribute is not lifted, and its key still leaves the node.
      expect("hidden" in doc.attributes).toBe(false);
      expect("hidden" in doc).toBe(false);
      expect(doc.translate).toBeUndefined();
    });

    test("a bound property is lifted as written, and id and className stay members of an unwrapped img", async () => {
      const doc: any = {
        alt: "${state.alt}",
        className: "hero",
        id: "lead",
        src: { $ref: "#/state/src" },
        tagName: "img",
      };

      await transformImageNodes(doc, { ...defaultConfig, optimize: false }, TMP, {
        entries: {},
        version: 1,
      });

      expect(doc.attributes.alt).toBe("${state.alt}");
      expect(doc.attributes.src).toEqual({ $ref: "#/state/src" });
      expect(doc.alt).toBeUndefined();
      expect(doc.src).toBeUndefined();
      expect(doc.id).toBe("lead");
      expect(doc.className).toBe("hero");
    });
  });

  describe("shouldSkip (tested via transformImageNodes)", () => {
    test("skips SVG images", async () => {
      writeFileSync(join(TMP, "public/images/icon.svg"), "<svg></svg>");
      const doc: any = {
        attributes: { src: "/images/icon.svg" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);
      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("every gif is skipped", async () => {
      writeFileSync(join(TMP, "public/images/anim.gif"), "GIF89a");
      const doc: any = {
        attributes: { src: "/images/anim.gif" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);
      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("a local file outside the raster allowlist is left alone", async () => {
      // None of these is a format the encoder decodes; each used to reach it and fail its route.
      for (const path of ["favicon.ico", "images/clip.heic", "images/photo"]) {
        writeFileSync(join(TMP, "public", path), "not a raster the encoder reads");
        const doc: any = { attributes: { src: `/${path}` }, tagName: "img" };

        await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });

        expect(doc.tagName).toBe("img");
        expect(doc.attributes.srcset).toBeUndefined();
        expect(doc.attributes.width).toBeUndefined();
        expect(doc.attributes.loading).toBe("lazy");
      }
      expect(processImage).not.toHaveBeenCalled();
    });

    test("a .tif is processed like a .tiff", async () => {
      for (const name of ["scan.tif", "scan.tiff", "SCAN.JPG"]) {
        writeFileSync(join(TMP, "public/images", name), "fake-tiff-data");
        const doc: any = { attributes: { src: `/images/${name}` }, tagName: "img" };
        await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });
        expect(sourcesOf(doc)).toHaveLength(2);
      }
      expect(processImage).toHaveBeenCalledTimes(3);
    });

    test("skips external URLs", async () => {
      const doc: any = {
        attributes: { src: "https://example.com/img.png" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);
      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("skips template literal expressions", async () => {
      const doc: any = {
        attributes: { src: "/images/${name}.png" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);
      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("skips data: URIs", async () => {
      const doc: any = {
        attributes: { src: "data:image/png;base64,abc" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, defaultConfig, TMP, cache);
      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("skips img node with empty src — does not call processImage", async () => {
      // Regression: empty ![]() in markdown produces src="" which previously resolved
      // To the project root directory, causing EISDIR when processImage tried to read it.
      const doc: any = { attributes: { src: "" }, tagName: "img" };
      const cache = { entries: {}, version: 1 };

      // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
      await expect(transformImageNodes(doc, defaultConfig, TMP, cache)).resolves.toBeDefined();
      expect(processImage).not.toHaveBeenCalled();
      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("skips innerHTML <img> with empty src — does not call processImage", async () => {
      // Same regression via the innerHTML path: a pre-rendered component containing
      // An <img src=""> must not attempt to read the project root as an image.
      const doc: any = {
        innerHTML: '<img src="" alt="placeholder">',
        tagName: "div",
      };
      const cache = { entries: {}, version: 1 };

      // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
      await expect(transformImageNodes(doc, defaultConfig, TMP, cache)).resolves.toBeDefined();
      expect(processImage).not.toHaveBeenCalled();
      expect(doc.innerHTML).not.toContain("srcset=");
    });
  });

  describe("cloudflare mode", () => {
    const cfConfig = { ...defaultConfig, service: "cloudflare" as const };

    beforeEach(() => {
      getImageMetadata.mockReset();
      getImageMetadata.mockResolvedValue({
        format: "png",
        height: 800,
        width: 1200,
      });
    });

    test("builds srcset of /cdn-cgi/image transform URLs without calling processImage", async () => {
      const doc: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };

      await transformImageNodes(doc, cfConfig, TMP, null, new Map());

      expect(doc.attributes.srcset).toBe(
        "/cdn-cgi/image/width=640,quality=75,fit=scale-down,format=auto/images/hero.png?v=abcd1234 640w, " +
          "/cdn-cgi/image/width=1200,quality=75,fit=scale-down,format=auto/images/hero.png?v=abcd1234 1200w",
      );
      expect(doc.attributes.src).toBe("/images/hero.png");
      expect(doc.attributes.sizes).toBe("(max-width: 768px) 100vw, 50vw");
      expect(doc.attributes.width).toBe("1200");
      expect(doc.attributes.height).toBe("800");
      expect(doc.attributes.loading).toBe("lazy");
      expect(doc.attributes.decoding).toBe("async");
      expect(processImage).not.toHaveBeenCalled();
    });

    test("encodes the whitespace and commas of a file name, and nothing else", async () => {
      writeFileSync(join(TMP, "public/images/Designer, White Black%20.png"), "fake-png-data");
      const doc: any = {
        attributes: { src: "/images/Designer, White Black%20.png" },
        tagName: "img",
      };

      await transformImageNodes(doc, cfConfig, TMP, null, new Map());

      expect(doc.attributes.srcset).toBe(
        "/cdn-cgi/image/width=640,quality=75,fit=scale-down,format=auto/images/Designer%2C%20White%20Black%20.png?v=abcd1234 640w, " +
          "/cdn-cgi/image/width=1200,quality=75,fit=scale-down,format=auto/images/Designer%2C%20White%20Black%20.png?v=abcd1234 1200w",
      );
      // The src attribute tolerates both, and is left as the author wrote it.
      expect(doc.attributes.src).toBe("/images/Designer, White Black%20.png");
    });

    test("excludes widths larger than the original image", async () => {
      getImageMetadata.mockResolvedValue({
        format: "png",
        height: 600,
        width: 800,
      });

      const doc: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };

      await transformImageNodes(doc, cfConfig, TMP, null, new Map());

      expect(doc.attributes.srcset).toBe(
        "/cdn-cgi/image/width=640,quality=75,fit=scale-down,format=auto/images/hero.png?v=abcd1234 640w",
      );
    });

    test("sets no srcset when the image is narrower than every configured width", async () => {
      getImageMetadata.mockResolvedValue({
        format: "png",
        height: 240,
        width: 320,
      });

      const doc: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };

      await transformImageNodes(doc, cfConfig, TMP, null, new Map());

      expect(doc.attributes.srcset).toBeUndefined();
      // Dimensions are still known and injected even when no srcset variant applies
      expect(doc.attributes.width).toBe("320");
      expect(doc.attributes.height).toBe("240");
      expect(doc.attributes.loading).toBe("lazy");
    });

    test("memoizes metadata across duplicate references", async () => {
      const doc: any = {
        children: [
          { attributes: { src: "/images/hero.png" }, tagName: "img" },
          { attributes: { src: "/images/hero.png" }, tagName: "img" },
        ],
        tagName: "div",
      };

      await transformImageNodes(doc, cfConfig, TMP, null, new Map());

      expect(getImageMetadata).toHaveBeenCalledTimes(1);
      expect(doc.children[0].attributes.srcset).toContain("/cdn-cgi/image/width=");
      expect(doc.children[1].attributes.srcset).toContain("/cdn-cgi/image/width=");
    });

    test("still emits an unclamped srcset when the image header cannot be read", async () => {
      getImageMetadata.mockRejectedValue(
        new Error("The Jx compiler's native addon could not be loaded."),
      );

      const doc: any = {
        tagName: "img",
        attributes: { src: "/images/hero.png" },
      };

      await transformImageNodes(doc, cfConfig, TMP, null, new Map());

      // All configured widths emitted (fit=scale-down guards against upscaling)
      expect(doc.attributes.srcset).toBe(
        "/cdn-cgi/image/width=640,quality=75,fit=scale-down,format=auto/images/hero.png?v=abcd1234 640w, " +
          "/cdn-cgi/image/width=1200,quality=75,fit=scale-down,format=auto/images/hero.png?v=abcd1234 1200w",
      );
      // Dimensions unknown — width/height attributes skipped, page still compiles
      expect(doc.attributes.width).toBeUndefined();
      expect(doc.attributes.height).toBeUndefined();
      expect(doc.attributes.loading).toBe("lazy");
    });

    test("shares the metadata cache across calls when provided", async () => {
      const metaCache = new Map();
      const docA: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };
      const docB: any = {
        attributes: { src: "/images/hero.png" },
        tagName: "img",
      };

      await transformImageNodes(docA, cfConfig, TMP, null, metaCache);
      await transformImageNodes(docB, cfConfig, TMP, null, metaCache);

      expect(getImageMetadata).toHaveBeenCalledTimes(1);
      // One memo entry served both documents, so the second got the same candidate list.
      expect(metaCache.size).toBe(1);
      expect(docB.attributes.srcset).toBe(docA.attributes.srcset);
    });

    test("rewrites innerHTML img tags to transform URLs", async () => {
      const doc: any = {
        innerHTML: '<img src="/images/hero.png" alt="Hero">',
        tagName: "div",
      };

      await transformImageNodes(doc, cfConfig, TMP, null, new Map());

      expect(doc.innerHTML).toContain(
        'srcset="/cdn-cgi/image/width=640,quality=75,fit=scale-down,format=auto/images/hero.png?v=abcd1234',
      );
      expect(doc.innerHTML).toContain('src="/images/hero.png"');
      expect(doc.innerHTML).toContain('width="1200" height="800" data-jx-sized');
      expect(doc.innerHTML).toContain('loading="lazy"');
      expect(processImage).not.toHaveBeenCalled();
    });

    test("skips innerHTML img tags that already have srcset", async () => {
      const html = '<img src="/images/hero.png" srcset="/x.avif 640w">';
      const doc: any = { innerHTML: html, tagName: "div" };

      await transformImageNodes(doc, cfConfig, TMP, null, new Map());

      // The author's candidate list is untouched — but when to fetch is still this pass's call.
      expect(doc.innerHTML).toContain('srcset="/x.avif 640w"');
      expect(doc.innerHTML).not.toContain("cdn-cgi");
      expect(doc.innerHTML).toContain('loading="lazy"');
      expect(getImageMetadata).not.toHaveBeenCalled();
    });

    test("an allowlisted remote URL with no extension still gets a transform srcset", async () => {
      // The remote rule is a denylist: a remote URL often has no extension at all.
      const config = { ...cfConfig, remoteDomains: ["cdn.example.com"] };
      const doc: any = {
        attributes: { src: "https://cdn.example.com/photos/abc123" },
        tagName: "img",
      };
      await transformImageNodes(doc, config, TMP, null, new Map());
      expect(doc.attributes.srcset).toContain(
        "/cdn-cgi/image/width=640,quality=75,fit=scale-down,format=auto/https://cdn.example.com/photos/abc123 640w",
      );

      const svg: any = {
        attributes: { src: "https://cdn.example.com/logo.svg" },
        tagName: "img",
      };
      await transformImageNodes(svg, config, TMP, null, new Map());
      expect(svg.attributes.srcset).toBeUndefined();
    });

    test("a local avif is still resized by Cloudflare, and a non-raster file is not", async () => {
      writeFileSync(join(TMP, "public/images/photo.avif"), "avif bytes");
      writeFileSync(join(TMP, "public/favicon.ico"), "ico bytes");
      const avif: any = { attributes: { src: "/images/photo.avif" }, tagName: "img" };
      const ico: any = { attributes: { src: "/favicon.ico" }, tagName: "img" };

      await transformImageNodes(avif, cfConfig, TMP, null, new Map());
      await transformImageNodes(ico, cfConfig, TMP, null, new Map());

      expect(avif.attributes.srcset).toContain("/cdn-cgi/image/width=640,");
      expect(ico.attributes.srcset).toBeUndefined();
    });

    test("optimizes allowlisted remote sources with an unclamped srcset", async () => {
      const config = { ...cfConfig, remoteDomains: ["drive.usercontent.google.com"] };
      const remoteSrc =
        "https://drive.usercontent.google.com/download?id=abc123&export=download/photo.jpg";
      const doc: any = { attributes: { src: remoteSrc }, tagName: "img" };

      await transformImageNodes(doc, config, TMP, null, new Map());

      // Remote sources go in as the full URL after the options segment, with no cache-busting
      // Hash (original bytes aren't available at build time)
      expect(doc.attributes.srcset).toBe(
        `/cdn-cgi/image/width=640,quality=75,fit=scale-down,format=auto/${remoteSrc} 640w, ` +
          `/cdn-cgi/image/width=1200,quality=75,fit=scale-down,format=auto/${remoteSrc} 1200w`,
      );
      expect(doc.attributes.src).toBe(remoteSrc);
      expect(doc.attributes.sizes).toBe("(max-width: 768px) 100vw, 50vw");
      // Original dimensions are unknown for remote sources — no width/height injection
      expect(doc.attributes.width).toBeUndefined();
      expect(doc.attributes.height).toBeUndefined();
      expect(doc.attributes.loading).toBe("lazy");
      expect(getImageMetadata).not.toHaveBeenCalled();
      expect(processImage).not.toHaveBeenCalled();
    });

    test("leaves remote sources from non-allowlisted hosts untouched", async () => {
      const config = { ...cfConfig, remoteDomains: ["drive.usercontent.google.com"] };
      const doc: any = {
        attributes: { src: "https://evil.example.com/img.jpg" },
        tagName: "img",
      };

      await transformImageNodes(doc, config, TMP, null, new Map());
      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("does not treat a plain http:// source as allowlisted (https-only)", async () => {
      const config = { ...cfConfig, remoteDomains: ["drive.usercontent.google.com"] };
      const doc: any = {
        attributes: { src: "http://drive.usercontent.google.com/img.jpg" },
        tagName: "img",
      };

      await transformImageNodes(doc, config, TMP, null, new Map());
      // Not remote-allowed, and http:// also fails the local skip rules (external prefix) —
      // Either way, no srcset is produced.
      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("treats a malformed https:// remote source as not allowlisted", async () => {
      const config = { ...cfConfig, remoteDomains: ["drive.usercontent.google.com"] };
      const doc: any = {
        // `new URL()` throws on this — the malformed-URL branch, not the hostname-mismatch one.
        attributes: { src: "https://[bad/img.jpg" },
        tagName: "img",
      };

      await transformImageNodes(doc, config, TMP, null, new Map());
      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("ignores remoteDomains outside the cloudflare service", async () => {
      const config = {
        ...defaultConfig,
        remoteDomains: ["drive.usercontent.google.com"],
      };
      const doc: any = {
        attributes: { src: "https://drive.usercontent.google.com/download?id=x/p.jpg" },
        tagName: "img",
      };
      const cache = { entries: {}, version: 1 };

      await transformImageNodes(doc, config, TMP, cache);
      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("skips remote svg/gif and template sources", async () => {
      const config = { ...cfConfig, remoteDomains: ["drive.usercontent.google.com"] };
      const docs: any[] = [
        {
          attributes: { src: "https://drive.usercontent.google.com/icon.svg" },
          tagName: "img",
        },
        {
          attributes: { src: "https://drive.usercontent.google.com/${id}.jpg" },
          tagName: "img",
        },
      ];
      for (const doc of docs) {
        await transformImageNodes(doc, config, TMP, null, new Map());
        expect(doc.attributes.srcset).toBeUndefined();
      }
    });

    test("rewrites entity-escaped remote img tags in innerHTML", async () => {
      const config = { ...cfConfig, remoteDomains: ["drive.usercontent.google.com"] };
      const doc: any = {
        innerHTML:
          '<img src="https://drive.usercontent.google.com/download?id=abc&amp;export=download/p.jpg" alt="P">',
        tagName: "div",
      };

      await transformImageNodes(doc, config, TMP, null, new Map());

      // The entity-decoded URL is appended after the transform options segment
      expect(doc.innerHTML).toContain('srcset="/cdn-cgi/image/width=640,quality=75,');
      expect(doc.innerHTML).toContain(
        "format=auto/https://drive.usercontent.google.com/download?id=abc&export=download/p.jpg 640w",
      );
      expect(doc.innerHTML).toContain('loading="lazy"');
    });

    test("honors existing skip rules", async () => {
      writeFileSync(join(TMP, "public/images/icon.svg"), "<svg></svg>");
      const docs: any[] = [
        { attributes: { src: "https://example.com/img.png" }, tagName: "img" },
        { attributes: { src: "/images/icon.svg" }, tagName: "img" },
        { attributes: { src: "/images/${name}.png" }, tagName: "img" },
        {
          attributes: { "data-no-optimize": "", src: "/images/hero.png" },
          tagName: "img",
        },
        { attributes: { src: "/images/nonexistent.png" }, tagName: "img" },
      ];

      for (const doc of docs) {
        await transformImageNodes(doc, cfConfig, TMP, null, new Map());
        expect(doc.attributes.srcset).toBeUndefined();
      }
      expect(getImageMetadata).not.toHaveBeenCalled();
    });
  });
  describe("asset mounts", () => {
    test("resolves a mounted src outside the project root", async () => {
      const external = join(TMP, "external/images");
      mkdirSync(external, { recursive: true });
      writeFileSync(join(external, "diagram.png"), "fake-png-data");
      const mounts = [{ dir: join(TMP, "external"), urlPrefix: "/content/docs" }];
      const doc: any = {
        attributes: { src: "/content/docs/images/diagram.png" },
        tagName: "img",
      };

      await transformImageNodes(
        doc,
        defaultConfig,
        TMP,
        { entries: {}, version: 1 },
        undefined,
        mounts,
      );

      expect(sourcesOf(doc)[0].attributes.srcset).toContain("/_optimized/hero-640-abc.avif 640w");
      expect(imgOf(doc).attributes.src).toBe("/content/docs/images/diagram.png");
    });

    test("a mounted URL with no file behind it is left alone", async () => {
      const mounts = [{ dir: join(TMP, "external"), urlPrefix: "/content/docs" }];
      const doc: any = { attributes: { src: "/content/docs/gone.png" }, tagName: "img" };

      await transformImageNodes(
        doc,
        defaultConfig,
        TMP,
        { entries: {}, version: 1 },
        undefined,
        mounts,
      );

      expect(doc.attributes.srcset).toBeUndefined();
    });

    test("without mounts the same src falls back to public/ and is skipped", async () => {
      const doc: any = {
        attributes: { src: "/content/docs/images/diagram.png" },
        tagName: "img",
      };

      await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });

      expect(doc.attributes.srcset).toBeUndefined();
    });
  });
});

/*
 * `sizes` is a promise about layout that the browser keeps absolutely: it picks a candidate from
 * the string before layout exists and never revisits the choice. A single project-wide string
 * therefore cannot be right for every image on a site, and the container width is layout the
 * compiler already holds.
 */
describe("image-transform — sizes derived from the container", () => {
  beforeEach(() => {
    setup();
  });
  afterEach(() => {
    teardown();
  });

  const cache = () => ({ entries: {}, version: 1 });
  const imgIn = (style: JxStyle, imgAttrs: Record<string, string> = {}) => ({
    children: [{ attributes: { src: "/images/hero.png", ...imgAttrs }, tagName: "img" }],
    style,
    tagName: "div",
  });

  test("an ancestor max-width becomes the sizes for the image inside it", async () => {
    const doc: any = imgIn({ margin: "0 auto", maxWidth: "960px" });
    await transformImageNodes(doc, defaultConfig, TMP, cache());
    expect(sourcesOf(doc.children[0])[0].attributes.sizes).toBe("(max-width: 960px) 100vw, 960px");
  });

  test("rem lengths resolve against the 16px root", async () => {
    const doc: any = imgIn({ maxWidth: "40rem" });
    await transformImageNodes(doc, defaultConfig, TMP, cache());
    expect(sourcesOf(doc.children[0])[0].attributes.sizes).toBe("(max-width: 640px) 100vw, 640px");
  });

  test("the narrowest literal max-width above the image wins", async () => {
    const doc: any = {
      children: [imgIn({ maxWidth: "480px" })],
      style: { maxWidth: "1200px" },
      tagName: "div",
    };
    await transformImageNodes(doc, defaultConfig, TMP, cache());
    const [wrapper] = doc.children;
    const [img] = wrapper.children;
    const [avif] = sourcesOf(img);
    expect(avif.attributes.sizes).toBe("(max-width: 480px) 100vw, 480px");
  });

  test("a width the build cannot resolve derives nothing — a wrong sizes is worse than none", async () => {
    for (const maxWidth of ["clamp(20rem, 50vw, 60rem)", "100%", "var(--max-width)"]) {
      const doc: any = imgIn({ maxWidth });
      await transformImageNodes(doc, defaultConfig, TMP, cache());
      expect(sourcesOf(doc.children[0])[0].attributes.sizes).toBe("(max-width: 768px) 100vw, 50vw");
    }
  });

  test("with no resolvable container the project default still applies", async () => {
    const doc: any = { attributes: { src: "/images/hero.png" }, tagName: "img" };
    await transformImageNodes(doc, defaultConfig, TMP, cache());
    expect(sourcesOf(doc)[0].attributes.sizes).toBe("(max-width: 768px) 100vw, 50vw");
  });

  test("an authored sizes outranks the container", async () => {
    const doc: any = imgIn({ maxWidth: "960px" }, { sizes: "42px" });
    await transformImageNodes(doc, defaultConfig, TMP, cache());
    expect(sourcesOf(doc.children[0])[0].attributes.sizes).toBe("42px");
  });

  test("the image's own literal width constrains it too", async () => {
    const doc: any = {
      attributes: { src: "/images/hero.png" },
      style: { width: "300px" },
      tagName: "img",
    };
    await transformImageNodes(doc, defaultConfig, TMP, cache());
    expect(sourcesOf(doc)[0].attributes.sizes).toBe("(max-width: 300px) 100vw, 300px");
  });

  test("a node declaring both width and max-width is bounded by the narrower", async () => {
    for (const style of [
      { maxWidth: "960px", width: "320px" },
      { maxWidth: "20rem", width: "960px" },
    ]) {
      const doc: any = imgIn(style);
      await transformImageNodes(doc, defaultConfig, TMP, cache());
      expect(sourcesOf(doc.children[0])[0].attributes.sizes).toBe(
        "(max-width: 320px) 100vw, 320px",
      );
    }
  });

  test("the image's own width and max-width both count", async () => {
    const doc: any = {
      attributes: { src: "/images/hero.png" },
      style: { maxWidth: "40rem", width: "300px" },
      tagName: "img",
    };
    await transformImageNodes(doc, defaultConfig, TMP, cache());
    expect(sourcesOf(doc)[0].attributes.sizes).toBe("(max-width: 300px) 100vw, 300px");
  });

  test("an ancestor narrower than both of a node's lengths still wins", async () => {
    const doc: any = {
      children: [imgIn({ maxWidth: "960px", width: "320px" })],
      style: { maxWidth: "240px" },
      tagName: "div",
    };
    await transformImageNodes(doc, defaultConfig, TMP, cache());
    const [wrapper] = doc.children;
    expect(sourcesOf(wrapper.children[0])[0].attributes.sizes).toBe(
      "(max-width: 240px) 100vw, 240px",
    );
  });

  test("a length inside a nested block is not read", async () => {
    const doc: any = imgIn({
      "@media (min-width: 1200px)": { maxWidth: "1200px" },
      maxWidth: "960px",
    });
    await transformImageNodes(doc, defaultConfig, TMP, cache());
    expect(sourcesOf(doc.children[0])[0].attributes.sizes).toBe("(max-width: 960px) 100vw, 960px");
  });

  test("no project default and no container leaves sizes off entirely", async () => {
    const doc: any = { attributes: { src: "/images/hero.png" }, tagName: "img" };
    const { sizes: _dropped, ...noSizes } = defaultConfig;
    /* SAFETY: site-build always fills `sizes`, so this config is one only a direct caller can
       build. transformImageNodes reads `config.sizes` solely as the last `??` fallback, so the
       absent member is exactly the "no project default" case under test. */
    await transformImageNodes(doc, noSizes as ImageConfig, TMP, cache());
    expect(sourcesOf(doc)[0].attributes.sizes).toBeUndefined();
  });
});

describe("image-transform — the innerHTML half matches the node half", () => {
  beforeEach(() => {
    setup();
    processImage.mockReset();
    processImage.mockResolvedValue(mockManifest);
  });
  afterEach(() => {
    teardown();
  });

  const cache = () => ({ entries: {}, version: 1 });
  const oneFormat = { ...defaultConfig, formats: ["avif"] };
  const count = (html: string, needle: string) => html.split(needle).length - 1;

  test("the node holding the innerHTML derives sizes", async () => {
    const doc: any = {
      innerHTML: '<p><img src="/images/hero.png" alt=""></p>',
      style: { maxWidth: "720px" },
      tagName: "div",
    };
    await transformImageNodes(doc, defaultConfig, TMP, cache());
    expect(count(doc.innerHTML, "<source ")).toBe(2);
    expect(count(doc.innerHTML, 'sizes="(max-width: 720px) 100vw, 720px"')).toBe(2);

    // An ancestor narrower than the holder bounds it, as it bounds a node image.
    const nested: any = {
      children: [{ innerHTML: '<img src="/images/hero.png">', tagName: "article" }],
      style: { width: "20rem" },
      tagName: "div",
    };
    await transformImageNodes(nested, oneFormat, TMP, cache());
    expect(nested.children[0].innerHTML).toContain('sizes="(max-width: 320px) 100vw, 320px"');
  });

  test("a sizes on the tag is kept and not duplicated", async () => {
    const html = '<img src="/images/hero.png" sizes="42px" alt="">';
    const single: any = { innerHTML: html, style: { maxWidth: "720px" }, tagName: "div" };
    await transformImageNodes(single, oneFormat, TMP, cache());
    expect(count(single.innerHTML, "sizes=")).toBe(1);
    expect(single.innerHTML).toContain('sizes="42px"');

    const wrapped: any = { innerHTML: html, style: { maxWidth: "720px" }, tagName: "div" };
    await transformImageNodes(wrapped, defaultConfig, TMP, cache());
    // Both sources carry the author's value, and the fallback <img> carries none.
    expect(count(wrapped.innerHTML, 'sizes="42px"')).toBe(2);
    expect(/<img[^>]*sizes=/.test(wrapped.innerHTML)).toBe(false);
    expect(wrapped.innerHTML).toContain('<img src="/images/hero.png" alt=""');
  });

  test("no project sizes and no container writes no sizes attribute", async () => {
    const { sizes: _dropped, ...noSizes } = defaultConfig;
    for (const config of [
      noSizes,
      { ...noSizes, formats: ["avif"] },
      { ...oneFormat, sizes: "" },
    ]) {
      const doc: any = { innerHTML: '<img src="/images/hero.png">', tagName: "div" };
      await transformImageNodes(doc, config, TMP, cache());
      expect(doc.innerHTML).toContain("srcset=");
      expect(doc.innerHTML).not.toContain("sizes=");
    }
  });

  test("the fallback src points at the largest png variant", async () => {
    const png = (width: number) => ({
      absolutePath: `/tmp/fake-${width}.png`,
      format: "png",
      outputPath: `/_optimized/hero-${width}-abc.png`,
      width,
    });
    processImage.mockResolvedValue({
      ...mockManifest,
      variants: [...mockManifest.variants, png(640), png(1200)],
    });
    const config = { ...defaultConfig, formats: ["avif", "webp", "png"] };
    const doc: any = {
      innerHTML: '<img class="hero" src="/images/hero.png" alt="Hero">',
      tagName: "div",
    };
    await transformImageNodes(doc, config, TMP, cache());
    expect(doc.innerHTML).toContain(
      '<img class="hero" src="/_optimized/hero-1200-abc.png" alt="Hero"',
    );
    expect(doc.innerHTML).not.toContain('src="/images/hero.png"');

    const bare: any = { innerHTML: '<img src="/images/hero.png">', tagName: "div" };
    await transformImageNodes(bare, { ...config, picture: false }, TMP, cache());
    expect(bare.innerHTML).toContain('<img src="/_optimized/hero-1200-abc.png" srcset=');
  });

  test("data-src is not read as the src", async () => {
    const doc: any = {
      innerHTML: '<img data-src="/images/missing.png" src="/images/hero.png">',
      tagName: "div",
    };
    await transformImageNodes(doc, oneFormat, TMP, cache());
    expect(processImage).toHaveBeenCalledTimes(1);
    expect(doc.innerHTML).toContain(' srcset="/_optimized/hero-640-abc.avif 640w');
    expect(doc.innerHTML).toContain('data-src="/images/missing.png"');
  });

  test("a data-srcset is not an authored srcset", async () => {
    const doc: any = {
      innerHTML: '<img src="/images/hero.png" data-srcset="x" data-width="9" data-height="9">',
      tagName: "div",
    };
    await transformImageNodes(doc, oneFormat, TMP, cache());
    expect(processImage).toHaveBeenCalledTimes(1);
    expect(doc.innerHTML).toContain(' srcset="/_optimized/hero-640-abc.avif 640w');
    // And `data-width` is not `width`: the intrinsic size is still written.
    expect(doc.innerHTML).toContain(' width="1200" height="800"');
  });
});

describe("image-transform — images a module renders later", () => {
  beforeEach(() => {
    setup();
    processImage.mockReset();
    processImage.mockResolvedValue(mockManifest);
  });
  afterEach(() => {
    teardown();
  });

  const lazyOnly = { ...defaultConfig, optimize: false };

  test("a repeater's map template is decided, as the whole children value or one child", async () => {
    const row = () => ({ attributes: { src: { $ref: "$map/item/src" } }, tagName: "img" });
    const whole: any = {
      children: { $prototype: "Array", items: [], map: row() },
      tagName: "ul",
    };
    await transformImageNodes(whole, lazyOnly, TMP, null);
    expect(whole.children.map.attributes).toMatchObject({ decoding: "async", loading: "lazy" });

    const among: any = {
      children: ["text", null, { $prototype: "Array", items: [], map: row() }],
      tagName: "ul",
    };
    await transformImageNodes(among, lazyOnly, TMP, null);
    expect(among.children[2].map.attributes.loading).toBe("lazy");
  });

  test("every $switch case is decided", async () => {
    const doc: any = {
      $switch: { $ref: "#/state/which" },
      cases: {
        a: { attributes: { src: "/a.png" }, tagName: "img" },
        b: { children: [{ attributes: { src: "/b.png" }, tagName: "img" }], tagName: "p" },
      },
      tagName: "div",
    };
    await transformImageNodes(doc, lazyOnly, TMP, null);
    expect(doc.cases.a.attributes.loading).toBe("lazy");
    expect(doc.cases.b.children[0].attributes.loading).toBe("lazy");
  });

  test("an image already inside a picture in innerHTML is not given a second one", async () => {
    const html =
      '<picture><source type="image/avif" srcset="/a.avif 640w"><img src="/images/hero.png"></picture>' +
      '<img src="/images/hero.png">';
    const doc: any = { innerHTML: html, tagName: "div" };
    await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });
    // The first keeps its own sources and gains only the loading attributes; the second is wrapped.
    expect(doc.innerHTML.split("<picture").length - 1).toBe(2);
    expect(doc.innerHTML).toContain(
      '<source type="image/avif" srcset="/a.avif 640w"><img src="/images/hero.png" decoding="async" loading="lazy"></picture>',
    );
  });
});

describe("image-transform — the <img> fallback src", () => {
  beforeEach(() => {
    setup();
  });
  afterEach(() => {
    teardown();
  });

  test("keeps the original when no universally decodable format was emitted", async () => {
    const doc: any = { attributes: { src: "/images/hero.png" }, tagName: "img" };
    await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });
    // Avif + webp only: a smaller image nobody can decode is not an improvement.
    expect(imgOf(doc).attributes.src).toBe("/images/hero.png");
  });

  test("points at the largest png/jpeg variant when one exists", async () => {
    const withPng = {
      ...mockManifest,
      variants: [
        ...mockManifest.variants,
        {
          absolutePath: "/tmp/fake-640.png",
          format: "png",
          outputPath: "/_optimized/hero-640-abc.png",
          width: 640,
        },
        {
          absolutePath: "/tmp/fake-1200.png",
          format: "png",
          outputPath: "/_optimized/hero-1200-abc.png",
          width: 1200,
        },
      ],
    };
    processImage.mockImplementationOnce(async () => withPng);

    const doc: any = { attributes: { src: "/images/hero.png" }, tagName: "img" };
    await transformImageNodes(doc, { ...defaultConfig, formats: ["avif", "webp", "png"] }, TMP, {
      entries: {},
      version: 1,
    });
    // The unresized original is a correct fallback and a terrible one — largest, not original.
    expect(imgOf(doc).attributes.src).toBe("/_optimized/hero-1200-abc.png");
    // Through the same encoding as the srcset, so a file name with a space is a valid URL here too.
    expect(variantUrl).toHaveBeenCalledWith("/_optimized/hero-1200-abc.png");
  });
});

describe("image-transform — PNG standing in for JPEG", () => {
  const png = (width: number) => ({
    absolutePath: `/tmp/fake-${width}.png`,
    format: "png",
    outputPath: `/_optimized/logo-${width}-abc.png`,
    width,
  });
  const avif = mockManifest.variants.filter((variant) => variant.format === "avif");
  const config = { ...defaultConfig, formats: ["avif", "jpeg"] };

  beforeEach(() => {
    setup();
  });
  afterEach(() => {
    teardown();
  });

  test("a transparent source asked for as JPEG is offered as the PNG that was written", async () => {
    processImage.mockImplementationOnce(async () => ({
      ...mockManifest,
      variants: [...avif, png(640), png(1200)],
    }));
    const doc: any = { attributes: { src: "/images/hero.png" }, tagName: "img" };
    await transformImageNodes(doc, config, TMP, { entries: {}, version: 1 });

    expect(doc.tagName).toBe("picture");
    expect(doc.children.map((child: any) => child.attributes.type ?? child.tagName)).toEqual([
      "image/avif",
      "image/png",
      "img",
    ]);
    expect(imgOf(doc).attributes.src).toBe("/_optimized/logo-1200-abc.png");
  });

  test("a PNG the project did not ask for stays out when JPEG was written too", async () => {
    const jpeg = { ...png(640), format: "jpeg", outputPath: "/_optimized/hero-640-abc.jpeg" };
    processImage.mockImplementationOnce(async () => ({
      ...mockManifest,
      variants: [...avif, jpeg, png(640)],
    }));
    const doc: any = { attributes: { src: "/images/hero.png" }, tagName: "img" };
    await transformImageNodes(doc, config, TMP, { entries: {}, version: 1 });

    expect(doc.children.map((child: any) => child.attributes.type ?? child.tagName)).toEqual([
      "image/avif",
      "image/jpeg",
      "img",
    ]);
    expect(imgOf(doc).attributes.src).toBe("/_optimized/hero-640-abc.jpeg");
  });
});

describe("image-transform — a picture's own focal point", () => {
  const jpegFocused = (x: number, y: number) =>
    embedXmp(
      Uint8Array.of(0xff, 0xd8, 0xff, 0xd9),
      "jpeg",
      writeMediaRecord(null, { alt: "", focus: { x, y }, tags: [] }),
    );
  const off = { ...defaultConfig, optimize: false };

  beforeEach(() => {
    setup();
    writeFileSync(join(TMP, "public/images/focused.jpg"), jpegFocused(0.25, 0.8));
    writeFileSync(join(TMP, "public/images/plain.jpg"), Uint8Array.of(0xff, 0xd8, 0xff, 0xd9));
  });
  afterEach(teardown);

  test("becomes the image's object-position, whether or not images are optimized", async () => {
    const doc: any = { attributes: { src: "/images/focused.jpg?v=1" }, tagName: "img" };
    await transformImageNodes(doc, off, TMP, null);
    expect(doc.style).toEqual({ objectPosition: "25% 80%" });
    // Read once per file state: a second build of the same bytes answers from memory.
    const again: any = {
      attributes: { src: "/images/focused.jpg" },
      style: { width: "100%" },
      tagName: "img",
    };
    await transformImageNodes(again, off, TMP, null);
    expect(again.style).toEqual({ objectPosition: "25% 80%", width: "100%" });
  });

  test("the author's own object-position, or a style that is not an object, wins", async () => {
    const own: any = {
      attributes: { src: "/images/focused.jpg" },
      style: { objectPosition: "top" },
      tagName: "img",
    };
    await transformImageNodes(own, off, TMP, null);
    expect(own.style).toEqual({ objectPosition: "top" });
    const text: any = {
      attributes: { src: "/images/focused.jpg" },
      style: "color: red",
      tagName: "img",
    };
    await transformImageNodes(text, off, TMP, null);
    expect(text.style).toBe("color: red");
  });

  test.each([
    ["a file with no focal point", "/images/plain.jpg"],
    ["a file whose bytes are not its format", "/images/hero.png"],
    ["a missing file", "/images/gone.jpg"],
    ["a format with no place for one", "/images/anim.gif"],
    ["a bound src", "${state.src}"],
    ["a remote src", "https://example.com/a.jpg"],
    ["an empty src", ""],
  ])("is nothing for %s", async (_label, src) => {
    const doc: any = { attributes: { src }, tagName: "img" };
    await transformImageNodes(doc, off, TMP, null);
    expect(doc.style).toBeUndefined();
  });
});

describe("resolveImagePath — an encoded reference", () => {
  beforeEach(setup);
  afterEach(teardown);

  test("names the file it decodes to", async () => {
    const { resolveImagePath } = await import("../src/site/image-transform.ts");
    writeFileSync(join(TMP, "public/images/my hero #1.png"), "fake-png-data");
    writeFileSync(join(TMP, "my hero #1.png"), "fake-png-data");
    expect(resolveImagePath("/images/my%20hero%20%231.png", TMP)).toBe(
      join(TMP, "public/images/my hero #1.png"),
    );
    expect(resolveImagePath("./my%20hero%20%231.png", TMP)).toBe(join(TMP, "my hero #1.png"));
  });

  test("a file whose name really holds the escape wins", async () => {
    const { resolveImagePath } = await import("../src/site/image-transform.ts");
    writeFileSync(join(TMP, "public/images/a%20b.png"), "fake-png-data");
    expect(resolveImagePath("/images/a%20b.png", TMP)).toBe(join(TMP, "public/images/a%20b.png"));
  });

  test("a malformed escape is left as written", async () => {
    const { resolveImagePath } = await import("../src/site/image-transform.ts");
    expect(resolveImagePath("/images/100%.png", TMP)).toBe(join(TMP, "public/images/100%.png"));
  });

  test("never decodes its way out of the directory", async () => {
    const { resolveImagePath } = await import("../src/site/image-transform.ts");
    writeFileSync(join(TMP, "secret.png"), "fake-png-data");
    expect(resolveImagePath("/%2e%2e/secret.png", TMP)).toBe(join(TMP, "public/%2e%2e/secret.png"));
  });
});

describe("transformImageNodes — an image its style sizes by height alone", () => {
  beforeAll(() => {
    setup();
    processImage.mockResolvedValue(mockManifest);
  });
  afterAll(() => {
    teardown();
  });

  const dims = async (style: Record<string, string>) => {
    const doc: any = { attributes: { src: "/images/hero.png" }, style, tagName: "img" };
    await transformImageNodes(doc, defaultConfig, TMP, { entries: {}, version: 1 });
    const img = doc.tagName === "picture" ? doc.children.at(-1) : doc;
    return img.attributes.width;
  };

  test("gets no written size, which would stand as its width", async () => {
    expect(await dims({ height: "40px" })).toBeUndefined();
    expect(await dims({ maxHeight: "40px" })).toBeUndefined();
  });

  test("still gets one when a width is declared, or the height is auto", async () => {
    expect(await dims({ height: "40px", width: "40px" })).toBe("1200");
    expect(await dims({ height: "auto" })).toBe("1200");
  });
});
