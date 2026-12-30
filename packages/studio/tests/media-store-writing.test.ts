/**
 * Adding to an external store and changing what it holds (specs/storage.md §9), from the surfaces a
 * reader uses down to what the host is asked.
 *
 * The store is a double of the platform's `listMediaStore` and `mediaStoreFiles` over one map, so a
 * test reads the outcome from the store rather than from the calls that made it.
 */
import {
  answerPromptDialog,
  dragEvent,
  flush,
  installMockPlatform,
  mountOverlayLayers,
  pointer,
  resetStudioState,
  surfaceOf,
  testFile,
  topDialog,
} from "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MediaStoreInfo, StoreEntry } from "@jxsuite/protocol";
import type { MediaStoreFiles, StudioPlatform } from "../src/types";
import type { MockPlatformState } from "./harness";
import { getPlatform } from "../src/platform";
import { projectState } from "../src/store";
import { invalidateUsages } from "../src/services/references";
import { toasts } from "../src/services/notify";
import { closeAllTabs, openTab, workspace } from "../src/workspace/workspace";
import { openWorkspaceHome } from "../src/workspace/workspace-home";
import { initLayers, layerHost } from "../src/ui/layers";
import { invalidateMediaCache, uploadAndAssign } from "../src/ui/media-picker";
import {
  duplicateAsset,
  replaceAsset,
  setMediaChangedHandler,
  uploadAssets,
  uploadDestination,
} from "../src/files/media-upload";
import { loadMediaRecord, saveMediaRecord } from "../src/files/media-record";
import { peekMediaMeta, recordImageSize } from "../src/files/media-meta";
import {
  addStoreFile,
  canReadMediaBytes,
  loadStoreInfo,
  moveStoreFile,
  readMediaBytes,
  storeAllows,
  storeInfo,
} from "../src/files/store-files";
import { openStoreFolder, resetMediaStores, storeFolder } from "../src/media/media-backend";
import { shrinkImage } from "../src/media/image-shrink";
import { IMAGE_MODE, renderImageMode } from "../src/media/image-editor";
import {
  canEditImage,
  mediaTabModes,
  openImageEditor,
  openMediaTab,
} from "../src/media/media-open";
import {
  closeMediaPickDialog,
  deleteMediaFile,
  duplicateMediaFile,
  renameMediaFile,
  renderMediaLibrary,
  requestMediaReplace,
  requestMediaUpload,
  resetMediaLibrary,
} from "../src/media/media-library";
import {
  FakeContext,
  PNG_1X1,
  chunk,
  defineCreateBitmap,
  defineOffscreen,
  png,
} from "./image-fixtures";

let bucket: Map<string, Blob>;
let revision = 0;
const revisions = new Map<string, string>();
let info: MediaStoreInfo;
let describing: () => Promise<MediaStoreInfo>;
let refuse: string | null;
let state: MockPlatformState;
let moves: [string, string][];
/** The key of a file's bytes in the store `media`. */
const keyed = (path: string) => `storage/media/${path}`;

function put(path: string, body: Blob): StoreEntry {
  revision += 1;
  bucket.set(path, body);
  revisions.set(path, `r${revision}`);
  return entryOf(path);
}

function entryOf(path: string): StoreEntry {
  return {
    modified: "2026-05-01T00:00:00Z",
    path,
    revision: revisions.get(path)!,
    size: bucket.get(path)!.size,
    type: "file",
  };
}

const files: MediaStoreFiles = {
  describe: () => describing(),
  move: async ({ from, to }) => {
    if (refuse !== null) {
      throw new Error(refuse);
    }
    moves.push([from, to]);
    put(to, bucket.get(from)!);
    bucket.delete(from);
    return {
      errors: [],
      from,
      isDir: false,
      ok: true,
      references: { files: [], filesChanged: 0, refsUpdated: 0 },
      to,
    };
  },
  read: async ({ path }) => await bucket.get(path)!.arrayBuffer(),
  remove: async ({ path }) => {
    if (refuse !== null) {
      throw new Error(refuse);
    }
    bucket.delete(path);
  },
  write: async ({ ifAbsent, path }, data) => {
    if (refuse !== null) {
      throw new Error(refuse);
    }
    return ifAbsent && bucket.has(path) ? null : put(path, data);
  },
};

function install(
  overrides: Partial<StudioPlatform> = {},
  without: ("mediaStoreFiles" | "readFileBytes")[] = [],
): void {
  const platform: Partial<StudioPlatform> = {
    findReferences: async ({ path }: { path?: string }) => ({
      errors: [],
      files: [],
      filesReferencing: 0,
      path: path ?? null,
      refsTotal: 0,
      tagName: null,
    }),
    listDirectory: async () => [],
    listMediaStore: async ({ dir }) => {
      const prefix = dir === "" ? "" : `${dir}/`;
      const inside = [...bucket.keys()].filter((path) => path.startsWith(prefix));
      const direct = inside.filter((path) => !path.slice(prefix.length).includes("/"));
      return { entries: direct.map((path) => entryOf(path)) };
    },
    mediaStoreFiles: files,
    readFileBytes: async () => PNG_1X1.buffer,
    ...overrides,
  };
  ({ state } = installMockPlatform(platform));
  for (const member of without) {
    delete getPlatform()[member];
  }
}

let stage: HTMLElement;

const all = (name: string) => [...stage.querySelectorAll<HTMLElement>(`[part="${name}"]`)];
const part = (name: string) => all(name)[0]!;
const settle = () => flush(10);
const tiles = () => all("tile").map((el) => el.dataset.file ?? "");
const tile = (path: string) => all("tile").find((el) => el.dataset.file === path)!;
const listed = (dir = "") => storeFolder({ dir, store: "media" }).files.map(({ name }) => name);
const uploads = () => state.calls.filter(([call]) => call === "uploadFile");

/** The library looking at the store's root. */
async function openStore(): Promise<void> {
  renderMediaLibrary(surfaceOf(stage), openWorkspaceHome("media"));
  await settle();
  pointer(
    all("filter").find((el) => el.dataset.location === "media")!,
    "click",
  );
  await settle();
}

/** Enough encoded picture to pass for one. */
const PIXELS = chunk(
  "IDAT",
  Array.from({ length: 80 }, () => 1),
);

/** A browser's canvas that encodes a picture of its own size. */
class FakeCanvas {
  /** The size of every canvas made since the last {@link decodesTo}. */
  static made: [number, number][] = [];
  readonly context = new FakeContext();
  readonly size: [number, number];
  constructor(width: number, height: number) {
    this.size = [width, height];
    FakeCanvas.made.push(this.size);
  }
  getContext() {
    return this.context;
  }
  convertToBlob() {
    const bytes = png(...this.size, PIXELS);
    return Promise.resolve(new Blob([bytes], { type: "image/png" }));
  }
}

/** One whose encoder gives nothing back. */
class EmptyCanvas extends FakeCanvas {
  readonly nothing = new Blob([], { type: "image/png" });
  override convertToBlob() {
    return Promise.resolve(this.nothing);
  }
}

/** A picture of `width` × `height`, as a file. */
const picture = (name: string, width: number, height: number, ...chunks: number[][]) =>
  new File([png(width, height, ...chunks)], name, { type: "image/png" });

const real = {
  createImageBitmap: globalThis.createImageBitmap,
  observer: globalThis.IntersectionObserver,
  offscreen: globalThis.OffscreenCanvas,
};

/** A browser that decodes a picture to `width` × `height`. */
function decodesTo(width: number, height: number): [number, number][] {
  FakeCanvas.made = [];
  defineCreateBitmap(() => Promise.resolve({ close: () => {}, height, width }));
  defineOffscreen(FakeCanvas);
  return FakeCanvas.made;
}

beforeEach(() => {
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    value: undefined,
  });
  mountOverlayLayers();
  initLayers();
  resetStudioState({
    isSiteProject: true,
    projectConfig: { name: "Demo", storage: { media: { uploads: true }, other: {} } },
  });
  closeAllTabs();
  resetMediaLibrary();
  bucket = new Map();
  revisions.clear();
  moves = [];
  refuse = null;
  info = { capabilities: { copy: true, move: true, write: true }, delivery: "store" };
  describing = async () => info;
  put("deck.png", new Blob([PNG_1X1]));
  put("photos/pier.png", new Blob([PNG_1X1]));
  install();
  invalidateMediaCache();
  invalidateUsages();
  stage = document.createElement("div");
  document.body.append(stage);
});

afterEach(async () => {
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    value: real.observer,
  });
  defineCreateBitmap(real.createImageBitmap);
  defineOffscreen(real.offscreen);
  setMediaChangedHandler(null);
  closeMediaPickDialog();
  resetMediaLibrary();
  closeAllTabs();
  await flush();
  stage.remove();
});

describe("where an upload goes", () => {
  test("to the store that takes the project's uploads, in a folder named for the collection", () => {
    expect(uploadDestination(null)).toBe("storage/media");
    expect(uploadDestination("pages/index.json")).toBe("storage/media");
    expect(uploadDestination("content/blog/first.md")).toBe("storage/media/blog");
  });

  test("to the project when no store takes them, or the host cannot write to one", () => {
    install({}, ["mediaStoreFiles"]);
    expect(uploadDestination(null)).toBe("public/media");
    install();
    projectState!.projectConfig = { name: "Demo", storage: { media: {} } };
    expect(uploadDestination("content/blog/first.md")).toBe("content/blog/images");
    projectState!.projectConfig = { name: "Demo" };
    expect(uploadDestination(null)).toBe("public/media");
  });

  test("a field's Upload writes the store's URL into the document", async () => {
    openTab({ document: { tagName: "p" }, documentPath: "content/blog/first.md", id: "first" });
    const committed: string[] = [];
    await uploadAndAssign([testFile("a deck.png", "image/png")], (ref) => committed.push(ref));
    expect(committed).toEqual(["/storage/media/blog/a%20deck.png"]);
    expect(bucket.has("blog/a deck.png")).toBe(true);
    expect(uploads()).toEqual([]);
    expect(toasts.at(-1)?.message).toBe("Uploaded a deck.png to blog/ in the store “media”");
  });
});

describe("adding", () => {
  const into = { dir: "storage/media" };

  test("a name in use is never written over", async () => {
    const before = bucket.get("deck.png");
    const added = await uploadAssets(
      [testFile("deck.png", "image/png"), testFile("deck.png", "image/png")],
      into,
    );
    expect(added.map(({ name }) => name)).toEqual(["deck-1.png", "deck-2.png"]);
    expect(bucket.get("deck.png")).toBe(before);
    expect(toasts.at(-1)?.message).toBe("Uploaded 2 files to the store “media”");
  });

  test("it stops asking for a free name in the end", async () => {
    const names = Array.from({ length: 200 }, () => "deck.png");
    await expect(addStoreFile({ dir: "", store: "media" }, names, new Blob())).rejects.toThrow(
      "already has 100 files with this name",
    );
    await expect(addStoreFile({ dir: "", store: "media" }, [], new Blob())).rejects.toThrow();
  });

  test("a refusal is reported for each file", async () => {
    refuse = "The key may not write.";
    expect(await uploadAssets([testFile("new.png", "image/png")], into)).toEqual([]);
    expect(toasts.at(-1)?.message ?? "").not.toContain("Uploaded new.png");
  });

  test("a file over the host's limit is not sent", async () => {
    install({ assetCapabilities: { maxUploadBytes: 2 } });
    expect(await uploadAssets([picture("big.png", 9, 9)], into)).toEqual([]);
    expect(bucket.has("big.png")).toBe(false);
  });

  test("a picture wider than the store keeps is made smaller first", async () => {
    info = { ...info, maxWidth: 100 };
    const drawn = decodesTo(400, 200);
    await uploadAssets([picture("wide.png", 400, 200), picture("small.png", 80, 60)], into);
    expect(drawn).toEqual([[100, 50]]);
    const stored = new Uint8Array(await bucket.get("wide.png")!.arrayBuffer());
    expect(stored).toEqual(png(100, 50, PIXELS));
    // One already small enough is not encoded again.
    expect(new Uint8Array(await bucket.get("small.png")!.arrayBuffer())).toEqual(png(80, 60));
  });

  test("one that cannot be made smaller is added whole, and says so", async () => {
    info = { ...info, maxWidth: 100 };
    await uploadAssets([picture("moving.png", 400, 200, chunk("acTL"), chunk("IDAT"))], into);
    expect(bucket.has("moving.png")).toBe(true);
    const said = toasts.map(({ message }) => message);
    expect(said).toContain("moving.png was added at its full size.");
  });

  test("the library adds to the folder it shows, by a drop and by its Upload", async () => {
    await openStore();
    expect(all("upload")).toHaveLength(1);
    expect(part("upload").getAttribute("title")).toBe("Upload into the store “media”");
    const dropped = [testFile("new.png", "image/png")];
    dragEvent(part("media-library"), "dragover", dropped);
    await settle();
    expect(part("media-library").dataset.drop).toBe("true");
    dragEvent(part("media-library"), "drop", dropped);
    await settle();
    expect(bucket.has("new.png")).toBe(true);
    expect(tiles()).toEqual(["storage/media/deck.png", "storage/media/new.png"]);
    expect(tile(keyed("new.png")).getAttribute("aria-selected")).toBe("true");
    // The command keeps to a place that can take an upload.
    requestMediaUpload();
    await settle();
    expect(tiles()).toContain("storage/media/new.png");
  });

  test("an empty folder says where an upload goes", async () => {
    bucket.clear();
    await openStore();
    expect(part("empty-detail").textContent).toContain("saved in the store “media”");
  });
});

describe("changing", () => {
  test("a selected file has every verb, and its focal point is saved into the store's file", async () => {
    await openStore();
    pointer(tile(keyed("deck.png")), "click");
    await settle();
    for (const verb of ["replace", "rename", "duplicate", "delete", "edit-image", "alt-field"]) {
      expect([verb, all(verb).length]).not.toEqual([verb, 0]);
    }
    const across = part("focus-x");
    Object.assign(across, { value: "25" });
    across.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(await loadMediaRecord(keyed("deck.png"))).toMatchObject({
      record: { focus: { x: 0.25, y: 0.5 } },
    });
    expect(await bucket.get("deck.png")!.text()).toContain("areaOfInterest");
    pointer(tile(keyed("deck.png")), "contextmenu");
    await settle();
    const menu = layerHost("popover").textContent;
    for (const verb of ["Rename…", "Duplicate", "Replace…", "Delete"]) {
      expect(menu).toContain(verb);
    }
  });

  test("a store that does not move files offers no Rename, and refuses one by name", async () => {
    info = { ...info, capabilities: { copy: false, move: false, write: true } };
    await openStore();
    pointer(tile(keyed("deck.png")), "click");
    await settle();
    expect(all("rename")).toEqual([]);
    expect(all("replace")).toHaveLength(1);
    pointer(tile(keyed("deck.png")), "contextmenu");
    await settle();
    expect(layerHost("popover").textContent).not.toContain("Rename");
    expect(await renameMediaFile(keyed("deck.png"))).toBeNull();
    expect(moves).toEqual([]);
  });

  test("Rename moves it, keeps its size, and warns that the live site loads it", async () => {
    await openStore();
    recordImageSize(keyed("deck.png"), 30, 20);
    openMediaTab(keyed("deck.png"));
    const pending = renameMediaFile(keyed("deck.png"));
    await settle();
    expect(topDialog()!.textContent).toContain("missing there until you publish again");
    await answerPromptDialog("harbour.png");
    expect(await pending).toBe(keyed("harbour.png"));
    expect(moves).toEqual([["deck.png", "harbour.png"]]);
    expect(listed()).toEqual(["harbour.png"]);
    expect(peekMediaMeta(keyed("harbour.png"))).toMatchObject({ height: 20, width: 30 });
    expect(workspace.tabs.has(keyed("harbour.png"))).toBe(true);
    expect(state.calls.some(([call]) => call === "renameFile")).toBe(false);
  });

  test("a name the folder holds is refused before the store is asked", async () => {
    put("logo.png", new Blob([PNG_1X1]));
    await openStore();
    const pending = renameMediaFile(keyed("deck.png"));
    await settle();
    await answerPromptDialog("logo.png");
    await settle();
    expect(moves).toEqual([]);
    await answerPromptDialog(null);
    expect(await pending).toBeNull();
  });

  test("Delete removes it from the store alone, saying what the live site loses", async () => {
    await openStore();
    const pending = deleteMediaFile(keyed("deck.png"));
    await settle();
    expect(topDialog()!.textContent).toContain("it disappears there now");
    topDialog()!.dispatchEvent(new Event("confirm"));
    expect(await pending).toBe(true);
    expect(bucket.has("deck.png")).toBe(false);
    expect(tiles()).toEqual([]);
    expect(state.calls.some(([call]) => call === "deleteFile")).toBe(false);
  });

  test("a delete the store refuses leaves the file listed", async () => {
    info = { ...info, delivery: "site" };
    await openStore();
    refuse = "The key may not delete.";
    const pending = deleteMediaFile(keyed("deck.png"));
    await settle();
    expect(topDialog()!.textContent).not.toContain("published site");
    topDialog()!.dispatchEvent(new Event("confirm"));
    expect(await pending).toBe(false);
    expect(listed()).toEqual(["deck.png"]);
  });

  test("Duplicate copies the bytes as they are, beside the original", async () => {
    info = { ...info, maxWidth: 1 };
    put("photos/wide.png", picture("wide.png", 90, 90));
    openStoreFolder({ dir: "photos", store: "media" });
    await settle();
    expect(await duplicateMediaFile(keyed("photos/wide.png"))).toBe(keyed("photos/wide-copy.png"));
    expect(bucket.get("photos/wide-copy.png")!.size).toBe(bucket.get("photos/wide.png")!.size);
    expect(listed("photos")).toEqual(["pier.png", "wide.png", "wide-copy.png"]);
    const copy = await duplicateAsset(keyed("deck.png"));
    expect(copy?.path).toBe(keyed("deck-copy.png"));
  });

  test("Replace fits the new picture to the store and forgets the old one's size", async () => {
    info = { ...info, maxWidth: 100 };
    const announced: [string, string | undefined][] = [];
    setMediaChangedHandler((dir, overwritten) => {
      announced.push([dir, overwritten]);
    });
    openStoreFolder({ dir: "", store: "media" });
    await settle();
    recordImageSize(keyed("deck.png"), 1, 1);
    decodesTo(400, 200);
    expect(await replaceAsset(keyed("deck.png"), picture("new.png", 400, 200))).toBe(true);
    expect(listed()).toEqual(["deck.png"]);
    expect(peekMediaMeta(keyed("deck.png"))?.width).toBeNull();
    expect(peekMediaMeta(keyed("deck.png"))?.bytes).toBe(bucket.get("deck.png")!.size);
    expect(announced).toEqual([["storage/media", keyed("deck.png")]]);
    expect(uploads()).toEqual([]);
    refuse = "The key may not write.";
    expect(await replaceAsset(keyed("deck.png"), picture("new.png", 9, 9))).toBe(false);
  });

  test("alt text is written into the file in the store", async () => {
    const record = { alt: "The pier", focus: null, tags: ["sea"] };
    expect(await loadMediaRecord(keyed("deck.png"))).toMatchObject({ status: "ready" });
    expect(await saveMediaRecord(keyed("deck.png"), record)).toBeNull();
    expect(await bucket.get("deck.png")!.text()).toContain("The pier");
    expect(await loadMediaRecord(keyed("deck.png"))).toEqual({ record, status: "ready" });
  });

  test("nothing moves between stores, or from a store into the project", async () => {
    await expect(moveStoreFile(keyed("deck.png"), "storage/other/deck.png")).rejects.toThrow(
      "from one store to another",
    );
    await expect(moveStoreFile("public/a.png", keyed("a.png"))).rejects.toThrow();
  });
});

describe("editing a picture", () => {
  test("a store's picture opens in the Image editor while the store takes writes", async () => {
    await loadStoreInfo("media");
    expect(canEditImage(keyed("deck.png"))).toBe(true);
    // Its text has no document to save it.
    expect(mediaTabModes(keyed("logo.svg"))).toHaveLength(1);
    expect(openImageEditor(keyed("deck.png"))?.session.ui.canvasMode).toBe(IMAGE_MODE);
    // What gets a project's picture back does not get this one back.
    renderImageMode(surfaceOf(stage), workspace.tabs.get(keyed("deck.png"))!);
    await settle();
    expect(stage.textContent).toContain("are not in source control");
  });

  test("a store that turns out not to take them sends the tab back to its viewer", async () => {
    info = { ...info, capabilities: { copy: false, move: false, write: false } };
    // Nobody knows yet, so the tab opens as asked.
    expect(openImageEditor(keyed("deck.png"))).not.toBeNull();
    await settle();
    const tab = workspace.tabs.get(keyed("deck.png"))!;
    expect(tab.capabilities.modes).not.toContain(IMAGE_MODE);
    expect(tab.session.ui.canvasMode).not.toBe(IMAGE_MODE);
    expect(toasts.at(-1)?.message).toContain("does not let Studio change its files");
    expect(mediaTabModes(keyed("deck.png"))).toHaveLength(1);
    requestMediaReplace(keyed("deck.png"));
    expect(toasts.at(-1)?.message).toContain("cannot be replaced here");
  });
});

describe("what a store allows", () => {
  test("is asked once, and is nothing until it is known", async () => {
    let asked = 0;
    describing = async () => {
      asked += 1;
      return info;
    };
    expect(storeInfo("media")).toBeNull();
    expect(storeAllows("media", "write")).toBe(false);
    await settle();
    expect(storeAllows("media", "write")).toBe(true);
    expect(asked).toBe(1);
    // What it said stands while it is asked again.
    void loadStoreInfo("media");
    expect(storeAllows("media", "write")).toBe(true);
  });

  test("an answer from before a project switch is dropped, and a failure is nothing", async () => {
    let answer: (value: MediaStoreInfo) => void = () => {};
    describing = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    void loadStoreInfo("media");
    resetMediaStores();
    answer(info);
    await settle();
    describing = () => Promise.reject(new Error("no answer"));
    expect(storeInfo("media")).toBeNull();
    await settle();
    expect(storeAllows("media", "write")).toBe(false);
  });

  test("a host without the members reads and writes no store", async () => {
    install({}, ["mediaStoreFiles", "readFileBytes"]);
    expect(canReadMediaBytes(keyed("deck.png"))).toBe(false);
    expect(await loadStoreInfo("media")).toBeNull();
    await expect(readMediaBytes(keyed("deck.png"))).rejects.toThrow("the files of a store");
    await expect(readMediaBytes("public/a.png")).rejects.toThrow("raw bytes");
  });
});

describe("a folder being read", () => {
  test("a file added meanwhile is listed once when its page brings it again", async () => {
    let release: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    install({
      listMediaStore: async ({ cursor, dir }) => {
        if (dir === "") {
          return { cursor: "2", entries: [entryOf("deck.png")] };
        }
        await waiting;
        return { entries: [entryOf("photos/pier.png")], ...(cursor && { cursor }) };
      },
    });
    openStoreFolder({ dir: "", store: "media" });
    openStoreFolder({ dir: "photos", store: "media" });
    await flush();
    await uploadAssets([testFile("pier.png", "image/png")], { dir: "storage/media/photos" });
    expect(listed("photos")).toEqual(["pier-1.png"]);
    release();
    await settle();
    expect(listed("photos")).toEqual(["pier-1.png", "pier.png"]);
    // The folder itself appears in its parent, though no page has named it yet.
    const { folders } = storeFolder({ dir: "", store: "media" });
    expect(folders.map(({ name }) => name)).toEqual(["photos"]);
  });
});

describe("making a picture smaller", () => {
  test("leaves alone what Studio does not write, and a turned picture that fits", async () => {
    const movie = testFile("walk.mp4", "video/mp4");
    expect(await shrinkImage(movie, 100)).toEqual({ file: movie, kept: "" });
    const gif = testFile("a.gif", "image/gif");
    expect(await shrinkImage(gif, 100)).toEqual({ file: gif, kept: "" });
    // Stored on its side: 400 wide in the file, and 90 as anyone sees it.
    decodesTo(90, 400);
    const turned = picture("turned.png", 400, 90);
    const answer = await shrinkImage(turned, 100);
    expect(answer.file).toBe(turned);
    expect(answer.kept).toBe("");
  });

  test("says why a picture stayed as it was", async () => {
    const wide = picture("wide.png", 400, 200);
    defineCreateBitmap(() => Promise.reject(new Error("bad pixels")));
    const failed = await shrinkImage(wide, 100);
    expect(failed.kept).toContain("bad pixels");
    decodesTo(400, 200);
    const empty = await shrinkImage(wide, 100, { Offscreen: EmptyCanvas });
    expect(empty.file).toBe(wide);
    expect(empty.kept).not.toBe("");
  });
});
