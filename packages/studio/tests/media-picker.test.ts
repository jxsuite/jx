/**
 * The media picker's two surfaces, and the flow that decides what they say.
 *
 * Both are documents now, so the assertions address `part` names rather than class names — a
 * document emits no class, and `[part="browse"]` is the handle `ui/regions.ts` derives
 * `inspector/field:<prop>/browse` from. Three contracts changed hands with the conversion and are
 * re-authored here rather than deleted:
 *
 * - **Dismissal is the platform's.** The panel is a `jx-popover`, so Escape, light dismissal and the
 *   top layer are the popover's own contract; the lit version bound two document listeners and
 *   armed one of them a frame late. What is asserted is that the panel declares `popover="auto"`
 *   and that a platform close tears the slot down and tells the flow.
 * - **The viewport clamp is the kit's.** The lit version measured its own box twice and wrote
 *   `left`/`top` back. The panel is placed by the anchor's box now and `jx-popover` clamps it, so
 *   what is asserted is the placement handed over, and that nothing writes inline geometry.
 * - **A repaint is an update, not a re-render.** `renderMediaPicker` returned a template every caller
 *   re-rendered; `mountMediaPicker` mounts once and moves the scope, so the same host called twice
 *   holds ONE field.
 */
import {
  flush,
  installMockPlatform,
  mountOverlayLayers,
  resetWorkspaceWithTab,
  pointer,
  resetStudioState,
  setValue,
  stubRect,
  testFile,
  pause,
} from "./harness";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { INPUT_DEBOUNCE } from "../src/ui/timing";
import type { DirEntry } from "../src/types";

const {
  invalidateMediaCache,
  isMediaScanPath,
  mountMediaPicker,
  onProjectMediaChange,
  openFullMediaPicker,
  projectMediaFiles,
  showMediaPickerPopover,
  unmountMediaPicker,
  uploadAndAssign,
} = await import("../src/ui/media-picker");
const { closeMediaPickDialog } = await import("../src/media/media-library");
const { openMediaBrowserSurface } = await import("../src/surfaces/media-browser");
const { initLayers, layerHost } = await import("../src/ui/layers");

// ─── Deterministic requestAnimationFrame ─────────────────────────────────────

const realRaf = globalThis.requestAnimationFrame;
let rafQueue: FrameRequestCallback[] = [];
globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
  rafQueue.push(cb);
  return rafQueue.length;
};

function runRaf() {
  const queue = rafQueue;
  rafQueue = [];
  for (const cb of queue) {
    cb(0);
  }
}

afterAll(() => {
  globalThis.requestAnimationFrame = realRaf;
});

// ─── Platform with a directory tree (media-picker reads entry.type) ─────────

const defaultTree = {
  public: [
    { name: "logo.png", path: "public/logo.png", type: "file" },
    { name: "clip.mp4", path: "public/clip.mp4", type: "file" },
    { name: "notes.txt", path: "public/notes.txt", type: "file" },
    { name: "README", path: "public/README", type: "file" },
    { name: ".hidden", path: "public/.hidden", type: "file" },
    { name: "img", path: "public/img", type: "directory" },
    { name: "missing", path: "public/missing", type: "directory" },
  ],
  "public/img": [{ name: "photo.JPG", path: "public/img/photo.JPG", type: "file" }],
} satisfies Record<string, DirEntry[]>;

/** The default tree's listing of one directory, empty for a directory it does not hold. */
/**
 * The project root's listing a tree implies: a folder for every top-level segment it names. The
 * scan lists the root first and walks only the scan roots it finds there.
 */
function rootListing(tree: Record<string, DirEntry[]>): DirEntry[] {
  const top = new Set(Object.keys(tree).map((dir) => dir.split("/")[0]!));
  return [...top].map((name) => ({ name, path: name, type: "directory" }));
}

function defaultListing(dir: string): DirEntry[] {
  if (dir === ".") {
    return rootListing(defaultTree);
  }
  return new Map<string, DirEntry[]>(Object.entries(defaultTree)).get(dir) ?? [];
}

function installTree(tree: Record<string, DirEntry[]>, canvasUrl?: string) {
  installMockPlatform({
    ...(canvasUrl != null && { canvasUrl }),
    listDirectory: async (dir: string) => {
      const entries = dir === "." && !tree[dir] ? rootListing(tree) : tree[dir];
      if (!entries) {
        throw new Error(`ENOENT: ${dir}`);
      }
      return entries;
    },
  });
}

// ─── Reaching the two surfaces ───────────────────────────────────────────────

/** The open browser panel, which owns its own slot inside the popover layer. */
function panel(): HTMLElement | null {
  return layerHost("popover").querySelector<HTMLElement>('jx-popover[part="media-browser"]');
}

function rows(): HTMLElement[] {
  return [...(panel()?.querySelectorAll<HTMLElement>('[part="row"]') ?? [])];
}

function rowPaths(): (string | undefined)[] {
  return rows().map((row) => row.dataset.path);
}

/** Each row's caption, or `undefined` where the file's size is unknown. */
function captions(): (string | undefined)[] {
  return rows().map((row) => row.querySelector('[part="row-caption"]')?.textContent.trim());
}

function emptyLine(): string | null {
  return panel()?.querySelector('[part="empty"]')?.textContent.trim() ?? null;
}

function moreLine(): string | null {
  return panel()?.querySelector('[part="more"]')?.textContent.trim() ?? null;
}

function filterInput(): HTMLInputElement {
  return panel()!.querySelector<HTMLInputElement>('[part="filter"] [part="input"]')!;
}

/** Close the panel the way the platform does — the one event `openPopoverSurface` listens for. */
function closeFromPlatform() {
  const open = panel();
  if (open) {
    open.hidePopover();
  }
}

/** The one element drawn under a part, failing the test by name when it is missing. */
function partIn(host: HTMLElement, name: string): HTMLElement {
  const found = host.querySelector(`[part="${name}"]`);
  if (!(found instanceof HTMLElement)) {
    throw new TypeError(`the field drew no ${name} part`);
  }
  return found;
}

/** The Browse control — the handle `ui/regions.ts` derives its region from. */
function browseButton(host: HTMLElement): HTMLElement {
  return partIn(host, "browse");
}

/** The Upload control, which opens the OS file picker. */
function uploadButton(host: HTMLElement): HTMLElement {
  return partIn(host, "upload");
}

/**
 * Press Upload with `HTMLInputElement.prototype.click` stubbed, and return the input it clicked.
 * The real click() would open an OS dialog; in happy-dom there is nothing to open, and the call's
 * receiver is the picker the field built.
 */
function pressUpload(host: HTMLElement): HTMLInputElement | null {
  const click = spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
  try {
    pointer(uploadButton(host), "click");
    const receiver = click.mock.contexts.at(-1);
    return receiver instanceof HTMLInputElement ? receiver : null;
  } finally {
    click.mockRestore();
  }
}

function fieldInput(host: HTMLElement): HTMLInputElement {
  return host.querySelector<HTMLInputElement>('[part="value"] [part="input"]')!;
}

function thumb(host: HTMLElement): HTMLElement | null {
  return host.querySelector('[part="thumb"]');
}

/** The hosts a test mounted, torn down between tests so no document outlives its file. */
let hosts: HTMLElement[] = [];

/**
 * Mount a field and let the listing land. The first mount kicks off the async cache load; a second
 * call updates the same document, which is what a repaint does.
 */
async function mountField(value: string, onCommit: (v: string) => void = () => {}) {
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  mountMediaPicker(host, "src", value, onCommit);
  await flush();
  mountMediaPicker(host, "src", value, onCommit);
  await flush();
  return host;
}

/** Mount a field, press Browse, and let the panel mount. */
async function openBrowser(onCommit: (v: string) => void = () => {}) {
  const host = await mountField("", onCommit);
  pointer(browseButton(host), "click");
  await flush();
  return host;
}

beforeAll(() => {
  mountOverlayLayers();
  initLayers();
});

beforeEach(() => {
  resetStudioState();
  invalidateMediaCache();
  installTree(defaultTree);
});

afterEach(async () => {
  closeFromPlatform();
  for (const host of hosts) {
    unmountMediaPicker(host);
    host.remove();
  }
  hosts = [];
  await flush();
  rafQueue = [];
});

// ─── Cache collection ────────────────────────────────────────────────────────

describe("media cache collection", () => {
  test("recurses directories, filters by media extension, strips public/ prefix", async () => {
    await openBrowser();
    expect(rowPaths()).toEqual(["/logo.png", "/clip.mp4", "/img/photo.JPG"]);
  });

  test("image entries get a thumbnail, non-images do not", async () => {
    await openBrowser();
    // No cross-origin loopback registered => the thumbnail src falls back to the relative path.
    expect(rows()[0]?.querySelector("img")?.getAttribute("src")).toBe("/logo.png");
    expect(rows()[1]?.querySelector("img")).toBeNull();
  });

  test("row thumbnail src is loopback-absolute when a cross-origin canvasUrl is registered", async () => {
    invalidateMediaCache();
    installTree(defaultTree, "http://127.0.0.1:54321/__studio__/canvas.html");
    await openBrowser();
    expect(rows()[0]?.querySelector("img")?.getAttribute("src")).toBe(
      "http://127.0.0.1:54321/logo.png",
    );
  });

  test("callers asking while the walk runs share it rather than starting another", async () => {
    let walks = 0;
    installMockPlatform({
      listDirectory: async (dir: string) => {
        if (dir === "public") {
          walks += 1;
        }
        return defaultListing(dir);
      },
    });
    // The Site panel asks on every Navigator paint; several paints land before the walk does.
    const answers = [projectMediaFiles(), projectMediaFiles(), projectMediaFiles()];
    expect(answers).toEqual([null, null, null]);
    await flush();
    expect(walks).toBe(1);
    expect(projectMediaFiles()?.map((file) => file.file)).toEqual([
      "public/logo.png",
      "public/clip.mp4",
      "public/img/photo.JPG",
    ]);
  });

  test("a surface that tracked the listing runs again when the walk lands, and when it is dropped", async () => {
    const { effect } = await import("../src/reactivity");
    const { trackProjectMedia } = await import("../src/ui/media-picker");
    installMockPlatform({ listDirectory: (dir: string) => Promise.resolve(defaultListing(dir)) });
    const seen: (number | null)[] = [];
    const runner = effect(() => {
      trackProjectMedia();
      seen.push(projectMediaFiles()?.length ?? null);
    });
    await flush();
    invalidateMediaCache();
    await flush();
    runner.effect.stop();
    expect(seen[0]).toBeNull();
    expect(seen).toContain(3);
    expect(seen.filter((n) => n === null).length).toBeGreaterThan(1);
  });

  test("a walk that started before an invalidation cannot land after it", async () => {
    let release: (entries: DirEntry[]) => void = () => {};
    let held = true;
    installMockPlatform({
      listDirectory: (dir: string) => {
        if (dir === "public" && held) {
          held = false;
          return new Promise<DirEntry[]>((resolve) => {
            release = resolve;
          });
        }
        return Promise.resolve(defaultListing(dir));
      },
    });
    const first = projectMediaFiles();
    // An upload lands mid-walk: the listing in flight no longer describes the project.
    invalidateMediaCache();
    expect([first, projectMediaFiles()]).toEqual([null, null]);
    await flush();
    release([{ name: "stale.png", path: "public/stale.png", type: "file" }]);
    await flush();
    expect(projectMediaFiles()?.map((file) => file.file)).toEqual([
      "public/logo.png",
      "public/clip.mp4",
      "public/img/photo.JPG",
    ]);
  });

  test("invalidateMediaCache forces reload; an unreadable root yields an empty browser", async () => {
    await mountField("");
    invalidateMediaCache();
    installTree({});
    const host = await mountField("");
    // Both buttons still render — a project with no media yet is exactly when Upload matters, and
    // The panel states the emptiness rather than the field hiding its own affordances.
    expect(browseButton(host)).not.toBeNull();
    expect(uploadButton(host)).not.toBeNull();
    pointer(browseButton(host), "click");
    await flush();
    expect(rows()).toHaveLength(0);
    // An empty project says so, rather than "No matches" over a search nobody typed.
    expect(emptyLine()).toBe("No media in this project yet");
  });
});

// ─── The field ───────────────────────────────────────────────────────────────

/** A keystroke: the `input` event alone, leaving the pause to run. */
function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("the media field", () => {
  test("shows a thumbnail for image values only", async () => {
    const withImage = await mountField("/logo.png");
    // No cross-origin loopback registered => the thumb src falls back to the relative path.
    expect(thumb(withImage)?.getAttribute("src")).toBe("/logo.png");

    const withVideo = await mountField("/clip.mp4");
    expect(thumb(withVideo)).toBeNull();

    const empty = await mountField("");
    expect(thumb(empty)).toBeNull();
  });

  test("thumb src is loopback-absolute when a cross-origin canvasUrl is registered", async () => {
    invalidateMediaCache();
    installTree(defaultTree, "http://127.0.0.1:54321/__studio__/canvas.html");
    const withImage = await mountField("/logo.png");
    expect(thumb(withImage)?.getAttribute("src")).toBe("http://127.0.0.1:54321/logo.png");
  });

  test("the field takes the edited prop as its accessible name", async () => {
    const host = await mountField("/logo.png");
    expect(fieldInput(host).getAttribute("aria-label")).toBe("Src");
  });

  test("typing into the field commits the value once typing pauses", async () => {
    const seen: string[] = [];
    const host = await mountField("/logo.png", (v) => seen.push(v));
    typeInto(fieldInput(host), "/other.png");
    expect(seen).toEqual([]);
    await pause(INPUT_DEBOUNCE + 60);
    expect(seen).toEqual(["/other.png"]);
  });

  test("a change writes the typed path at once and cancels the keystroke", async () => {
    const seen: string[] = [];
    const host = await mountField("/logo.png", (v) => seen.push(v));
    setValue(fieldInput(host), "/other.png");
    expect(seen).toEqual(["/other.png"]);
    await pause(INPUT_DEBOUNCE + 60);
    expect(seen).toEqual(["/other.png"]);
  });

  test("focusing the field re-triggers the (already loaded) cache load", async () => {
    const host = await mountField("");
    fieldInput(host).dispatchEvent(new Event("focus", { bubbles: true }));
    await flush();
    // Cache still intact — the browser still lists media.
    pointer(browseButton(host), "click");
    await flush();
    expect(rows()).toHaveLength(3);
  });

  test("a camelCase prop reads as a label in the accessible name", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    hosts.push(host);
    mountMediaPicker(host, "heroImage", "/logo.png", () => {});
    await flush();
    expect(fieldInput(host).getAttribute("aria-label")).toBe("Hero Image");
  });

  test("a repaint updates the mounted field rather than mounting a second one", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    hosts.push(host);
    mountMediaPicker(host, "src", "/logo.png", () => {});
    await flush();
    mountMediaPicker(host, "poster", "/clip.mp4", () => {});
    await flush();
    expect(host.querySelectorAll('[part="media-field"]')).toHaveLength(1);
    expect(fieldInput(host).getAttribute("aria-label")).toBe("Poster");
    expect(fieldInput(host).value).toBe("/clip.mp4");
    // The value moved with the repaint, so the thumbnail went with it.
    expect(thumb(host)).toBeNull();
  });

  test("a repaint re-points the commit callback at the row standing now", async () => {
    const first: string[] = [];
    const second: string[] = [];
    const host = await mountField("/logo.png", (v) => first.push(v));
    mountMediaPicker(host, "src", "/logo.png", (v) => second.push(v));
    await flush();
    typeInto(fieldInput(host), "/other.png");
    await pause(INPUT_DEBOUNCE + 60);
    expect(first).toEqual([]);
    expect(second).toEqual(["/other.png"]);
  });

  test("unmounting empties the host, and a mount disposed before it lands leaves nothing", async () => {
    const host = await mountField("/logo.png");
    unmountMediaPicker(host);
    expect(host.querySelector('[part="media-field"]')).toBeNull();
    // Idempotent: a host with no field is not an error.
    unmountMediaPicker(host);

    const early = document.createElement("div");
    document.body.append(early);
    hosts.push(early);
    mountMediaPicker(early, "src", "", () => {});
    unmountMediaPicker(early);
    await flush();
    expect(early.querySelector('[part="media-field"]')).toBeNull();
  });
});

// ─── The browser ─────────────────────────────────────────────────────────────

describe("the media browser", () => {
  test("selecting a row commits the value and dismisses", async () => {
    const seen: string[] = [];
    await openBrowser((v) => seen.push(v));
    pointer(rows()[2]!, "click");
    await flush();
    expect(seen).toEqual(["/img/photo.JPG"]);
    expect(panel()).toBeNull();
  });

  test("the filter narrows the list; no matches states the emptiness", async () => {
    await openBrowser();
    setValue(filterInput(), "PHOTO");
    await flush();
    expect(rowPaths()).toEqual(["/img/photo.JPG"]);

    setValue(filterInput(), "zzz");
    await flush();
    expect(rows()).toHaveLength(0);
    expect(emptyLine()).toBe("No matches");
  });

  test("dismissal is the platform's: the panel is an auto popover in its own slot", async () => {
    const host = await openBrowser();
    expect(panel()?.getAttribute("popover")).toBe("auto");
    // The invoker is the control that opened it, so a second press toggles rather than reopens.
    expect(browseButton(host)).not.toBeNull();
    /* The region rides on the panel as well as the slot, and the panel is the last carrier: the
       slot around a fixed-position popover measures empty, and the camera takes the last match. */
    const carriers = [
      ...layerHost("popover").querySelectorAll('[data-jx-region="overlay.menu:media-picker"]'),
    ];
    expect(carriers.at(-1)?.localName).toBe("jx-popover");
    closeFromPlatform();
    await flush();
    // The slot goes with the panel: nothing is left in the layer to shadow the next one.
    expect(panel()).toBeNull();
    expect(layerHost("popover").querySelector('[data-jx-region="overlay.menu:media-picker"]')).toBe(
      null,
    );
  });

  test("a pick after a platform dismissal commits nothing", async () => {
    const seen: string[] = [];
    await openBrowser((v) => seen.push(v));
    const row = rows()[0]!;
    closeFromPlatform();
    await flush();
    pointer(row, "click");
    expect(seen).toEqual([]);
  });

  test("opening a second browser replaces the first", async () => {
    const host = await openBrowser();
    pointer(browseButton(host), "click");
    await flush();
    expect(layerHost("popover").querySelectorAll('jx-popover[part="media-browser"]')).toHaveLength(
      1,
    );
  });

  test("the panel is placed at the anchor's box and writes no inline geometry", async () => {
    const host = await mountField("");
    const button = browseButton(host);
    stubRect(button, { height: 20, left: 120, top: 300, width: 24 });
    pointer(button, "click");
    await flush();
    const open = panel()!;
    // `jx-popover` takes x/y as props and clamps them itself; nothing here measures the panel.
    expect(open.style.left).toBe("");
    expect(open.style.top).toBe("");
    const vars = open.getAttribute("style") ?? "";
    expect(vars).toContain("120px");
    expect(vars).toContain("324px");
  });

  test("the filter takes the caret when the panel opens", async () => {
    await openBrowser();
    expect(document.activeElement).toBe(filterInput());
  });

  test("a panel closed before it mounts focuses nothing and leaves no slot", async () => {
    const handle = openMediaBrowserSurface(
      {
        browseAllLabel: "Browse all media…",
        emptyLabel: "No matches",
        filter: "",
        location: "",
        locations: [],
        locationsState: "hidden",
        moreLabel: "",
        moreState: "hidden",
        rows: [],
        rowsState: "empty",
        x: 0,
        y: 0,
      },
      {
        browseAll: () => {},
        measure: () => {},
        openLocation: () => {},
        pick: () => {},
        setFilter: () => {},
        showMore: () => {},
      },
      null,
    );
    handle.close();
    await flush();
    expect(handle.isOpen()).toBe(false);
    expect(panel()).toBeNull();
  });

  test("more than 50 entries are listed to the cap, and the count is the control that lists the rest", async () => {
    invalidateMediaCache();
    const many: DirEntry[] = [];
    for (let i = 0; i < 120; i++) {
      many.push({ name: `pic-${i}.png`, path: `public/pic-${i}.png`, type: "file" });
    }
    installTree({ public: many });
    await openBrowser();
    expect(rows()).toHaveLength(50);
    expect(moreLine()).toBe("Show 50 more");
    panel()!.querySelector<HTMLElement>('[part="more"]')!.click();
    await flush();
    expect(rows()).toHaveLength(100);
    expect(moreLine()).toBe("Show 20 more");
    panel()!.querySelector<HTMLElement>('[part="more"]')!.click();
    await flush();
    // Every file the Media workspace lists, and no marker left over.
    expect(rows()).toHaveLength(120);
    expect(moreLine()).toBeNull();
  });

  test("a fresh panel starts at the cap again", async () => {
    invalidateMediaCache();
    const many: DirEntry[] = [];
    for (let i = 0; i < 60; i++) {
      many.push({ name: `pic-${i}.png`, path: `public/pic-${i}.png`, type: "file" });
    }
    installTree({ public: many });
    await openBrowser();
    panel()!.querySelector<HTMLElement>('[part="more"]')!.click();
    await flush();
    expect(rows()).toHaveLength(60);
    closeFromPlatform();
    await flush();
    await openBrowser();
    expect(rows()).toHaveLength(50);
    expect(moreLine()).toBe("Show 10 more");
  });
});

// ─── Upload ──────────────────────────────────────────────────────────────────

describe("media picker upload", () => {
  test("the Upload button opens a multi-file picker restricted to media types", async () => {
    const host = await mountField("");
    const created = pressUpload(host);

    expect(created).not.toBeNull();
    expect(created!.type).toBe("file");
    expect(created!.multiple).toBe(true);
    expect(created!.accept).toContain("image/*");
  });

  test("choosing files in that picker uploads them and assigns the first", async () => {
    installMockPlatform();
    const commits: string[] = [];
    const host = await mountField("", (v) => commits.push(v));
    const created = pressUpload(host);
    // Happy-dom's `files` is read-only, and the OS is what would have written it.
    Object.defineProperty(created!, "files", {
      configurable: true,
      value: [testFile("hero.png")],
    });
    created!.dispatchEvent(new Event("change"));
    await flush();
    expect(commits).toEqual(["/media/hero.png"]);
  });

  test("a picker dismissed without choosing anything commits nothing", async () => {
    installMockPlatform();
    const commits: string[] = [];
    const host = await mountField("", (v) => commits.push(v));
    const created = pressUpload(host);
    created!.dispatchEvent(new Event("change"));
    await flush();
    expect(commits).toEqual([]);
  });

  test("uploadAndAssign commits the first upload's ref", async () => {
    const { state } = installMockPlatform();
    const commits: string[] = [];

    await uploadAndAssign([testFile("hero.png"), testFile("second.png")], (v) => commits.push(v));

    // Both files land, but only the first fills the single-valued field.
    expect(state.calls.filter((c) => c[0] === "uploadFile")).toHaveLength(2);
    expect(commits).toEqual(["/media/hero.png"]);
  });

  test("uploadAndAssign commits nothing when every upload failed", async () => {
    installMockPlatform({ uploadFile: () => Promise.reject(new Error("nope")) });
    const commits: string[] = [];

    await uploadAndAssign([testFile("hero.png")], (v) => commits.push(v));

    expect(commits).toEqual([]);
  });
});

// ─── Content-relative thumbnails ─────────────────────────────────────────────

describe("media field thumbnail for a content entry", () => {
  test("a content-relative value previews at its mounted URL, not against index.html", async () => {
    resetStudioState({ projectConfig: { content: { posts: { source: "./content/posts/" } } } });
    resetWorkspaceWithTab(undefined, { documentPath: "content/posts/hello.md" });

    const host = await mountField("./images/hero.png");

    // Without the mapping this would be "./images/hero.png", which the parent document resolves to
    // /packages/studio/images/hero.png and 404s.
    expect(thumb(host)?.getAttribute("src")).toBe("/content/posts/images/hero.png");
    // The FIELD still shows what the author wrote — the mapping is preview-only.
    expect(fieldInput(host).value).toBe("./images/hero.png");
  });

  test("a page document leaves the value alone", async () => {
    resetStudioState({ projectConfig: { content: { posts: { source: "./content/posts/" } } } });
    resetWorkspaceWithTab(undefined, { documentPath: "pages/index.json" });

    const host = await mountField("/logo.png");

    expect(thumb(host)?.getAttribute("src")).toBe("/logo.png");
  });
});

// ─── Metadata captions ───────────────────────────────────────────────────────

/**
 * The browse list says how big each file is, and it costs nothing extra to say: the size rides in
 * on the listing that enumerated the row, and the dimensions come off the thumbnail that was going
 * to load anyway. Both are captions — a file whose size is unknown gets no caption at all rather
 * than a zero.
 */
describe("browse list metadata", () => {
  const sizedTree = {
    public: [
      { name: "logo.png", path: "public/logo.png", size: 86_016, type: "file" },
      { name: "clip.mp4", path: "public/clip.mp4", type: "file" },
    ],
  } satisfies Record<string, DirEntry[]>;

  /** Fire `load` on a rendered thumbnail with the intrinsic size a real decode would report. */
  function loadThumb(img: HTMLImageElement, width: number, height: number) {
    Object.defineProperty(img, "naturalWidth", { configurable: true, value: width });
    Object.defineProperty(img, "naturalHeight", { configurable: true, value: height });
    img.dispatchEvent(new Event("load"));
  }

  function firstThumb(): HTMLImageElement {
    const img = panel()!.querySelector('[part="row-thumb"]');
    if (!(img instanceof HTMLImageElement)) {
      throw new TypeError("the first row drew no thumbnail");
    }
    return img;
  }

  beforeEach(() => {
    invalidateMediaCache();
    installTree(sizedTree);
  });

  test("the listing's size becomes the row's caption", async () => {
    await openBrowser();
    // The video's size was absent from the listing, so it gets no caption rather than "0 B".
    expect(captions()).toEqual(["84 KB", undefined]);
  });

  test("a loaded thumbnail adds its dimensions on the next frame", async () => {
    await openBrowser();
    loadThumb(firstThumb(), 1200, 800);
    // Nothing repaints synchronously — the measurement is coalesced into one frame.
    expect(captions()).toEqual(["84 KB", undefined]);
    runRaf();
    await flush();
    expect(captions()).toEqual(["1200 × 800 · 84 KB", undefined]);
  });

  test("re-firing load from cache does not schedule a second repaint", async () => {
    await openBrowser();
    loadThumb(firstThumb(), 1200, 800);
    runRaf();
    await flush();
    const afterFirst = rafQueue.length;
    loadThumb(firstThumb(), 1200, 800);
    expect(rafQueue).toHaveLength(afterFirst);
  });

  test("an SVG's caption takes the size the file declares, not the decode's", async () => {
    const { state } = installMockPlatform({
      listDirectory: async (dir: string) =>
        dir === "public"
          ? [{ name: "mark.svg", path: "public/mark.svg", size: 400, type: "file" }]
          : [{ name: "public", path: "public", type: "directory" }],
    });
    state.files.set(
      "public/mark.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"></svg>',
    );
    await openBrowser();
    loadThumb(firstThumb(), 150, 150);
    await flush();
    expect(captions()).toEqual(["64 × 64 · 400 B"]);
  });

  test("a broken thumbnail reports 0 and is not written down as a measurement", async () => {
    await openBrowser();
    loadThumb(firstThumb(), 0, 0);
    runRaf();
    await flush();
    expect(captions()).toEqual(["84 KB", undefined]);
  });

  test("a measurement landing after the panel closed repaints nothing", async () => {
    await openBrowser();
    const img = firstThumb();
    loadThumb(img, 1200, 800);
    closeFromPlatform();
    await flush();
    runRaf();
    expect(panel()).toBeNull();
  });

  test("invalidating the cache drops the sizes with the listing", async () => {
    await openBrowser();
    expect(captions()).toEqual(["84 KB", undefined]);
    closeFromPlatform();
    await flush();
    invalidateMediaCache();
    installTree({ public: [{ name: "logo.png", path: "public/logo.png", type: "file" }] });
    await openBrowser();
    expect(captions()).toEqual([undefined]);
  });
});

// ─── The scan's reach, and who hears about it ────────────────────────────────

describe("what counts as the project's media", () => {
  test("public/** and every collection's images/ folder, each with its kind", async () => {
    installTree({
      content: [
        { name: "blog", path: "content/blog", type: "directory" },
        { name: "notes.md", path: "content/notes.md", type: "file" },
        { name: "drafts", path: "content/drafts", type: "directory" },
        { name: "locked", path: "content/locked", type: "directory" },
      ],
      "content/blog": [
        { name: "post.md", path: "content/blog/post.md", type: "file" },
        { name: "images", path: "content/blog/images", type: "directory" },
      ],
      "content/drafts": [{ name: "draft.md", path: "content/drafts/draft.md", type: "file" }],
      "content/blog/images": [
        { name: "cover.png", path: "content/blog/images/cover.png", type: "file" },
      ],
      public: [{ name: "intro.mp4", path: "public/intro.mp4", type: "file" }],
    });
    projectMediaFiles();
    await flush();
    const files = projectMediaFiles() ?? [];
    expect(files.map((file) => [file.file, file.kind])).toEqual([
      ["public/intro.mp4", "video"],
      ["content/blog/images/cover.png", "image"],
    ]);
  });

  test("a collection without an images/ folder is never asked for one", async () => {
    const asked: string[] = [];
    installMockPlatform({
      listDirectory: async (dir: string) => {
        asked.push(dir);
        if (dir === "content") {
          return [{ name: "notes", path: "content/notes", type: "directory" }];
        }
        if (dir === "content/notes") {
          return [{ name: "a.md", path: "content/notes/a.md", type: "file" }];
        }
        if (dir === ".") {
          return [{ name: "content", path: "content", type: "directory" }];
        }
        return [];
      },
    });
    projectMediaFiles();
    await flush();
    expect(asked).toContain("content/notes");
    expect(asked).not.toContain("content/notes/images");
  });

  test("a project with no content/ folder lists public/ alone, and never asks for content/", async () => {
    const asked: string[] = [];
    const tree = new Map<string, DirEntry[]>([
      [
        ".",
        [
          { name: "pages", path: "pages", type: "directory" },
          { name: "public", path: "public", type: "directory" },
        ],
      ],
      ["public", [{ name: "a.png", path: "public/a.png", type: "file" }]],
    ]);
    installMockPlatform({
      listDirectory: async (dir: string) => {
        asked.push(dir);
        return tree.get(dir) ?? [];
      },
    });
    projectMediaFiles();
    await flush();
    const listed = projectMediaFiles() ?? [];
    expect(listed.map((file) => file.file)).toEqual(["public/a.png"]);
    expect(asked).not.toContain("content");
  });

  test("an unreadable project root still walks both scan roots", async () => {
    const asked: string[] = [];
    installMockPlatform({
      listDirectory: async (dir: string) => {
        asked.push(dir);
        if (dir === "public") {
          return [{ name: "a.png", path: "public/a.png", type: "file" }];
        }
        throw new Error(`ENOENT: ${dir}`);
      },
    });
    projectMediaFiles();
    await flush();
    expect((projectMediaFiles() ?? []).map((file) => file.file)).toEqual(["public/a.png"]);
    expect(asked).toEqual(expect.arrayContaining([".", "public", "content"]));
  });

  test("isMediaScanPath names exactly the two trees the scan walks", () => {
    expect(isMediaScanPath("public/media/a.png")).toBe(true);
    expect(isMediaScanPath("content/blog/images/a.png")).toBe(true);
    expect(isMediaScanPath(String.raw`content\blog\images\a.png`)).toBe(true);
    expect(isMediaScanPath("content/blog/post.md")).toBe(false);
    expect(isMediaScanPath("pages/index.json")).toBe(false);
  });

  test("a listener hears the listing land and the invalidation that drops it, until it leaves", async () => {
    let heard = 0;
    const stop = onProjectMediaChange(() => {
      heard += 1;
    });
    projectMediaFiles();
    await flush();
    expect(heard).toBe(1);
    invalidateMediaCache();
    expect(heard).toBe(2);
    stop();
    invalidateMediaCache();
    expect(heard).toBe(2);
  });

  test("with no platform registered the listing stays unknown rather than empty", async () => {
    globalThis.__jxPlatform = undefined;
    expect(projectMediaFiles()).toBeNull();
    await flush();
    expect(projectMediaFiles()).toBeNull();
  });
});

// ─── One picker, two sizes ───────────────────────────────────────────────────

describe("images only, and Browse all media…", () => {
  function anchor(): HTMLElement {
    const el = document.createElement("button");
    document.body.append(el);
    hosts.push(el);
    return el;
  }

  test("an image chooser lists images alone and says so on its last row", async () => {
    showMediaPickerPopover(anchor(), () => {}, { images: true });
    await flush();
    expect(rowPaths()).toEqual(["/logo.png", "/img/photo.JPG"]);
    expect(panel()?.querySelector('[part="browse-all"]')?.textContent.trim()).toBe(
      "Browse all images…",
    );
  });

  test("an image chooser over a project with no images says that, not 'No matches'", async () => {
    installTree({ public: [{ name: "clip.mp4", path: "public/clip.mp4", type: "file" }] });
    showMediaPickerPopover(anchor(), () => {}, { images: true });
    await flush();
    expect(emptyLine()).toBe("No images in this project yet");
  });

  test("Browse all media… closes the compact list and opens the full picker with the same commit", async () => {
    const commits: string[] = [];
    showMediaPickerPopover(anchor(), (value) => commits.push(value));
    await flush();
    expect(panel()?.querySelector('[part="browse-all"]')?.textContent.trim()).toBe(
      "Browse all media…",
    );
    pointer(panel()!.querySelector<HTMLElement>('[part="browse-all"]')!, "click");
    await flush(6);
    expect(panel()).toBeNull();
    const dialog = layerHost("dialog").querySelector('jx-dialog[part="media-pick"]');
    expect(dialog).not.toBeNull();
    closeMediaPickDialog();
    await flush();
    expect(layerHost("dialog").querySelector('jx-dialog[part="media-pick"]')).toBeNull();
  });

  test("openFullMediaPicker hands the image restriction to the dialog", async () => {
    await openFullMediaPicker(() => {}, { images: true });
    await flush(6);
    const dialog = layerHost("dialog").querySelector<HTMLElement>('jx-dialog[part="media-pick"]');
    expect(dialog?.querySelector('[part="headline"]')?.textContent.trim()).toBe("Choose an image");
    closeMediaPickDialog();
    await flush();
  });

  test("a field mounted for an image passes the restriction to its browser", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    hosts.push(host);
    mountMediaPicker(host, "src", "", () => {}, { images: true });
    await flush();
    pointer(browseButton(host), "click");
    await flush();
    expect(rowPaths()).toEqual(["/logo.png", "/img/photo.JPG"]);
  });
});
