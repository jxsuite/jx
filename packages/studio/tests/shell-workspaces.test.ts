/**
 * The workspace half of the shell record — `shell.workspace`, its presets, its per-project
 * persistence, the rail class, and `view.setWorkspace` with its five chords.
 *
 * What the cases defend: entering a workspace lays the frame out by its preset on EVERY entry
 * (`specs/studio.md` §22.3), carrying only the Navigator panel of a workspace that names none;
 * Content draws its Inspector only while an entry is written on the canvas; opening a project
 * applies its workspace's frame, so one project's docks never leak into the next; a stored record
 * from the build that had named layouts (or any other stale id) is dropped silently rather than
 * throwing; the rail is drawn in Design alone; and the verb is a setter, idempotent, reachable by
 * ⌘1–5.
 */
import "./with-dom.js";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createCommandRegistry } from "../src/commands/registry";
import { makeContext } from "../src/commands/context";
import {
  applyDockLayout,
  DEFAULT_PANEL_ID,
  enterWorkspace,
  persistedWorkspace,
  persistProjectShell,
  presetInspectorOpen,
  RAIL_HIDDEN_CLASS,
  TAB_STRIP_HIDDEN_CLASS,
  registerShellViewCommands,
  resetProjectShell,
  isDockOpen,
  setDockCollapsed,
  setDockSize,
  shell,
  toggleDock,
  syncProjectWorkspace,
  WORKSPACE_PRESETS,
  workspaceDrawsTabStrip,
} from "../src/shell";
import { setWorkspaceProject } from "../src/workspace/workspace";
import { setWorkingLanguage, workingLanguageState } from "../src/i18n/working-language";
import { SWITCHER_WORKSPACES, WORKSPACE_IDS } from "../src/workspace/workspace-ids";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";
import type { InspectorTabId } from "../src/shell";
import type { WorkspaceId } from "../src/workspace/workspace-ids";

const setInspectorTab = mock((_tab: InspectorTabId) => {});
const deps = { setInspectorTab };

/** The record a project root's workspace is persisted in. */
const recordKey = (root: string) => `jx-studio-project::${root}`;

function stored(root: string): JsonObject {
  const parsed: unknown = JSON.parse(localStorage.getItem(recordKey(root)) ?? "{}");
  return isJsonObject(parsed) ? parsed : {};
}

beforeEach(() => {
  localStorage.clear();
  setInspectorTab.mockClear();
  setWorkspaceProject(null);
  resetProjectShell();
  syncProjectWorkspace(null);
  shell.leftTab = "layers";
  shell.docks.left.collapsed = false;
  shell.docks.right.collapsed = false;
  shell.frameHidden.left = false;
  shell.frameHidden.right = false;
  shell.docks.bottom.collapsed = true;
  document.body.textContent = "";
  const app = document.createElement("div");
  app.id = "app";
  document.body.append(app);
});

afterEach(() => {
  setWorkspaceProject(null);
});

describe("the presets", () => {
  test("there is one per workspace, and only Design draws the rail", () => {
    expect(Object.keys(WORKSPACE_PRESETS).toSorted()).toEqual([...WORKSPACE_IDS].toSorted());
    for (const id of WORKSPACE_IDS) {
      expect(WORKSPACE_PRESETS[id].id).toBe(id);
      expect(WORKSPACE_PRESETS[id].rail).toBe(id === "design");
    }
  });

  test("Media, Publish and Settings collapse both side docks; Content opens Collections; Design opens both", () => {
    for (const id of ["media", "publish", "settings"] as const) {
      expect(WORKSPACE_PRESETS[id].navigator.open).toBe(false);
      expect(WORKSPACE_PRESETS[id].inspector.open).toBe(false);
    }
    expect(WORKSPACE_PRESETS.content.navigator).toEqual({ open: true, panel: "collections" });
    expect(WORKSPACE_PRESETS.content.inspector.open).toBe(false);
    for (const id of ["design", "styles"] as const) {
      expect(WORKSPACE_PRESETS[id].navigator.open).toBe(true);
    }
    expect(WORKSPACE_PRESETS.design.inspector.open).toBe(true);
    expect(WORKSPACE_PRESETS.styles.navigator.panel).toBe("styles");
    /* Styles opens on Variables, which is edited in the view itself: its Inspector is drawn only
       while the Elements view selects element defaults on a canvas, on its Style tab. */
    expect(WORKSPACE_PRESETS.styles.inspector).toEqual({
      open: false,
      tab: "style",
      whileWriting: true,
    });
  });

  test("only Design and Content draw a tab strip", () => {
    for (const id of WORKSPACE_IDS) {
      expect(WORKSPACE_PRESETS[id].tabStrip).toBe(id === "design" || id === "content");
      expect(workspaceDrawsTabStrip(id)).toBe(id === "design" || id === "content");
    }
  });
});

describe("enterWorkspace", () => {
  test("lays the frame out by the preset on first entry", () => {
    expect(shell.workspace).toBe("design");
    expect(enterWorkspace("media", deps)).toBe(true);
    expect(shell.workspace).toBe("media");
    expect(isDockOpen("left")).toBe(false);
    expect(isDockOpen("right")).toBe(false);
    // The Bottom dock is no workspace's: it stays as it was left.
    expect(shell.docks.bottom.collapsed).toBe(true);
    expect(setInspectorTab).not.toHaveBeenCalled();
  });

  test("Styles opens the Styles panel and the Style tab, drawn only over the Elements view", () => {
    shell.leftTab = "files";
    enterWorkspace("styles", deps);
    expect(shell.leftTab).toBe("styles");
    expect(isDockOpen("left")).toBe(true);
    // Entered on Variables (no canvas being written), so the Inspector leaves the pane its width.
    expect(isDockOpen("right")).toBe(false);
    expect(setInspectorTab).toHaveBeenCalledWith("style");
    enterWorkspace("design", deps);
    enterWorkspace("styles", { ...deps, writingOnCanvas: () => true });
    expect(isDockOpen("right")).toBe(true);
  });

  test("re-entering the workspace on screen changes nothing — the verb is idempotent", () => {
    enterWorkspace("media", deps);
    // The author opens the Navigator inside Media; entering Media again must not put it back.
    setDockCollapsed("left", false);
    expect(enterWorkspace("media", deps)).toBe(false);
    expect(isDockOpen("left")).toBe(true);
  });

  test("every entry applies the frame again; the Navigator panel and the author's record are carried", () => {
    shell.leftTab = "data";
    shell.docks.right.collapsed = true;
    enterWorkspace("publish", deps);
    expect(isDockOpen("left")).toBe(false);
    enterWorkspace("design", deps);
    // Design draws the Navigator again, and the Inspector the author had closed stays closed: a
    // Workspace never writes the record, so the author's own collapse survives the round trip…
    expect(isDockOpen("left")).toBe(true);
    expect(isDockOpen("right")).toBe(false);
    expect(shell.docks.right.collapsed).toBe(true);
    // …and comes back on the panel it was left on.
    expect(shell.leftTab).toBe("data");
  });

  test("Design opens on the Site panel when it has no panel of its own to remember (§22.3)", () => {
    // A window that booted into another workspace has never left Design, so nothing is
    // Remembered for it: the frame's `initial` panel is the answer, not whatever was showing.
    shell.workspace = "publish";
    shell.leftTab = "layers";
    enterWorkspace("design", deps);
    expect(shell.leftTab).toBe("site");
    expect(WORKSPACE_PRESETS.design.navigator).toEqual({ initial: "site", open: true });
  });

  test("a workspace that names its panel is not where Design's panel is remembered from", () => {
    shell.leftTab = "files";
    enterWorkspace("styles", deps);
    expect(shell.leftTab).toBe("styles");
    enterWorkspace("design", deps);
    expect(shell.leftTab).toBe("files");
  });

  test("revealing a dock the frame hides clears the frame's choice, and the next entry applies it", () => {
    enterWorkspace("content", deps);
    expect(shell.frameHidden.right).toBe(true);
    setDockCollapsed("right", false);
    expect(isDockOpen("right")).toBe(true);
    expect(shell.frameHidden.right).toBe(false);
    enterWorkspace("design", deps);
    enterWorkspace("content", deps);
    expect(isDockOpen("right")).toBe(false);
  });

  test("a workspace hides a dock by a class and leaves the dock record and its size alone", () => {
    const app = document.querySelector("#app")!;
    setDockSize("left", 333);
    enterWorkspace("media", deps);
    applyDockLayout();
    expect(app.classList.contains("nav-hidden")).toBe(true);
    expect(app.classList.contains("insp-hidden")).toBe(true);
    expect(app.classList.contains("left-collapsed")).toBe(false);
    expect(shell.docks.left.collapsed).toBe(false);
    expect(shell.docks.right.collapsed).toBe(false);
    expect(shell.docks.left.size).toBe(333);
    enterWorkspace("design", deps);
    applyDockLayout();
    expect(app.classList.contains("nav-hidden")).toBe(false);
    expect(app.classList.contains("insp-hidden")).toBe(false);
    expect(shell.docks.left.size).toBe(333);
  });

  test("toggling a hidden dock reveals it, and toggling a shown one collapses the record", () => {
    enterWorkspace("media", deps);
    toggleDock("left");
    expect(isDockOpen("left")).toBe(true);
    toggleDock("left");
    expect(isDockOpen("left")).toBe(false);
    expect(shell.docks.left.collapsed).toBe(true);
    expect(isDockOpen("bottom")).toBe(false);
    setDockCollapsed("bottom", false);
    expect(isDockOpen("bottom")).toBe(true);
  });

  test("Content draws its Inspector only while an entry is written on the canvas", () => {
    expect(presetInspectorOpen("content", false)).toBe(false);
    expect(presetInspectorOpen("content", true)).toBe(true);
    expect(presetInspectorOpen("media", true)).toBe(false);
    expect(presetInspectorOpen("design", false)).toBe(true);
    enterWorkspace("content", { ...deps, writingOnCanvas: () => true });
    expect(isDockOpen("right")).toBe(true);
    expect(isDockOpen("left")).toBe(true);
    expect(shell.leftTab).toBe("collections");
    enterWorkspace("design", deps);
    enterWorkspace("content", { ...deps, writingOnCanvas: () => false });
    expect(isDockOpen("right")).toBe(false);
  });

  test("works with no Inspector writer to hand", () => {
    enterWorkspace("styles");
    expect(shell.workspace).toBe("styles");
  });
});

describe("the rail", () => {
  test("is drawn in Design, and its column is taken out of the grid everywhere else", () => {
    const app = document.querySelector("#app")!;
    applyDockLayout();
    expect(app.classList.contains(RAIL_HIDDEN_CLASS)).toBe(false);
    for (const id of ["content", "media", "styles", "publish"] as const) {
      enterWorkspace(id, deps);
      applyDockLayout();
      expect(app.classList.contains(RAIL_HIDDEN_CLASS)).toBe(true);
    }
    enterWorkspace("design", deps);
    applyDockLayout();
    expect(app.classList.contains(RAIL_HIDDEN_CLASS)).toBe(false);
  });
});

describe("the tab strips", () => {
  test("are drawn in Design and Content, and taken out of every pane in the other three", () => {
    const app = document.querySelector("#app")!;
    applyDockLayout();
    expect(app.classList.contains(TAB_STRIP_HIDDEN_CLASS)).toBe(false);
    for (const id of ["media", "styles", "publish"] as const) {
      enterWorkspace(id, deps);
      applyDockLayout();
      expect(app.classList.contains(TAB_STRIP_HIDDEN_CLASS)).toBe(true);
    }
    enterWorkspace("content", deps);
    applyDockLayout();
    expect(app.classList.contains(TAB_STRIP_HIDDEN_CLASS)).toBe(false);
  });
});

describe("persistence per project root", () => {
  test("the workspace is written to the project's own record, and read back", () => {
    setWorkspaceProject("/acme");
    syncProjectWorkspace("/acme");
    enterWorkspace("media", deps);
    const record = stored("/acme");
    expect(record.workspace).toBe("media");
    // Frames are presets, not records: nothing about the docks is stored per workspace.
    expect(record.frames).toBeUndefined();
    expect(persistedWorkspace("/acme")).toBe("media");
    expect(persistedWorkspace("/nothing-here")).toBe("design");
    expect(persistedWorkspace(null)).toBe("design");
  });

  test("opening a project applies its workspace's frame, so docks never leak between projects", () => {
    setWorkspaceProject("/a");
    syncProjectWorkspace("/a");
    enterWorkspace("media", deps);
    expect(isDockOpen("left")).toBe(false);
    expect(isDockOpen("right")).toBe(false);
    localStorage.setItem(recordKey("/b"), JSON.stringify({ workspace: "design" }));
    resetProjectShell();
    setWorkspaceProject("/b");
    syncProjectWorkspace("/b");
    expect(shell.workspace).toBe("design");
    expect(isDockOpen("left")).toBe(true);
    expect(isDockOpen("right")).toBe(true);
  });

  test("closing to no project leaves the docks alone", () => {
    setWorkspaceProject("/a");
    syncProjectWorkspace("/a");
    enterWorkspace("publish", deps);
    resetProjectShell();
    setWorkspaceProject(null);
    syncProjectWorkspace(null);
    expect(shell.workspace).toBe("design");
    expect(isDockOpen("left")).toBe(false);
  });

  test("closing to no project from Content does not leave the Collections panel up", () => {
    // With no project there is no workspace frame, but the Navigator still draws beside the rail,
    // Which has no Collections button: the header read "Collections · project" over it.
    setWorkspaceProject("/a");
    syncProjectWorkspace("/a");
    enterWorkspace("content", deps);
    expect(shell.leftTab).toBe("collections");
    resetProjectShell();
    setWorkspaceProject(null);
    syncProjectWorkspace(null);
    expect(shell.leftTab).toBe("site");
  });

  test("closing to no project keeps a panel the rail offers", () => {
    setWorkspaceProject("/a");
    syncProjectWorkspace("/a");
    enterWorkspace("design", deps);
    shell.leftTab = "layers";
    enterWorkspace("media", deps);
    resetProjectShell();
    setWorkspaceProject(null);
    syncProjectWorkspace(null);
    expect(shell.leftTab).toBe("layers");
  });

  test("closing to no project from Styles drops its workspace-only panel", () => {
    setWorkspaceProject("/a");
    syncProjectWorkspace("/a");
    enterWorkspace("styles", deps);
    expect(shell.leftTab).toBe("styles");
    resetProjectShell();
    setWorkspaceProject(null);
    syncProjectWorkspace(null);
    expect(shell.leftTab).toBe(DEFAULT_PANEL_ID);
  });

  test("a project opens in the workspace it was left in, and another project in its own", () => {
    setWorkspaceProject("/acme");
    syncProjectWorkspace("/acme");
    enterWorkspace("publish", deps);
    resetProjectShell();
    setWorkspaceProject("/other");
    syncProjectWorkspace("/other");
    expect(shell.workspace).toBe("design");
    resetProjectShell();
    setWorkspaceProject("/acme");
    syncProjectWorkspace("/acme");
    expect(shell.workspace).toBe("publish");
  });

  test("the working language is kept in each project's own record, and read back on open", () => {
    setWorkspaceProject("/acme");
    syncProjectWorkspace("/acme");
    setWorkingLanguage("bn");
    persistProjectShell();
    expect(stored("/acme").workingLanguage).toBe("bn");
    resetProjectShell();
    setWorkspaceProject("/other");
    syncProjectWorkspace("/other");
    // Another project's record names none, so it opens in every language.
    expect(workingLanguageState.stored).toBe("");
    resetProjectShell();
    setWorkspaceProject("/acme");
    syncProjectWorkspace("/acme");
    expect(workingLanguageState.stored).toBe("bn");
    syncProjectWorkspace(null);
    expect(workingLanguageState.stored).toBe("");
  });

  test("a stored working language that is not a tag is read as every language", () => {
    localStorage.setItem(recordKey("/odd"), JSON.stringify({ workingLanguage: "not_a_tag" }));
    setWorkspaceProject("/odd");
    syncProjectWorkspace("/odd");
    expect(workingLanguageState.stored).toBe("");
    localStorage.setItem(recordKey("/num"), JSON.stringify({ workingLanguage: 7 }));
    setWorkspaceProject("/num");
    syncProjectWorkspace("/num");
    expect(workingLanguageState.stored).toBe("");
  });

  test("loading is idempotent per root, so a re-run does not clobber the live value", () => {
    setWorkspaceProject("/acme");
    syncProjectWorkspace("/acme");
    shell.workspace = "styles";
    syncProjectWorkspace("/acme");
    expect(shell.workspace).toBe("styles");
  });

  test("a record from the build that had named layouts migrates silently to Design", () => {
    localStorage.setItem(
      recordKey("/legacy"),
      JSON.stringify({ activeLayout: "ship", layouts: [{ id: "ship", name: "Ship" }] }),
    );
    expect(() => {
      syncProjectWorkspace("/legacy");
    }).not.toThrow();
    expect(shell.workspace).toBe("design");
    // …and the next write drops the dead keys.
    setWorkspaceProject("/legacy");
    persistProjectShell();
    const record = stored("/legacy");
    expect(record.layouts).toBeUndefined();
    expect(record.activeLayout).toBeUndefined();
    expect(record.workspace).toBe("design");
  });

  test("a stale or hand-edited workspace id, or a corrupt record, never throws", () => {
    for (const [root, raw] of [
      ["/stale", JSON.stringify({ workspace: "write" })],
      ["/number", JSON.stringify({ workspace: 3 })],
      ["/corrupt", "{not json"],
      ["/array", "[]"],
    ] as const) {
      localStorage.setItem(recordKey(root), raw);
      expect(() => {
        syncProjectWorkspace(root);
      }).not.toThrow();
      expect(shell.workspace).toBe("design");
    }
  });

  test("frames stored by an earlier build are ignored, and dropped on the next write", () => {
    localStorage.setItem(
      recordKey("/frames"),
      JSON.stringify({
        frames: { design: { leftOpen: false, leftTab: "data", rightOpen: false } },
        workspace: "media",
      }),
    );
    setWorkspaceProject("/frames");
    syncProjectWorkspace("/frames");
    expect(shell.workspace).toBe("media");
    enterWorkspace("design", deps);
    expect(isDockOpen("left")).toBe(true);
    expect(isDockOpen("right")).toBe(true);
    expect(stored("/frames").frames).toBeUndefined();
  });

  test("a remembered panel id that no longer exists leaves the Navigator panel alone", () => {
    shell.leftTab = "problems";
    enterWorkspace("media", deps);
    shell.leftTab = "files";
    enterWorkspace("design", deps);
    expect(shell.leftTab).toBe("files");
  });
});

describe("view.setWorkspace and ⌘1–5", () => {
  function build(projectOpen = true, showWorkspace?: (id: WorkspaceId) => void) {
    const registry = createCommandRegistry({
      getContext: () => makeContext({ project: { open: projectOpen } }),
      mac: true,
    });
    registerShellViewCommands(registry, {
      inspectorTab: () => "properties",
      setInspectorTab,
      ...(showWorkspace && { showWorkspace }),
    });
    return registry;
  }

  test("is a setter: the same argument twice is the same state", async () => {
    const registry = build();
    await registry.run("view.setWorkspace", { workspace: "media" });
    await registry.run("view.setWorkspace", { workspace: "media" });
    expect(shell.workspace).toBe("media");
  });

  test("refuses an undeclared workspace, naming the declared set", () => {
    const registry = build();
    expect(() => registry.run("view.setWorkspace", { workspace: "ship" })).toThrow(
      /declared: design, content, media, styles, publish/,
    );
    expect(shell.workspace).toBe("design");
  });

  test("hands the switch to the injected flow when there is one", async () => {
    const shown: WorkspaceId[] = [];
    const registry = build(true, (id) => shown.push(id));
    await registry.run("view.setWorkspace", { workspace: "styles" });
    await registry.run("workspace.focus.publish");
    expect(shown).toEqual(["styles", "publish"]);
  });

  test("⌘1–5 are the five switcher workspaces, in top-bar order, each in the palette", async () => {
    const registry = build();
    for (const [index, { id }] of SWITCHER_WORKSPACES.entries()) {
      const command = registry.keymap.resolveChord(`mod+${index + 1}`, ["global"]);
      expect(command?.commandId).toBe(`workspace.focus.${id}`);
      expect(registry.get(`workspace.focus.${id}`)?.menus).toEqual(["palette"]);
      await registry.run(`workspace.focus.${id}`);
      expect(shell.workspace).toBe(id);
    }
    expect(registry.get("workspace.focus.publish")?.title).toBe("Go to Publish");
    // The setter is the scripted door; the five rows are the palette's.
    expect(registry.get("view.setWorkspace")?.menus).toEqual(["never"]);
    // Settings has no digit and no "Go to" row: `settings.open` (⌘⇧,) is its record.
    expect(registry.get("workspace.focus.settings")).toBeUndefined();
    expect(registry.keymap.resolveChord("mod+6", ["global"])).toBeUndefined();
    await registry.run("view.setWorkspace", { workspace: "settings" });
    expect(shell.workspace).toBe("settings");
  });

  test("needs an open project, and says so", () => {
    const registry = build(false);
    expect(registry.isVisible("view.setWorkspace")).toBe(false);
    expect(registry.isVisible("workspace.focus.design")).toBe(false);
    expect(registry.get("view.setWorkspace")?.requires).toBe("an open project");
  });
});
