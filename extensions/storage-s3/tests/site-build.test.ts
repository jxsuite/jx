/**
 * A site whose media is in a bucket, built through the real extension (specs/storage.md §7). The
 * image encoder is replaced by a double, so what is proven here is what a build asks of S3.
 */

import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";
import { FakeS3 } from "./fake-s3.ts";

const TMP = resolve(import.meta.dir, "__test-site-build__");
const SECRET = "a-secret-that-stays-here";

interface EncodeRequest {
  formats: string[];
  hashes: Record<string, string>;
  outDir: string;
  stem: string;
  widths: number[];
}

const original = { format: "jpeg", height: 1200, width: 1600 };
const encode = mock(async ({ formats, hashes, outDir, stem, widths }: EncodeRequest) => {
  mkdirSync(outDir, { recursive: true });
  const variants = widths.flatMap((width) =>
    formats.map((format) => {
      const fileName = `${stem}-${width}-${hashes[format]}.${format}`;
      writeFileSync(join(outDir, fileName), `${format} at ${width}`);
      return { fileName, format, width };
    }),
  );
  return await Promise.resolve({ original, variants });
});
void mock.module("@jxsuite/compiler-binding", () => ({
  DEFAULT_IMAGE_QUALITY: { avif: 65, jpeg: 80 },
  imageMetadata: () => Promise.resolve(original),
  processImage: encode,
}));

const { buildSite } = await import("@jxsuite/compiler/site");
const npmCache = process.env.npm_config_cache;
let s3 = new FakeS3();

function write(path: string, content: string | JsonObject) {
  const file = join(TMP, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, isString(content) ? content : JSON.stringify(content));
}

function project(media: JsonObject, content: JsonObject = {}) {
  write("project.json", {
    build: { outDir: "./dist" },
    content,
    extensions: ["@jxsuite/parser", "@jxsuite/storage", "@jxsuite/storage-s3"],
    images: { formats: ["avif", "jpeg"], widths: [320, 640] },
    name: "Bucket",
    storage: {
      media: {
        accessKeyIdEnv: "S3_KEY_ID",
        bucket: "acme",
        endpoint: s3.endpoint,
        prefix: "site",
        provider: "s3",
        secretAccessKeyEnv: "S3_SECRET",
        ...media,
      },
    },
  });
}

const page = () => readFileSync(join(TMP, "dist/index.html"), "utf8");
/** Whether a request asks for all of a file, and not for the part a focal point would be in. */
const readsWhole = ({ headers, method }: FakeS3["requests"][number]) =>
  method === "GET" && !headers.some(([name]) => name === "range");
const originalsRead = () =>
  s3.requests.filter((request) => readsWhole(request) && request.path.endsWith("/deck.jpg"));

/** Everything this machine knows from earlier builds. */
function forget() {
  rmSync(join(TMP, ".cache"), { force: true, recursive: true });
  rmSync(join(TMP, "npm"), { force: true, recursive: true });
  encode.mockClear();
  s3.requests.length = 0;
}

beforeEach(async () => {
  await s3.stop();
  s3 = new FakeS3();
  process.env.npm_config_cache = join(TMP, "npm");
  rmSync(TMP, { force: true, recursive: true });
  write(".dev.vars", `S3_KEY_ID=AKIDEXAMPLE\nS3_SECRET=${SECRET}\n`);
  write("pages/index.json", {
    children: [
      { attributes: { alt: "A deck", src: "/storage/media/spring/deck.jpg" }, tagName: "img" },
      { attributes: { href: "/storage/media/price%20list.pdf" }, tagName: "a", textContent: "PDF" },
    ],
    tagName: "main",
  });
  s3.put("site/spring/deck.jpg");
  s3.put("site/price list.pdf");
});

afterAll(async () => {
  if (npmCache === undefined) {
    delete process.env.npm_config_cache;
  } else {
    process.env.npm_config_cache = npmCache;
  }
  await s3.stop();
  rmSync(TMP, { force: true, recursive: true });
});

test("served from the bucket: sizes are stored once, and a fresh machine reads no original", async () => {
  project({ publicUrl: "https://media.example" });
  const first = await buildSite(TMP);
  expect(first.errors).toEqual([]);
  const html = page();
  expect(html).toMatch(
    /https:\/\/media\.example\/_jx\/variants\/[0-9a-f]{24}-1600x1200\/deck-320-[0-9a-f]{8}\.avif 320w/,
  );
  expect(html).toMatch(/href="https:\/\/media\.example\/price%20list\.pdf\?v=[0-9a-f]{32}"/);
  expect(html).toContain('<link href="https://media.example" rel="preconnect">');
  const stored = [...s3.objects].filter(([key]) => key.startsWith("site/_jx/variants/"));
  expect(stored).toHaveLength(4);
  for (const [, { cacheControl }] of stored) {
    expect(cacheControl).toContain("immutable");
  }

  forget();
  const second = await buildSite(TMP);
  expect(second.errors).toEqual([]);
  expect(page()).toBe(html);
  expect(encode).not.toHaveBeenCalled();
  // A listing is a GET of the bucket itself.
  const transfers = s3.requests.filter(
    (request) => request.method === "PUT" || (readsWhole(request) && request.path !== "/acme"),
  );
  expect(transfers).toEqual([]);
});

test("copied into the site, with no document edited", async () => {
  project({ delivery: "site" });
  const first = await buildSite(TMP);
  expect(first.errors).toEqual([]);
  const html = page();
  const [size] = /\/images\/_optimized\/deck-320-[^ ]+\.avif/.exec(html) ?? [];
  const copy = join(TMP, "dist", String(size));
  expect(readFileSync(copy, "utf8")).toBe("avif at 320");
  expect(readFileSync(join(TMP, "dist/storage/media/price list.pdf"), "utf8")).toContain("price");
  expect(html).not.toContain("preconnect");

  forget();
  await buildSite(TMP);
  expect(page()).toBe(html);
  expect(originalsRead()).toEqual([]);
});

const inBucket = { $ref: "#/storage/media" };
const content = {
  posts: { format: "Markdown", source: "posts/", store: inBucket },
  projects: { format: "MediaFolders", source: "projects/", store: inBucket },
};

test("pages come from documents and photo folders in the bucket", async () => {
  project({ publicUrl: "https://media.example" }, content);
  const entry = (contentType: string) => ({
    $prototype: "ContentEntry",
    contentType,
    id: { $ref: "#/$params/slug" },
  });
  write("pages/projects/[slug].json", {
    $paths: { contentType: "projects" },
    children: [
      { tagName: "h1", textContent: "${state.project.data.name}" },
      { attributes: { alt: "", src: "${state.project.data.cover}" }, tagName: "img" },
    ],
    state: { project: entry("projects") },
    tagName: "main",
  });
  write("pages/posts/[slug].json", {
    $paths: { contentType: "posts" },
    children: [{ children: "${state.post.$children}", tagName: "article" }],
    state: { post: entry("posts") },
    tagName: "main",
  });
  s3.put("site/projects/Smith Kitchen/1.jpg");
  s3.put("site/projects/Smith Kitchen/cover.jpg");
  s3.put("site/projects/Jones Deck/a.jpg");
  s3.put("site/posts/hello.md", "# Hello\n\n![A deck](../spring/deck.jpg)\n");

  const { errors } = await buildSite(TMP);
  expect(errors).toEqual([]);
  const read = (path: string) => readFileSync(join(TMP, "dist", path, "index.html"), "utf8");
  const kitchen = read("projects/smith-kitchen");
  expect(kitchen).toContain("Smith Kitchen</h1>");
  expect(kitchen).toMatch(/https:\/\/media\.example\/_jx\/[^ ]+\/cover-320-/);
  expect(read("projects/jones-deck")).toMatch(/\/a-320-/);
  expect(read("posts/hello")).toMatch(/https:\/\/media\.example\/_jx\/[^ ]+\/deck-320-/);
});

test("text from the bucket is text in the page, whatever it looks like", async () => {
  project({ publicUrl: "https://media.example" }, { projects: content.projects });
  const bold = "</script></title></style><b data-from='store'>";
  const run = "${globalThis.fromStore = 'ran'}";
  s3.put(`site/projects/Deck <b>${run}/1 "<b> ${run}.jpg`);
  s3.put(`site/projects/Deck <b>${run}/index.md`, `---\ndescription: "${bold}${run}"\n---\n`);
  const text = "${state.project.data.description}";
  write("components/store-text.json", {
    children: [
      { tagName: "p", textContent: "${state.label}" },
      { onclick: { $ref: "#/state/grow" }, tagName: "button", textContent: "${state.count}" },
    ],
    state: {
      count: 0,
      grow: { $prototype: "Function", body: "state.count += 1" },
      label: "",
    },
    tagName: "store-text",
  });
  write("components/store-label.json", {
    children: ["${state.label}", { tagName: "b", textContent: "${state.label}" }],
    state: { label: "" },
    tagName: "store-label",
  });
  write("pages/projects/[slug].json", {
    $elements: [
      { $ref: "../../components/store-text.json" },
      { $ref: "../../components/store-label.json" },
    ],
    $head: [
      { attributes: { content: text, name: "description" }, tagName: "meta" },
      {
        attributes: { type: "application/ld+json" },
        tagName: "script",
        textContent: { description: text },
      },
    ],
    $paths: { contentType: "projects" },
    children: [
      { tagName: "h1", textContent: "${state.project.data.name}" },
      { attributes: { title: text }, children: [text], tagName: "p" },
      { $props: { label: text }, tagName: "store-text" },
      { $props: { label: { $ref: "#/state/project/data/description" } }, tagName: "store-text" },
      { $props: { label: text }, tagName: "store-label" },
      { $props: { label: { $ref: "#/state/project/data/description" } }, tagName: "store-label" },
      { style: { content: text }, tagName: "i" },
      {
        $prototype: "Array",
        items: { $ref: "#/state/project/data/photos" },
        map: {
          children: [
            { attributes: { alt: "${$map.item.name}", src: "${$map.item.src}" }, tagName: "img" },
            "${$map.item.name}",
            { $props: { label: "${$map.item.name}" }, tagName: "store-label" },
          ],
          style: { "--photo": "${$map.item.name}" },
          tagName: "figure",
        },
      },
    ],
    state: {
      project: {
        $prototype: "ContentEntry",
        contentType: "projects",
        id: { $ref: "#/$params/slug" },
      },
    },
    tagName: "main",
    title: text,
  });
  const { errors } = await buildSite(TMP);
  expect(errors).toEqual([]);
  const [slug = ""] = readdirSync(join(TMP, "dist/projects"));
  const html = readFileSync(join(TMP, "dist/projects", slug, "index.html"), "utf8");
  expect(globalThis).not.toHaveProperty("fromStore");
  expect(html).toContain("&lt;b data-from=");
  // A script's and a style's text is not markup, and neither is ended early.
  const markup = html.replaceAll(/<(script|style)\b[\s\S]*?<\/\1>/g, "");
  expect(markup).not.toContain("<b data-from");
  expect(markup).not.toContain("</style");
});

test("content that cannot be read fails the build rather than leaving its pages out", async () => {
  project({ publicUrl: "https://media.example" }, content);
  s3.answers.push(...Array.from({ length: 20 }, () => new Response("", { status: 403 })));
  let said = "";
  try {
    await buildSite(TMP);
  } catch (error) {
    said = String(error);
  }
  expect(said).toContain('Content type "posts": cannot load "posts" in store "media"');
  expect(said).not.toContain(SECRET);
});

test("a bucket that cannot be reached fails the build", async () => {
  project({ publicUrl: "https://media.example" });
  const refusals = Array.from({ length: 20 }, () => new Response("", { status: 403 }));
  s3.answers.push(...refusals);
  const { errors } = await buildSite(TMP);
  const said = errors.join("\n");
  expect(said).toContain('Store "media"');
  expect(said).not.toContain(SECRET);
});

test("no secret reaches the output or the cache", async () => {
  project({ publicUrl: "https://media.example" });
  await buildSite(TMP);
  for (const dir of ["dist", ".cache", "npm"]) {
    for (const name of readdirSync(join(TMP, dir), { recursive: true })) {
      const file = join(TMP, dir, String(name));
      if (statSync(file).isFile()) {
        const text = readFileSync(file, "utf8");
        expect(text).not.toContain(SECRET);
        expect(text).not.toContain("AKIDEXAMPLE");
      }
    }
  }
});
