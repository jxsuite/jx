/**
 * An external store as an editing host serves it (specs/storage.md §9): folders over
 * `/__studio/storage/list`, and bytes at the store's site URLs from both servers.
 *
 * The store is a local extension's, in a directory beside the project, because core reaches a store
 * only through a project's registry.
 */

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";
import { createProjectServer } from "../src/project-server.ts";
import type { ProjectServerHandle } from "../src/project-server.ts";
import { projectStores } from "../src/resolve.ts";
import { createDevServer } from "../src/server.ts";
import {
  handleStorageApi,
  listMediaStore,
  optimizeMediaStore,
  serveStoreFile,
  storeSizesMade,
} from "../src/storage-api.ts";

const TMP = resolve(import.meta.dir, "__test-storage-api__");
const PROJECT = join(TMP, "project");

function write(path: string, content: string | JsonObject) {
  const file = join(TMP, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, isString(content) ? content : JSON.stringify(content));
}

/** A store over a directory: `sizes/<name>` holds an image's one stored size. */
const STORE = `
import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { StoreError } from "@jxsuite/schema/asset-store";
const FILES = ${JSON.stringify(join(TMP, "bucket"))};
const file = (path, revision = "r1") => ({ modified: "", path, revision, size: 3, type: "file" });
export class Shelf {
  static stores(section, { env }) {
    return Object.entries(section).map(([name, def]) => ({
      name,
      delivery: "store",
      ...(def.maxWidth && { maxWidth: def.maxWidth }),
      variants: def.variants ?? "site",
      capabilities: async () => ({ copy: false, move: true, write: !def.readOnly }),
      write: async (path, body, { ifAbsent, mediaType }) => {
        if (def.readOnly) throw new StoreError("denied", "The key may not write.");
        if (ifAbsent && existsSync(join(FILES, path))) throw new StoreError("exists", "taken");
        await Bun.write(join(FILES, path), body);
        return { ...file(path, def.revision ?? "r2"), mediaType };
      },
      move: async (from, to) => {
        if (existsSync(join(FILES, to))) throw new StoreError("exists", "taken");
        renameSync(join(FILES, from), join(FILES, to));
        return file(to, "r2");
      },
      remove: async (path) => rmSync(join(FILES, path)),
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
      materialize: async (entry) => join(FILES, entry.path ?? entry),
      derived: {
        prune: async ({ dryRun }) => [dryRun ? "_jx/would-go" : "_jx/gone"],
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
      locked: { readOnly: true },
      media: { maxWidth: 2560 },
      replaced: { variants: "add" },
      sized: { revision: "r1", variants: "add" },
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

const OPTIONS = { formats: () => Promise.reject(new Error("no formats")) };
const bucket = (path: string) => join(TMP, "bucket", path);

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
  const escaped = await handleStorageApi(new Request(outside), outside, PROJECT, OPTIONS);
  expect(escaped?.status).toBe(400);
});

test("other paths and methods are not this module's", async () => {
  const url = new URL("http://localhost/__studio/storage/list");
  expect(
    await handleStorageApi(new Request(url, { method: "POST" }), url, PROJECT, OPTIONS),
  ).toBeNull();
  const other = new URL("http://localhost/__studio/files");
  expect(await handleStorageApi(new Request(other), other, PROJECT, OPTIONS)).toBeNull();
});

/** Ask one of the file routes, as Studio does. */
async function asked(path: string, init: RequestInit = {}) {
  return await fetch(new URL(`/__studio/storage/${path}`, dev.url), init);
}

test("the info route says what a store allows and how it is set up", async () => {
  const media = await asked("info?store=media");
  expect(await media.json()).toEqual({
    capabilities: { copy: false, move: true, write: true },
    delivery: "store",
    maxWidth: 2560,
  });
  const locked = await asked("info?store=locked");
  const info = await locked.json();
  expect(info.capabilities.write).toBe(false);
  expect(info).not.toHaveProperty("maxWidth");
});

test("a file is written, read back and removed; a name in use is kept when asked", async () => {
  const query = "file?store=media&path=new%2Fpier.jpg";
  const put = (url: string, body: string) => asked(url, { body, method: "PUT" });
  const first = await put(`${query}&new=1`, "pier");
  expect(await first.json()).toMatchObject({ path: "new/pier.jpg", revision: "r2" });
  const second = await put(`${query}&new=1`, "other");
  expect(second.status).toBe(409);
  expect(readFileSync(bucket("new/pier.jpg"), "utf8")).toBe("pier");
  await put(query, "over");
  const read = await asked(query);
  expect(await read.text()).toBe("over");
  // Bytes for the editor, never a page of its origin.
  expect(read.headers.get("content-type")).toBe("application/octet-stream");
  expect(read.headers.get("cache-control")).toBe("no-store");
  const removed = await asked(query, { method: "DELETE" });
  expect(removed.ok).toBe(true);
  expect(existsSync(bucket("new/pier.jpg"))).toBe(false);
  const gone = await asked(query);
  expect(gone.status).toBe(500);
});

test("a store is told a file's type by its name, whatever the request says", async () => {
  const typeOf = async (name: string) => {
    const headers = { "content-type": "text/html" };
    const query = `file?store=media&path=new%2F${name}`;
    const res = await asked(query, { body: "x", headers, method: "PUT" });
    const entry = await res.json();
    return entry.mediaType;
  };
  expect(await typeOf("plan.PDF")).toBe("application/pdf");
  expect(await typeOf("icon.svg")).toBe("image/svg+xml");
  expect(await typeOf("notes.md")).toStartWith("text/markdown");
  expect(await typeOf("data.unknown")).toBe("application/octet-stream");
});

test("a request with a member missing, or that the store refuses, says so", async () => {
  const pathless = await asked("file?store=media");
  expect(pathless.status).toBe(400);
  const refused = await asked("file?store=locked&path=a.jpg", { body: "x", method: "PUT" });
  expect(refused.status).toBe(502);
  const refusal = await refused.json();
  expect(refusal.detail).toBe("The key may not write.");
  for (const body of ["not json", JSON.stringify({ from: "a.jpg", store: "media" })]) {
    const res = await asked("move", { body, method: "POST" });
    expect(res.status).toBe(400);
  }
});

/** Rename a file of `media` over the route. */
async function moved(from: string, to: string) {
  return await asked("move", {
    body: JSON.stringify({ from, store: "media", to }),
    method: "POST",
  });
}

test("a rename moves the file and rewrites every reference to it", async () => {
  write("bucket/old name.jpg", "photo");
  write("project/pages/index.json", {
    children: [{ attributes: { src: "/storage/media/old%20name.jpg" }, tagName: "img" }],
    tagName: "main",
  });
  const res = await moved("old name.jpg", "pier (1).jpg");
  const report = await res.json();
  expect(report).toMatchObject({
    from: "storage/media/old name.jpg",
    ok: true,
    references: { filesChanged: 1, refsUpdated: 1 },
    to: "storage/media/pier (1).jpg",
  });
  expect(existsSync(bucket("pier (1).jpg"))).toBe(true);
  expect(readFileSync(join(PROJECT, "pages/index.json"), "utf8")).toContain(
    "/storage/media/pier%20%281%29.jpg",
  );
  const taken = await moved("pier (1).jpg", "logo.svg");
  expect(taken.status).toBe(409);
});

test("a rename stands when the references could not be read, and says so", async () => {
  write("bucket/b.jpg", "photo");
  const url = new URL("http://localhost/__studio/storage/move");
  const req = new Request(url, {
    body: JSON.stringify({ from: "b.jpg", store: "media", to: "c.jpg" }),
    method: "POST",
  });
  const res = await handleStorageApi(req, url, PROJECT, OPTIONS);
  expect(await res?.json()).toMatchObject({
    errors: [{ error: "no formats", path: "storage/media/c.jpg" }],
    ok: true,
  });
  expect(existsSync(bucket("c.jpg"))).toBe(true);
});

test("sizes that cannot be made are left to the build, and the file stays", async () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const put = (store: string) =>
      asked(`file?store=${store}&path=c.webp`, { body: "not a picture", method: "PUT" });
    // The double answers another revision when asked again, so a newer file has taken its place.
    await put("replaced");
    await storeSizesMade();
    expect(warned).not.toHaveBeenCalled();
    const added = await put("sized");
    expect(added.ok).toBe(true);
    await storeSizesMade();
    expect(String(warned.mock.calls[0]?.[0])).toContain(
      "The sizes of /storage/sized/c.webp were not made",
    );
  } finally {
    warned.mockRestore();
  }
});

const posted = async (path: string, body: JsonObject) =>
  await asked(path, { body: JSON.stringify(body), method: "POST" });

/** Ask how far a store's pass is until it ends. */
async function passOf(store: string) {
  for (;;) {
    const res = await asked(`optimize?store=${store}`);
    const pass = await res.json();
    if (!pass.running) {
      return pass;
    }
    await Bun.sleep(5);
  }
}

test("a pass over a store's images starts at once and is asked about until it ends", async () => {
  const idle = { done: 0, failures: [], made: 0, running: false, total: 0 };
  expect(await passOf("sized")).toEqual(idle);
  const started = await posted("optimize", { store: "sized" });
  expect(await started.json()).toMatchObject({ running: true });
  // One image listed holds no picture, and the other has been removed since.
  const ended = await passOf("sized");
  expect(ended).toMatchObject({ done: 2, made: 0, running: false, total: 2 });
  expect(ended.failures).toHaveLength(1);
  expect(ended.failures[0]).toMatchObject({ path: "photos/a.jpg" });
});

test("a pass already running is joined, and one the store ends says why", async () => {
  const both = await Promise.all([
    optimizeMediaStore(PROJECT, "sized"),
    optimizeMediaStore(PROJECT, "sized"),
  ]);
  expect(both[0]).toBe(both[1]!);
  await passOf("sized");
  await posted("optimize", { store: "media" });
  const { error } = await passOf("media");
  expect(error).toContain('"variants": "site"');
});

test("unused sizes are listed, and removed only when the request says so", async () => {
  const wouldGo = await posted("prune", { dryRun: true, store: "media" });
  expect(await wouldGo.json()).toEqual({ paths: ["_jx/would-go"] });
  const removed = await posted("prune", { dryRun: false, store: "media" });
  expect(await removed.json()).toEqual({ paths: ["_jx/gone"] });
  for (const body of [{ store: "media" }, { dryRun: true }]) {
    const res = await posted("prune", body);
    expect(res.status).toBe(400);
  }
  const unread = await asked("prune", { body: "not json", method: "POST" });
  expect(unread.status).toBe(400);
});
