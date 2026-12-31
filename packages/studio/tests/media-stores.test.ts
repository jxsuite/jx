/**
 * Looking into an external store (specs/storage.md §9): the library's Location section, folders,
 * paging and what is withheld there, and the compact picker's own Location select.
 *
 * The store is a double of the platform's `listMediaStore`, so what is asserted is what was asked
 * of the backend and what the reader sees of the answer.
 */
import {
  dragEvent,
  flush,
  installMockPlatform,
  key,
  mountOverlayLayers,
  pointer,
  resetStudioState,
  setValue,
  surfaceOf,
  testFile,
} from "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MediaStoreListRequest, StoreEntry, StoreListing } from "@jxsuite/protocol";
import type { MockPlatformState } from "./harness";
import { invalidateUsages } from "../src/services/references";
import { toasts } from "../src/services/notify";
import { closeAllTabs, workspace } from "../src/workspace/workspace";
import { openWorkspaceHome } from "../src/workspace/workspace-home";
import { initLayers, layerHost } from "../src/ui/layers";
import {
  invalidateMediaCache,
  mountMediaPicker,
  showMediaPickerPopover,
} from "../src/ui/media-picker";
import { loadFontInfo, peekFontInfo } from "../src/files/font-meta";
import { loadMediaMeta, mediaMetaSettled, peekMediaMeta } from "../src/files/media-meta";
import { canHoldMediaRecord } from "../src/files/media-record";
import { storeFileRef } from "../src/files/media-paths";
import {
  mediaStores,
  openStoreFolder,
  readMoreOf,
  resetMediaStores,
  storeFolder,
  thumbFileSrc,
} from "../src/media/media-backend";
import { mediaTabModes, openMediaTab } from "../src/media/media-open";
import {
  applyMediaBrowse,
  closeMediaPickDialog,
  deleteMediaFile,
  duplicateMediaFile,
  openMediaPickDialog,
  renameMediaFile,
  renderMediaLibrary,
  requestMediaReplace,
  requestMediaUpload,
  resetMediaLibrary,
} from "../src/media/media-library";

function file(path: string, more: Partial<StoreEntry> = {}): StoreEntry {
  return {
    modified: "2026-05-01T00:00:00Z",
    path,
    revision: `rev ${path}`,
    size: 2048,
    type: "file",
    ...more,
  };
}

function folder(path: string): StoreEntry {
  return { modified: "", path, revision: "", size: 0, type: "directory" };
}

const BUCKET = {
  "media/": {
    entries: [
      folder("photos"),
      folder("2024"),
      file("a deck.jpg"),
      file("logo.svg"),
      file("notes.txt"),
      file("Inter.woff2"),
      file("walk.mp4"),
    ],
  },
  "media/2024": { entries: [] },
  "media/photos": { cursor: "p2", entries: [folder("photos/spring"), file("photos/one.jpg")] },
  "media/photos p2": { entries: [file("photos/two.jpg"), file("photos/clip.mp4")] },
  "media/photos/spring": { entries: [file("photos/spring/bud.png")] },
} satisfies Record<string, StoreListing>;

let bucket = new Map<string, StoreListing>(Object.entries(BUCKET));
let asked: string[] = [];
/** Keys that fail, with the sentence the backend gives. */
let refusing = new Map<string, string>();
/** Keys whose answer waits until it is let go. */
let held = new Map<string, () => void>();
let state: MockPlatformState;

function install(stores = true): void {
  ({ state } = installMockPlatform({
    findReferences: async ({ path }: { path?: string }) => {
      const files =
        path === "storage/media/a deck.jpg"
          ? [{ count: 2, path: "pages/index.json", refs: [] }]
          : [];
      const refsTotal = files.length * 2;
      return {
        errors: [],
        files,
        filesReferencing: files.length,
        path: path ?? null,
        refsTotal,
        tagName: null,
      };
    },
    listDirectory: async (dir: string) => {
      if (dir === ".") {
        return [{ name: "public", path: "public", type: "directory" }];
      }
      if (dir === "public") {
        return [{ name: "hero.jpg", path: "public/hero.jpg", type: "file" }];
      }
      throw new Error(`ENOENT: ${dir}`);
    },
    readFileBytes: async (path: string) => {
      state.calls.push(["readFileBytes", path]);
      return Uint8Array.of(0xff, 0xd8, 0xff, 0xd9).buffer;
    },
    ...(stores && {
      listMediaStore: async ({ store, dir, cursor }: MediaStoreListRequest) => {
        const request = `${store}/${dir}${cursor === undefined ? "" : ` ${cursor}`}`;
        asked.push(request);
        if (held.has(request)) {
          await new Promise<void>((resolve) => {
            held.set(request, resolve);
          });
          held.delete(request);
        }
        const refusal = refusing.get(request);
        const page = bucket.get(request);
        if (refusal !== undefined || !page) {
          throw new Error(refusal ?? "There is no such folder.");
        }
        return page;
      },
    }),
  }));
}

let stage: HTMLElement;

function all(name: string, within: ParentNode = stage): HTMLElement[] {
  return [...within.querySelectorAll<HTMLElement>(`[part="${name}"]`)];
}

function part(name: string, within: ParentNode = stage): HTMLElement {
  const [el] = all(name, within);
  if (!el) {
    throw new Error(`no ${name} part`);
  }
  return el;
}

const text = (name: string, within: ParentNode = stage) => part(name, within).textContent.trim();

function tile(path: string, within: ParentNode = stage): HTMLElement {
  const found = all("tile", within).find((el) => el.dataset.file === path);
  if (!found) {
    throw new Error(`no tile for ${path}`);
  }
  return found;
}

const tileFiles = (within: ParentNode = stage) =>
  all("tile", within).map((el) => el.dataset.file ?? "");
const crumbs = () => all("crumb").map((el) => el.textContent.trim());

function location(name: string, within: ParentNode = stage): HTMLElement {
  return part(`filter"][data-location="${name}`, within);
}

const settle = () => flush(8);

async function openHome(): Promise<void> {
  renderMediaLibrary(surfaceOf(stage), openWorkspaceHome("media"));
  await settle();
}

/** The library looking at the root of the store `media`. */
async function openStore(): Promise<void> {
  await openHome();
  pointer(location("media"), "click");
  await settle();
}

const realObserver = globalThis.IntersectionObserver;

beforeEach(() => {
  // Without an observer every tile counts as in view, so its thumbnail is drawn.
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    value: undefined,
  });
  mountOverlayLayers();
  initLayers();
  resetStudioState({
    isSiteProject: true,
    projectConfig: { name: "Demo", storage: { empty: {}, media: {} } },
  });
  closeAllTabs();
  resetMediaLibrary();
  bucket = new Map<string, StoreListing>(Object.entries(BUCKET));
  asked = [];
  refusing = new Map();
  held = new Map();
  install();
  invalidateMediaCache();
  invalidateUsages();
  stage = document.createElement("div");
  document.body.append(stage);
});

afterEach(async () => {
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    value: realObserver,
  });
  closeMediaPickDialog();
  resetMediaLibrary();
  closeAllTabs();
  await flush();
  stage.remove();
});

describe("a store's file key", () => {
  test("names a file of a declared store, and nothing else", () => {
    expect(storeFileRef("storage/media/a/b.jpg")).toEqual({ path: "a/b.jpg", store: "media" });
    expect(storeFileRef("storage/media")).toBeNull();
    // A project may have a folder of its own called storage.
    expect(storeFileRef("storage/boxes/b.jpg")).toBeNull();
    expect(storeFileRef("public/storage/media/b.jpg")).toBeNull();
    resetStudioState({ projectConfig: { name: "Demo" } });
    expect(storeFileRef("storage/media/a/b.jpg")).toBeNull();
    expect(mediaStores()).toEqual([]);
  });

  test("is never read as a project file", async () => {
    openStoreFolder({ dir: "", store: "media" });
    await settle();
    const svg = "storage/media/logo.svg";
    expect(peekMediaMeta(svg)?.bytes).toBe(2048);
    expect(mediaMetaSettled(svg)).toBe(true);
    // The project's listing moving says nothing about the store's files.
    invalidateMediaCache();
    expect(peekMediaMeta(svg)?.bytes).toBe(2048);
    expect(await loadMediaMeta(svg)).toMatchObject({ bytes: 2048, name: "logo.svg" });
    expect(await loadMediaMeta("storage/media/elsewhere.jpg")).toMatchObject({ bytes: null });
    expect(canHoldMediaRecord("storage/media/a.jpg")).toBe(false);
    expect(canHoldMediaRecord("public/a.jpg")).toBe(true);

    const font = "storage/media/Inter.woff2";
    const realFetch = globalThis.fetch;
    const fetched: string[] = [];
    const refuse = async (input: string | URL | Request) => {
      fetched.push(String(input));
      return new Response("", { status: 404 });
    };
    globalThis.fetch = Object.assign(refuse, { preconnect: realFetch.preconnect });
    try {
      expect(await loadFontInfo(font)).toBeNull();
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(fetched[0]).toContain("/storage/media/Inter.woff2");
    expect(peekFontInfo(font)).toBeNull();
    expect(state.calls.filter(([call]) => call === "readFileBytes")).toEqual([]);
  });

  test("opens in the viewer alone", () => {
    expect(mediaTabModes("storage/media/logo.svg")).toHaveLength(1);
    expect(mediaTabModes("public/logo.svg")).toContain("source");
    openMediaTab("storage/media/a deck.jpg");
    expect(workspace.tabs.has("storage/media/a deck.jpg")).toBe(true);
  });
});

describe("the library", () => {
  test("offers no location to a project with no store, or on a host that reads none", async () => {
    install(false);
    await openHome();
    expect(all("locations")).toEqual([]);
    expect(tileFiles()).toEqual(["public/hero.jpg"]);
  });

  test("lists a store's root: folders first, then its media, with stored thumbnails", async () => {
    await openHome();
    expect(all("filter").map((el) => el.dataset.location)).toContain("empty");
    expect(location("").getAttribute("aria-pressed")).toBe("true");
    expect(asked).toEqual([]);
    pointer(location("media"), "click");
    expect(text("grid-slot")).toBe("Reading media…");
    await settle();
    expect(location("media").getAttribute("aria-pressed")).toBe("true");
    expect(tileFiles()).toEqual([
      "storage/media/2024/",
      "storage/media/photos/",
      "storage/media/a deck.jpg",
      "storage/media/Inter.woff2",
      "storage/media/logo.svg",
      "storage/media/walk.mp4",
    ]);
    expect(text("tile-caption", tile("storage/media/photos/"))).toBe("Folder");
    expect(part("thumb-img", tile("storage/media/a deck.jpg")).getAttribute("src")).toContain(
      "/storage/media/a%20deck.jpg?thumb=rev%20a%20deck.jpg",
    );
    expect(crumbs()).toEqual(["media"]);
    // Nothing has read what is inside a store's files, so the search does not offer to.
    expect(part("search").querySelector("input")?.placeholder).toBe("Search by name…");
    // Neither filter that asks about every file, and nowhere to upload to.
    const filters = all("filter").map((el) => el.dataset.filter);
    expect(filters).not.toContain("unused");
    expect(filters).not.toContain("missing-alt");
    expect(all("upload")).toEqual([]);
    expect(text("filter-count", part('filter"][data-filter="image'))).toBe("2");
  });

  test("a folder opens by double-click or Enter, and the path above it leads back", async () => {
    await openStore();
    pointer(tile("storage/media/photos/"), "click");
    await settle();
    expect(text("detail-hint")).toContain("to open it");
    key(part("grid"), "Enter");
    await settle();
    expect(crumbs()).toEqual(["media", "photos"]);
    pointer(tile("storage/media/photos/spring/"), "dblclick");
    await settle();
    expect(crumbs()).toEqual(["media", "photos", "spring"]);
    expect(all("crumb").at(-1)?.getAttribute("aria-current")).toBe("page");
    expect(tileFiles()).toEqual(["storage/media/photos/spring/bud.png"]);
    pointer(all("crumb")[1]!, "click");
    await settle();
    expect(crumbs()).toEqual(["media", "photos"]);
    pointer(all("crumb")[0]!, "click");
    await settle();
    expect(crumbs()).toEqual(["media"]);
    pointer(location(""), "click");
    await settle();
    expect(tileFiles()).toEqual(["public/hero.jpg"]);
    expect(all("crumb")).toEqual([]);
  });

  test("the arrow keys walk folders and files as one grid", async () => {
    await openStore();
    key(part("grid"), "ArrowRight");
    await settle();
    key(part("grid"), "ArrowRight");
    await settle();
    expect(tile("storage/media/photos/").getAttribute("aria-selected")).toBe("true");
    key(part("grid"), "End", { ctrlKey: true });
    await settle();
    expect(tile("storage/media/walk.mp4").getAttribute("aria-selected")).toBe("true");
  });

  test("reads one page, says it is part of the folder, and reads the next when asked", async () => {
    await openHome();
    applyMediaBrowse({ select: "storage/media/photos/one.jpg" });
    await settle();
    expect(asked).toEqual(["media/photos"]);
    expect(text("detail-name")).toBe("one.jpg");
    expect(text("more-note")).toBe("1 files read so far");
    expect(text("filter-count", part('filter"][data-filter="all'))).toBe("");
    held.set("media/photos p2", () => {});
    pointer(part("more"), "click");
    await settle();
    expect(text("more")).toBe("Reading…");
    expect(part("more").querySelector('[part="control"]')!.getAttribute("aria-busy")).toBe("true");
    // A second press while it reads asks nothing more.
    readMoreOf({ dir: "photos", store: "media" });
    held.get("media/photos p2")!();
    await settle();
    expect(asked).toEqual(["media/photos", "media/photos p2"]);
    expect(tileFiles()).toContain("storage/media/photos/two.jpg");
    expect(all("more")).toEqual([]);
    expect(text("filter-count", part('filter"][data-filter="all'))).toBe("3");
    // The last page has been read, so there is no next one to ask for.
    readMoreOf({ dir: "photos", store: "media" });
    expect(asked).toHaveLength(2);
  });

  test("a page that fails keeps what was listed, and can be asked for again", async () => {
    refusing.set("media/photos p2", "The service did not answer.");
    await openHome();
    applyMediaBrowse({ select: "storage/media/photos/one.jpg" });
    await settle();
    pointer(part("more"), "click");
    await settle();
    expect(text("more-note")).toContain("The service did not answer.");
    expect(tileFiles()).toContain("storage/media/photos/one.jpg");
    refusing.clear();
    pointer(part("more"), "click");
    await settle();
    expect(tileFiles()).toContain("storage/media/photos/two.jpg");
  });

  test("a store that cannot be read says why, and Try again reads it", async () => {
    refusing.set("media/", "The key was refused.");
    await openStore();
    expect(text("empty-title")).toBe("“media” could not be read");
    expect(text("empty-detail")).toBe("The key was refused.");
    refusing.clear();
    pointer(part("retry"), "click");
    await settle();
    expect(tileFiles()).toContain("storage/media/a deck.jpg");
  });

  test("an empty folder offers no Upload; a filter and a search say what they missed", async () => {
    await openStore();
    pointer(tile("storage/media/2024/"), "dblclick");
    await settle();
    expect(text("empty-title")).toBe("No media in this folder");
    expect(all("empty-upload")).toEqual([]);

    pointer(all("crumb")[0]!, "click");
    await settle();
    setValue(part("search").querySelector<HTMLInputElement>('[part="input"]')!, "zzz");
    await settle();
    expect(text("empty-title")).toBe("No matches for “zzz”");

    bucket.set("media/", { cursor: "p2", entries: [file("a.jpg")] });
    pointer(location("media"), "click");
    await settle();
    pointer(part('filter"][data-filter="video'), "click");
    await settle();
    expect(text("empty-title")).toBe("Nothing to show yet");

    bucket.set("media/", { entries: [file("a.jpg")] });
    pointer(location("media"), "click");
    await settle();
    expect(text("empty-detail")).toBe("1 file here, none of them video.");
  });

  test("a selected file is described and used, and offers nothing that would change it", async () => {
    await openStore();
    pointer(tile("storage/media/a deck.jpg"), "click");
    await settle();
    expect(text("facts")).toContain("2 KB");
    expect(text("url-value")).toBe("/storage/media/a%20deck.jpg");
    expect(text("usage-headline")).toContain("1");
    expect(text("record-slot")).toContain("only in a store that Studio may write to");
    for (const verb of ["replace", "rename", "duplicate", "delete", "edit-image"]) {
      expect(all(verb), verb).toEqual([]);
    }
    expect(all("open-viewer")).toHaveLength(1);
  });

  test("a thumbnail's size is not the picture's; the preview's is", async () => {
    await openStore();
    const path = "storage/media/a deck.jpg";
    pointer(tile(path), "click");
    await settle();
    const load = (img: HTMLElement, width: number, height: number) => {
      Object.defineProperties(img, {
        naturalHeight: { configurable: true, value: height },
        naturalWidth: { configurable: true, value: width },
      });
      img.dispatchEvent(new Event("load"));
    };
    load(part("thumb-img", tile(path)), 320, 200);
    expect(peekMediaMeta(path)?.width).toBeNull();
    load(part("preview-img"), 1600, 1000);
    expect(peekMediaMeta(path)?.width).toBe(1600);
  });

  test("the tile menu keeps the two verbs that change nothing, and a folder has none", async () => {
    await openStore();
    pointer(tile("storage/media/photos/"), "contextmenu");
    await settle();
    expect(layerHost("popover").querySelectorAll("jx-menu")).toHaveLength(0);
    pointer(tile("storage/media/a deck.jpg"), "contextmenu");
    await settle();
    const menu = layerHost("popover").textContent;
    expect(menu).toContain("Copy Site URL");
    expect(menu).not.toContain("Rename");
    expect(menu).not.toContain("Delete");
  });

  test("a drop on a store uploads nothing and says where to go", async () => {
    await openStore();
    const dropped = [testFile("new.png", "image/png")];
    dragEvent(part("media-library"), "dragover", dropped);
    await settle();
    expect(part("media-library").dataset.drop).toBe("false");
    dragEvent(part("media-library"), "drop", dropped);
    await settle();
    expect(state.calls.some(([call]) => call === "uploadFile")).toBe(false);
    expect(toasts.at(-1)?.message).toBe("Files cannot be added to this store.");
  });

  test("the commands that write are refused by name, and Upload returns to the project", async () => {
    await openStore();
    const path = "storage/media/a deck.jpg";
    expect(await renameMediaFile(path)).toBeNull();
    expect(await duplicateMediaFile(path)).toBeNull();
    expect(await deleteMediaFile(path)).toBe(false);
    requestMediaReplace(path);
    expect(toasts.at(-1)?.message).toBe(
      "a deck.jpg is in the store “media”, so it cannot be replaced here.",
    );
    requestMediaUpload();
    await settle();
    expect(tileFiles()).toEqual(["public/hero.jpg"]);
  });

  test("a store the project stops declaring gives way to the project", async () => {
    await openStore();
    resetStudioState({ isSiteProject: true, projectConfig: { name: "Demo" } });
    applyMediaBrowse({ query: "" });
    await settle();
    expect(tileFiles()).toEqual(["public/hero.jpg"]);
  });
});

describe("reading a folder", () => {
  test("opening it again leaves the slower first answer unused", async () => {
    held.set("media/", () => {});
    openStoreFolder({ dir: "", store: "media" });
    await flush();
    const release = held.get("media/")!;
    held.clear();
    openStoreFolder({ dir: "", store: "media" });
    await settle();
    release();
    await settle();
    const files = storeFolder({ dir: "", store: "media" }).files.map((each) => each.name);
    expect(files.filter((name) => name === "a deck.jpg")).toHaveLength(1);
  });

  test("a host that stops offering stores reads nothing", async () => {
    install(false);
    expect(storeFolder({ dir: "", store: "media" }).status).toBe("loading");
    readMoreOf({ dir: "nowhere", store: "media" });
    await settle();
    expect(asked).toEqual([]);
    expect(thumbFileSrc("public/hero.jpg")).not.toContain("thumb");
    resetMediaStores();
  });
});

describe("picking", () => {
  const picker = () => layerHost("popover").querySelector<HTMLElement>('[part="media-browser"]')!;
  const rows = () => all("row", picker()).map((el) => text("row-name", el));
  const row = (name: string) => all("row", picker()).find((el) => text("row-name", el) === name)!;

  function lookIn(store: string): void {
    const select = part("location", picker());
    Object.assign(select, { value: store });
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }

  test("the full picker uses a store's file by its site URL, and reopens on its folder", async () => {
    const picked: string[] = [];
    const open = async () => {
      openMediaPickDialog({ images: true, onPick: (ref) => picked.push(ref) });
      await settle();
      return layerHost("dialog").querySelector<HTMLElement>('[part="media-library"]')!;
    };
    let library = await open();
    pointer(location("media", library), "click");
    await settle();
    expect(tileFiles(library)).not.toContain("storage/media/walk.mp4");
    pointer(tile("storage/media/photos/", library), "dblclick");
    await settle();
    pointer(tile("storage/media/photos/one.jpg", library), "dblclick");
    await settle();
    expect(picked).toEqual(["/storage/media/photos/one.jpg"]);
    library = await open();
    expect(tileFiles(library)).toContain("storage/media/photos/one.jpg");
  });

  test("the compact picker looks in a store, walks its folders and commits a file", async () => {
    const picked: string[] = [];
    const anchor = document.createElement("button");
    stage.append(anchor);
    showMediaPickerPopover(anchor, (ref) => picked.push(ref), { images: true });
    await settle();
    expect(rows()).toEqual(["hero.jpg"]);
    held.set("media/", () => {});
    lookIn("media");
    await settle();
    expect(text("empty", picker())).toBe("Reading the folder…");
    held.get("media/")!();
    await settle();
    expect(rows()).toEqual(["photos", "2024", "a deck.jpg", "logo.svg"]);
    const thumb = part("row-thumb", row("a deck.jpg"));
    Object.defineProperties(thumb, { naturalHeight: { value: 9 }, naturalWidth: { value: 9 } });
    thumb.dispatchEvent(new Event("load"));
    expect(peekMediaMeta("storage/media/a deck.jpg")?.width).toBeNull();

    pointer(row("photos"), "click");
    await settle();
    expect(rows()).toEqual(["Up to media", "spring", "one.jpg"]);
    expect(text("more", picker())).toBe("Show more");
    pointer(part("more", picker()), "click");
    await settle();
    expect(rows()).toEqual(["Up to media", "spring", "one.jpg", "two.jpg"]);
    pointer(row("spring"), "click");
    await settle();
    expect(rows()).toEqual(["Up to photos", "bud.png"]);
    pointer(row("Up to photos"), "click");
    await settle();
    pointer(row("Up to media"), "click");
    await settle();
    pointer(row("a deck.jpg"), "click");
    await settle();
    expect(picked).toEqual(["/storage/media/a%20deck.jpg"]);

    // The next pick starts where this one looked, and the project is one choice away.
    showMediaPickerPopover(anchor, () => {});
    await settle();
    expect(rows()).toContain("walk.mp4");
    lookIn("");
    await settle();
    expect(rows()).toEqual(["hero.jpg"]);
  });

  test("the compact picker says why a store has nothing to offer", async () => {
    refusing.set("empty/", "The bucket does not exist.");
    showMediaPickerPopover(stage, () => {}, { images: true });
    await settle();
    lookIn("empty");
    await settle();
    expect(text("empty", picker())).toBe("The bucket does not exist.");
    refusing.clear();
    bucket.set("empty/", { entries: [] });
    lookIn("empty");
    await settle();
    expect(text("empty", picker())).toBe("No images in this folder");
    bucket.set("empty/", { cursor: "2", entries: [file("a.pdf")] });
    lookIn("empty");
    await settle();
    expect(text("empty", picker())).toBe("No images so far");
  });

  test("a field holding a store's image asks for a small one", async () => {
    mountMediaPicker(stage, "src", "/storage/media/a%20deck.jpg", () => {});
    await settle();
    expect(stage.querySelector("img")?.getAttribute("src")).toContain(
      "/storage/media/a%20deck.jpg?thumb",
    );
  });
});
