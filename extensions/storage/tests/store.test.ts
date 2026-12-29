import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoreError } from "../src/provider.ts";
import { ProviderStore } from "../src/store.ts";
import type { StoreSettings } from "../src/store.ts";
import { sourceKey } from "../src/variants.ts";
import { MemoryBackend } from "./memory-provider.ts";
import type { MemoryOptions } from "./memory-provider.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "jx-storage-"));
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

function open(options: MemoryOptions = {}, settings: Partial<StoreSettings> = {}) {
  const backend = new MemoryBackend(options);
  const store = new ProviderStore(
    {
      delivery: "store",
      name: "media",
      publicUrl: "https://media.example.com",
      uploads: false,
      variants: "add",
      ...settings,
    },
    root,
    () => backend,
  );
  return { backend, store };
}

const file = (text: string) => new Blob([text]);
const size = (width: number, format = "webp") => ({
  body: file(`${width} ${format}`),
  format,
  mediaType: `image/${format}`,
  recipe: "a1b2c3",
  width,
});
const rejection = async (action: Promise<unknown>) => {
  try {
    await action;
  } catch (error) {
    return error instanceof StoreError ? error.code : String(error);
  }
  return "no error";
};

describe("the reserved area", () => {
  test("is never listed, whatever its case, and one page stays one page", async () => {
    const { backend, store } = open({ pageSize: 2 });
    await backend.write("_jx/variants/x/1.webp", file("1"), {});
    await backend.write("_JX/2.webp", file("2"), {});
    await backend.write("photo.jpg", file("3"), {});
    const paths: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await store.list("", cursor);
      paths.push(...page.entries.map((entry) => entry.path));
      ({ cursor } = page);
    } while (cursor !== undefined);
    expect(paths).toEqual(["photo.jpg"]);
  });

  test("is refused by every operation that names a path", async () => {
    const { backend, store } = open();
    await backend.write("a.jpg", file("a"), {});
    backend.calls.length = 0;
    for (const action of [
      () => store.list("_jx"),
      () => store.stat("_jx/a"),
      () => store.read("_jx/a"),
      () => store.materialize("_jx/a"),
      () => store.write("_jx/a", file("x")),
      () => store.move("a.jpg", "_JX/a.jpg"),
      () => store.move("_jx/a.jpg", "b.jpg"),
      () => store.remove("_jx/a"),
    ]) {
      expect(await rejection(action())).toBe("reserved");
    }
    expect(backend.calls).toEqual([]);
  });
});

describe("paths", () => {
  test("one that climbs or names nothing is refused before the service is asked", async () => {
    const { backend, store } = open();
    for (const path of ["", "../x", "a/../b", "a//b", "/a", String.raw`a\b`, "a%2fb", "a\nb"]) {
      expect(await rejection(store.stat(path))).toBe("invalid-path");
    }
    expect(backend.calls).toEqual([]);
  });

  test("a file no URL can carry is left out of a listing", async () => {
    const { backend, store } = open();
    await backend.write("ok.jpg", file("1"), {});
    await backend.write("50%2f.jpg", file("2"), {});
    const { entries } = await store.list("");
    expect(entries.map((entry) => entry.path)).toEqual(["ok.jpg"]);
  });
});

describe("writing", () => {
  test("adds, renames and removes where the connection allows it", async () => {
    const { store } = open();
    await store.write("a.jpg", file("a"), { mediaType: "image/jpeg" });
    const moved = await store.move("a.jpg", "b/c.jpg");
    expect(moved.path).toBe("b/c.jpg");
    const found = await store.stat("b/c.jpg");
    expect(found?.mediaType).toBe("image/jpeg");
    expect(await new Response(await store.read("b/c.jpg")).text()).toBe("a");
    await store.remove("b/c.jpg");
    expect(await store.stat("b/c.jpg")).toBeNull();
  });

  test("is refused on a read-only connection", async () => {
    const { store } = open({ readOnly: true });
    const body = file("a");
    expect(await rejection(store.write("a.jpg", body))).toBe("unsupported");
    expect(await rejection(store.move("a.jpg", "b.jpg"))).toBe("unsupported");
    expect(await rejection(store.remove("a.jpg"))).toBe("unsupported");
  });
});

describe("publicUrl", () => {
  test("encodes each segment and carries the revision", () => {
    const { store } = open();
    expect(store.publicUrl("a b/é.jpg", '"x"')).toBe(
      "https://media.example.com/a%20b/%C3%A9.jpg?v=%22x%22",
    );
    expect(store.publicUrl("a.jpg")).toBe("https://media.example.com/a.jpg");
    expect(store.urlPrefix).toBe("/storage/media");
  });

  test("is null when the site carries the files", () => {
    const { store } = open({}, { delivery: "site", maxWidth: 100, publicUrl: null });
    expect(store.publicUrl("a.jpg", "1")).toBeNull();
    expect(store.maxWidth).toBe(100);
  });
});

describe("materialize", () => {
  const copies = () => readdirSync(join(root, ".cache/storage/media"));

  test("downloads a revision once, and a new revision again", async () => {
    const { backend, store } = open();
    await store.write("Photo.JPG", file("one"));
    const [first, second] = await Promise.all([
      store.materialize("Photo.JPG"),
      store.materialize("Photo.JPG"),
    ]);
    expect(first).toBe(second);
    expect(first).toEndWith(".jpg");
    expect(await store.materialize("Photo.JPG")).toBe(first);
    expect(backend.calls.filter((call) => call.startsWith("read"))).toHaveLength(1);
    await store.write("Photo.JPG", file("two"));
    expect(readFileSync(await store.materialize("Photo.JPG"), "utf8")).toBe("two");
    expect(readFileSync(first, "utf8")).toBe("one");
  });

  test("keeps two names one disk may fold together apart", async () => {
    const { store } = open();
    await store.write("a.jpg", file("lower"));
    await store.write("A.jpg", file("upper"));
    expect(readFileSync(await store.materialize("a.jpg"), "utf8")).toBe("lower");
    expect(readFileSync(await store.materialize("A.jpg"), "utf8")).toBe("upper");
  });

  test("a missing file is not-found", async () => {
    const { store } = open();
    expect(await rejection(store.materialize("no.jpg"))).toBe("not-found");
  });

  test("a download cut short leaves no copy, and the next ask succeeds", async () => {
    const { backend, store } = open();
    await store.write("a.txt", file("whole file"));
    const { read } = backend;
    backend.read = () => Promise.resolve(file("whole").stream());
    expect(await rejection(store.materialize("a.txt"))).toBe("unavailable");
    expect(copies()).toEqual([]);
    backend.read = read;
    expect(readFileSync(await store.materialize("a.txt"), "utf8")).toBe("whole file");
    expect(copies()).toHaveLength(1);
  });
});

describe.each([
  { how: "folder by folder", walks: false },
  { how: "a service that walks", walks: true },
])("optimized sizes ($how)", ({ walks }) => {
  const dimensions = { height: 3000, width: 4000 };

  test("are found again by another host from their names alone", async () => {
    const { backend, store } = open({ digests: true, walks });
    const source = await store.write("Front Porch (1).jpg", file("photo"));
    expect(await store.derived.find(source)).toBeNull();
    await store.derived.put(source, dimensions, [size(640), size(1280, "avif")]);

    const other = new ProviderStore(
      { delivery: "site", name: "media", publicUrl: null, uploads: false, variants: "build" },
      root,
      () => backend,
    );
    const found = await other.derived.find(source);
    const dir = `_jx/variants/${sourceKey(source)}-4000x3000`;
    expect(found).toMatchObject(dimensions);
    expect(found!.variants.toSorted((a, b) => a.width - b.width)).toEqual([
      {
        format: "webp",
        path: `${dir}/front-porch-1-640-a1b2c3.webp`,
        recipe: "a1b2c3",
        width: 640,
      },
      {
        format: "avif",
        path: `${dir}/front-porch-1-1280-a1b2c3.avif`,
        recipe: "a1b2c3",
        width: 1280,
      },
    ]);
    const written = backend.files.get(`${dir}/front-porch-1-640-a1b2c3.webp`)!;
    expect(written.options).toMatchObject({
      cacheControl: "public, max-age=31536000, immutable",
      mediaType: "image/webp",
    });
    expect(readFileSync(await other.derived.materialize(found!.variants[0]!), "utf8")).toMatch(
      /webp|avif/,
    );
  });

  test("one already stored is not written again, by this host or another", async () => {
    const { backend, store } = open({ walks });
    const source = await store.write("a.jpg", file("photo"));
    await store.derived.put(source, dimensions, [size(640)]);
    backend.calls.length = 0;
    await store.derived.put(source, dimensions, [size(640)]);
    expect(backend.calls.filter((call) => call.startsWith("write"))).toEqual([]);

    // Another machine stored 1280 after this one read the index.
    const dir = `_jx/variants/${sourceKey(source)}-4000x3000`;
    await backend.write(`${dir}/a-1280-a1b2c3.webp`, file("theirs"), {});
    const { variants } = await store.derived.put(source, dimensions, [size(1280)]);
    expect(variants.map((v) => v.width)).toEqual([640, 1280]);
    expect(await backend.files.get(`${dir}/a-1280-a1b2c3.webp`)!.body.text()).toBe("theirs");
  });

  test("follow a renamed file where the service gives a digest", async () => {
    const { store } = open({ digests: true, walks });
    const source = await store.write("a.jpg", file("photo"));
    await store.derived.put(source, dimensions, [size(640)]);
    expect(await store.derived.find(await store.move("a.jpg", "b.jpg"))).not.toBeNull();
    const replaced = await store.write("b.jpg", file("other"));
    expect(await store.derived.find(replaced)).toBeNull();
  });

  test("files that are not sizes are ignored", async () => {
    const { backend, store } = open({ walks });
    const source = await store.write("a.jpg", file("photo"));
    await backend.write("_jx/variants/notes.txt", file("?"), {});
    await backend.write("_jx/variants/odd/a-1-b.webp", file("?"), {});
    await backend.write(`_jx/variants/${sourceKey(source)}-1x1/readme.md`, file("?"), {});
    expect(await store.derived.find(source)).toBeNull();
  });

  test("prune removes only old sizes whose original is gone, and reports first", async () => {
    const { backend, store } = open({ walks });
    const kept = await store.write("deep/kept.jpg", file("kept"));
    const gone = await store.write("gone.jpg", file("gone"));
    const recent = await store.write("recent.jpg", file("recent"));
    for (const source of [kept, gone, recent]) {
      await store.derived.put(source, dimensions, [size(640)]);
    }
    const undated = await store.write("undated.jpg", file("undated"));
    await store.derived.put(undated, dimensions, [size(640)]);
    for (const [path, stored] of backend.files) {
      if (path.includes(sourceKey(kept)) || path.includes(sourceKey(gone))) {
        stored.modified = "2020-01-01T00:00:00Z";
      }
      if (path.includes(sourceKey(undated))) {
        stored.modified = "";
      }
    }
    for (const path of ["gone.jpg", "recent.jpg", "undated.jpg"]) {
      await store.remove(path);
    }
    const stale = [`_jx/variants/${sourceKey(gone)}-4000x3000/gone-640-a1b2c3.webp`];
    const before = backend.files.size;
    expect(await store.derived.prune({ dryRun: true, olderThanDays: 30 })).toEqual(stale);
    expect(backend.files.size).toBe(before);
    expect(await store.derived.prune({ olderThanDays: 30 })).toEqual(stale);
    expect(backend.files.size).toBe(before - 1);
    expect(await store.derived.find(gone)).toBeNull();
    expect(await store.derived.find(kept)).not.toBeNull();
  });

  test("prune removes nothing when the store cannot be read", async () => {
    const { backend, store } = open({ walks });
    const source = await store.write("a.jpg", file("photo"));
    await store.derived.put(source, dimensions, [size(640)]);
    backend.down = true;
    expect(await rejection(store.derived.prune({ olderThanDays: 0 }))).toBe("unavailable");
    expect(backend.calls.some((call) => call.startsWith("remove"))).toBe(false);
    backend.down = false;
    expect(await store.derived.find(source)).not.toBeNull();
  });

  test("a failure to store a size is reported, not swallowed", async () => {
    const { backend, store } = open({ walks });
    const source = await store.write("a.jpg", file("photo"));
    await store.derived.find(source);
    backend.write = () => Promise.reject(new StoreError("denied", "no"));
    const put = store.derived.put(source, dimensions, [size(640)]);
    expect(await rejection(put)).toBe("denied");
  });
});

test("a name with nothing usable in it still makes a size", async () => {
  const { store } = open();
  const source = await store.write("写真.jpg", file("photo"));
  const { variants } = await store.derived.put(source, { height: 1, width: 1 }, [size(1)]);
  expect(variants[0]!.path).toEndWith("/image-1-a1b2c3.webp");
});

test("a listed entry is copied without being asked about again", async () => {
  const { backend, store } = open();
  await backend.write("a.txt", file("hello"), {});
  const { entries } = await store.list("");
  const [entry] = entries;
  backend.calls.length = 0;
  expect(readFileSync(await store.materialize(entry!), "utf8")).toBe("hello");
  expect(backend.calls).toEqual(["read a.txt"]);
  const folder = { ...entry!, type: "directory" as const };
  expect(await rejection(store.materialize(folder))).toBe("not-found");
});
