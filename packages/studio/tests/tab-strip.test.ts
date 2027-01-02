/**
 * Tab strip — reactive rendering of open tabs, activation, dirty indicator, the close flow
 * (including the unsaved-changes confirm dialog), and the `context/tab` menu.
 */
import { flush, installMockPlatform, resetStudioState, topDialog } from "./harness";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { confirmCloseAll, mount, unmount } from "../src/panels/tab-strip";
import doc from "../src/surfaces/tab-strip.jxn?document";
import * as collabSession from "../src/collab/collab-session";
import { collabState } from "../src/collab/collab-state";
import {
  closeAllTabs,
  closePane,
  closeTab,
  focusPane,
  openTab,
  paneCommands,
  splitRight,
  tabCommands,
  workspace,
} from "../src/workspace/workspace";
import { initLayers } from "../src/ui/layers";
import { createCommandRegistry } from "../src/commands/registry";
import { setActiveRegistry } from "../src/commands/active-registry";
import { makeContext } from "../src/commands/context";
import { defaultCommands, noopCommandDeps } from "../src/commands/defaults";
import { contentCommands } from "../src/content/entry-commands";
import { BUFFER_COMMIT, bufferWrites } from "../src/services/monaco-buffer";
import { view } from "../src/view";
import type { MonacoBuffer } from "../src/services/monaco-buffer";
import type { MonacoSurface } from "../src/view";
import type { PeerPresence } from "../src/collab/collab-state";
import type { Tab } from "../src/tabs/tab";
import { surfaceForPane } from "../src/canvas/surface-registry";
import { installWorkspaceFollow } from "../src/workspace/workspace-switch";
import { shell } from "../src/shell";
import { getNestedStyle } from "@jxsuite/schema/guards";

let host: HTMLElement;
/* The app's follow: activating a tab enters its workspace, so a content entry opened here is drawn
   in Content's strip exactly as it is in the running shell. */
let stopFollow: () => void = () => {};

function open(id: string, documentPath: string | null = `/project/${id}.json`) {
  return openTab({
    document: { children: [], tagName: "div" },
    documentPath,
    id,
  });
}

function tabs(): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>('[part="tab"]')];
}

function strip(): HTMLElement {
  return host.querySelector<HTMLElement>('[part="tabs"]')!;
}

/** One pane strip's outer row, where the focused-pane mark lives. */
function stripRow(into: HTMLElement): HTMLElement | null {
  return into.querySelector<HTMLElement>('[part="strip-row"]');
}

/** Another client in the session, focused on `focusedPath`. */
function peerFocusedOn(focusedPath: string, rooms?: string[]): PeerPresence {
  const state: PeerPresence["state"] = { focusedPath, user: { color: "#4f9cf9", login: "peer" } };
  if (rooms !== undefined) {
    state.rooms = rooms;
  }
  return { clientId: 2, state };
}

/**
 * Seat a buffer stub in an editor slot (`view.functionEditor`, a surface's `monacoEditor`), where a
 * real Monaco would sit while the author types.
 */
function asMonacoSurface(buffer: MonacoBuffer): MonacoSurface {
  /* SAFETY: Of the modules that read these slots, the close flows driven here reach only
     `services/monaco-buffer.ts` (workspace and the tab strip never touch them), and it types every
     editor it is handed as `MonacoBuffer`, the slice this stub implements in full. Each describe's
     afterEach empties both slots, so no later render pass hands the stub to Monaco's own API. */
  return buffer as MonacoSurface;
}

// Happy-dom performs no layout (scrollWidth/clientWidth are 0); stub them to fake overflow.
function stubMetrics(el: HTMLElement, scrollWidth: number, clientWidth: number) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: clientWidth });
}

function wheel(target: HTMLElement, init: WheelEventInit = {}) {
  const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  // Happy-dom's WheelEvent constructor drops modifier-key init fields; force them.
  if (init.ctrlKey) {
    Object.defineProperty(e, "ctrlKey", { value: true });
  }
  target.dispatchEvent(e);
  return e;
}

beforeEach(() => {
  document.body.innerHTML = `
    <div id="tab-strip"></div>
    <div id="layer-popover"></div>
    <div id="layer-modal"></div>
    <div id="layer-dialog"></div>
  `;
  initLayers();
  host = document.querySelector<HTMLElement>("#tab-strip")!;
  closeAllTabs();
  shell.workspace = "design";
  stopFollow = installWorkspaceFollow({ setInspectorTab: () => {} });
  mount(host);
});

afterEach(() => {
  stopFollow();
  unmount();
  closeAllTabs();
  document.body.innerHTML = "";
});

describe("tab strip rendering", () => {
  test("renders nothing with no tabs", async () => {
    await flush();
    expect(host.querySelector('[part="tabs"]')).toBeNull();
  });

  test("renders a tab per open document with file-name labels", async () => {
    open("a", "/project/pages/home.json");
    open("b", "/project/about.json");
    await flush();
    const els = tabs();
    expect(els.length).toBe(2);
    expect(els[0]!.querySelector('[part="label"]')!.textContent).toBe("home.json");
    expect(els[1]!.querySelector('[part="label"]')!.textContent).toBe("about.json");
    expect(els[0]!.getAttribute("title")).toBe("/project/pages/home.json");
  });

  test("tab without a documentPath is labeled Untitled", async () => {
    open("untitled", null);
    await flush();
    expect(tabs()[0]!.querySelector('[part="label"]')!.textContent).toBe("Untitled");
    expect(tabs()[0]!.getAttribute("title")).toBe("Untitled");
  });

  test("active tab gets the active class and dirty tabs get the dot", async () => {
    const a = open("a");
    open("b");
    await flush();
    expect(tabs()[1]!.getAttribute("aria-selected") === "true").toBe(true);
    expect(tabs()[0]!.getAttribute("aria-selected") === "true").toBe(false);
    expect(host.querySelector('[part="dirty"]')).toBeNull();

    a.doc.dirty = true;
    await flush();
    expect(tabs()[0]!.querySelector('[part="dirty"]')).not.toBeNull();
    expect(tabs()[1]!.querySelector('[part="dirty"]')).toBeNull();
  });

  test("rerenders when tabs open and close", async () => {
    open("a");
    await flush();
    expect(tabs().length).toBe(1);
    open("b");
    await flush();
    expect(tabs().length).toBe(2);
    closeAllTabs();
    await flush();
    expect(host.querySelector('[part="tabs"]')).toBeNull();
  });

  test("unmount takes the document down, and no later tab brings it back", async () => {
    open("a");
    await flush();
    expect(tabs().length).toBe(1);
    unmount();
    /* The strip is a MOUNTED DOCUMENT now, so unmounting is a disposal rather than a stopped
       effect: the runtime that owns this DOM is about to be unreachable, and leaving the last
       render standing would leave a strip whose chips still answer clicks. The assertion this
       replaces read `toBe(1)` — the frozen render — which cannot tell a stopped effect from a
       live one that simply has not been asked yet. Opening a second tab is what tells them
       apart. */
    expect(host.querySelector('[part="strip-row"]')).toBeNull();
    open("b");
    await flush();
    expect(tabs().length).toBe(0);
    expect(host.querySelector('[part="strip-row"]')).toBeNull();
  });
});

describe("tab strip interactions", () => {
  test("clicking a tab activates it", async () => {
    open("a");
    open("b");
    await flush();
    tabs()[0]!.click();
    expect(workspace.activeTabId).toBe("a");
    await flush();
    expect(tabs()[0]!.getAttribute("aria-selected") === "true").toBe(true);
  });

  test("close button closes a clean tab without confirmation", async () => {
    open("a");
    open("b");
    await flush();
    tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
    await flush();
    expect(workspace.tabs.has("a")).toBe(false);
    expect(tabs().length).toBe(1);
    expect(topDialog()).toBeNull();
  });

  test("middle-click (auxclick) closes the tab", async () => {
    open("a");
    open("b");
    await flush();
    tabs()[0]!.dispatchEvent(
      new MouseEvent("auxclick", { bubbles: true, button: 1, cancelable: true }),
    );
    await flush();
    expect(workspace.tabs.has("a")).toBe(false);
  });

  test("auxclick with a non-middle button does not close", async () => {
    open("a");
    await flush();
    tabs()[0]!.dispatchEvent(
      new MouseEvent("auxclick", { bubbles: true, button: 2, cancelable: true }),
    );
    await flush();
    expect(workspace.tabs.has("a")).toBe(true);
  });

  test("dirty tab prompts with all three ways out; cancel keeps it open", async () => {
    const a = open("a");
    a.doc.dirty = true;
    await flush();
    tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
    await flush();
    const dialog = topDialog()!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute("headline")).toBe("Unsaved Changes");
    expect(dialog.textContent).toContain("a.json");
    // Unsaved-work decisions belong to the three-way dialog (studio-ui-guidelines.md §8.7). The
    // Two-way confirm this replaced said "Close without saving?" — the work-keeping answer was not
    // On offer at all.
    expect(dialog.getAttribute("confirm-label")).toBe("Save");
    expect(dialog.getAttribute("secondary-label")).toBe("Close Without Saving");
    expect(dialog.getAttribute("cancel-label")).toBe("Cancel");
    dialog.dispatchEvent(new Event("cancel"));
    await flush();
    expect(workspace.tabs.has("a")).toBe(true);
    expect(topDialog()).toBeNull();
  });

  test("dirty tab prompts; Close Without Saving discards the work", async () => {
    const a = open("a");
    a.doc.dirty = true;
    await flush();
    tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
    await flush();
    const dialog = topDialog()!;
    dialog.dispatchEvent(new Event("secondary"));
    await flush();
    expect(workspace.tabs.has("a")).toBe(false);
  });

  test("Close Without Saving drops the shared copy too, so reopening cannot bring it back", async () => {
    const revert = spyOn(collabSession, "revertRoom").mockResolvedValue(true);
    const a = open("a");
    a.doc.dirty = true;
    await flush();
    tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
    await flush();
    topDialog()!.dispatchEvent(new Event("secondary"));
    await flush();
    expect(revert).toHaveBeenCalledTimes(1);
    expect(workspace.tabs.has("a")).toBe(false);
    revert.mockRestore();
  });

  test("a shared copy that will not revert does not block the close", async () => {
    const revert = spyOn(collabSession, "revertRoom").mockRejectedValue(new Error("offline"));
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const a = open("a");
    a.doc.dirty = true;
    await flush();
    tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
    await flush();
    topDialog()!.dispatchEvent(new Event("secondary"));
    await flush();
    expect(workspace.tabs.has("a")).toBe(false);
    expect(warn).toHaveBeenCalled();
    revert.mockRestore();
    warn.mockRestore();
  });

  test("dirty tab prompts; Save writes the document, then closes it", async () => {
    const { state } = installMockPlatform();
    const a = open("a");
    a.doc.dirty = true;
    await flush();
    tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
    await flush();
    topDialog()!.dispatchEvent(new Event("confirm"));
    await flush(6);
    expect(state.files.get("/project/a.json")).toContain('"tagName": "div"');
    expect(workspace.tabs.has("a")).toBe(false);
  });

  test("a save that fails keeps the tab — and the work — open", async () => {
    installMockPlatform({
      writeFile: async () => {
        throw new Error("disk is on fire");
      },
    });
    const a = open("a");
    a.doc.dirty = true;
    await flush();
    tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
    await flush();
    topDialog()!.dispatchEvent(new Event("confirm"));
    await flush(6);
    // Closing on top of a failed write is the loss the prompt exists to prevent.
    expect(workspace.tabs.has("a")).toBe(true);
    expect(a.doc.dirty).toBe(true);
  });

  test("a co-edited dirty tab with peers still on the doc closes without a prompt", async () => {
    const a = open("a");
    a.doc.dirty = true;
    const state = collabState(a);
    state.active = true;
    state.peers = [peerFocusedOn("/project/a.json")];
    await flush();
    tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
    await flush();
    // The shared session lives on with the remaining peer — closing is safe, no prompt.
    expect(topDialog()).toBeNull();
    expect(workspace.tabs.has("a")).toBe(false);
  });

  test("a peer holding the document in another tab still counts", async () => {
    const a = open("a");
    a.doc.dirty = true;
    const state = collabState(a);
    state.active = true;
    // The peer is focused elsewhere, but its rooms list this document.
    state.peers = [
      peerFocusedOn("/project/other.json", ["/project/a.json", "/project/other.json"]),
    ];
    await flush();
    tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
    await flush();
    expect(topDialog()).toBeNull();
    expect(workspace.tabs.has("a")).toBe(false);
  });

  test("a peer whose rooms omit the document does not", async () => {
    const a = open("a");
    a.doc.dirty = true;
    const state = collabState(a);
    state.active = true;
    // Its focusedPath still names the document, but it has left it.
    state.peers = [peerFocusedOn("/project/a.json", ["/project/other.json"])];
    await flush();
    tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
    await flush();
    expect(topDialog()).not.toBeNull();
    expect(workspace.tabs.has("a")).toBe(true);
  });

  test("the last collaborator on a dirty doc is still prompted before closing", async () => {
    const a = open("a");
    a.doc.dirty = true;
    const state = collabState(a);
    state.active = true;
    // A peer exists but is focused on a different doc — nobody else holds THIS doc.
    state.peers = [peerFocusedOn("/project/other.json")];
    await flush();
    tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
    await flush();
    expect(topDialog()).not.toBeNull();
    expect(workspace.tabs.has("a")).toBe(true);
  });

  /**
   * A read-only collaborator's edits are in the browser and NOWHERE else — `onTransact` gates both
   * the publish and the mirror behind `canWrite` — so the two comforts this flow relies on are both
   * false for them: "peers remain, the work is on the server" and "Save will persist it".
   */
  describe("a session this client cannot write to", () => {
    function openReadOnly(id: string) {
      const tab = open(id);
      tab.doc.dirty = true;
      const state = collabState(tab);
      state.active = true;
      state.readOnly = true;
      return tab;
    }

    test("is prompted even with peers still on the doc — nothing was published", async () => {
      const a = openReadOnly("a");
      collabState(a).peers = [peerFocusedOn("/project/a.json")];
      await flush();
      tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
      await flush();
      expect(topDialog()).not.toBeNull();
      expect(workspace.tabs.has("a")).toBe(true);
    });

    test("is offered discard-or-keep, never a Save it cannot honour", async () => {
      openReadOnly("a");
      await flush();
      tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
      await flush();
      const dialog = topDialog()!;
      expect(dialog.getAttribute("headline")).toBe("Changes Cannot Be Saved");
      expect(dialog.textContent).toContain("read access");
      // The three-way dialog's Save would have called `saveFile`, which refuses this tab. A button
      // That cannot work has no place on the dialog whose job is to be trusted about lost work.
      expect(dialog.getAttribute("confirm-label")).toBe("Close Without Saving");
      expect(dialog.getAttribute("cancel-label")).toBe("Keep Editing");
      expect(dialog.getAttribute("secondary-label")).toBeNull();

      dialog.dispatchEvent(new Event("cancel"));
      await flush();
      expect(workspace.tabs.has("a")).toBe(true);
    });

    test("closes on the discard, and never reports a save", async () => {
      const { state } = installMockPlatform();
      openReadOnly("a");
      await flush();
      tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
      await flush();
      topDialog()!.dispatchEvent(new Event("confirm"));
      await flush(6);
      expect(workspace.tabs.has("a")).toBe(false);
      // The old flow's Save wrote nothing and said "Saved just now" anyway; this one writes nothing
      // And says so.
      expect(state.files.has("/project/a.json")).toBe(false);
    });
  });

  /**
   * THE LAST KEYSTROKE BEFORE ⌘W, which neither gate could see.
   *
   * A Monaco buffer carries the last 500ms (dock) / 600ms (source) of typing in an armed commit,
   * and nothing marks the document dirty for work it has not received. `shouldWarnOnClose` reads
   * `dirty`, so it said "nothing to lose" — no prompt, the tab closed, and the typing went with it.
   * No disposer can cover this: `closeTab` deletes the tab before any repaint disposes an editor,
   * and every commit then correctly refuses to write into a tab `tabIsLive` says is gone.
   */
  describe("a buffer holding work the document has not been given", () => {
    /** A Monaco stand-in mounted for `tab`, mid-debounce, exactly as both surfaces leave one. */
    function typingBuffer(tab: Tab, text: string, commit: (text: string) => void | Promise<void>) {
      const model: object | null = {};
      const buffer = {
        _editingTab: tab,
        getModel: () => model,
        getValue: () => text,
        hasTextFocus: () => false,
      };
      const writes = bufferWrites(buffer);
      writes.markTyped();
      writes.arm(BUFFER_COMMIT, 500, () => commit(buffer.getValue()));
      return buffer;
    }

    /** What `bodyWriter` does when the commit lands: the document has it, the buffer settles. */
    function landBody(tab: Tab, body: string) {
      tab.doc.document["body"] = body;
      tab.doc.dirty = true;
      view.functionEditor?._writes?.markSettled();
      surfaceForPane("primary").monacoEditor?._writes?.markSettled();
    }

    afterEach(() => {
      view.functionEditor = null;
      surfaceForPane("primary").monacoEditor = null;
    });

    test("the dock's armed commit runs before the gate, so ⌘W prompts and Save has the text", async () => {
      const a = open("a");
      view.functionEditor = asMonacoSurface(
        typingBuffer(a, "typed();", (body) => landBody(a, body)),
      );
      await flush();
      tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
      await flush();

      // The commit landed WHILE the tab was still open — which is the only moment it could.
      expect(a.doc.document["body"]).toBe("typed();");
      expect(topDialog()).not.toBeNull();
      expect(workspace.tabs.has("a")).toBe(true);
    });

    test("the source view's commit is awaited — it parses before it assigns", async () => {
      const a = open("a");
      surfaceForPane("primary").monacoEditor = asMonacoSurface(
        typingBuffer(a, "# Never saved", async (text) => {
          await Promise.resolve();
          landBody(a, text);
        }),
      );
      await flush();
      tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
      await flush();

      expect(a.doc.document["body"]).toBe("# Never saved");
      expect(topDialog()).not.toBeNull();
      expect(workspace.tabs.has("a")).toBe(true);
    });

    test("typing no commit could land still stops the close", async () => {
      const a = open("a");
      // Unparseable source: the commit ran, kept the buffer rather than resyncing over a half-typed
      // Heading, and deliberately did not settle. That text exists nowhere but the buffer.
      const buffer = {
        _editingTab: a,
        getModel: () => ({}),
        getValue: () => "# Half a headi",
        hasTextFocus: () => false,
      };
      bufferWrites(buffer).markTyped();
      surfaceForPane("primary").monacoEditor = asMonacoSurface(buffer);
      await flush();
      tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
      await flush();

      expect(a.doc.dirty).toBe(false); // Nothing made it dirty, and it is still unsaved work
      expect(topDialog()).not.toBeNull();
      expect(workspace.tabs.has("a")).toBe(true);
    });

    /**
     * …AND THE PROMPT MUST NOT OFFER TO SAVE IT, because Save writes the document and the document
     * is precisely what does not contain this text.
     *
     * The three-way dialog appeared, the author chose the careful answer, `saveFile` wrote the file
     * as it stood — without the half-typed heading — reported "Saved just now" and closed the tab.
     * §14.7: a dialog may not offer an answer the app cannot honour. `requestClose` has already run
     * every commit by the time it asks, so a buffer still marked `typed()` means the commit COULD
     * NOT land, and there is no version of Save that includes it.
     */
    test("…and is not offered a Save that would write the document without it", async () => {
      const a = open("a");
      a.doc.dirty = true; // Other, saveable edits exist — Save is still not honest about the text.
      const buffer = {
        _editingTab: a,
        getModel: () => ({}),
        getValue: () => "# Half a headi",
        hasTextFocus: () => false,
      };
      bufferWrites(buffer).markTyped();
      surfaceForPane("primary").monacoEditor = asMonacoSurface(buffer);
      await flush();
      tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
      await flush();

      await flush();
      const dialog = topDialog()!;
      expect(dialog.getAttribute("headline")).toBe("Changes Cannot Be Saved");
      expect(dialog.getAttribute("secondary-label")).toBeNull();
      expect(dialog.getAttribute("confirm-label")).toBe("Close Without Saving");
      expect(dialog.getAttribute("cancel-label")).toBe("Keep Editing");
      expect(dialog.textContent).toContain("does not parse");
    });

    /**
     * THE AWAIT IS A WINDOW, and everything below it was addressed to a tab captured above it.
     *
     * The flush is new, and it made `requestClose` async before its first read of `tab`. A source
     * commit parses through the format host, and a project switch (`closeAllTabs`) or the preview
     * slot's replacement destroys tabs synchronously from an event this close is not ordered
     * against — so the tab can be gone by the time the promise resolves. What followed was a prompt
     * about a document nobody can see, whose **Save** button calls `saveFile(tab)`: a write of
     * `tab.documentPath`, which is project-relative, through a `platform.projectRoot` the switch
     * has already moved. The old project's document, into the new project, at the same path.
     */
    test("a tab destroyed inside the commit's await is not prompted about", async () => {
      const a = open("a");
      a.doc.dirty = true; // The gate fires on this, if it is ever reached.
      surfaceForPane("primary").monacoEditor = asMonacoSurface(
        typingBuffer(a, "# Never saved", async (text) => {
          // The project switch, arriving mid-parse. It takes every tab with it, unprompted.
          closeAllTabs();
          await Promise.resolve();
          landBody(a, text);
        }),
      );
      await flush();
      tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
      await flush();

      expect(workspace.tabs.has("a")).toBe(false);
      expect(topDialog()).toBeNull();
    });

    /**
     * THE CONDITION THAT PRODUCES THE RESIDUE IS THE ONE THAT USED TO SUPPRESS THE WARNING.
     *
     * "Peers remain, so the edits are still on the server" holds only for a client whose edits
     * REACH the server, and `collabReadOnly` was carved out as the one exception. The
     * source-canonical freeze is the second: a refused `transactDoc` never reaches `onTransact`, so
     * nothing is published, nothing is mirrored, nothing is written — for EVERY client, not merely
     * a read-only one. And the two predicates are the same predicate, because the peer holding the
     * source lock is by definition a peer focused on this path: the busier the room, the quieter
     * the close became.
     */
    test("a co-edited tab with peers still loses the buffer's residue, so it prompts", async () => {
      const a = open("a");
      const state = collabState(a);
      state.active = true;
      state.peers = [peerFocusedOn("/project/a.json")];
      // What the freeze leaves: `bodyWriter` was refused, so the buffer never settled and the
      // Document is not even dirty.
      const buffer = {
        _editingTab: a,
        getModel: () => ({}),
        getValue: () => "state.count += 1;",
        hasTextFocus: () => false,
      };
      bufferWrites(buffer).markTyped();
      view.functionEditor = asMonacoSurface(buffer);
      await flush();
      tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
      await flush();

      expect(a.doc.dirty).toBe(false);
      expect(topDialog()).not.toBeNull();
      expect(workspace.tabs.has("a")).toBe(true);
    });

    test("discarding residue beside a peer leaves the shared copy alone", async () => {
      const revert = spyOn(collabSession, "revertRoom").mockResolvedValue(true);
      const tab = open("a");
      const state = collabState(tab);
      state.active = true;
      state.peers = [peerFocusedOn("/project/a.json")];
      const buffer = {
        _editingTab: tab,
        getModel: () => ({}),
        getValue: () => "state.count += 1;",
        hasTextFocus: () => false,
      };
      bufferWrites(buffer).markTyped();
      view.functionEditor = asMonacoSurface(buffer);
      await flush();
      tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
      await flush();
      topDialog()!.dispatchEvent(new Event("confirm"));
      await flush(6);
      expect(workspace.tabs.has("a")).toBe(false);
      expect(revert).not.toHaveBeenCalled();
      revert.mockRestore();
    });

    test("a buffer that is merely AHEAD is not unsaved work, and closes without a word", async () => {
      const a = open("a");
      // Format-on-open, over a body `closeFunctionEditor` minified: the buffer differs from the
      // Document for as long as the editor is open, and an author loses nothing by leaving.
      const buffer = {
        _editingTab: a,
        getModel: () => ({}),
        getValue: () => "return 1;\n",
        hasTextFocus: () => false,
      };
      bufferWrites(buffer).markAhead();
      view.functionEditor = asMonacoSurface(buffer);
      await flush();
      tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!.click();
      await flush();

      expect(topDialog()).toBeNull();
      expect(workspace.tabs.has("a")).toBe(false);
    });
  });

  /**
   * THE ONE EXIT WITH NO GATE AT ALL, until now: activating another project.
   *
   * `closeAllTabs()` disposes every open document and asks nobody. ⌘W, the tab ×, quitting and the
   * preview slot's replacement each acquired a gate over eight rounds; the gesture that throws away
   * the WHOLE workspace at once never had one, so a project switch discarded every dirty document
   * silently and by design.
   */
  describe("closing the whole workspace at once", () => {
    afterEach(() => {
      view.functionEditor = null;
      surfaceForPane("primary").monacoEditor = null;
    });

    test("nothing unsaved needs no prompt", async () => {
      open("a");
      open("b");
      await flush();
      expect(await confirmCloseAll("Opening another project")).toBe(true);
      expect(topDialog()).toBeNull();
    });

    test("one prompt for the set, naming how many documents are unsaved", async () => {
      open("a").doc.dirty = true;
      open("b").doc.dirty = true;
      open("c");
      await flush();
      const answering = confirmCloseAll("Opening another project");
      await flush();
      const dialog = topDialog()!;
      // ONE dialog for three tabs, and it counts only the two that would lose work.
      expect(document.querySelectorAll("#layer-dialog jx-dialog")).toHaveLength(1);
      expect(dialog.textContent).toContain("2 documents have unsaved changes");
      expect(dialog.getAttribute("confirm-label")).toBe("Save All");

      dialog.dispatchEvent(new Event("cancel"));
      expect(await answering).toBe(false);
      // Cancel keeps the workspace exactly as it was — the switch has not started.
      expect(workspace.tabs.size).toBe(3);
    });

    test("a single unsaved document is named rather than counted", async () => {
      open("a").doc.dirty = true;
      await flush();
      const answering = confirmCloseAll("Opening another project");
      await flush();
      const dialog = topDialog()!;
      expect(dialog.textContent).toContain('"a.json" has unsaved changes');
      dialog.dispatchEvent(new Event("secondary"));
      expect(await answering).toBe(true);
    });

    test("discarding the set drops every shared copy, and saving it drops none", async () => {
      installMockPlatform();
      const revert = spyOn(collabSession, "revertRoom").mockResolvedValue(true);
      open("a").doc.dirty = true;
      open("b").doc.dirty = true;
      await flush();
      let answering = confirmCloseAll("Opening another project");
      await flush();
      topDialog()!.dispatchEvent(new Event("confirm"));
      expect(await answering).toBe(true);
      expect(revert).not.toHaveBeenCalled();

      open("c").doc.dirty = true;
      open("d").doc.dirty = true;
      await flush();
      answering = confirmCloseAll("Opening another project");
      await flush();
      topDialog()!.dispatchEvent(new Event("secondary"));
      expect(await answering).toBe(true);
      expect(revert).toHaveBeenCalledTimes(2);
      revert.mockRestore();
    });

    test("Save All writes every one of them, and a failed write cancels the switch", async () => {
      const { state } = installMockPlatform();
      open("a").doc.dirty = true;
      open("b").doc.dirty = true;
      await flush();
      let answering = confirmCloseAll("Opening another project");
      await flush();
      topDialog()!.dispatchEvent(new Event("confirm"));
      expect(await answering).toBe(true);
      expect(state.files.has("/project/a.json")).toBe(true);
      expect(state.files.has("/project/b.json")).toBe(true);

      // And when a write fails, the answer is "no" — an author who watched a save fail must not
      // Then watch the document be discarded because they asked to save it.
      installMockPlatform({
        writeFile: () => Promise.reject(new Error("disk full")),
      });
      const c = open("c");
      c.doc.dirty = true;
      await flush();
      answering = confirmCloseAll("Opening another project");
      await flush();
      topDialog()!.dispatchEvent(new Event("confirm"));
      expect(await answering).toBe(false);
    });

    /** An unparseable source buffer on `id`, which is what makes a tab un-saveable. */
    function blockTab(id: string) {
      const tab = open(id);
      const buffer = {
        _editingTab: tab,
        getModel: () => ({}),
        getValue: () => "# Half a headi",
        hasTextFocus: () => false,
      };
      bufferWrites(buffer).markTyped();
      surfaceForPane("primary").monacoEditor = asMonacoSurface(buffer);
      return tab;
    }

    /**
     * §14.7 SAYS A DIALOG MAY NOT OFFER AN ANSWER THE APP CANNOT HONOUR. It does not say to
     * withdraw one it can.
     *
     * The blocked check was all-or-nothing, so one unparseable source buffer among five dirty
     * documents left "Close Without Saving" as the only forward answer — and taking it threw away
     * four documents that would have written perfectly, none of them even named. The rule the
     * button actually has to satisfy is that its LABEL is true: "Save All" is a lie here, and "Save
     * 2 of 3" is not.
     */
    test("one blocked document does not take Save away from the ones that can be written", async () => {
      const { state } = installMockPlatform();
      open("a").doc.dirty = true;
      open("b").doc.dirty = true;
      blockTab("c");
      await flush();
      const answering = confirmCloseAll("Opening another project");
      await flush();
      const dialog = topDialog()!;

      expect(dialog.getAttribute("headline")).toBe("Unsaved Changes");
      expect(dialog.getAttribute("confirm-label")).toBe("Save 2 of 3");
      expect(dialog.getAttribute("secondary-label")).toBe("Close Without Saving");
      // The split is named, so the honest answer is still a legible one.
      expect(dialog.textContent).toContain("3 documents have unsaved changes");
      expect(dialog.textContent).toContain('"c.json" cannot be saved at all');
      expect(dialog.textContent).toContain("saving writes the other 2 and discards that one");

      dialog.dispatchEvent(new Event("confirm"));
      expect(await answering).toBe(true);
      expect(state.files.has("/project/a.json")).toBe(true);
      expect(state.files.has("/project/b.json")).toBe(true);
      // And the blocked one is never attempted: `saveFile` would report success for a write that
      // Left the buffer's text behind, which is exactly why it was named on the button.
      expect(state.files.has("/project/c.json")).toBe(false);
    });

    test("two blocked documents are counted rather than named, and both are excluded", async () => {
      const { state } = installMockPlatform();
      open("a").doc.dirty = true;
      // A read-only session is the other way a tab cannot be saved — nothing was ever published.
      const b = open("b");
      b.doc.dirty = true;
      Object.assign(collabState(b), { active: true, readOnly: true });
      blockTab("c");
      await flush();
      const answering = confirmCloseAll("Opening another project");
      await flush();
      const dialog = topDialog()!;
      expect(dialog.getAttribute("confirm-label")).toBe("Save 1 of 3");
      expect(dialog.textContent).toContain("2 of them cannot be saved at all");
      expect(dialog.textContent).toContain("saving writes the other 1 and discards those");
      dialog.dispatchEvent(new Event("confirm"));
      expect(await answering).toBe(true);
      expect(state.files.has("/project/a.json")).toBe(true);
      expect(state.files.has("/project/b.json")).toBe(false);
      expect(state.files.has("/project/c.json")).toBe(false);
    });

    /** {@link shouldWarnOnClose} is the one definition, so the set inherits the freeze fix free. */
    test("a co-edited tab whose buffer the room never saw is counted in the set", async () => {
      const a = open("a");
      const state = collabState(a);
      state.active = true;
      state.peers = [peerFocusedOn("/project/a.json")];
      const buffer = {
        _editingTab: a,
        getModel: () => ({}),
        getValue: () => "state.count += 1;",
        hasTextFocus: () => false,
      };
      bufferWrites(buffer).markTyped();
      view.functionEditor = asMonacoSurface(buffer);
      await flush();
      const answering = confirmCloseAll("Opening another project");
      await flush();
      // Without the freeze fix there is no prompt at all: the peer count answered for text the
      // Room was never told about, and the switch took it silently.
      await flush();
      const dialog = topDialog()!;
      expect(dialog).not.toBeNull();
      expect(dialog.textContent).toContain('"a.json" has unsaved changes');
      // And Save is not on offer, because the document does not contain the buffer's text either.
      expect(dialog.getAttribute("headline")).toBe("Changes Cannot Be Saved");
      dialog.dispatchEvent(new Event("confirm"));
      expect(await answering).toBe(true);
    });

    test("when NOTHING in the set can be saved the prompt drops to the honest pair", async () => {
      blockTab("b");
      await flush();
      const answering = confirmCloseAll("Opening another project");
      await flush();
      const dialog = topDialog()!;
      expect(dialog.getAttribute("headline")).toBe("Changes Cannot Be Saved");
      expect(dialog.getAttribute("secondary-label")).toBeNull();
      expect(dialog.textContent).toContain('"b.json" cannot be saved at all');
      dialog.dispatchEvent(new Event("confirm"));
      expect(await answering).toBe(true);
    });

    test("the buffers are committed before the count is taken", async () => {
      const a = open("a");
      const model: object | null = {};
      const buffer = {
        _editingTab: a,
        getModel: () => model,
        getValue: () => "typed();",
        hasTextFocus: () => false,
      };
      const writes = bufferWrites(buffer);
      writes.markTyped();
      writes.arm(BUFFER_COMMIT, 500, () => {
        a.doc.dirty = true;
        writes.markSettled();
      });
      view.functionEditor = asMonacoSurface(buffer);
      await flush();

      const answering = confirmCloseAll("Opening another project");
      await flush();
      // The armed commit ran while the tab was still open, so the prompt is about a document that
      // Really does hold the typing — and Save All can therefore honour it.
      expect(a.doc.dirty).toBe(true);
      await flush();
      const dialog = topDialog()!;
      expect(dialog.getAttribute("confirm-label")).toBe("Save All");
      dialog.dispatchEvent(new Event("secondary"));
      expect(await answering).toBe(true);
    });
  });

  test("requestClose on a vanished tab id is a no-op", async () => {
    const a = open("a");
    a.doc.dirty = true;
    await flush();
    const closeBtn = tabs()[0]!.querySelector<HTMLElement>('[part="close"]')!;
    // Remove the tab out from under the strip, then click the stale button.
    workspace.tabs.delete("a");
    closeBtn.click();
    await flush();
    expect(topDialog()).toBeNull();
  });
});

describe("tab strip wheel scrolling", () => {
  test("vertical wheel scrolls the strip horizontally when tabs overflow", async () => {
    open("a");
    open("b");
    await flush();
    const el = strip();
    stubMetrics(el, 500, 100);
    el.scrollLeft = 0;
    const e = wheel(el, { deltaY: 50 });
    expect(el.scrollLeft).toBe(50);
    expect(e.defaultPrevented).toBe(true);
    wheel(el, { deltaY: -30 });
    expect(el.scrollLeft).toBe(20);
  });

  test("the dominant axis wins when both deltas are present", async () => {
    open("a");
    await flush();
    const el = strip();
    stubMetrics(el, 500, 100);
    el.scrollLeft = 0;
    wheel(el, { deltaX: 80, deltaY: 10 });
    expect(el.scrollLeft).toBe(80);
  });

  test("wheel is ignored when the strip does not overflow", async () => {
    open("a");
    await flush();
    const el = strip();
    stubMetrics(el, 100, 100);
    el.scrollLeft = 0;
    const e = wheel(el, { deltaY: 50 });
    expect(el.scrollLeft).toBe(0);
    expect(e.defaultPrevented).toBe(false);
  });

  test("ctrl+wheel (zoom gesture) is left alone", async () => {
    open("a");
    await flush();
    const el = strip();
    stubMetrics(el, 500, 100);
    el.scrollLeft = 0;
    const e = wheel(el, { ctrlKey: true, deltaY: 50 });
    expect(el.scrollLeft).toBe(0);
    expect(e.defaultPrevented).toBe(false);
  });

  test("a wheel event with no delta does nothing", async () => {
    open("a");
    await flush();
    const el = strip();
    stubMetrics(el, 500, 100);
    el.scrollLeft = 0;
    const e = wheel(el);
    expect(el.scrollLeft).toBe(0);
    expect(e.defaultPrevented).toBe(false);
  });
});

describe("active tab reveal", () => {
  test("activating a different tab scrolls it into view", async () => {
    open("a");
    open("b");
    await flush();
    const revealed: Element[] = [];
    const spy = spyOn(Element.prototype, "scrollIntoView").mockImplementation(
      function captureReveal(this: Element) {
        revealed.push(this);
      },
    );
    tabs()[0]!.click();
    await flush();
    expect(revealed.length).toBe(1);
    expect(revealed[0]!.getAttribute("aria-selected") === "true").toBe(true);
    expect(revealed[0]!.querySelector('[part="label"]')!.textContent).toBe("a.json");
    spy.mockRestore();
  });

  test("a re-render without an activation change does not re-reveal", async () => {
    const a = open("a");
    await flush();
    const revealed: Element[] = [];
    const spy = spyOn(Element.prototype, "scrollIntoView").mockImplementation(
      function captureReveal(this: Element) {
        revealed.push(this);
      },
    );
    a.doc.dirty = true;
    await flush();
    expect(revealed).toEqual([]);
    spy.mockRestore();
  });
});

describe("pin, reorder and preview", () => {
  test("the pin button moves a tab to the head and marks the chip", async () => {
    open("a");
    open("b");
    await flush();
    tabs()[1]!
      .querySelector('[part="pin"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();
    const els = tabs();
    expect(els[0]!.querySelector('[part="label"]')!.textContent).toBe("b.json");
    expect(els[0]!.dataset.pinned !== undefined).toBe(true);
    expect(els[0]!.querySelector('[part="pin"]')!.getAttribute("title")).toBe("Unpin");
  });

  test("clicking the pin does not also activate the tab", async () => {
    open("a");
    open("b");
    await flush();
    expect(workspace.activeTabId).toBe("b");
    tabs()[0]!
      .querySelector('[part="pin"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();
    expect(workspace.activeTabId).toBe("b");
  });

  test("a preview chip renders italic-classed and double-clicking commits to it", async () => {
    openTab({
      document: { children: [], tagName: "div" },
      documentPath: "/project/p.json",
      id: "p",
      preview: true,
    });
    await flush();
    expect(tabs()[0]!.dataset.preview !== undefined).toBe(true);
    expect(tabs()[0]!.getAttribute("title")).toContain("Preview — double-click to keep open");
    tabs()[0]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await flush();
    expect(tabs()[0]!.dataset.preview !== undefined).toBe(false);
  });

  test("an edit promotes a preview tab without a click", async () => {
    const p = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "/project/p.json",
      id: "p",
      preview: true,
    });
    await flush();
    p.doc.dirty = true;
    await flush();
    expect(workspace.tabs.get("p")!.preview).toBe(false);
  });
});

describe("per-pane strips", () => {
  test("the strip renders only its own pane's tabs, and the focused pane is marked", async () => {
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div id="tab-strip-2" data-jx-region="pane.secondary/tabs"></div>',
    );
    open("a");
    open("b", "/project/b.json");
    await flush();
    splitRight();
    await flush();

    const second = document.querySelector<HTMLElement>("#tab-strip-2")!;
    expect([...host.querySelectorAll('[part="label"]')].map((e) => e.textContent)).toEqual([
      "a.json",
    ]);
    expect([...second.querySelectorAll('[part="label"]')].map((e) => e.textContent)).toEqual([
      "b.json",
    ]);
    expect(stripRow(second)!.dataset.focused !== undefined).toBe(true);
    expect(stripRow(host)!.dataset.focused !== undefined).toBe(false);

    // Collapsing the pane blanks the host it left behind.
    closePane("secondary");
    await flush();
    expect(second.querySelector('[part="tab"]')).toBeNull();
    expect([...host.querySelectorAll('[part="label"]')].map((e) => e.textContent)).toEqual([
      "a.json",
      "b.json",
    ]);
  });

  /*
   * The shell has ONE strip host, exactly as it has one `#canvas-wrap`, and the stage is handed to
   * the focused pane. A strip that does not make the same handover prints a document that is not on
   * screen — which is what `⌘\` did: the tab moved into the side pane, the stage drew it, and the
   * strip went on rendering the PRIMARY pane's tabs with the primary's chip marked active.
   */
  test("with one host, the strip shows the pane that has the stage", async () => {
    open("a");
    open("b", "/project/b.json");
    await flush();
    splitRight();
    await flush();

    const labels = () => [...host.querySelectorAll('[part="label"]')].map((e) => e.textContent);
    expect(labels()).toEqual(["b.json"]);
    expect(stripRow(host)!.dataset.focused !== undefined).toBe(true);
    expect(host.querySelector('[part="tab"][aria-selected="true"]')!.textContent).toContain(
      "b.json",
    );

    // Focus back, and the one strip follows it back.
    focusPane("primary");
    await flush();
    expect(labels()).toEqual(["a.json"]);

    // Unsplit hands both documents to the pane that is left, and the strip prints both.
    closePane("secondary");
    await flush();
    expect(labels()).toEqual(["a.json", "b.json"]);
  });

  test("mousedown inside a strip focuses its pane", async () => {
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div id="tab-strip-2" data-jx-region="pane.secondary/tabs"></div>',
    );
    open("a");
    open("b", "/project/b.json");
    await flush();
    splitRight();
    await flush();
    host
      .querySelector('[part="strip-row"]')!
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(workspace.activePaneId).toBe("primary");
  });
});

// ─── Tab semantics ────────────────────────────────────────────────────────────

/**
 * The strip is a real `tablist` now, and the three marks that kept it out of the pattern are
 * `jx-tab`'s slots.
 *
 * `studio-ui-guidelines.md` §14's `gap:apg-coverage` said the pane strip carried no tab semantics
 * "because a Studio tab chip carries a pin toggle, an origin marker and a hold pill and `jx-tab`
 * accepts no slotted content". It does now (`ui.md` §5.4), so the strip is one stop in the tab
 * order with a roving caret inside it — and Delete closes a document, which the × has never had a
 * keyboard path to.
 */
describe("the strip is a real tablist", () => {
  /** Press a key where a keyboard would: at the focused node, or at the strip. */
  function key(name: string): KeyboardEvent {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name });
    const active = document.activeElement;
    const target = active && strip().contains(active) ? active : strip();
    target.dispatchEvent(event);
    return event;
  }
  const carets = () => tabs().map((chip) => chip.getAttribute("tabindex"));

  test("the host IS the tablist and each chip is a tab, with ONE caret for the strip", async () => {
    open("a");
    open("b", "/project/b.json");
    await flush();
    expect(strip().getAttribute("role")).toBe("tablist");
    // A tablist takes no name from its tabs and no lint can say so: a bound role switches the
    // Naming rules off. With two panes there are two strips, so the name says which.
    expect(strip().getAttribute("aria-label")).toBe("Open documents");
    expect(tabs().map((chip) => chip.getAttribute("role"))).toEqual(["tab", "tab"]);
    expect(tabs().map((chip) => chip.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    // Exactly one stop, so Tab enters and leaves the whole strip in one press.
    expect(carets().filter((value) => value === "0")).toHaveLength(1);
    // And the tabs are the tablist's OWN children: a generic box between a container role and the
    // Elements it owns is the trap this family falls into.
    expect([...strip().children].map((child) => child.localName)).toEqual(["jx-tab", "jx-tab"]);
  });

  test("the arrows walk the strip, and Home and End reach its ends", async () => {
    open("a");
    open("b", "/project/b.json");
    open("c", "/project/c.json");
    await flush();
    const caret = tabs().find((chip) => chip.getAttribute("tabindex") === "0")!;
    caret.focus();
    expect(caret.dataset.tab).toBe("c");

    key("ArrowLeft");
    expect(carets()).toEqual(["-1", "0", "-1"]);
    key("Home");
    expect(carets()).toEqual(["0", "-1", "-1"]);
    key("End");
    expect(carets()).toEqual(["-1", "-1", "0"]);
    // The strip selects as the caret lands, which is what a strip of already-open documents wants.
    await flush();
    expect(workspace.panes[0]!.activeTabId).toBe("c");
  });

  test("Delete on the focused tab closes it, through the button the pointer presses", async () => {
    open("a");
    open("b", "/project/b.json");
    await flush();
    tabs()
      .find((chip) => chip.getAttribute("tabindex") === "0")!
      .focus();
    key("Delete");
    await flush();
    // The × has never had a keyboard path. The kit's Delete IS that path, and it runs the same
    // Close the pointer does — prompts included, which is why this document is clean.
    expect(workspace.tabs.has("b")).toBe(false);
    expect(workspace.tabs.has("a")).toBe(true);
  });

  test("the marker, the pill and the pin are slotted, in that order, around the label", async () => {
    resetStudioState({
      projectConfig: {
        content: {
          notes: {
            format: "json",
            hold: [{ label: "Draft", when: { draft: true } }],
            schema: { properties: { draft: { type: "boolean" } }, type: "object" },
            source: "./content/notes/",
          },
        },
        name: "Demo",
      },
      projectRoot: "/demo",
    });
    openTab({
      document: { draft: true, tagName: "div" },
      documentPath: "content/notes/one.json",
      id: "content/notes/one.json",
      openedFrom: { documentPath: "pages/index.md", tabId: "parent" },
    });
    await flush();
    const chip = tabs()[0]!;
    /* Order is the contract of a positional slot, so it is read as ORDER rather than as three
       presence checks that would pass with the marks in any arrangement at all. The dot and the ✕
       are the KIT's, and they come last: a mark Studio adds must never push the close button off
       the end of the chip. */
    expect([...chip.children].map((child) => child.getAttribute("part"))).toEqual([
      "icon",
      "label",
      "status",
      "actions",
      "dirty-slot",
      "close-slot",
    ]);
    expect(chip.querySelector('[part="origin"]:not([hidden])')!.textContent).toBe("↳");
    const pill = chip.querySelector<HTMLElement>('[part="pill"]:not([hidden])')!;
    expect(pill.textContent).toBe("Draft");
    expect(pill.dataset.held).toBe("");
    expect(pill.getAttribute("title")).toContain("production build leaves it out");
    expect(chip.querySelector('[part="pin"]')!.getAttribute("title")).toBe("Pin");
    // The tab still names itself with exactly the string it draws: `aria-label` beats
    // Name-from-content, so "↳", "Draft" and "Pin" never join the document's name.
    expect(chip.getAttribute("aria-label")).toBe("one.json");
    expect(chip.querySelector('[part="label"]')!.textContent).toBe("one.json");
  });

  test("a chip with no marks to draw pays for none of them", async () => {
    open("a");
    await flush();
    const chip = tabs()[0]!;
    for (const part of ["origin", "pill"]) {
      expect(chip.querySelector(`[part="${part}"]`)!.hasAttribute("hidden"), part).toBe(true);
    }
    expect(chip.querySelector('[part="dirty"]')).toBeNull();
  });

  test("the pin is a tab stop only while its chip is current, and Enter on it is the pin's", async () => {
    open("a");
    open("b", "/project/b.json");
    await flush();
    const pins = () =>
      tabs().map((chip) => chip.querySelector('[part="pin"]')!.getAttribute("tabindex"));
    /* A control inside every chip that took the platform's default would make a strip of fifteen
       documents fifteen tab stops. The kit writes no `tabindex` onto slotted content — that is the
       foreign-attribute write `ui.md` §2 forbids — so the projection carries it, exactly as the
       close button's is carried. */
    expect(pins()).toEqual(["-1", "0"]);

    const pin = tabs()[1]!.querySelector<HTMLElement>('[part="pin"]')!;
    pin.focus();
    const event = key("Enter");
    // A focusable control the keyboard cannot operate is SC 2.1.1. The strip steps aside.
    expect(event.target).toBe(pin);
    expect(event.defaultPrevented).toBe(false);
  });
});

// ─── Context menu ─────────────────────────────────────────────────────────────

/**
 * `context/tab` is a DECLARED placement, and six records declare it. Until the strip rendered it,
 * right-click — the gesture the placement exists to describe — reached none of them: `Set Hold`,
 * `Reopen Closed Document`, `Pin / Unpin Document`, `Keep Document Open`, `Split Right` and `Close
 * Document` all shipped with a menu entry no surface drew. Every case below goes through the real
 * records, so a record that loses its placement fails here rather than shipping unreachable.
 */
describe("tab context menu", () => {
  /** What the chip's own `closeDocument` dep did, and to which tab. */
  let closed: string[];
  /** Paths `document.reopenClosed` asked to open. */
  let reopened: string[];

  /**
   * The rows on screen. It is the KIT menu now (`surfaces/menu.ts`) rather than an `sp-popover`
   * this file drew by hand, so a row is a `jx-menu-item` carrying the command id it runs — which is
   * what makes every assertion below addressable by record rather than by rendered text.
   */
  function menuItems(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>("#layer-popover jx-menu-item")];
  }

  /** A row's label without the `Needs …` sentence a disabled row prints under it. */
  function labelOf(el: Element): string {
    const description = el.querySelector("[slot=description]")?.textContent ?? "";
    return el.textContent.replace(description, "").trim();
  }

  function labels(): string[] {
    return menuItems().map((el) => labelOf(el));
  }

  function rowFor(label: string): HTMLElement {
    return menuItems().find((el) => labelOf(el) === label)!;
  }

  function rightClick(el: HTMLElement, init: MouseEventInit = {}) {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, ...init }));
  }

  /**
   * The app's real `context/tab` records, in one registry.
   *
   * `closeDocument` is the one dep with a body: it does what `editor/shortcuts.ts` does — close
   * whatever is active when the command runs — so a test can tell WHICH tab the menu addressed.
   */
  function publishRegistry() {
    const registry = createCommandRegistry({
      getContext: () => makeContext({ document: { open: workspace.activeTabId !== null } }),
    });
    registry.registerAll([
      ...defaultCommands({
        ...noopCommandDeps(),
        closeDocument: () => {
          const id = workspace.activeTabId!;
          closed.push(id);
          closeTab(id);
        },
      }),
      ...tabCommands({
        openFile: (path: string) => {
          reopened.push(path);
        },
        openFileInPane: () => {},
      }),
      ...paneCommands({ openFile: () => {}, openFileInPane: () => {} }),
      ...contentCommands(),
    ]);
    setActiveRegistry(registry);
    return registry;
  }

  /** A project whose `posts` collection is JSON-backed, so `posts/*.json` is a content entry. */
  function siteWithPosts() {
    resetStudioState({
      projectConfig: {
        content: {
          posts: {
            format: "json",
            hold: [{ label: "Draft", when: { draft: true } }],
            schema: { properties: { draft: { type: "boolean" }, title: { type: "string" } } },
            source: "./posts/",
          },
        },
        name: "Demo",
      },
    });
  }

  beforeEach(() => {
    closed = [];
    reopened = [];
    // `closeAllTabs()` feeds the reopen stack, and it runs between every case in this file — so
    // Without this, `document.reopenClosed`'s enablement is decided by the PREVIOUS test.
    workspace.closedTabs = [];
    siteWithPosts();
  });

  afterEach(() => {
    setActiveRegistry(null);
    resetStudioState();
  });

  test("every declared context/tab record is reachable by right-click, in the records' own order", async () => {
    open("posts/first.json", "posts/first.json");
    publishRegistry();
    await flush();

    rightClick(tabs()[0]!);
    await flush(3);

    /* One named panel, addressable as `overlay.menu:tab` — the strip hands rows to the kit menu
       and draws no popover of its own. */
    const menu = document.querySelector("#layer-popover jx-menu")!;
    expect(menu.getAttribute("aria-label")).toBe("Tab actions");
    expect(menu.parentElement!.dataset["jxRegion"]).toBe("overlay.menu:tab");
    // Sorted by `group` then title, by `forPlacement` — not by this file.
    expect(labels()).toEqual([
      "Close Document",
      "Keep Document Open",
      "Pin / Unpin Document",
      "Reopen Closed Document",
      "Move Tab Left",
      "Move Tab Right",
      "Set Hold",
      "Split Right",
    ]);
    // A group change draws a divider: 1_file → 3_arrange → 3_document → 5_pane is three of them. The kit menu
    // Draws it as an `<hr>` between rows rather than as a Spectrum element of its own.
    expect(document.querySelectorAll("#layer-popover jx-menu hr")).toHaveLength(3);
  });

  test("the menu offers Move Tab Left and Right, and running one moves the right-clicked chip", async () => {
    open("a");
    open("b");
    open("c");
    publishRegistry();
    await flush();

    rightClick(tabs()[0]!);
    await flush(3);
    expect(workspace.activeTabId).toBe("a");
    expect(rowFor("Move Tab Left").getAttribute("aria-disabled")).toBe("true");
    expect(rowFor("Move Tab Right").getAttribute("aria-disabled")).not.toBe("true");
    rowFor("Move Tab Right").click();
    await flush(3);
    expect(workspace.tabOrder).toEqual(["b", "a", "c"]);
  });

  test("with no registry published there are no rows — so no menu opens at all", async () => {
    open("a");
    publishRegistry();
    await flush();
    rightClick(tabs()[0]!);
    await flush(3);
    expect(menuItems().length).toBeGreaterThan(0);

    // The defect this whole surface fixes, in reverse: every row came from the registry, so
    // Without one there is nothing to draw — and an empty popover is a dead control.
    setActiveRegistry(null);
    rightClick(tabs()[0]!);
    await flush(3);
    expect(document.querySelector("#layer-popover jx-menu")).toBeNull();
  });

  test("right-click activates the chip it was aimed at, so the rows describe THAT tab", async () => {
    const preview = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "/project/preview.json",
      id: "preview",
      preview: true,
    });
    open("other");
    publishRegistry();
    await flush();
    expect(workspace.activeTabId).toBe("other");

    rightClick(tabs()[0]!);
    await flush(3);

    // Every one of these records reads the ACTIVE document. Without activation the menu would
    // State `other`'s enablement — "Keep Document Open" greyed out over a preview tab.
    expect(workspace.activeTabId).toBe("preview");
    expect(rowFor("Keep Document Open").hasAttribute("disabled")).toBeFalse();
    expect(preview.preview).toBeTrue();
  });

  test("a row runs its command against the right-clicked tab", async () => {
    open("a");
    open("b", "/project/b.json");
    publishRegistry();
    await flush();

    rightClick(tabs()[0]!);
    await flush(3);
    rowFor("Pin / Unpin Document").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();

    expect(workspace.tabs.get("a")!.pinned).toBeTrue();
    expect(workspace.tabs.get("b")!.pinned).toBeFalse();
    // Running a row dismisses the menu.
    expect(document.querySelector("#layer-popover jx-menu")).toBeNull();
  });

  test("Close Document closes the tab the menu was opened on, not the one that was active", async () => {
    open("a");
    open("b", "/project/b.json");
    publishRegistry();
    await flush();

    rightClick(tabs()[0]!);
    await flush(3);
    rowFor("Close Document").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();

    expect(closed).toEqual(["a"]);
    expect([...workspace.tabs.keys()]).toEqual(["b"]);
  });

  test("Set Hold is offered only where a rule offers a switch, shows the state it is in, and lands on the other", async () => {
    const entry = open("posts/first.json", "posts/first.json");
    publishRegistry();
    await flush();

    rightClick(tabs()[0]!);
    await flush(3);
    const row = rowFor("Set Hold");
    /* A setter names the state it REACHES, so the row says where the tab is now and the click takes
       it to the other one. It states that as a real checkbox row, which it could not under
       Spectrum: `sp-menu` reassigned every item's role one frame after connect whenever the menu
       declared no `selects`, so `menuitemcheckbox` did not survive in a real browser and the state
       had to be printed as a sentence ("Held: no") in the description line. `jx-menu-item` derives
       both `role` and `aria-checked` from `checked` and nothing rewrites them. */
    expect(row.getAttribute("role")).toBe("menuitemcheckbox");
    expect(row.getAttribute("aria-checked")).toBe("false");

    row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();
    expect(entry.doc.document["draft"]).toBeTrue();

    rightClick(tabs()[0]!);
    await flush(3);
    // Re-opened, the row states the value the click produced — and now offers the way back.
    expect(rowFor("Set Hold").getAttribute("aria-checked")).toBe("true");
  });

  test("a tab that is no collection's entry has no hold rules, so the row is absent, not refusing", async () => {
    open("styles/site.css", "styles/site.css");
    publishRegistry();
    await flush();

    rightClick(tabs()[0]!);
    await flush(3);
    const rows = labels();
    expect(rows).not.toContain("Set Hold");
    // The rows that need nothing of the tab are still there.
    expect(rows).toContain("Close Document");
    /* A no-arg row names no state, so it stays a plain `menuitem` with no `aria-checked` at all —
       and no description line under its label, which is reserved for a `requires` sentence. Under
       the old menu this could not be had either way: declaring `selects` to keep one checkbox row
       would have made all six of them checkboxes. */
    const plain = rowFor("Pin / Unpin Document");
    expect(plain.getAttribute("role")).toBe("menuitem");
    expect(plain.hasAttribute("aria-checked")).toBeFalse();
    expect(plain.querySelector('[slot="description"]')?.textContent ?? "").toBe("");
  });

  test("a disabled row prints the record's own sentence and survives being clicked", async () => {
    open("a");
    publishRegistry();
    await flush();

    rightClick(tabs()[0]!);
    await flush(3);
    // Nothing has been closed in this session, so `document.reopenClosed` is visible-but-disabled.
    const row = rowFor("Reopen Closed Document");
    /* `aria-disabled` rather than a bare `disabled` attribute, which is what the kit derives from
       the row's state — and the record's own sentence reaches the reader twice: as the row's
       tooltip and as the description line under its label. Neither is re-worded here; both are the
       `requires` string the palette and the assistant print. */
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.getAttribute("title")).toBe("a document closed in this session");
    expect(row.textContent).toContain("Needs a document closed in this session");

    row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();
    expect(reopened).toEqual([]);
    // A row that explains itself has to stay on screen long enough to be read.
    expect(document.querySelector("#layer-popover jx-menu")).not.toBeNull();
  });

  test("Reopen Closed Document is enabled once a document has been closed, and opens it", async () => {
    open("a", "/project/a.json");
    open("b", "/project/b.json");
    publishRegistry();
    await flush();
    closeTab("a");
    await flush();

    rightClick(tabs()[0]!);
    await flush(3);
    rowFor("Reopen Closed Document").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();

    expect(reopened).toEqual(["/project/a.json"]);
  });

  /**
   * The clamp used to be arithmetic in this file — `Math.min(clientX, innerWidth - 4)` — and it is
   * the kit's now: `jx-menu`'s own toggle handler measures the panel once the platform has laid it
   * out and pulls it back inside the viewport, which is exact where a guess from the pointer alone
   * was not (`packages/ui/tests/popover.test.ts` owns that assertion, and happy-dom lays nothing
   * out so it could never be made here). What the STRIP owes is the half that is still its own: the
   * pointer reaches the menu unmodified, so the panel opens where the author right-clicked rather
   * than at a corner this file re-derived.
   */
  test("the right-click point reaches the menu unmodified, and a second right-click replaces the first", async () => {
    open("a");
    open("b", "/project/b.json");
    publishRegistry();
    await flush();

    rightClick(tabs()[0]!, { clientX: 2000, clientY: 2000 });
    await flush(3);
    // The kit menu carries its placement as `x` / `y` properties.
    const menu = document.querySelector("#layer-popover jx-menu")!;
    expect("x" in menu ? menu.x : null).toBe(2000);
    expect("y" in menu ? menu.y : null).toBe(2000);

    rightClick(tabs()[1]!);
    await flush(3);
    expect(document.querySelectorAll("#layer-popover jx-menu")).toHaveLength(1);
  });

  test("the overflow menu and the context menu never share the screen", async () => {
    open("a");
    open("b", "/project/b.json");
    publishRegistry();
    await flush();
    stubMetrics(strip(), 400, 100);
    // Re-render so the chevron is measured in.
    workspace.tabs.get("a")!.doc.dirty = true;
    await flush();
    host
      .querySelector<HTMLElement>('[part="overflow"]:not([hidden])')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();
    expect(document.querySelectorAll("#layer-popover jx-menu")).toHaveLength(1);

    rightClick(tabs()[0]!);
    await flush(3);
    expect(document.querySelectorAll("#layer-popover jx-menu")).toHaveLength(1);
    expect(labels()).toContain("Close Document");
  });

  test("unmounting the strip takes its menu with it", async () => {
    open("a");
    publishRegistry();
    await flush();
    rightClick(tabs()[0]!);
    await flush(3);
    expect(document.querySelector("#layer-popover jx-menu")).not.toBeNull();

    unmount();
    expect(document.querySelector("#layer-popover jx-menu")).toBeNull();
    mount(host);
  });
});

// ─── The lens chip's vertical box ─────────────────────────────────────────────

describe("a derivation chip sits on the tab row's baseline grid", () => {
  /* Read from the DOCUMENT, not from a rendered box. happy-dom lays nothing out — every rect is
     0×0 whether the rule is right or wrong — so what can be checked here is that the two
     declarations agree, and a 19px strip against a 28px one is left to the screenshot lane. The
     numbers: `4px` top and bottom on each, plus the 2px underline the tab reserves, so a lens's
     one-chip row is the same height as the tab row in the pane beside it. */
  const style = doc.style ?? {};

  test("its block padding is a tab chip's, and it reserves the same underline", () => {
    const chip = getNestedStyle(style, '& [part="derivation"]');
    const tab = getNestedStyle(style, '& [part="tab"]');
    expect(String(chip?.["padding"]).split(" ")[0]).toBe(String(tab?.["padding"]).split(" ")[0]);
    expect(chip?.["borderBottom"]).toBe("2px solid transparent");
  });

  /* Horizontally it is 10px rather than a chip's 8px, and that is deliberate: this row is one chip
     wide with nothing to sit beside, and a chip's tighter inset exists so several of them read as
     a series. Asserted so the difference reads as a decision rather than as drift. */
  test("its inline padding is wider than a chip's, because it has no siblings", () => {
    expect(getNestedStyle(style, '& [part="derivation"]')?.["padding"]).toBe("4px 10px");
    expect(getNestedStyle(style, '& [part="tab"]')?.["padding"]).toBe("4px var(--jx-space-2)");
  });
});

// ─── The pin's hit area ───────────────────────────────────────────────────────

describe("a chip that does not show its pin keeps no box for one", () => {
  /* Read from the document for the same reason as above: happy-dom does no hit testing. The defect
     was a pin at `opacity: 0` on every inactive chip, still 16px wide and still taking clicks, so the
     centre of a short chip toggled an invisible pin instead of activating the tab. */
  const style = doc.style ?? {};

  test("an inactive, unpinned chip's pin is not drawn at all, and no rule hides one by opacity", () => {
    expect(
      getNestedStyle(
        style,
        '& [part="tab"]:not([aria-selected="true"]):not([data-pinned]) [part="pin"]',
      )?.["display"],
    ).toBe("none");
    expect("opacity" in (getNestedStyle(style, '& [part="pin"]') ?? { opacity: "" })).toBe(false);
    const revealedOnHover = Object.keys(style).filter((selector) =>
      selector.includes(':hover [part="pin"]'),
    );
    expect(revealedOnHover).toEqual([]);
  });
});
