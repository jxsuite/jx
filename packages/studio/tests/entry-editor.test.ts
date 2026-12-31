/**
 * Tests for src/content/entry-editor.ts — the Entry editor kind: what it draws for an entry, what
 * it draws for a document that is not one, how a field commit reaches the transaction log, and the
 * hold pill both the editor and the tab strip render.
 *
 * **Every fixture opens a real file through `files/files.ts`.** The predecessor built its tabs with
 * `openTab({ frontmatter })` for paths ending `.json` — handing the fixture a record the real open
 * path never produces, because nothing splits a frontmatter block off a JSON file. That fixture
 * passed while the editor drew a blank form over a JSON entry full of data and discarded every edit
 * at save time. A test that invents the state under test can only ever agree with itself.
 *
 * **The editor is a document now** (`src/surfaces/entry-editor.json`), so everything inside it is
 * addressed by `part` or by REGION: there is no `.entry-editor-header`, `.entry-editor-note` or
 * `sp-action-button` left to find. The hold PILL was the one exception, a lit `<span>` because it
 * belongs to the tab chip rather than to this surface; the tab strip is a document too now, so the
 * pill is a projection and the test that named its class names its values.
 */
import { flush, installMockPlatform, resetStudioState, surfaceOf } from "./harness";
import { hintOf } from "./kit-readers";
import { REFUSAL, publishRefusing } from "./refusing-registry";
import { setActiveRegistry } from "../src/commands/active-registry";
import { problems } from "../src/services/notify";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MARKDOWN_FORMAT, mockFormatAction, seedMarkdownFormat } from "./format-fixture";
import { activeTab, closeAllTabs, workspace } from "../src/workspace/workspace";
import { openFileInTab } from "../src/files/files";
import { serializeDocument } from "../src/files/serialize-document";
import { editorKindForMode } from "../src/commands/context";
import { paneRegion } from "../src/ui/regions";
import {
  ENTRY_MODE,
  detachEntryPane,
  entryHoldPill,
  entryPaneMounted,
  fieldLabels,
  renderEntryMode,
  setEntryHold,
} from "../src/content/entry-editor";
import { mountEntryEditorSurface } from "../src/surfaces/entry-editor";
import type { EntryEditorView } from "../src/surfaces/entry-editor";
import { holdMeaning } from "../src/content/hold-state";
import type { Tab } from "../src/tabs/tab";
import type { JsonObject } from "@jxsuite/schema/types";

const BLOG_SCHEMA = {
  properties: {
    author: { $ref: "#/content/authors" },
    draft: { default: false, type: "boolean" },
    // A dynamic enum: its choices come from the project config through the form's host context,
    // Which is the entry editor's `resolvePointer`.
    kind: { enum: { $ref: "#/$context/content" }, type: "string" },
    // An array-of-objects row set — its "+ Add" is the form's `rerender` hook.
    links: { items: { properties: { url: { type: "string" } }, type: "object" }, type: "array" },
    pubDate: { format: "date", type: "string" },
    title: { type: "string" },
  },
  required: ["title", "pubDate"],
  type: "object",
};

const AUTHOR_SCHEMA = {
  properties: {
    bio: { type: "string" },
    draft: { default: false, type: "boolean" },
    name: { type: "string" },
  },
  required: ["name"],
  type: "object",
};

/**
 * Two collections of the SAME shape in two storage formats — `authors` is JSON (the document is the
 * fields), `blog` is Markdown (frontmatter is the fields). Every behavioural claim below is made
 * against both, because the editor is one editor.
 */
function seedProject(): void {
  resetStudioState({
    isSiteProject: true,
    name: "Demo",
    projectConfig: {
      content: {
        authors: {
          format: "json",
          hold: [{ label: "Draft", when: { draft: true } }],
          schema: AUTHOR_SCHEMA,
          source: "./content/authors/",
        },
        blog: {
          format: "Markdown",
          hold: [{ label: "Draft", when: { draft: true } }],
          schema: BLOG_SCHEMA,
          source: "./content/blog/",
        },
      },
      name: "Demo",
    },
    projectRoot: "/demo",
  });
}

/** Register a platform holding these files, with the real Markdown format behind it. */
function seedFiles(files: Record<string, string>): void {
  installMockPlatform(
    {
      formatAction: mockFormatAction,
      listFormats: async () => [MARKDOWN_FORMAT],
    },
    files,
  );
  seedMarkdownFormat();
}

/**
 * Open a file the way Studio opens it — parse, frontmatter split (or not), tab.
 *
 * Closes first: `openFileInTab` reveals an existing tab for the path rather than re-reading it, so
 * a fixture that opens the same path twice with different content would silently get the first.
 */
async function openEntry(path: string, source: string): Promise<Tab> {
  closeAllTabs();
  seedFiles({ [path]: source });
  await openFileInTab(path);
  const tab = workspace.tabs.get(path);
  if (!tab) {
    throw new Error(`fixture did not open ${path}`);
  }
  return tab;
}

/** The reviewer's reproduction case, verbatim: a JSON entry that HAS its required field. */
function adaSource(extra: JsonObject = {}): string {
  return JSON.stringify({ bio: "Mathematician", name: "Ada Lovelace", ...extra });
}

const openAda = (extra?: JsonObject) => openEntry("content/authors/ada.json", adaSource(extra));

/** A Markdown entry of the same shape — the other storage shape, same editor. */
function openPost(frontmatter = "title: Hello\npubDate: 2026-01-01\n"): Promise<Tab> {
  return openEntry("content/blog/hello.md", `---\n${frontmatter}---\n\n# Hello\n`);
}

async function mount(tab: Tab): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  renderEntryMode(surfaceOf(host), tab);
  /* Both the editor and the form inside it are mounted documents now: `mountSurface` settles when
     the document has rendered, and a kit element's own template is one `connectedCallback` after
     that — for the editor, and then again for the island it announces. */
  await flush(8);
  return host;
}

/** One `part` of the editor, whichever stage is drawn. */
function part(host: HTMLElement, name: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[part="${name}"]`);
}

/** The native control `jx-textfield` draws for a text field: an `<input>`, or a `<textarea>`. */
function fieldControl(
  host: HTMLElement,
  prop: string,
): HTMLInputElement | HTMLTextAreaElement | null {
  const el = host.querySelector(`[data-prop="${prop}"] [part="text"] [part="input"]`);
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
}

function fieldValue(host: HTMLElement, prop: string): string | undefined {
  return fieldControl(host, prop)?.value;
}

function typeInto(host: HTMLElement, prop: string, value: string): void {
  const el = fieldControl(host, prop);
  if (!el) {
    throw new Error(`no text control drawn for field "${prop}"`);
  }
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The native checkbox inside the hold switch — where a reader actually clicks. */
function holdInput(host: HTMLElement): HTMLInputElement | null {
  return host.querySelector<HTMLInputElement>('[part="hold"] [part="input"]');
}

/** The form engine debounces text commits. */
const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 450);
  });

beforeEach(() => {
  closeAllTabs();
  seedProject();
  seedFiles({});
});

afterEach(() => {
  detachEntryPane("primary");
  document.body.replaceChildren();
  closeAllTabs();
});

/* The Entry tab titled its rows with the raw keys (`title`, `cover`, `date`). An author reads the
   field's name in words, or the schema's own `title` where it states one. */
describe("fieldLabels", () => {
  test("titles each field by its schema title, else its key in words", () => {
    expect(
      fieldLabels({
        properties: {
          cover: { format: "image", type: "string" },
          publishedAt: { format: "date", type: "string" },
          summary: { title: "Teaser", type: "string" },
          tag: { title: "", type: "string" },
        },
      }),
    ).toEqual({
      cover: { label: "Cover" },
      publishedAt: { label: "Published at" },
      summary: { label: "Teaser" },
      tag: { label: "Tag" },
    });
    expect(fieldLabels(null)).toEqual({});
  });
});

describe("the mode is registered where every reader looks", () => {
  test('"entry" resolves to the entry editor kind, never the silent canvas default', () => {
    expect(editorKindForMode(ENTRY_MODE)).toBe("entry");
    // The failure this guards: an unmapped mode answers "canvas", which put ⌘V's element paste on
    // A configuration document once settings became documents.
    expect(editorKindForMode("no-such-mode")).toBe("canvas");
  });
});

describe("the two storage shapes the real open path produces", () => {
  test("a JSON entry has NO frontmatter — its document is its fields", async () => {
    const tab = await openAda();
    expect(tab.doc.sourceFormat).toBeNull();
    expect(tab.doc.content.frontmatter).toEqual({});
    expect(tab.doc.document).toMatchObject({ bio: "Mathematician", name: "Ada Lovelace" });
  });

  test("a Markdown entry splits frontmatter from a body", async () => {
    const tab = await openPost();
    expect(tab.doc.sourceFormat).toBe("Markdown");
    expect(tab.doc.content.frontmatter).toMatchObject({ title: "Hello" });
    expect(Array.isArray(tab.doc.document.children)).toBe(true);
  });
});

describe("rendering", () => {
  test("a JSON entry's form is filled from the document, not from an empty frontmatter", async () => {
    const host = await mount(await openAda());
    expect(part(host, "collection")?.textContent).toBe("authors");
    expect(part(host, "name")?.textContent).toBe("ada.json");
    expect(fieldValue(host, "name")).toBe("Ada Lovelace");
    expect(fieldValue(host, "bio")).toBe("Mathematician");
  });

  test("a Markdown entry's form is filled from its frontmatter", async () => {
    const host = await mount(await openPost());
    expect(part(host, "collection")?.textContent).toBe("blog");
    expect(host.querySelectorAll('[part="fields"] [part="field"]').length).toBeGreaterThanOrEqual(
      4,
    );
    expect(fieldValue(host, "title")).toBe("Hello");
  });

  /**
   * The screenshot pipeline addresses the editor by region rather than by selector (the region
   * grammar, scripts/screenshots/README.md), and both ids are DERIVED from the pane — so a shot
   * keeps working across a rename of anything inside.
   */
  test("the stage and its field list are addressable as regions", async () => {
    const host = await mount(await openAda());
    expect(part(host, "entry")?.dataset.jxRegion).toBe(paneRegion("primary", "entry"));
    expect(part(host, "fields")?.dataset.jxRegion).toBe(paneRegion("primary", "entry/fields"));
  });

  test("a valid JSON entry is not accused of missing its required field", async () => {
    const present = await mount(await openAda());
    expect(present.textContent).not.toContain("Required — this entry does not have one.");

    detachEntryPane("primary");
    const absent = await mount(
      await openEntry("content/authors/nobody.json", JSON.stringify({ bio: "Anonymous" })),
    );
    expect(absent.textContent).toContain("Required — this entry does not have one.");
  });

  test("marks a required field the entry does not HAVE, and stays quiet about an empty one", async () => {
    const missing = await mount(await openPost("title: Hello\n"));
    expect(missing.textContent).toContain("Required — this entry does not have one.");

    detachEntryPane("primary");
    const seeded = await mount(await openPost('title: ""\npubDate: ""\n'));
    expect(seeded.textContent).not.toContain("Required — this entry does not have one.");
  });

  test("a document in no collection says so and offers the content types section", async () => {
    const host = await mount(await openEntry("pages/index.json", "{}"));
    expect(part(host, "empty-line")?.textContent).toContain(
      "is not an entry of any content collection",
    );
    expect(part(host, "content-types")?.textContent).toContain("Content types");
    // The two stages are exclusive: no field list is drawn where there is no schema to draw one.
    expect(part(host, "fields")).toBeNull();
  });

  test("Open Content Types files a refusal under Entry Editor", async () => {
    publishRefusing("settings.open");
    try {
      const host = await mount(await openEntry("pages/index.json", "{}"));
      expect(() => part(host, "content-types")?.click()).not.toThrow();
      expect(problems.map((r) => [r.source, r.message])).toEqual([["Entry Editor", REFUSAL]]);
    } finally {
      setActiveRegistry(null);
    }
  });

  test("mounting is idempotent per tab and released by detach", async () => {
    const tab = await openAda();
    const host = await mount(tab);
    expect(entryPaneMounted("primary", tab)).toBe(true);
    renderEntryMode(surfaceOf(host), tab); // Second call is a no-op — the pane owns its own reactivity.
    expect(entryPaneMounted("primary", tab)).toBe(true);
    detachEntryPane("primary");
    expect(entryPaneMounted("primary", tab)).toBe(false);
    detachEntryPane("primary"); // Idempotent.
  });

  test("a dynamic enum resolves through the project config", async () => {
    const host = await mount(await openPost());
    const options = [...host.querySelectorAll('[part="select"] [part="option"]')].map(
      (o) => o.textContent,
    );
    // `#/$context/content` walks project.json — the same resolver every other form host uses.
    expect(options).toContain("authors");
    expect(options).toContain("blog");
  });

  test("the form can ask the pane for a second frame", async () => {
    const host = await mount(await openPost());
    const add = host.querySelector('[part="row-add"] [part="control"]');
    expect(add).not.toBeNull();
    add!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush(4);
    expect(host.querySelectorAll('[part="row"]')).toHaveLength(1);
  });
});

describe("a field edit reaches the file that gets saved", () => {
  test("a JSON entry's edit lands in the document and survives serialization", async () => {
    const tab = await openAda();
    const host = await mount(tab);
    typeInto(host, "name", "Ada Byron");
    await settle();

    expect(tab.doc.document.name).toBe("Ada Byron");
    expect(tab.doc.dirty).toBe(true);
    expect(tab.history.snapshots.length).toBeGreaterThan(1);
    // The whole defect in one assertion: ⌘S writes THIS, and it used to write the pre-edit file
    // Under a "Saved" toast.
    expect(JSON.parse(await serializeDocument(tab))).toEqual({
      bio: "Mathematician",
      name: "Ada Byron",
    });
  });

  test("a Markdown entry's edit lands in frontmatter and survives serialization", async () => {
    const tab = await openPost();
    const host = await mount(tab);
    typeInto(host, "title", "Renamed");
    await settle();

    expect(tab.doc.content.frontmatter.title).toBe("Renamed");
    expect(tab.doc.document.name).toBeUndefined();
    expect(tab.history.snapshots.length).toBeGreaterThan(1);
    expect(await serializeDocument(tab)).toContain("Renamed");
  });

  test("⌘Z takes a JSON entry's field back, because the edit is a document op", async () => {
    const { undo } = await import("../src/tabs/transact");
    const tab = await openAda();
    const host = await mount(tab);
    typeInto(host, "name", "Ada Byron");
    await settle();
    expect(tab.doc.document.name).toBe("Ada Byron");

    undo(tab);
    await flush();
    expect(tab.doc.document.name).toBe("Ada Lovelace");
  });

  test("a repaint follows a commit on either shape, without the canvas pipeline", async () => {
    const json = await openAda();
    const jsonHost = await mount(json);
    expect(part(jsonHost, "note")).toBeNull();
    setEntryHold(json, true);
    await flush(4);
    expect(part(jsonHost, "note")?.textContent).toContain("Held: Draft");

    detachEntryPane("primary");
    const md = await openPost();
    const mdHost = await mount(md);
    expect(part(mdHost, "note")).toBeNull();
    setEntryHold(md, true);
    await flush(4);
    expect(part(mdHost, "note")?.textContent).toContain("Held: Draft");
  });
});

describe("holds", () => {
  test("the switch writes the flag into the entry's own store", async () => {
    const tab = await openAda();
    const host = await mount(tab);
    const input = holdInput(host);
    expect(input).not.toBeNull();
    input!.checked = true;
    input!.dispatchEvent(new Event("change", { bubbles: true }));
    await flush(4);
    expect(tab.doc.document.draft).toBe(true);
    expect(tab.doc.content.frontmatter.draft).toBeUndefined();
    expect(tab.doc.dirty).toBe(true);
  });

  /**
   * The switch's tooltip is the whole contract the pill carries: it says what being held does,
   * which the build now does. `jx-switch` draws an enabled `hint` as a `jx-tooltip` child (ui.md
   * §5.1), which is what `hintOf` reads.
   */
  test("the switch says what a hold means, and appears on no collection without a rule", async () => {
    const withAxis = await mount(await openAda());
    expect(hintOf(part(withAxis, "hold"))).toContain("production build");
    expect(part(withAxis, "hold")?.textContent).toContain("Draft");

    detachEntryPane("primary");
    resetStudioState({
      isSiteProject: true,
      name: "Demo",
      projectConfig: {
        content: {
          notes: {
            format: "json",
            schema: { properties: { body: { type: "string" } }, type: "object" },
            source: "./content/notes/",
          },
        },
        name: "Demo",
      },
      projectRoot: "/demo",
    });
    const noAxis = await mount(
      await openEntry("content/notes/one.json", JSON.stringify({ body: "Hi" })),
    );
    expect(part(noAxis, "collection")?.textContent).toBe("notes");
    expect(part(noAxis, "hold")).toBeNull();
  });

  test("setEntryHold is a setter: false is written, not deleted — in both stores", async () => {
    const json = await openAda({ draft: true });
    setEntryHold(json, false);
    expect(json.doc.document.draft).toBe(false);
    setEntryHold(json, false);
    expect(json.doc.document.draft).toBe(false);

    const md = await openPost("title: Hello\ndraft: true\n");
    setEntryHold(md, false);
    expect(md.doc.content.frontmatter.draft).toBe(false);
  });

  /**
   * The pill was the one fragment of this module that was still lit, because it is drawn on the tab
   * CHIP — `panels/tab-strip.ts` interpolated it into a `repeat()` that rebuilt on every strip
   * repaint — and it said it would convert when that surface did. It has: the strip is a Jx
   * document, so this is a projection of two strings and a flag, and `surfaces/tab-strip.json`
   * draws it in `jx-tab`'s `status` slot. The assertions moved with it, from a class and a rendered
   * `<span>` to the values that decide both. That it reaches the chip at all is
   * `tab-strip.test.ts`'s to say; that it says the right words is this one's.
   */
  test("the pill names both states, and appears on no document without the axis", async () => {
    expect(entryHoldPill(await openAda({ draft: true }))).toEqual({
      held: true,
      text: "Draft",
      title: holdMeaning("Draft"),
    });

    const published = entryHoldPill(await openAda());
    expect(published?.text).toBe("Published");
    expect(published?.held).toBe(false);
    expect(published?.title).toBe(holdMeaning(null));

    // No rules at all is `null`, which is how the chip draws NEITHER word: a document with none must
    // Not be given a state it does not have.
    expect(entryHoldPill(await openEntry("pages/index.json", "{}"))).toBeNull();
  });
});

describe("openEntryEditor over the real open path", () => {
  test("switches the file's own tab into the entry mode", async () => {
    const { openEntryEditor } = await import("../src/content/entry-editor");
    seedFiles({ "content/authors/ada.json": adaSource() });
    const tab = await openEntryEditor("content/authors/ada.json");
    expect(tab?.session.ui.canvasMode).toBe(ENTRY_MODE);
    expect(activeTab.value?.id).toBe("content/authors/ada.json");
  });
});

/**
 * `mountEntryEditorSurface`'s own dispose lifecycle (`src/surfaces/entry-editor.ts`), below
 * `content/entry-editor.ts`'s pane bookkeeping — `detachEntryPane` always calls `dispose()` through
 * here, but nothing exercised the surface's own guards directly.
 */
describe("mountEntryEditorSurface — dispose lifecycle", () => {
  const emptyView: EntryEditorView = {
    collection: "",
    holdHint: "",
    holdLabel: "",
    holdOn: false,
    holdSwitch: "hidden",
    emptyLine: "Nothing to edit.",
    fieldsRegion: "",
    name: "",
    nextDisabled: true,
    nextHint: "",
    note: "",
    noteState: "hidden",
    place: "",
    previousDisabled: true,
    previousHint: "",
    recordNav: "hidden",
    region: "",
    stage: "empty",
  };
  const actions = {
    openContentTypes: () => {},
    openGrid: () => {},
    setHold: () => {},
    showNext: () => {},
    showPrevious: () => {},
  };
  const islands = { fieldsSlot: () => {} };

  test("attached() is false once disposed, even before the mount has settled", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const handle = mountEntryEditorSurface(host, emptyView, actions, islands);
    handle.dispose();
    expect(handle.attached()).toBe(false);
  });

  /* A mount still in flight when its pane is torn down (mode switch, tab close) must not stand as
     `mounted` once it arrives — the earlier `attached()` case already refuses a settled mount, and
     this is the one that never got the chance to be adopted at all. */
  test("a mount that settles AFTER dispose() disposes itself rather than being adopted", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const handle = mountEntryEditorSurface(host, emptyView, actions, islands);
    handle.dispose();
    await handle.ready;
    expect(handle.attached()).toBe(false);
    // Idempotent: a second dispose (e.g. a repeated pane teardown) is not a double-teardown crash.
    expect(() => handle.dispose()).not.toThrow();
  });
});
