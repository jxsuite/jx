/**
 * An external store as an editing host serves it (specs/storage.md §9): folders over
 * `/__studio/storage/list`, and bytes at the store's site URLs from both servers.
 *
 * The store is a local extension's, in a directory beside the project, because core reaches a store
 * only through a project's registry.
 */

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";
import { createProjectServer } from "../src/project-server.ts";
import type { ProjectServerHandle } from "../src/project-server.ts";
import { projectStores } from "../src/resolve.ts";
import { createDevServer } from "../src/server.ts";
import { handleStorageApi, listMediaStore, serveStoreFile } from "../src/storage-api.ts";

const TMP = resolve(import.meta.dir, "__test-storage-api__");
const PROJECT = join(TMP, "project");

function write(path: string, content: string | JsonObject) {
  const file = join(TMP, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, isString(content) ? content : JSON.stringify(content));
}

/** A store over a directory: `sizes/<name>` holds an image's one stored size. */
const STORE = `
import { existsSync } from "node:fs";
import { join } from "node:path";
import { StoreError } from "@jxsuite/schema/asset-store";
const FILES = ${JSON.stringify(join(TMP, "bucket"))};
const file = (path, revision = "r1") => ({ modified: "", path, revision, size: 3, type: "file" });
export class Shelf {
  static stores(section, { env }) {
    return Object.entries(section).map(([name, def]) => ({
      name,
      list: async (dir, cursor) => {
        if (def.broken) throw new StoreError(def.broken, "The bucket refused the key.");
        if (def.crash) throw new Error("out of memory");
        if (dir === "photos" && cursor === undefined)
          return { cursor: "2", entries: [file("photos/a.jpg")] };
        if (dir === "photos") return { entries: [file("photos/page-" + cursor + ".jpg")] };
        return { entries: [{ ...file("photos"), type: "directory" }, file(env.SHELF_NOTE)] };
      },
      stat: async (path) => {
        if (def.broken) throw new StoreError(def.broken, "The bucket refused the key.");
        if (path === "photos") return { ...file(path), type: "directory" };
        if (path === "vanished.jpg") return file(path);
        return existsSync(join(FILES, path)) ? file(path) : null;
      },
      materialize: async (entry) => join(FILES, entry.path),
      derived: {
        find: async ({ path }) =>
          path === "photos/a.jpg"
            ? { height: 9, width: 9, variants: [{ path: "large.webp", width: 640 }, { path: "small.webp", width: 320 }] }
            : null,
        materialize: async ({ path }) => join(FILES, "sizes", path),
      },
    }));
  }
}
`;

let project: ProjectServerHandle;
let dev: Awaited<ReturnType<typeof createDevServer>>;

beforeAll(async () => {
  rmSync(TMP, { force: true, recursive: true });
  write("project/project.json", {
    extensions: ["./shelf"],
    name: "Shelves",
    storage: {
      crash: { crash: true },
      denied: { broken: "denied" },
      media: {},
    },
  });
  write("project/.dev.vars", "SHELF_NOTE=note.txt\n");
  write("project/public/storage/other/own.txt", "the project's own");
  write("project/shelf/jx-extension.json", {
    classes: { Shelf: "./Shelf.class.json" },
    name: "shelf",
  });
  write("project/shelf/Shelf.class.json", {
    $defs: { methods: { stores: { identifier: "stores", role: "stores", scope: "static" } } },
    $implementation: "./shelf.js",
    $prototype: "Class",
    project: { key: "storage" },
    title: "Shelf",
  });
  write("project/shelf/shelf.js", STORE);
  write("bucket/photos/a.jpg", "original");
  write("bucket/price list.pdf", "pdf");
  write("bucket/logo.svg", "<svg/>");
  write("bucket/sizes/small.webp", "small");
  write("bucket/sizes/large.webp", "large");
  write("studio/index.html", "");
  const session = { handlers: {}, projectRoot: PROJECT };
  project = await createProjectServer({
    resolveSession: () => session,
    studioDir: join(TMP, "studio"),
  });
  dev = await createDevServer({ builds: [], port: 0, root: TMP, studio: true, watch: false });
  const activated = await fetch(new URL("/__studio/activate", dev.url), {
    body: JSON.stringify({ root: "project" }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  expect(activated.ok).toBe(true);
});

afterAll(() => {
  project.stop();
  void dev.stop(true);
  rmSync(TMP, { force: true, recursive: true });
});

const served = (path: string) => serveStoreFile(new URL(path, "http://localhost"), PROJECT);

test("both servers answer a store's file at its site URL", async () => {
  for (const base of [project.url, dev.url]) {
    const res = await fetch(new URL("/storage/media/price%20list.pdf", base));
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(await res.text()).toBe("pdf");
  }
});

test("a thumbnail is the smallest stored size, kept for as long as the revision stands", async () => {
  const current = await served("/storage/media/photos/a.jpg?thumb=r1");
  expect(await current?.text()).toBe("small");
  expect(current?.headers.get("content-type")).toBe("image/webp");
  expect(current?.headers.get("cache-control")).toContain("immutable");

  const older = await served("/storage/media/photos/a.jpg?thumb=r0");
  expect(await older?.text()).toBe("small");
  expect(older?.headers.get("cache-control")).toBe("no-cache");

  const whole = await served("/storage/media/photos/a.jpg");
  expect(await whole?.text()).toBe("original");
  // No stored size: the original stands in, and is asked for again in case one is made.
  const unsized = await served("/storage/media/logo.svg?thumb=r1");
  expect(await unsized?.text()).toBe("<svg/>");
  expect(unsized?.headers.get("cache-control")).toBe("no-cache");
});

test("a drawing or page from a store runs no script on the editor's origin", async () => {
  const drawing = await served("/storage/media/logo.svg");
  expect(drawing?.headers.get("content-security-policy")).toBe("sandbox");
  expect(drawing?.headers.get("x-content-type-options")).toBe("nosniff");
  const photo = await served("/storage/media/photos/a.jpg");
  expect(photo?.headers.get("content-security-policy")).toBeNull();
});

test("what cannot be served says why", async () => {
  const statuses: Record<string, number | undefined> = {};
  for (const path of [
    "/storage/media/none.jpg",
    "/storage/media/photos",
    "/storage/media/vanished.jpg",
    "/storage/denied/a.jpg",
  ]) {
    const res = await served(path);
    statuses[path] = res?.status;
  }
  expect(statuses).toEqual({
    "/storage/denied/a.jpg": 502,
    "/storage/media/none.jpg": 404,
    "/storage/media/photos": 404,
    "/storage/media/vanished.jpg": 500,
  });
});

test("a URL that names no declared store is left to the project's own files", async () => {
  expect(await served("/images/a.jpg")).toBeNull();
  expect(await served("/storage/other/own.txt")).toBeNull();
  const own = await fetch(new URL("/storage/other/own.txt", project.url));
  expect(await own.text()).toBe("the project's own");
  expect(await projectStores(TMP)).toEqual({ errors: [], stores: [] });
});

/** Ask the list route, as Studio does. */
async function listed(query: string) {
  const res = await fetch(new URL(`/__studio/storage/list?dir=project&${query}`, dev.url));
  return { body: await res.json(), status: res.status };
}

test("the list route pages a folder", async () => {
  const root = await listed("store=media");
  // The credentials are the project's own `.dev.vars`, read on each ask.
  expect(root.body.entries.map(({ path }: { path: string }) => path)).toEqual([
    "photos",
    "note.txt",
  ]);
  const first = await listed("store=media&folder=photos");
  expect(first.body.cursor).toBe("2");
  const second = await listed("store=media&folder=photos&cursor=2");
  expect(second.body.entries[0].path).toBe("photos/page-2.jpg");
  expect(second.body.cursor).toBeUndefined();
  expect(await listMediaStore(PROJECT, { dir: "photos", store: "media" })).toEqual(first.body);
});

test("the list route refuses with the store's own reason", async () => {
  const unnamed = await listed("");
  expect(unnamed.status).toBe(400);
  const undeclared = await listed("store=nowhere");
  expect(undeclared.status).toBe(400);
  expect(undeclared.body.detail).toContain('no usable store named "nowhere"');
  const denied = await listed("store=denied");
  expect(denied.status).toBe(502);
  expect(denied.body.detail).toBe("The bucket refused the key.");
  const crashed = await listed("store=crash");
  expect(crashed.status).toBe(500);
  const outside = new URL("http://localhost/__studio/storage/list?store=media&dir=../..");
  const escaped = await handleStorageApi(new Request(outside), outside, PROJECT);
  expect(escaped?.status).toBe(400);
});

test("other paths and methods are not this module's", async () => {
  const url = new URL("http://localhost/__studio/storage/list");
  expect(await handleStorageApi(new Request(url, { method: "POST" }), url, PROJECT)).toBeNull();
  const other = new URL("http://localhost/__studio/files");
  expect(await handleStorageApi(new Request(other), other, PROJECT)).toBeNull();
});
