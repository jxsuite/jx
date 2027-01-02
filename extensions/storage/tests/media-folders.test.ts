/** `MediaFolders` over a store in memory (specs/storage.md §8.2). */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FormatLoadOptions } from "@jxsuite/schema/format-registry";
import type { ContentLoaderEntry } from "@jxsuite/schema/types";
import { MediaFolders } from "../src/MediaFolders.class.jxn";
import type { StoreEntry } from "../src/provider.ts";
import { ProviderStore } from "../src/store.ts";
import { MemoryBackend } from "./memory-provider.ts";

/** A service that says more about its folders and files than their names. */
class DescribedBackend extends MemoryBackend {
  readonly notes = new Map<string, Partial<StoreEntry>>();

  override async list(dir: string, cursor?: string) {
    const page = await super.list(dir, cursor);
    const entries = page.entries.map((entry) => ({ ...entry, ...this.notes.get(entry.path) }));
    return { ...page, entries };
  }
}

let root: string;
let backend: DescribedBackend;
let store: ProviderStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "jx-media-folders-"));
  backend = new DescribedBackend({ pageSize: 2 });
  store = new ProviderStore(
    {
      delivery: "store",
      name: "media",
      publicUrl: "https://media.example.com",
      uploads: false,
      variants: "add",
    },
    root,
    () => backend,
  );
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

async function put(...paths: string[]) {
  for (const path of paths) {
    await backend.write(path, new Blob([path]), {});
  }
}

const load = (source: string, options: Partial<FormatLoadOptions> = {}) =>
  MediaFolders.load(source, { store, ...options });

const index =
  (document: Partial<ContentLoaderEntry>): FormatLoadOptions["loadDocument"] =>
  () =>
    Promise.resolve({ body: null, data: {}, id: "index", ...document });

test("each folder is an entry, with its photos in the order a person counts them", async () => {
  await put(
    "projects/Smith Kitchen/photo 10.jpg",
    "projects/Smith Kitchen/photo 2.JPG",
    "projects/Smith Kitchen/notes.txt",
    "projects/Smith Kitchen/raw/deep.jpg",
    "projects/Zoë's Déjà Vu!/a.webp",
    "projects/loose.jpg",
    "elsewhere/x.jpg",
  );
  const entries = await load("projects");
  expect(entries.map(({ data, id }) => [id, data.name, data.order])).toEqual([
    ["smith-kitchen", "Smith Kitchen", 0],
    ["zoe-s-deja-vu", "Zoë's Déjà Vu!", 1],
  ]);
  expect(entries[0]?.data.photos).toEqual([
    { name: "photo 2", src: "/storage/media/projects/Smith%20Kitchen/photo%202.JPG" },
    { name: "photo 10", src: "/storage/media/projects/Smith%20Kitchen/photo%2010.jpg" },
  ]);
  expect(entries[0]?.data.cover).toBe("/storage/media/projects/Smith%20Kitchen/photo%202.JPG");
  expect(entries[0]?._meta?.mtime).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
});

test("a picture named for it is the cover", async () => {
  await put("a/1.jpg", "a/Cover.png", "b/1.jpg", "b/featured.jpg");
  const entries = await load("");
  expect(entries.map(({ data }) => data.cover)).toEqual([
    "/storage/media/a/Cover.png",
    "/storage/media/b/featured.jpg",
  ]);
});

test("what the service says of a folder and a file is kept, a type before a name", async () => {
  await put("a/no-extension", "a/video.jpg", "b/x.jpg");
  backend.notes.set("a", { description: " A deck. ", sourceId: "folder-1" });
  backend.notes.set("a/no-extension", { description: "Cedar", mediaType: "image/jpeg" });
  backend.notes.set("a/video.jpg", { mediaType: "video/mp4" });
  backend.notes.set("b/x.jpg", { description: "  " });
  const [a, b] = await load("");
  expect(a?.data).toEqual({
    cover: "/storage/media/a/no-extension",
    description: "A deck.",
    name: "a",
    order: 0,
    photos: [{ description: "Cedar", name: "no-extension", src: "/storage/media/a/no-extension" }],
    sourceId: "folder-1",
  });
  expect(b?.data).toEqual({
    cover: "/storage/media/b/x.jpg",
    name: "b",
    order: 1,
    photos: [{ name: "x", src: "/storage/media/b/x.jpg" }],
  });
});

test("a folder with no photo has no cover, and one whose name has no letter still has an id", async () => {
  await put("!!!/notes.txt");
  backend.notes.set("!!!/notes.txt", { modified: "" });
  expect(await load("")).toEqual([
    { body: null, data: { name: "!!!", order: 0, photos: [] }, id: "folder-0" },
  ]);
});

test("index.md gives a body and has the last word on every field", async () => {
  await put("a/1.jpg", "a/2 b.jpg", "a/Index.md");
  const asked: string[] = [];
  const [entry] = await load("", {
    loadDocument: async (file) => {
      asked.push(file.path);
      return await Promise.resolve({
        $children: ["Body"],
        _meta: { wordCount: 1 },
        body: "Body",
        data: {
          cover: "./2 b.jpg",
          description: "Ours",
          photos: ["2%20b.jpg", { name: "One", src: "1.jpg" }, 7, "100%.jpg", "gone.jpg"],
        },
        id: "index",
      });
    },
  });
  expect(asked).toEqual(["a/Index.md"]);
  expect(entry?.id).toBe("a");
  expect(entry?.body).toBe("Body");
  expect(entry?.$children).toEqual(["Body"]);
  expect(entry?._meta?.wordCount).toBe(1);
  expect(entry?.data).toEqual({
    cover: "/storage/media/a/2%20b.jpg",
    description: "Ours",
    name: "a",
    order: 0,
    photos: [
      { name: "2%20b", src: "/storage/media/a/2%20b.jpg" },
      { name: "One", src: "/storage/media/a/1.jpg" },
      7,
      { name: "100%", src: "100%.jpg" },
      { name: "gone", src: "gone.jpg" },
    ],
  });
});

test("an index.md that sets nothing leaves the entry as it was", async () => {
  await put("a/1.jpg", "a/index.md");
  const [entry] = await load("", { loadDocument: index({ data: { cover: "../b.jpg" } }) });
  expect(entry?.data.cover).toBe("../b.jpg");
  expect(entry?.$children).toBeUndefined();
});

test("exclude hides folders and files", async () => {
  await put("in/a/1.jpg", "in/a/draft-2.jpg", "in/private/1.jpg");
  const excluded = (path: string) => path === "private" || path.includes("draft-");
  const entries = await load("in", { excluded });
  expect(entries.map(({ id }) => id)).toEqual(["a"]);
  expect(entries[0]?.data.photos).toHaveLength(1);
  expect(backend.calls).not.toContain("list in/private");
});

test("it reads nothing but a store", async () => {
  let message = "";
  try {
    await MediaFolders.load("projects", {});
  } catch (error) {
    message = String(error);
  }
  expect(message).toContain("reads an external store");
});
