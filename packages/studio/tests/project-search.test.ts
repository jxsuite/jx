/**
 * Project search (`src/services/project-search.ts`): the entries a document yields, the literal
 * match over them, and the index that holds them for the session.
 *
 * The index is driven through the real scan and the real tab opener's parse steps over the mock
 * platform, so what is pinned is that a hit's path is the path a tab will hold.
 */
import { flush, installMockPlatform, resetStudioState } from "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CSV_FORMAT, MARKDOWN_FORMAT, mockFormatAction } from "./format-fixture";
import { closeAllTabs, openTab, workspace } from "../src/workspace/workspace";
import { setFormats } from "../src/format/format-host";
import {
  SEARCH_RESULT_CAP,
  ensureSearchIndex,
  extractSearchEntries,
  invalidateSearchIndex,
  isJxDocument,
  isSearchDocument,
  matchSearch,
  searchIndex,
  searchableEntries,
} from "../src/services/project-search";
import type { InstalledMockPlatform } from "./harness";
import type { JsonObject, JxMutableNode } from "@jxsuite/schema/types";
import type { SearchEntry } from "../src/services/project-search";

const PAGE = JSON.stringify({
  $head: [
    { attributes: { content: "Head words", name: "description" }, tagName: "meta" },
    { tagName: "title", textContent: "Head title" },
    "not an entry",
  ],
  children: [
    { children: ["Welcome home"], tagName: "h1" },
    { attributes: { alt: "Team photo", href: "/about" }, tagName: "a", textContent: "About us" },
    { $props: { heading: "Workbench", size: 3 }, tagName: "section-header" },
    { $id: "hero", $title: "Hero block", tagName: "div" },
    {
      children: [{ children: ["Item ${$map.item.name}"], tagName: "li" }],
      tagName: "ul",
    },
  ],
  state: { secret: { default: "hidden state" } },
  style: { color: "chartreuse" },
  tagName: "main",
  title: "Home page",
});

/* SAFETY: fixtures are written as plain objects, and every key of a Jx node is optional. */
const asNode = (value: JsonObject) => value as JxMutableNode;

/** A platform member that waits for `gate` before answering. */
function delayed<T>(gate: Promise<unknown>, answer: (path: string) => Promise<T>) {
  return async (path: string) => {
    await gate;
    return answer(path);
  };
}

let mock: InstalledMockPlatform;

function seed(files: Record<string, string>): void {
  mock = installMockPlatform({ formatAction: mockFormatAction }, files);
  resetStudioState({ projectDirs: ["pages", "content", "public", "data"] });
  workspace.projectRoot = "/project";
  invalidateSearchIndex();
}

const reads = () =>
  mock.state.calls.filter(([name]) => name === "readFile").map(([, path]) => String(path));

beforeEach(() => {
  setFormats([MARKDOWN_FORMAT, CSV_FORMAT]);
});

afterEach(() => {
  closeAllTabs();
  invalidateSearchIndex();
  workspace.projectRoot = null;
});

describe("extractSearchEntries", () => {
  const doc = asNode(JSON.parse(PAGE));
  const entries = extractSearchEntries(doc);
  const find = (text: string) => entries.find((entry) => entry.text === text);

  test("reads the strings the Outline shows", () => {
    expect(find("Welcome home")).toMatchObject({
      kind: "text",
      path: ["children", 0, "children", 0],
    });
    expect(find("About us")).toMatchObject({ field: "textContent", kind: "text" });
    expect(find("/about")).toMatchObject({
      field: "href",
      kind: "attribute",
      path: ["children", 1],
    });
    expect(find("Team photo")).toMatchObject({ field: "alt", kind: "attribute" });
    expect(find("Workbench")).toMatchObject({
      field: "heading",
      kind: "prop",
      path: ["children", 2],
    });
    expect(find("hero")).toMatchObject({ field: "$id", kind: "name" });
    expect(find("Hero block")).toMatchObject({
      field: "$title",
      kind: "name",
      label: "Hero block",
    });
    expect(find("section-header")).toMatchObject({ field: "tagName", kind: "name" });
    // A non-string prop is not an entry, and a plain tag name is not a name.
    expect(entries.some((entry) => entry.text === "3" || entry.text === "div")).toBe(false);
    expect(find("About us")?.label).toBe("a — About us");
    // A repeater's template is reached through its member-form path.
    expect(entries.some((entry) => entry.text === "Item ${$map.item.name}")).toBe(true);
  });

  test("page strings address the document", () => {
    const page = entries.filter((entry) => entry.kind === "page");
    expect(page.map((entry) => [entry.field, entry.text])).toEqual([
      ["title", "Home page"],
      ["$head", "Head words"],
      ["$head", "description"],
      ["$head", "Head title"],
    ]);
    expect(page.every((entry) => entry.path === null && entry.label === "")).toBe(true);
    const withFrontmatter = extractSearchEntries(doc, {
      draft: true,
      tags: ["a", "b"],
      title: "T",
    });
    expect(
      withFrontmatter
        .filter(
          (entry) => ["tags", "title", "draft"].includes(entry.field) && entry.kind === "page",
        )
        .map((entry) => entry.text),
    ).toEqual(["Home page", "a", "b", "T"]);
  });

  test("state, $defs, style and expressions are not entries", () => {
    const texts = entries.map((entry) => entry.text);
    expect(texts).not.toContain("hidden state");
    expect(texts).not.toContain("chartreuse");
    const lean = extractSearchEntries(
      asNode({
        $defs: { x: { default: "deferred" } },
        $switch: { $ref: "#/state/mode" },
        children: [],
        onclick: { $prototype: "Function", body: "sneaky" },
        tagName: "div",
      }),
    );
    expect(lean).toEqual([]);
  });

  test("numbers and booleans among the children are skipped", () => {
    expect(extractSearchEntries(asNode({ children: [1, true, "kept"], tagName: "p" }))).toEqual([
      { field: "text", kind: "text", label: "p", path: ["children", 2], text: "kept" },
    ]);
  });
});

describe("isJxDocument and isSearchDocument", () => {
  test("a Jx document has a string tagName or a children array", () => {
    expect(isJxDocument({ tagName: "div" })).toBe(true);
    expect(isJxDocument({ children: [] })).toBe(true);
    expect(isJxDocument({ title: "x" })).toBe(false);
    expect(isJxDocument([])).toBe(false);
    expect(isJxDocument(null)).toBe(false);
  });

  test("the document set is what a tab opens as a document", () => {
    expect(isSearchDocument("pages/a.json")).toBe(true);
    expect(isSearchDocument("pages/a.jxn")).toBe(true);
    expect(isSearchDocument("content/p.md")).toBe(true);
    expect(isSearchDocument("content/p.csv")).toBe(false);
    expect(isSearchDocument("public/a.png")).toBe(false);
    expect(isSearchDocument("README")).toBe(false);
    expect(isSearchDocument("a.unknown")).toBe(false);
  });
});

describe("matchSearch", () => {
  const entry = (text: string, extra: Partial<SearchEntry> = {}): SearchEntry => ({
    field: "text",
    kind: "text",
    label: "",
    path: [],
    text,
    ...extra,
  });

  test("is a case-insensitive literal substring, with offsets", () => {
    const entries = new Map([
      ["pages/a.json", [entry("Our PRICING page"), entry("axb"), entry("a.b")]],
    ]);
    expect(matchSearch(entries, "pricing").hits[0]).toMatchObject({
      end: 11,
      file: "pages/a.json",
      start: 4,
    });
    expect(matchSearch(entries, "a.b").hits.map((hit) => hit.text)).toEqual(["a.b"]);
    expect(matchSearch(entries, "   ")).toEqual({ files: 0, hits: [], total: 0 });
  });

  test("an expression is not text", () => {
    const entries = new Map([["p.json", [entry("Posted ${state.date}")]]]);
    expect(matchSearch(entries, "state").total).toBe(0);
    expect(matchSearch(entries, "Posted").hits[0]).toMatchObject({ end: 6, start: 0 });
    // The first occurrence outside the span wins.
    const twice = new Map([["p.json", [entry("${state.x} then state")]]]);
    expect(matchSearch(twice, "state").hits[0]?.start).toBe(16);
  });

  test("caps rows, not the count, in path then entry order", () => {
    const many = Array.from({ length: 600 }, (_, i) => entry(`word ${i}`));
    const entries = new Map([
      ["b.json", many.slice(0, 300)],
      ["a.json", many.slice(300)],
      ["c.json", [entry("nothing")]],
    ]);
    const results = matchSearch(entries, "word");
    expect(results.hits).toHaveLength(SEARCH_RESULT_CAP);
    expect(results.total).toBe(600);
    expect(results.files).toBe(2);
    expect(results.hits[0]?.file).toBe("a.json");
    expect(results.hits[0]?.text).toBe("word 300");
    expect(matchSearch(entries, "word", 3).hits).toHaveLength(3);
  });
});

describe("the index", () => {
  const FILES = {
    "content/products.csv": "a,b\n1,2",
    "content/posts/first.md": "---\ntitle: Hello\ntags: [alpha, beta]\n---\n\nBody words here.\n",
    "data/nav.json": JSON.stringify({ links: ["Home"] }),
    "pages/index.json": PAGE,
    "project.json": JSON.stringify({ name: "x", tagName: "div" }),
    "public/logo.png": "png",
  };

  test("reads what a tab would open and nothing else", async () => {
    seed(FILES);
    await ensureSearchIndex();
    expect([...searchableEntries().keys()]).toEqual(["content/posts/first.md", "pages/index.json"]);
    expect(reads().toSorted()).toEqual([
      "content/posts/first.md",
      "data/nav.json",
      "pages/index.json",
    ]);
    expect(searchIndex.status).toBe("ready");
    expect(searchIndex.read).toBe(3);
    const md = searchableEntries().get("content/posts/first.md") ?? [];
    expect(md.filter((e) => e.kind === "page").map((e) => e.text)).toEqual([
      "Hello",
      "alpha",
      "beta",
    ]);
    expect(md.some((e) => e.text.includes("Body words"))).toBe(true);
  });

  test("a hit's path is the one the tab will hold", async () => {
    seed({
      "pages/legacy.json": JSON.stringify({
        children: {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { children: ["Row text"], tagName: "li" },
        },
        tagName: "ul",
      }),
    });
    await ensureSearchIndex();
    const [hit] = matchSearch(searchableEntries(), "Row text").hits;
    expect(hit?.path).toEqual(["children", 0, "map", "children", 0]);
  });

  test("an open tab is read from memory, and its file after it closes", async () => {
    seed({ "pages/a.json": JSON.stringify({ children: ["on disk"], tagName: "div" }) });
    openTab({
      document: { children: ["unsaved words"], tagName: "div" },
      documentPath: "pages/a.json",
      id: "pages/a.json",
    });
    await ensureSearchIndex();
    expect(reads()).toEqual([]);
    expect(matchSearch(searchableEntries(), "unsaved").total).toBe(1);
    expect(matchSearch(searchableEntries(), "on disk").total).toBe(0);
    closeAllTabs();
    await ensureSearchIndex();
    expect(reads()).toEqual(["pages/a.json"]);
    expect(matchSearch(searchableEntries(), "on disk").total).toBe(1);
  });

  test("a failed read or listing is named, not empty, and not retried", async () => {
    seed({
      "pages/bad.json": "{ not json",
      "pages/good.json": JSON.stringify({ children: ["fine"], tagName: "div" }),
      "pages/gone.json": "{}",
    });
    const { readFile } = mock.platform;
    mock.platform.readFile = (path) =>
      path === "pages/gone.json" ? Promise.reject(new Error("denied")) : readFile(path);
    const { listDirectory } = mock.platform;
    mock.platform.listDirectory = (dir) =>
      dir === "content" ? Promise.reject(new Error("no listing")) : listDirectory(dir);
    await ensureSearchIndex();
    expect(searchIndex.failures.map((f) => f.path).toSorted()).toEqual([
      "content",
      "pages/bad.json",
      "pages/gone.json",
    ]);
    expect(searchIndex.failures.find((f) => f.path === "pages/gone.json")?.error).toBe("denied");
    expect([...searchableEntries().keys()]).toEqual(["pages/good.json"]);
    const before = reads().length;
    await ensureSearchIndex();
    expect(reads()).toHaveLength(before);
  });

  test("an event re-reads only what it names", async () => {
    seed({
      "pages/a.json": JSON.stringify({ children: ["alpha"], tagName: "div" }),
      "pages/b.json": JSON.stringify({ children: ["beta"], tagName: "div" }),
      "pages/sub/c.json": JSON.stringify({ children: ["gamma"], tagName: "div" }),
    });
    await ensureSearchIndex();
    const base = reads().length;
    const { state } = mock;

    // Change: that one file is read again, and the new text found.
    state.files.set("pages/a.json", JSON.stringify({ children: ["alpha two"], tagName: "div" }));
    invalidateSearchIndex([{ isDir: false, path: "pages/a.json", type: "change" }]);
    expect(searchIndex.status).toBe("stale");
    await ensureSearchIndex();
    expect(reads().slice(base)).toEqual(["pages/a.json"]);
    expect(matchSearch(searchableEntries(), "alpha two").total).toBe(1);

    // Add: a qualifying file joins the set; a media file and a file outside the directories do not.
    state.files.set("pages/d.json", JSON.stringify({ children: ["delta"], tagName: "div" }));
    invalidateSearchIndex([
      { isDir: false, path: "pages/d.json", type: "add" },
      { isDir: false, path: "public/x.png", type: "add" },
      { isDir: false, path: "elsewhere/y.json", type: "add" },
    ]);
    await ensureSearchIndex();
    expect(matchSearch(searchableEntries(), "delta").total).toBe(1);

    // Unlink drops one file, unlinkDir drops a folder, and a directory change event is ignored.
    invalidateSearchIndex([{ isDir: false, path: "pages/b.json", type: "unlink" }]);
    expect(matchSearch(searchableEntries(), "beta").total).toBe(0);
    invalidateSearchIndex([{ isDir: true, path: "pages/sub", type: "unlinkDir" }]);
    expect(matchSearch(searchableEntries(), "gamma").total).toBe(0);
    const settled = reads().length;
    invalidateSearchIndex([{ isDir: true, path: "pages", type: "change" }]);
    await ensureSearchIndex();
    expect(reads()).toHaveLength(settled);

    // AddDir: the next build lists again and finds a file nobody named.
    state.files.set("pages/new/e.json", JSON.stringify({ children: ["epsilon"], tagName: "div" }));
    invalidateSearchIndex([{ isDir: true, path: "pages/new", type: "addDir" }]);
    await ensureSearchIndex();
    expect(matchSearch(searchableEntries(), "epsilon").total).toBe(1);

    // A new project root rebuilds from cold, and the old root's entries are not served.
    workspace.projectRoot = "/other";
    expect(searchableEntries().size).toBe(0);
    await ensureSearchIndex();
    expect(searchIndex.root).toBe("/other");
    expect(matchSearch(searchableEntries(), "alpha two").total).toBe(1);
  });

  test("events before the first build leave it cold", () => {
    seed({});
    invalidateSearchIndex([{ isDir: false, path: "pages/a.json", type: "add" }]);
    expect(searchIndex.status).toBe("cold");
  });

  test("a build overtaken by a root change keeps nothing", async () => {
    seed({ "pages/a.json": JSON.stringify({ children: ["stale words"], tagName: "div" }) });
    const first = ensureSearchIndex();
    workspace.projectRoot = "/other";
    const second = ensureSearchIndex();
    await Promise.all([first, second]);
    expect(searchIndex.root).toBe("/other");
    expect(matchSearch(searchableEntries(), "stale words").total).toBe(1);
  });

  test("a build overtaken during its listing or its reads keeps nothing", async () => {
    for (const member of ["listDirectory", "readFile"]) {
      seed({ "pages/a.json": JSON.stringify({ children: ["late words"], tagName: "div" }) });
      const gate = Promise.withResolvers();
      if (member === "readFile") {
        mock.platform.readFile = delayed(gate.promise, mock.platform.readFile);
      } else {
        mock.platform.listDirectory = delayed(gate.promise, mock.platform.listDirectory);
      }
      const first = ensureSearchIndex();
      await flush(6);
      workspace.projectRoot = "/elsewhere";
      const second = ensureSearchIndex();
      gate.resolve();
      await Promise.all([first, second]);
      expect(searchIndex.root).toBe("/elsewhere");
      expect(searchIndex.status).toBe("ready");
      expect(matchSearch(searchableEntries(), "late words").total).toBe(1);
      workspace.projectRoot = "/project";
    }
  });

  test("a rescan forgets a file that is gone", async () => {
    seed({
      "pages/a.json": JSON.stringify({ children: ["keep"], tagName: "div" }),
      "pages/b.json": JSON.stringify({ children: ["drop"], tagName: "div" }),
    });
    await ensureSearchIndex();
    mock.state.files.delete("pages/b.json");
    invalidateSearchIndex([{ isDir: true, path: "pages", type: "addDir" }]);
    await ensureSearchIndex();
    expect(matchSearch(searchableEntries(), "drop").total).toBe(0);
    expect(matchSearch(searchableEntries(), "keep").total).toBe(1);
  });

  test("a file changed while it is being read is read again", async () => {
    seed({ "pages/a.json": JSON.stringify({ children: ["before"], tagName: "div" }) });
    const { readFile } = mock.platform;
    let once = true;
    mock.platform.readFile = async (path) => {
      const text = await readFile(path);
      if (once) {
        once = false;
        mock.state.files.set(path, JSON.stringify({ children: ["after"], tagName: "div" }));
        invalidateSearchIndex([{ isDir: false, path, type: "change" }]);
      }
      return text;
    };
    await ensureSearchIndex();
    expect(matchSearch(searchableEntries(), "after").total).toBe(1);
    expect(matchSearch(searchableEntries(), "before").total).toBe(0);
  });

  test("concurrent builds are one build, and a warm index builds nothing", async () => {
    seed({ "pages/a.json": JSON.stringify({ children: ["x"], tagName: "div" }) });
    await Promise.all([ensureSearchIndex(), ensureSearchIndex()]);
    expect(mock.state.calls.filter(([name]) => name === "listDirectory").length).toBe(4);
    const calls = mock.state.calls.length;
    await ensureSearchIndex();
    expect(mock.state.calls).toHaveLength(calls);
  });

  test("with no project there is nothing to build", async () => {
    seed({ "pages/a.json": "{}" });
    workspace.projectRoot = null;
    await ensureSearchIndex();
    expect(reads()).toEqual([]);
    expect(searchableEntries().size).toBe(0);
  });

  test("an empty file indexes as no entries", async () => {
    seed({ "pages/empty.json": "" });
    await ensureSearchIndex();
    expect(searchIndex.status).toBe("ready");
    expect(searchableEntries().size).toBe(0);
  });
});
