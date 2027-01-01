/**
 * Switching workspaces — `src/workspace/workspace-switch.ts`.
 *
 * The two invariants: activating a tab enters its workspace (the follow), and showing a workspace
 * shows its tabs — its most recent one, or its home (the switch). The homes that belong to other
 * modules are injected, so these cases hand in openers that open a stand-in tab and record that
 * they ran.
 */
import { resetStudioState } from "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { setFormats } from "../src/format/format-host";
import { MARKDOWN_FORMAT } from "./format-fixture";
import { isDockOpen, resetProjectShell, shell, syncProjectWorkspace } from "../src/shell";
import {
  activateTab,
  activeTab,
  closeAllTabs,
  closeTab,
  cycleTab,
  endTabCycle,
  openTab,
  paneById,
  splitRight,
  workspace,
} from "../src/workspace/workspace";
import {
  installWorkspaceFollow,
  revealInPane,
  stripLessLanding,
  switchWorkspace,
  viewsReplacedBy,
  wantsHomeBeside,
} from "../src/workspace/workspace-switch";
import { workspaceHomeTabId } from "../src/workspace/workspace-ids";
import { effect, effectScope } from "../src/reactivity";
import type { InspectorTabId } from "../src/shell";
import type { HomeWorkspaceId } from "../src/workspace/workspace-ids";
import { openStubTab } from "./workspace-fixture";

const tab = openStubTab;

const inspectorWrites: { tab: string | null; value: InspectorTabId }[] = [];
const deps = {
  openHome: mock((id: HomeWorkspaceId) => {
    tab(workspaceHomeTabId(id), { mode: `${id}-home`, path: null });
  }),
  openStyles: mock(() => {
    const existing = workspace.tabs.get("project.json");
    if (existing) {
      existing.session.ui.canvasMode = "stylebook";
      activateTab("project.json");
      return;
    }
    tab("project.json", { mode: "stylebook" });
  }),
  setInspectorTab: (value: InspectorTabId) => {
    inspectorWrites.push({ tab: activeTab.value?.id ?? null, value });
  },
};

/** Stops the follow this file's `beforeEach` started. */
let stopFollow: () => void = () => {};

beforeEach(() => {
  setFormats([MARKDOWN_FORMAT]);
  resetStudioState({
    projectConfig: {
      content: { posts: { format: "Markdown", source: "./content/posts/" } },
    },
  });
  stopFollow();
  closeAllTabs();
  resetProjectShell();
  syncProjectWorkspace(null);
  shell.workspace = "design";
  shell.docks.left.collapsed = false;
  shell.docks.right.collapsed = false;
  shell.frameHidden.left = false;
  shell.frameHidden.right = false;
  inspectorWrites.length = 0;
  deps.openHome.mockClear();
  deps.openStyles.mockClear();
  stopFollow = installWorkspaceFollow(deps);
});

afterEach(() => {
  stopFollow();
  closeAllTabs();
});

describe("the follow: activating a tab enters its workspace", () => {
  test("opening an entry enters Content, and opening a page enters Design again", () => {
    tab("pages/index.json");
    expect(shell.workspace).toBe("design");
    tab("content/posts/hello.md");
    expect(shell.workspace).toBe("content");
    tab("pages/about.json");
    expect(shell.workspace).toBe("design");
  });

  test("entering by activation lays the frame out too", () => {
    tab("public/logo.png", { mode: "media" });
    expect(shell.workspace).toBe("media");
    expect(isDockOpen("left")).toBe(false);
    expect(isDockOpen("right")).toBe(false);
  });

  /* A comparison belongs to Publish (studio.md §22.1). Opened in its edit mode and moved into Diff
     afterwards, a document would enter Design, frame and all, for the moment in between. */
  test("a document opened straight into Diff enters Publish without passing through Design", () => {
    tab(workspaceHomeTabId("publish"), { mode: "publish-home", path: null });
    expect(shell.workspace).toBe("publish");
    const visited: string[] = [];
    const scope = effectScope();
    scope.run(() => {
      effect(() => {
        visited.push(shell.workspace);
      });
    });
    const opened = openTab({
      canvasMode: "git-diff",
      document: { children: [], tagName: "div" },
      documentPath: "pages/index.json",
      id: "pages/index.json",
    });
    scope.stop();
    expect(opened.session.ui.canvasMode).toBe("git-diff");
    expect(visited).toEqual(["publish"]);
  });

  test("a tab's editor moving it to another workspace moves the workspace with it", () => {
    const about = tab("pages/about.json", { mode: "edit" });
    expect(shell.workspace).toBe("design");
    // An entry form is Content's whatever document it is over (`workspace/tab-workspace.ts`).
    about.session.ui.canvasMode = "entry";
    expect(shell.workspace).toBe("content");
  });

  test("the preset's Inspector tab lands on the tab being entered, not the one being left", () => {
    tab("pages/index.json");
    tab("project.json", { mode: "stylebook" });
    expect(inspectorWrites).toEqual([{ tab: "project.json", value: "style" }]);
  });

  test("install is idempotent, and the stop it returns ends the follow", () => {
    const again = installWorkspaceFollow(deps);
    expect(again).toBe(stopFollow);
    again();
    tab("content/posts/hello.md");
    expect(shell.workspace).toBe("design");
  });
});

describe("the switch: showing a workspace shows its tabs", () => {
  test("it activates the workspace's most recent tab", () => {
    tab("content/posts/one.md");
    tab("content/posts/two.md");
    tab("pages/index.json");
    activateTab("content/posts/one.md");
    activateTab("pages/index.json");
    switchWorkspace("content", deps);
    expect(shell.workspace).toBe("content");
    expect(activeTab.value?.id).toBe("content/posts/one.md");
    expect(deps.openHome).not.toHaveBeenCalled();
  });

  test("with none open it opens the workspace's home", () => {
    tab("pages/index.json");
    switchWorkspace("content", deps);
    expect(deps.openHome).toHaveBeenCalledWith("content");
    expect(activeTab.value?.id).toBe(workspaceHomeTabId("content"));

    switchWorkspace("media", deps);
    expect(deps.openHome).toHaveBeenCalledWith("media");
    expect(activeTab.value?.id).toBe(workspaceHomeTabId("media"));

    switchWorkspace("publish", deps);
    expect(deps.openHome).toHaveBeenCalledWith("publish");
    expect(shell.workspace).toBe("publish");

    switchWorkspace("styles", deps);
    expect(deps.openStyles).toHaveBeenCalledTimes(1);
    expect(activeTab.value?.id).toBe("project.json");
    expect(shell.workspace).toBe("styles");
  });

  test("Styles' Inspector tab is written on project.json, never on the page being left", () => {
    tab("pages/index.json");
    switchWorkspace("styles", deps);
    expect(inspectorWrites.map((write) => write.tab)).toEqual(["project.json"]);
  });

  test("Design with nothing open shows nothing: the pane keeps its tabs and shows none", () => {
    tab("content/posts/one.md");
    expect(shell.workspace).toBe("content");
    switchWorkspace("design", deps);
    expect(shell.workspace).toBe("design");
    expect(activeTab.value).toBeNull();
    expect(workspace.panes[0]!.tabOrder).toEqual(["content/posts/one.md"]);
    // …and the tab comes back when its workspace does.
    switchWorkspace("content", deps);
    expect(activeTab.value?.id).toBe("content/posts/one.md");
  });

  test("showing the workspace already on screen changes nothing", () => {
    tab("pages/index.json");
    switchWorkspace("design", deps);
    expect(activeTab.value?.id).toBe("pages/index.json");
    expect(shell.workspace).toBe("design");
  });

  test("a side pane follows the switch with its own tabs", () => {
    tab("pages/index.json");
    tab("content/posts/one.md");
    activateTab("pages/index.json");
    const side = splitRight("pages/index.json")!;
    expect(side.activeTabId).toBe("pages/index.json");
    // The primary still holds the entry; the side pane holds the page.
    switchWorkspace("content", deps);
    expect(activeTab.value?.id).toBe("content/posts/one.md");
    expect(paneById(side.id)?.activeTabId).toBeNull();
    switchWorkspace("design", deps);
    expect(activeTab.value?.id).toBe("pages/index.json");
  });
});

describe("the panes the author is not in hold to the workspace too", () => {
  /** Two panes, the side one focused away from, the window in Styles. */
  function stylesWithSide() {
    tab("pages/a.json");
    tab("pages/b.json");
    const side = splitRight("pages/b.json")!;
    activateTab("pages/a.json");
    tab("project.json", { mode: "stylebook" });
    expect(shell.workspace).toBe("styles");
    expect(paneById(side.id)?.activeTabId).toBeNull();
    return side;
  }

  test("a read into an unfocused pane cannot put another workspace's tab on its stage", async () => {
    const side = stylesWithSide();
    openTab({
      document: { children: [], tagName: "div" },
      documentPath: "pages/c.json",
      focus: false,
      id: "pages/c.json",
      paneId: side.id,
    });
    // The open itself lands the tab, as a read does…
    expect(paneById(side.id)?.activeTabId).toBe("pages/c.json");
    await Promise.resolve();
    // …and the pane is pointed back at the workspace: it holds no Styles tab, so it shows none.
    expect(paneById(side.id)?.activeTabId).toBeNull();
    expect(paneById(side.id)?.tabOrder).toContain("pages/c.json");
    expect(shell.workspace).toBe("styles");
    // The tab is still open, and comes back with Design.
    switchWorkspace("design", deps);
    await Promise.resolve();
    expect(paneById(side.id)?.activeTabId).not.toBeNull();
  });

  test("an unfocused pane is re-pointed at its own tab of the workspace when it has one", async () => {
    tab("pages/a.json");
    tab("content/posts/one.md");
    const side = splitRight("content/posts/one.md")!;
    activateTab("pages/a.json");
    expect(shell.workspace).toBe("design");
    // The side pane holds a Content entry, and is aligned: it shows nothing of Design's.
    expect(paneById(side.id)?.activeTabId).toBeNull();
    openTab({
      document: { children: [], tagName: "div" },
      documentPath: "pages/d.json",
      focus: false,
      id: "pages/d.json",
      paneId: side.id,
    });
    activateTab("content/posts/one.md", { focus: false });
    expect(paneById(side.id)?.activeTabId).toBe("content/posts/one.md");
    await Promise.resolve();
    expect(paneById(side.id)?.activeTabId).toBe("pages/d.json");
  });

  test("revealing a compared document of another workspace enters that workspace", () => {
    const side = stylesWithSide();
    openTab({
      document: { children: [], tagName: "div" },
      documentPath: "pages/c.json",
      focus: false,
      id: "pages/c.json",
      paneId: side.id,
    });
    revealInPane(side.id, "pages/c.json");
    expect(shell.workspace).toBe("design");
    expect(activeTab.value?.id).toBe("pages/c.json");
    expect(workspace.activePaneId).toBe(side.id);
  });

  test("revealing a document of the workspace on screen leaves the keyboard where it was", () => {
    tab("pages/a.json");
    tab("pages/b.json");
    const side = splitRight("pages/b.json")!;
    activateTab("pages/a.json");
    revealInPane(side.id, "pages/b.json");
    revealInPane(side.id, "pages/nowhere.json");
    revealInPane("no-such-pane", "pages/b.json");
    expect(workspace.activePaneId).not.toBe(side.id);
    expect(activeTab.value?.id).toBe("pages/a.json");
  });

  test("a stopped follow no longer aligns", async () => {
    const side = stylesWithSide();
    stopFollow();
    openTab({
      document: { children: [], tagName: "div" },
      documentPath: "pages/c.json",
      focus: false,
      id: "pages/c.json",
      paneId: side.id,
    });
    await Promise.resolve();
    expect(paneById(side.id)?.activeTabId).toBe("pages/c.json");
  });
});

describe("Content's Inspector follows what is being written", () => {
  test("entering Content on an entry being written draws the Inspector", () => {
    tab("pages/index.json");
    tab("content/posts/one.md", { mode: "edit" });
    expect(shell.workspace).toBe("content");
    expect(isDockOpen("right")).toBe(true);
  });

  test("moving between the Content home and an entry inside Content opens and closes it", () => {
    tab("pages/index.json");
    switchWorkspace("content", deps);
    expect(activeTab.value?.id).toBe(workspaceHomeTabId("content"));
    expect(isDockOpen("right")).toBe(false);
    tab("content/posts/one.md", { mode: "edit" });
    expect(shell.workspace).toBe("content");
    expect(isDockOpen("right")).toBe(true);
    activateTab(workspaceHomeTabId("content"));
    expect(isDockOpen("right")).toBe(false);
  });

  test("an author's own toggle on the same tab is left alone", () => {
    tab("content/posts/one.md", { mode: "edit" });
    shell.docks.right.collapsed = true;
    // Re-running the follow over the same tab changes nothing about the dock.
    activateTab("content/posts/one.md");
    expect(isDockOpen("right")).toBe(false);
  });

  test("Design's Inspector does not follow the writing rule", () => {
    tab("pages/index.json", { mode: "edit" });
    shell.docks.right.collapsed = true;
    tab("pages/about.json", { mode: "source" });
    expect(isDockOpen("right")).toBe(false);
  });
});

describe("a strip-less pane holds its home and one view", () => {
  test("a second media viewer replaces the first; a pinned or unsaved one stays", () => {
    tab(workspaceHomeTabId("media"), { mode: "media-home", path: null });
    tab("public/a.png", { mode: "media" });
    tab("public/b.png", { mode: "media" });
    expect(workspace.tabs.has("public/a.png")).toBe(false);
    expect(workspace.tabs.has(workspaceHomeTabId("media"))).toBe(true);

    workspace.tabs.get("public/b.png")!.pinned = true;
    const svg = tab("public/c.svg", { mode: "media" });
    expect(workspace.tabs.has("public/b.png")).toBe(true);
    svg.doc.dirty = true;
    tab("public/d.png", { mode: "media" });
    expect(workspace.tabs.has("public/c.svg")).toBe(true);
    expect(activeTab.value?.id).toBe("public/d.png");
  });

  test("a workspace with a strip, and the home itself, replace nothing", () => {
    tab("pages/a.json");
    tab("pages/b.json");
    expect(viewsReplacedBy("primary", "pages/b.json", "design")).toEqual([]);
    tab(workspaceHomeTabId("media"), { mode: "media-home", path: null });
    tab("public/a.png", { mode: "media" });
    expect(viewsReplacedBy("primary", workspaceHomeTabId("media"), "media")).toEqual([]);
    expect(viewsReplacedBy("nowhere", "public/a.png", "media")).toEqual([]);
    // Design's documents are another workspace's, and a view never replaces them.
    expect(workspace.tabs.has("pages/a.json")).toBe(true);
  });
});

describe("Styles' Inspector follows the view", () => {
  test("Variables leaves the pane its width, and Elements draws the Inspector on its Style tab", () => {
    tab("pages/index.json");
    tab("project.json", { mode: "tokens" });
    expect(shell.workspace).toBe("styles");
    expect(isDockOpen("right")).toBe(false);
    expect(inspectorWrites.at(-1)).toEqual({ tab: "project.json", value: "style" });
    const config = workspace.tabs.get("project.json")!;
    config.session.ui.canvasMode = "stylebook";
    expect(isDockOpen("right")).toBe(true);
    // Code has no canvas either.
    config.session.ui.canvasMode = "source";
    expect(isDockOpen("right")).toBe(false);
  });
});

describe("the fallback is scoped to the workspace", () => {
  test("closing a workspace's last tab stays in the workspace and shows nothing", () => {
    tab("pages/index.json");
    tab("content/posts/one.md");
    expect(shell.workspace).toBe("content");
    closeTab("content/posts/one.md");
    expect(shell.workspace).toBe("content");
    expect(activeTab.value).toBeNull();
  });

  test("closing a tab lands on the workspace's previous tab, not the other workspace's", () => {
    tab("content/posts/one.md");
    tab("pages/index.json");
    tab("content/posts/two.md");
    closeTab("content/posts/two.md");
    expect(activeTab.value?.id).toBe("content/posts/one.md");
    expect(shell.workspace).toBe("content");
  });

  test("⌃Tab walks the workspace's tabs only", () => {
    tab("pages/a.json");
    tab("content/posts/one.md");
    tab("pages/b.json");
    cycleTab(1);
    endTabCycle();
    expect(activeTab.value?.id).toBe("pages/a.json");
    expect(shell.workspace).toBe("design");
  });
});

describe("a workspace with no tab strip keeps its home within reach", () => {
  /** The follow, restarted with a writer that places a home the way the bootstrap's does. */
  function followPlacingHomes(): void {
    stopFollow();
    stopFollow = installWorkspaceFollow({
      ...deps,
      placeHome: (id, paneId) => {
        openTab({
          background: true,
          canvasMode: `${id}-home`,
          document: { children: [], tagName: "div" },
          documentPath: null,
          id: workspaceHomeTabId(id),
          paneId,
        });
      },
    });
  }

  test("a media viewer opened from Design lands in Media with the library beside it", () => {
    followPlacingHomes();
    tab("pages/index.json");
    tab("public/logo.png", { mode: "media" });
    expect(shell.workspace).toBe("media");
    expect(activeTab.value?.id).toBe("public/logo.png");
    expect(paneById("primary")?.tabOrder).toContain(workspaceHomeTabId("media"));
  });

  test("closing the viewer falls back to the library rather than an empty stage", () => {
    followPlacingHomes();
    tab("public/logo.png", { mode: "media" });
    closeTab("public/logo.png");
    expect(shell.workspace).toBe("media");
    expect(activeTab.value?.id).toBe(workspaceHomeTabId("media"));
  });

  test("closing the home itself falls back to the home, so the stage is never a dead end", () => {
    followPlacingHomes();
    switchWorkspace("media", deps);
    expect(activeTab.value?.id).toBe(workspaceHomeTabId("media"));
    closeTab(workspaceHomeTabId("media"));
    expect(shell.workspace).toBe("media");
    expect(activeTab.value?.id).toBe(workspaceHomeTabId("media"));
  });

  test("closing the viewer after the home was closed still lands on the home", () => {
    followPlacingHomes();
    tab("public/logo.png", { mode: "media" });
    closeTab(workspaceHomeTabId("media"));
    expect(activeTab.value?.id).toBe("public/logo.png");
    closeTab("public/logo.png");
    expect(activeTab.value?.id).toBe(workspaceHomeTabId("media"));
  });

  test("a project switch's close-all plants no home", () => {
    followPlacingHomes();
    switchWorkspace("publish", deps);
    closeAllTabs();
    expect(workspace.tabs.size).toBe(0);
  });

  test("closing Content's last tab leaves its stage to the Collections panel", () => {
    followPlacingHomes();
    tab("content/posts/one.md");
    closeTab("content/posts/one.md");
    expect(activeTab.value).toBeNull();
    expect(workspace.tabs.has(workspaceHomeTabId("content"))).toBe(false);
  });

  test("a workspace with a Navigator is left to it: an entry is not given the Content home", () => {
    followPlacingHomes();
    tab("content/posts/one.md");
    expect(shell.workspace).toBe("content");
    expect(workspace.tabs.has(workspaceHomeTabId("content"))).toBe(false);
  });

  test("closing a view lands on the home, not on another view the pane is not drawing", () => {
    followPlacingHomes();
    tab("public/logo.png", { mode: "media" });
    tab("public/hero.png", { mode: "media" });
    activateTab(workspaceHomeTabId("media"));
    activateTab("public/logo.png");
    activateTab("public/hero.png");
    // The most recent tab before hero is logo; without the landing the close would show it.
    closeTab("public/hero.png");
    expect(activeTab.value?.id).toBe(workspaceHomeTabId("media"));
  });

  test("the landing is the home only where there is no strip and the home is in the pane", () => {
    followPlacingHomes();
    tab("public/logo.png", { mode: "media" });
    expect(stripLessLanding("primary", "media")).toBe(workspaceHomeTabId("media"));
    expect(stripLessLanding("primary", "publish")).toBeNull();
    expect(stripLessLanding("primary", "content")).toBeNull();
    expect(stripLessLanding("primary", "styles")).toBeNull();
    expect(stripLessLanding("nowhere", "media")).toBeNull();
  });

  test("closing project.json in Styles reopens it in the Styles home rather than an empty stage", () => {
    followPlacingHomes();
    switchWorkspace("styles", deps);
    expect(activeTab.value?.id).toBe("project.json");
    deps.openStyles.mockClear();
    closeTab("project.json");
    expect(deps.openStyles).toHaveBeenCalledTimes(1);
    expect(shell.workspace).toBe("styles");
    expect(activeTab.value?.id).toBe("project.json");
  });

  test("wantsHomeBeside names only the navigator-less workspaces, and never the home itself", () => {
    expect(wantsHomeBeside("media", "public/logo.png")).toBe(true);
    expect(wantsHomeBeside("publish", "pages/index.json")).toBe(true);
    expect(wantsHomeBeside("media", workspaceHomeTabId("media"))).toBe(false);
    expect(wantsHomeBeside("content", "content/posts/one.md")).toBe(false);
    expect(wantsHomeBeside("design", "pages/index.json")).toBe(false);
    expect(wantsHomeBeside("styles", "project.json")).toBe(false);
  });
});

describe("switching and the keyboard", () => {
  test("a workspace with no tab strip hands the keyboard to its home", () => {
    const focusHome = mock((_pane: string, _id: string) => {});
    switchWorkspace("media", { ...deps, focusHome });
    expect(focusHome.mock.calls).toEqual([[workspace.activePaneId, "media"]]);
  });

  test("a switch takes the keyboard off what the workspace being left was showing", async () => {
    tab("pages/home.json", { mode: "design" });
    document.body.innerHTML = `<div data-jx-region="pane.${workspace.activePaneId}/stage">
      <button>grid</button></div>
      <div data-jx-region="pane.${workspace.activePaneId}/tabs">
      <jx-tab tabindex="0" aria-selected="true">home</jx-tab></div>`;
    document.querySelector("button")!.focus();
    switchWorkspace("content", deps);
    await new Promise((resolve) => {
      requestAnimationFrame(() => {
        setTimeout(resolve, 5);
      });
    });

    expect(document.activeElement).toBe(document.querySelector("jx-tab"));
    document.body.innerHTML = "";
  });

  test("a switch that leaves the keyboard on nothing puts it on the tab now showing", async () => {
    tab("pages/home.json", { mode: "design" });
    document.body.innerHTML = `<div data-jx-region="pane.${workspace.activePaneId}/tabs">
      <jx-tab tabindex="0" aria-selected="true">home</jx-tab></div>`;
    switchWorkspace("design", deps);
    await new Promise((resolve) => {
      requestAnimationFrame(() => {
        setTimeout(resolve, 5);
      });
    });

    expect(document.activeElement).toBe(document.querySelector("jx-tab"));
    document.body.innerHTML = "";
  });
});
