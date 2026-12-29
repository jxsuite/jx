/**
 * A site whose photos are in a Drive folder, built through the real extensions (specs/storage.md
 * §7, §8, §10.2): a page for each photo folder, everything copied into the site, and nothing in the
 * output that names Google or the account.
 */

import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ImageRequest } from "@jxsuite/compiler-binding";
import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";
import { FOLDER } from "../src/client.ts";
import { EMAIL, FakeDrive, KEY_FILE } from "./fake-drive.ts";
import type { FakeOptions } from "./fake-drive.ts";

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
let drive: FakeDrive | null = null;

function write(path: string, content: string | JsonObject) {
  const file = join(TMP, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, isString(content) ? content : JSON.stringify(content));
}

/** The photo library, and the site that shows it. */
function library(options: FakeOptions): FakeDrive {
  drive?.stop();
  drive = new FakeDrive(options);
  const smith = drive.add({
    description: "Walnut cabinets",
    id: `smith-${drive.folder}`,
    mimeType: FOLDER,
    name: "Smith Kitchen",
    parents: [drive.folder],
  });
  drive.add({ mimeType: "image/jpeg", name: "island.jpg", parents: [smith] }, "island");
  drive.add({ mimeType: "image/jpeg", name: "Featured.jpg", parents: [smith] }, "featured");
  drive.add({ mimeType: FOLDER, name: "Nothing yet", parents: [drive.folder] });
  write("project.json", {
    build: { outDir: "./dist" },
    content: {
      projects: {
        format: "MediaFolders",
        idField: "sourceId",
        store: { $ref: "#/storage/photos" },
        where: { cover: { $exists: true } },
      },
    },
    extensions: ["@jxsuite/parser", "@jxsuite/storage", "@jxsuite/storage-drive"],
    images: { formats: ["avif", "jpeg"], widths: [320, 640] },
    name: "Library",
    storage: {
      photos: { folder: drive.folder, provider: "drive", serviceAccountKeyEnv: "DRIVE_KEY" },
    },
  });
  return drive;
}

/** Everything this machine knows from earlier builds. */
function forget() {
  rmSync(join(TMP, ".cache"), { force: true, recursive: true });
  rmSync(join(TMP, "npm"), { force: true, recursive: true });
  encode.mockClear();
}

beforeEach(() => {
  process.env.npm_config_cache = join(TMP, "npm");
  rmSync(TMP, { force: true, recursive: true });
  write(".dev.vars", `DRIVE_KEY=${KEY_FILE}\n`);
  write("pages/projects/[slug].json", {
    $paths: { contentType: "projects" },
    children: [
      { tagName: "h1", textContent: "${state.project.data.name}" },
      { tagName: "p", textContent: "${state.project.data.description}" },
      { attributes: { alt: "", src: "${state.project.data.cover}" }, tagName: "img" },
    ],
    state: {
      project: {
        $prototype: "ContentEntry",
        contentType: "projects",
        id: { $ref: "#/$params/slug" },
      },
    },
    tagName: "main",
  });
});

afterAll(() => {
  if (npmCache === undefined) {
    delete process.env.npm_config_cache;
  } else {
    process.env.npm_config_cache = npmCache;
  }
  drive?.stop();
  rmSync(TMP, { force: true, recursive: true });
});

const pageOf = ({ folder }: FakeDrive) =>
  readFileSync(join(TMP, `dist/projects/smith-${folder}/index.html`), "utf8");

test("a personal folder: a page for each photo folder, with sizes made in the site", async () => {
  const personal = library({ personal: true });
  const { errors } = await buildSite(TMP);
  expect(errors).toEqual([]);
  const html = pageOf(personal);
  expect(html).toContain("Smith Kitchen</h1>");
  expect(html).toContain("Walnut cabinets");
  expect(html).toMatch(/\/images\/_optimized\/[Ff]eatured-320-/);
  expect(readdirSync(join(TMP, "dist/projects"))).toEqual([`smith-${personal.folder}`]);
  expect(personal.names()).not.toContain("_jx");
  for (const dir of ["dist", ".cache", "npm"]) {
    for (const name of readdirSync(join(TMP, dir), { recursive: true })) {
      const file = join(TMP, dir, String(name));
      if (statSync(file).isFile()) {
        const text = readFileSync(file, "utf8");
        expect(text).not.toContain("PRIVATE KEY");
        expect(text).not.toContain(EMAIL);
        expect(text).not.toContain("googleapis");
      }
    }
  }
});

test("a Shared Drive keeps the sizes, and a fresh machine makes none and reads no original", async () => {
  const shared = library({});
  const first = await buildSite(TMP);
  expect(first.errors).toEqual([]);
  expect(encode).toHaveBeenCalled();
  expect(shared.names()).toContain("_jx");
  const html = pageOf(shared);

  forget();
  shared.requests.length = 0;
  const second = await buildSite(TMP);
  expect(second.errors).toEqual([]);
  expect(pageOf(shared)).toBe(html);
  expect(encode).not.toHaveBeenCalled();
  const changes = shared.requests.filter(
    ({ method, url }) => method !== "GET" && url.pathname !== "/token",
  );
  expect(changes).toEqual([]);
});
