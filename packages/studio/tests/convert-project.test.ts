/**
 * Tests for src/format/convert-project.ts and convert-project-flow.ts — converting a whole project
 * between the two native notations.
 *
 * What carries the weight: the plan is complete before anything is written (a refusal leaves the
 * platform with no write and no rename), a file that cannot convert is skipped rather than aborting
 * the rest, unsaved tabs block the whole run, and a branch that is not merged is a warning the
 * dialog states and an unanswerable host is not mistaken for a clean one.
 */
import { installMockPlatform, resetStudioState } from "./harness";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { setFormats } from "../src/format/format-host";
import { closeAllTabs, openTab, workspace } from "../src/workspace/workspace";
import { invalidateUsages } from "../src/services/references";
import { resetNotifications } from "../src/services/notify";
import type { MockPlatformState } from "./harness";
import type { StudioPlatform } from "../src/types";

let validatorAnswer: string[] | null = [];
void mock.module("../src/services/jx-validate", () => ({
  validateDocOrNull: () => Promise.resolve(validatorAnswer),
}));

const PAGE = '{\n  "tagName": "div",\n  "children": [{ "tagName": "p", "textContent": "Hi" }]\n}\n';

let state: MockPlatformState;

function install(files: Record<string, string>, overrides: Partial<StudioPlatform> = {}) {
  ({ state } = installMockPlatform(overrides, files));
}

function fsCalls(): string[] {
  return state.calls.flatMap(([name, path]) =>
    name === "writeFile" || name === "renameFile" ? [`${name} ${String(path)}`] : [],
  );
}

beforeEach(() => {
  resetNotifications();
  validatorAnswer = [];
  invalidateUsages();
  closeAllTabs();
  setFormats([]);
  resetStudioState({ dirs: new Map(), projectConfig: {}, projectDirs: ["pages"] });
  install({
    "components/card.json": PAGE,
    "layouts/base.json": PAGE,
    "pages/about.json": PAGE,
    "pages/index.jxn": "tagName div\n",
    "pages/data.class.json": "{}",
    "public/media/logo.json": "{}",
  });
});

describe("scanNativeDocuments", () => {
  test("lists native files under the document folders only", async () => {
    const { scanNativeDocuments } = await import("../src/format/convert-project");
    expect(await scanNativeDocuments()).toEqual([
      "components/card.json",
      "layouts/base.json",
      "pages/about.json",
      "pages/index.jxn",
    ]);
  });
});

describe("scanning and counting", () => {
  test("skips node_modules and dot folders, and a folder that cannot be listed", async () => {
    const files = {
      "components/c.json": PAGE,
      "pages/.cache/hidden.json": PAGE,
      "pages/node_modules/dep.json": PAGE,
      "pages/ok.json": PAGE,
    };
    const { platform: base } = installMockPlatform({}, files);
    install(files, {
      listDirectory: async (dir: string) => {
        if (dir === "components") {
          throw new Error("denied");
        }
        return base.listDirectory(dir);
      },
    });
    const { scanNativeDocuments } = await import("../src/format/convert-project");
    expect(await scanNativeDocuments()).toEqual(["pages/ok.json"]);
  });

  test("walks into nested folders", async () => {
    install({ "pages/blog/2024/post.json": PAGE, "pages/blog/index.json": PAGE });
    const { scanNativeDocuments } = await import("../src/format/convert-project");
    const found = await scanNativeDocuments();
    expect(found.toSorted()).toEqual(["pages/blog/2024/post.json", "pages/blog/index.json"]);
  });

  test("the census counts only what a conversion would consider", async () => {
    const { censusOf } = await import("../src/format/convert-project");
    const census = await censusOf(["pages/a.json", "pages/b.jxn", "styles/x.json"]);
    expect(census).toEqual({ json: 1, jxn: 1 });
  });
});

describe("scanProjectFile", () => {
  test("answers the notation of the one project file at the root", async () => {
    install({ "project.json": "{}" });
    const { scanProjectFile } = await import("../src/format/convert-project");
    expect(await scanProjectFile()).toBe(".json");
  });

  test("answers null when the root cannot be listed, or holds both project files", async () => {
    install({ "project.json": "{}", "project.jxn": "name: Site\n" });
    const { scanProjectFile } = await import("../src/format/convert-project");
    expect(await scanProjectFile()).toBeNull();
    install(
      { "project.json": "{}" },
      {
        listDirectory: async () => {
          throw new Error("denied");
        },
      },
    );
    expect(await scanProjectFile()).toBeNull();
  });
});

describe("planProjectConversion", () => {
  test("a file that cannot be read is skipped with the reason", async () => {
    install(
      { "pages/a.json": PAGE, "pages/b.json": PAGE },
      {
        readFile: async (path: string) => {
          if (path === "pages/a.json") {
            throw new Error("unreadable");
          }
          return PAGE;
        },
      },
    );
    const { planProjectConversion } = await import("../src/format/convert-project");
    const plan = await planProjectConversion(".jxn");
    expect(plan.skipped).toEqual([{ path: "pages/a.json", reason: "unreadable" }]);
    expect(plan.files).toHaveLength(1);
  });

  test("plans every JSON document and writes nothing", async () => {
    const { planProjectConversion } = await import("../src/format/convert-project");
    const plan = await planProjectConversion(".jxn");
    expect(plan.files.map((f) => f.path)).toEqual([
      "components/card.json",
      "layouts/base.json",
      "pages/about.json",
    ]);
    expect(plan.alreadyTarget).toBe(1);
    expect(plan.dirty).toEqual([]);
    expect(fsCalls()).toEqual([]);
  });

  test("a file the schema rejects is skipped with its reason, the rest still go", async () => {
    const { planProjectConversion } = await import("../src/format/convert-project");
    let calls = 0;
    void mock.module("../src/services/jx-validate", () => ({
      validateDocOrNull: () => {
        calls += 1;
        return Promise.resolve(calls === 1 ? ["/tagName: bad"] : []);
      },
    }));
    const plan = await planProjectConversion(".jxn");
    expect(plan.skipped).toHaveLength(1);
    expect(plan.files).toHaveLength(2);
  });

  test("a target that already exists is skipped", async () => {
    install({ "pages/about.json": PAGE, "pages/about.jxn": "tagName div\n" });
    const { planProjectConversion } = await import("../src/format/convert-project");
    const plan = await planProjectConversion(".jxn");
    expect(plan.files).toEqual([]);
    expect(plan.skipped[0]?.reason).toContain("pages/about.jxn already exists");
  });

  test("skipped files are listed in path order", async () => {
    install({
      "pages/b.json": PAGE,
      "pages/b.jxn": "tagName div\n",
      "pages/a.json": PAGE,
      "pages/a.jxn": "tagName div\n",
    });
    const { planProjectConversion } = await import("../src/format/convert-project");
    const plan = await planProjectConversion(".jxn");
    expect(plan.skipped.map((entry) => entry.path)).toEqual(["pages/a.json", "pages/b.json"]);
  });

  test("an open tab with unsaved changes is reported", async () => {
    openTab({
      document: { children: [], tagName: "div" },
      documentPath: "pages/about.json",
      id: "pages/about.json",
    });
    workspace.tabs.get("pages/about.json")!.doc.dirty = true;
    const { planProjectConversion, runProjectConversion } =
      await import("../src/format/convert-project");
    const plan = await planProjectConversion(".jxn");
    expect(plan.dirty).toEqual(["pages/about.json"]);
    await expect(runProjectConversion(plan)).rejects.toThrow("Unsaved changes");
    expect(fsCalls()).toEqual([]);
  });
});

describe("empty namespaced elements, wherever they sit", () => {
  const NESTED = {
    children: [
      {
        $switch: "#/state/view",
        cases: { a: { children: [{ tagName: "o:p" }], tagName: "div" } },
      },
      {
        children: {
          $prototype: "Array",
          items: [],
          map: { children: [{ tagName: "o:p" }], tagName: "li" },
        },
        tagName: "ul",
      },
    ],
    tagName: "div",
  };

  test("those in a $switch case and a repeater's template are removed too", async () => {
    install({ "pages/word.json": JSON.stringify(NESTED) });
    const { planProjectConversion } = await import("../src/format/convert-project");
    const {
      files: [file],
    } = await planProjectConversion(".jxn");
    expect(file?.plan.lines.join("\n")).toContain("2 empty <o:p> elements");
    expect(file?.plan.text).not.toContain("o:p");
  });

  test("converting to JSON removes them as well", async () => {
    install({ "pages/word.jxn": "tagName div\n" });
    const { planProjectConversion } = await import("../src/format/convert-project");
    const { serializeJxn } = await import("@jxsuite/schema/jxn");
    state.files.set(
      "pages/word.jxn",
      serializeJxn({ children: [{ tagName: "o:p" }], tagName: "div" }),
    );
    const {
      files: [file],
    } = await planProjectConversion(".json");
    expect(file?.plan.lines.join("\n")).toContain("1 empty <o:p> element is removed");
    expect(file?.plan.text).not.toContain("o:p");
  });
});

describe("runProjectConversion", () => {
  test("writes then renames each file, in order, and counts them", async () => {
    const { planProjectConversion, runProjectConversion } =
      await import("../src/format/convert-project");
    const plan = await planProjectConversion(".jxn");
    const seen: string[] = [];
    const result = await runProjectConversion(plan, (done, total, path) => {
      seen.push(`${done}/${total} ${path}`);
    });
    expect(result.converted).toBe(3);
    expect(result.failed).toEqual([]);
    expect(seen).toEqual([
      "1/3 components/card.json",
      "2/3 layouts/base.json",
      "3/3 pages/about.json",
    ]);
    expect(fsCalls().slice(0, 2)).toEqual([
      "writeFile components/card.json",
      "renameFile components/card.json",
    ]);
  });

  test("a failed rename is reported, restores the file and does not stop the others", async () => {
    install(
      { "components/card.json": PAGE, "pages/about.json": PAGE },
      {
        renameFile: async (from: string) => {
          if (from === "components/card.json") {
            throw new Error("locked");
          }
          /* SAFETY: the converter reads only `references` from a rename's report. */
          return { references: { filesChanged: 1, refsUpdated: 2 } } as never;
        },
      },
    );
    const { planProjectConversion, runProjectConversion } =
      await import("../src/format/convert-project");
    const result = await runProjectConversion(await planProjectConversion(".jxn"));
    expect(result.converted).toBe(1);
    expect(result.refsUpdated).toBe(2);
    expect(result.failed.map((f) => f.path)).toEqual(["components/card.json"]);
    expect(state.files.get("components/card.json")).toBe(PAGE);
  });
});

describe("checkBranches", () => {
  test("names the unmerged branches the host reports", async () => {
    install(
      {},
      {
        gitBranches: async () => ({
          branches: ["main", "feat"],
          current: "main",
          unmerged: ["feat"],
        }),
      },
    );
    const { checkBranches } = await import("../src/format/convert-project");
    const check = await checkBranches();
    expect(check).toEqual({ branches: ["feat"], current: "main", kind: "some" });
  });

  test("an empty answer is none", async () => {
    install(
      {},
      {
        gitBranches: async () => ({ branches: ["main", "old"], current: "main", unmerged: [] }),
      },
    );
    const { checkBranches } = await import("../src/format/convert-project");
    const check = await checkBranches();
    expect(check.kind).toBe("none");
  });

  test("a host that cannot say, with other branches, is unknown and not none", async () => {
    install(
      {},
      {
        gitBranches: async () => ({ branches: ["main", "feat", "origin/HEAD"], current: "main" }),
      },
    );
    const { checkBranches } = await import("../src/format/convert-project");
    const check = await checkBranches();
    expect(check).toEqual({ branches: ["feat"], current: "main", kind: "unknown" });
  });

  test("no repository is none", async () => {
    install(
      {},
      {
        gitBranches: async () => {
          throw new Error("not a repo");
        },
      },
    );
    const { checkBranches } = await import("../src/format/convert-project");
    const check = await checkBranches();
    expect(check.kind).toBe("none");
  });
});

describe("the dialog's sentences", () => {
  test("branchWarning is silent for none, and names branches otherwise", async () => {
    const { branchWarning } = await import("../src/format/convert-project-flow");
    expect(branchWarning({ branches: [], current: "main", kind: "none" })).toBeNull();
    expect(branchWarning({ branches: ["a", "b"], current: "main", kind: "some" })).toContain(
      "2 other branches hold commits",
    );
    expect(branchWarning({ branches: ["a"], current: "main", kind: "unknown" })).toContain(
      "cannot say whether they are merged",
    );
    const many = Array.from({ length: 7 }, (_, i) => `b${i}`);
    expect(branchWarning({ branches: many, current: "", kind: "some" })).toContain("and 2 more");
  });

  test("planLines states the count, the skips and the default", async () => {
    const { planLines, resultLine } = await import("../src/format/convert-project-flow");
    const planned = planLines({
      alreadyTarget: 2,
      branches: { branches: [], current: "main", kind: "none" },
      dirty: [],
      /* SAFETY: planLines counts files and never reads a file's plan. */
      files: [{ original: "", path: "a.json", plan: { lines: [] } as never }],
      projectFile: null,
      skipped: [1, 2, 3, 4].map((n) => ({ path: `s${n}.json`, reason: "bad" })),
      target: ".jxn",
    });
    const text = planned.join("\n");
    expect(planned[0]).toContain("1 document in pages/");
    expect(text).toContain("2 already are Jx Notation (.jxn)");
    expect(text).toContain("4 will be left as they are");
    expect(text).toContain("and 1 more");
    const done = { failed: [], filesChanged: 1, projectFileConverted: false, refsUpdated: 1 };
    expect(resultLine({ ...done, converted: 1 }, ".json")).toBe(
      "Converted 1 document to JSON (.json); updated 1 reference in 1 file",
    );
    expect(
      resultLine({ ...done, converted: 0, projectFileConverted: true, refsUpdated: 0 }, ".jxn"),
    ).toBe("Converted the project file to Jx Notation (.jxn)");
    expect(
      resultLine({ ...done, converted: 2, projectFileConverted: true, refsUpdated: 0 }, ".jxn"),
    ).toBe("Converted 2 documents and the project file to Jx Notation (.jxn)");
  });
});

describe("what earlier moves repaired", () => {
  const LINKED =
    '{\n  "tagName": "div",\n  "children": [{ "$ref": "../components/card.json" }]\n}\n';

  test("a later file keeps the reference an earlier move rewrote in it", async () => {
    install({ "components/card.json": PAGE, "pages/about.json": LINKED });
    const { planProjectConversion, runProjectConversion } =
      await import("../src/format/convert-project");
    const plan = await planProjectConversion(".jxn");
    // The card moves first, and its refactor pass rewrites the page on disk.
    state.files.set("pages/about.json", LINKED.replace("card.json", "card.jxn"));
    await runProjectConversion(plan);
    const page = state.files.get("pages/about.jxn")!;
    expect(page).toContain("card.jxn");
    expect(page).not.toContain("card.json");
  });

  test("a file that stops converting, or stops reading, is reported", async () => {
    install({ "pages/a.json": PAGE, "pages/b.json": PAGE });
    const { planProjectConversion, runProjectConversion } =
      await import("../src/format/convert-project");
    const plan = await planProjectConversion(".jxn");
    state.files.set("pages/a.json", "{ not json");
    state.files.delete("pages/b.json");
    const result = await runProjectConversion(plan);
    expect(result.converted).toBe(0);
    expect(result.failed.map((f) => f.path)).toEqual(["pages/a.json", "pages/b.json"]);
  });

  test("empty namespaced elements are removed, and the plan says so", async () => {
    const pasted = JSON.stringify({
      children: [
        { children: [{ tagName: "o:p" }, { tagName: "o:p", textContent: "" }], tagName: "p" },
      ],
      tagName: "div",
    });
    install({ "pages/word.json": pasted });
    const { planProjectConversion } = await import("../src/format/convert-project");
    const { planLines } = await import("../src/format/convert-project-flow");
    const plan = await planProjectConversion(".jxn");
    expect(plan.files[0]?.plan.text).not.toContain("o:p");
    expect(planLines(plan).join("\n")).toContain("pages/word.json: 2 empty <o:p> elements");
  });

  test("an element carrying only empty members is removed, and one holding anything is kept", async () => {
    const pasted = JSON.stringify({
      children: [
        { attributes: {}, children: [], tagName: "o:p" },
        { children: [], style: {}, tagName: "v:shape" },
        { tagName: "o:p", textContent: "kept" },
        { children: ["kept"], tagName: "w:r" },
        { attributes: { id: "kept" }, tagName: "o:smarttag" },
      ],
      tagName: "div",
    });
    install({ "pages/word.json": pasted });
    const { planProjectConversion } = await import("../src/format/convert-project");
    const plan = await planProjectConversion(".jxn");
    // Only the two empty ones go: the other three hold content or an attribute, and are kept.
    const [file] = plan.files;
    expect(file?.plan.lines.join("\n")).toContain("2 empty <o:p>, <v:shape> elements are removed");
    expect(file?.plan.text).not.toContain("v:shape");
    expect(file?.plan.text).toContain("o:smarttag");
    expect(file?.plan.text).toContain("w:r");
    expect(file?.plan.text).toContain("o:p");
  });
});

describe("the project file", () => {
  const CONFIG = '{\n  "name": "Site",\n  "defaults": { "layout": "./layouts/base.json" }\n}\n';

  test("moves to project.jxn, last, and Studio follows it", async () => {
    install({ "pages/about.json": PAGE, "project.json": CONFIG });
    const { planProjectConversion, runProjectConversion } =
      await import("../src/format/convert-project");
    const { projectConfigPath } = await import("../src/tabs/project-config");
    const store = await import("../src/store");
    const { learnProjectFileName } = await import("../src/files/project-file-name");
    const { getPlatform } = await import("../src/platform");
    await learnProjectFileName(getPlatform());
    openTab({ document: {}, documentPath: "project.json", id: "project.json" });
    const plan = await planProjectConversion(".jxn");
    expect(plan.projectFile).toEqual({ from: "project.json", to: "project.jxn" });
    const result = await runProjectConversion(plan);
    expect(result.failed).toEqual([]);
    expect(result.projectFileConverted).toBe(true);
    expect(fsCalls().slice(-2)).toEqual(["writeFile project.json", "renameFile project.json"]);
    expect(state.files.get("project.jxn")).toContain("./layouts/base.json");
    expect(projectConfigPath()).toBe("project.jxn");
    expect(store.projectState?.projectConfig?.name).toBe("Site");
    expect(workspace.tabs.has("project.jxn")).toBe(true);
    expect(workspace.tabs.has("project.json")).toBe(false);
  });

  test("moves back to project.json", async () => {
    const { serializeProjectFile } = await import("@jxsuite/schema/project-file");
    install({ "project.jxn": serializeProjectFile({ name: "Site" }, null, "project.jxn") });
    const { planProjectConversion, runProjectConversion } =
      await import("../src/format/convert-project");
    const result = await runProjectConversion(await planProjectConversion(".json"));
    expect(result.projectFileConverted).toBe(true);
    expect(JSON.parse(state.files.get("project.json")!)).toEqual({ name: "Site" });
  });

  test("comments keep a project.jxn from becoming JSON", async () => {
    const { serializeProjectFile } = await import("@jxsuite/schema/project-file");
    const text = serializeProjectFile({ name: "Site" }, null, "project.jxn");
    install({ "project.jxn": `${text}// keep me\n` });
    const { planProjectConversion } = await import("../src/format/convert-project");
    const plan = await planProjectConversion(".json");
    expect(plan.projectFile).toBeNull();
    expect(plan.skipped[0]?.reason).toContain("1 comment");
  });

  test("a failed rename puts it back and is reported", async () => {
    install(
      { "project.json": CONFIG },
      {
        renameFile: async () => {
          throw new Error("locked");
        },
      },
    );
    const { planProjectConversion, runProjectConversion } =
      await import("../src/format/convert-project");
    const result = await runProjectConversion(await planProjectConversion(".jxn"));
    expect(result.projectFileConverted).toBe(false);
    expect(result.failed[0]?.path).toBe("project.json");
    expect(state.files.get("project.json")).toBe(CONFIG);
  });

  test("a rename that repairs it is read back into the configuration", async () => {
    install({ "project.json": CONFIG.replace("base.json", "base.jxn") });
    const { settleRename } = await import("../src/files/files");
    const store = await import("../src/store");
    const { resetProjectConfigDocument, projectConfigPath } =
      await import("../src/tabs/project-config");
    const { setProjectConfigPath } = await import("../src/tabs/tab");
    setProjectConfigPath("project.json");
    resetProjectConfigDocument();
    /* SAFETY: settleRename reads only `references` from a rename's report. */
    await settleRename("layouts/base.json", "layouts/base.jxn", {
      references: {
        files: [{ changes: [], count: 1, path: projectConfigPath() }],
        filesChanged: 1,
        refsUpdated: 1,
      },
    } as never);
    expect(store.projectState?.projectConfig?.defaults?.layout).toBe("./layouts/base.jxn");
  });

  test("a settings tab with unsaved changes is not read over, and says so", async () => {
    install({ "project.json": CONFIG.replace("base.json", "base.jxn") });
    const { reloadProjectConfig } = await import("../src/tabs/project-config");
    const store = await import("../src/store");
    const { setProjectConfigPath } = await import("../src/tabs/tab");
    const { problems } = await import("../src/services/notify");
    setProjectConfigPath("project.json");
    openTab({ document: { name: "Unsaved" }, documentPath: "project.json", id: "project.json" });
    const tab = workspace.tabs.get("project.json")!;
    tab.doc.dirty = true;
    const before = store.projectState?.projectConfig;
    await reloadProjectConfig();
    expect(problems.at(-1)?.message).toContain("project.json was updated on disk");
    expect(tab.doc.document).toEqual({ name: "Unsaved" });
    expect(store.projectState?.projectConfig).toBe(before);
    expect(state.calls.filter(([name]) => name === "readFile")).toEqual([]);
  });

  test("an unsaved settings tab blocks the whole run", async () => {
    install({ "project.json": CONFIG });
    openTab({ document: {}, documentPath: "project.json", id: "project.json" });
    workspace.tabs.get("project.json")!.doc.dirty = true;
    const { planProjectConversion, runProjectConversion } =
      await import("../src/format/convert-project");
    const plan = await planProjectConversion(".jxn");
    expect(plan.dirty).toEqual(["project.json"]);
    await expect(runProjectConversion(plan)).rejects.toThrow("Unsaved changes");
    expect(fsCalls()).toEqual([]);
  });

  test("with no settings tab open it follows the selection and opens none", async () => {
    install({ "project.json": CONFIG });
    const { planProjectConversion, runProjectConversion } =
      await import("../src/format/convert-project");
    const store = await import("../src/store");
    store.projectState!.selectedPath = "project.json";
    await runProjectConversion(await planProjectConversion(".jxn"));
    expect(store.projectState?.selectedPath).toBe("project.jxn");
    expect(workspace.tabs.size).toBe(0);
    const root = store.projectState?.dirs.get(".")?.map((entry) => entry.name);
    expect(root).toContain("project.jxn");
    expect(root).not.toContain("project.json");
  });

  /** Open a settings tab on `path`, then settle a move whose refactor pass rewrote that file. */
  async function rewrittenUnderTab(
    path: "project.json" | "project.jxn",
    onDisk: string,
    dirty: boolean,
  ) {
    install({ [path]: onDisk });
    const { settleRename } = await import("../src/files/files");
    const { resetProjectConfigDocument } = await import("../src/tabs/project-config");
    const { setProjectConfigPath } = await import("../src/tabs/tab");
    setProjectConfigPath(path);
    resetProjectConfigDocument();
    openTab({ document: { name: "In the tab" }, documentPath: path, id: path });
    workspace.tabs.get(path)!.doc.dirty = dirty;
    /* SAFETY: settleRename reads only `references` from a rename's report. */
    await settleRename("layouts/base.json", "layouts/base.jxn", {
      references: {
        files: [{ changes: [], count: 1, path }],
        filesChanged: 1,
        refsUpdated: 1,
      },
    } as never);
    await new Promise((resume) => {
      setTimeout(resume, 0);
    });
    return workspace.tabs.get(path)!;
  }

  test("a rewrite under an unsaved settings tab leaves its edits alone", async () => {
    const { problems } = await import("../src/services/notify");
    const tab = await rewrittenUnderTab("project.json", CONFIG, true);
    expect(tab.doc.document).toEqual({ name: "In the tab" });
    expect(tab.doc.dirty).toBe(true);
    expect(problems.at(-1)?.message).toContain("unsaved changes");
  });

  test("a rewrite under a saved settings tab is read into it", async () => {
    const { problems } = await import("../src/services/notify");
    const tab = await rewrittenUnderTab(
      "project.json",
      CONFIG.replace("base.json", "base.jxn"),
      false,
    );
    const store = await import("../src/store");
    expect(store.projectState?.projectConfig?.defaults?.layout).toBe("./layouts/base.jxn");
    expect(tab.doc.document).toEqual(JSON.parse(CONFIG.replace("base.json", "base.jxn")));
    expect(problems).toEqual([]);
  });

  test("a rewritten project.jxn is read as Jx Notation", async () => {
    const { serializeProjectFile } = await import("@jxsuite/schema/project-file");
    const text = serializeProjectFile(
      { defaults: { layout: "./layouts/base.jxn" }, name: "Site" },
      null,
      "project.jxn",
    );
    await rewrittenUnderTab("project.jxn", `// kept\n${text}`, false);
    const store = await import("../src/store");
    expect(store.projectState?.projectConfig?.defaults?.layout).toBe("./layouts/base.jxn");
  });
});
