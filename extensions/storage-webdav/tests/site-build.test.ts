/**
 * A site whose media and posts are on a WebDAV server with no public address, built through the
 * real extensions (specs/storage.md §7, §8, §10.3): everything pages use is copied into the site,
 * sizes are kept on the server, and nothing in the output names it or the account.
 */

import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ImageRequest } from "@jxsuite/compiler-binding";
import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";
import { FakeDav, PASSWORD, USER } from "./fake-dav.ts";

const TMP = resolve(import.meta.dir, "__test-site-build__");

const original = { format: "jpeg", height: 1200, width: 1600 };
const encode = mock(async ({ formats, hashes, outDir, stem, widths }: ImageRequest) => {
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
let dav = new FakeDav();

function write(path: string, content: string | JsonObject) {
  const file = join(TMP, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, isString(content) ? content : JSON.stringify(content));
}

/** Everything this machine knows from earlier builds. */
function forget() {
  rmSync(join(TMP, ".cache"), { force: true, recursive: true });
  rmSync(join(TMP, "npm"), { force: true, recursive: true });
  encode.mockClear();
  dav.requests.length = 0;
}

beforeEach(async () => {
  await dav.stop();
  dav = new FakeDav();
  process.env.npm_config_cache = join(TMP, "npm");
  rmSync(TMP, { force: true, recursive: true });
  dav.put("photos/deck.jpg");
  dav.put("price list.pdf");
  dav.put("posts/hello.md", "# Hello\n\n![A deck](../photos/deck.jpg)\n");
  write(".dev.vars", `DAV_USER=${USER}\nDAV_PASSWORD=${PASSWORD}\n`);
  write("project.json", {
    build: { outDir: "./dist" },
    content: {
      posts: { format: "Markdown", source: "posts/", store: { $ref: "#/storage/media" } },
    },
    extensions: ["@jxsuite/parser", "@jxsuite/storage", "@jxsuite/storage-webdav"],
    images: { formats: ["avif", "jpeg"], widths: [320, 640] },
    name: "Server",
    storage: {
      media: {
        delivery: "site",
        passwordEnv: "DAV_PASSWORD",
        provider: "webdav",
        url: dav.url,
        usernameEnv: "DAV_USER",
      },
    },
  });
  write("pages/index.json", {
    children: [
      { attributes: { href: "/storage/media/price%20list.pdf" }, tagName: "a", textContent: "PDF" },
    ],
    tagName: "main",
  });
  write("pages/posts/[slug].json", {
    $paths: { contentType: "posts" },
    children: [{ children: "${state.post.$children}", tagName: "article" }],
    state: {
      post: { $prototype: "ContentEntry", contentType: "posts", id: { $ref: "#/$params/slug" } },
    },
    tagName: "main",
  });
});

afterAll(async () => {
  if (npmCache === undefined) {
    delete process.env.npm_config_cache;
  } else {
    process.env.npm_config_cache = npmCache;
  }
  await dav.stop();
  rmSync(TMP, { force: true, recursive: true });
});

const post = () => readFileSync(join(TMP, "dist/posts/hello/index.html"), "utf8");

test("pages, pictures and files are copied into the site, and name no server", async () => {
  const { errors } = await buildSite(TMP);
  expect(errors).toEqual([]);
  expect(post()).toMatch(/\/images\/_optimized\/deck-320-/);
  expect(readFileSync(join(TMP, "dist/storage/media/price list.pdf"), "utf8")).toContain("price");
  for (const dir of ["dist", ".cache", "npm"]) {
    for (const name of readdirSync(join(TMP, dir), { recursive: true })) {
      const file = join(TMP, dir, String(name));
      if (statSync(file).isFile()) {
        const text = readFileSync(file, "utf8");
        expect(text).not.toContain(PASSWORD);
        expect(text).not.toContain(dav.origin);
      }
    }
  }
});

test("sizes are kept on the server, and a fresh machine makes none and changes nothing", async () => {
  const first = await buildSite(TMP);
  expect(first.errors).toEqual([]);
  const html = post();
  const stored = [...dav.files.keys()].filter((path) => path.startsWith("/_jx/variants/"));
  expect(stored).toHaveLength(4);

  forget();
  const second = await buildSite(TMP);
  expect(second.errors).toEqual([]);
  expect(post()).toBe(html);
  expect(encode).not.toHaveBeenCalled();
  expect(new Set(dav.methods())).toEqual(new Set(["GET", "PROPFIND"]));
});
