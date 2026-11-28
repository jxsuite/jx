import { installMockPlatform } from "./harness";
import { createMockCollabHub, settleCollab } from "./collab-mock";
import { closeAllTabs, closeTab, openTab } from "../src/workspace/workspace";
import {
  collabSourceContext,
  configureCollabSerializer,
  resetCollabForTests,
} from "../src/collab/collab-session";
import type { CollabHandle } from "@jxsuite/collab/provider";
import { collabState } from "../src/collab/collab-state";
import type { TabCollabState } from "../src/collab/collab-state";
import { presenceProjection, statusTitle } from "../src/collab/presence-chips";
import { createOverlayLayer } from "../src/canvas/iframe-overlay";
import type { CollabAwarenessState } from "@jxsuite/collab/awareness-types";
import { afterEach, describe, expect, test } from "bun:test";
import { PARAGRAPH_DOC } from "./shared-fixtures";

const PATH = "pages/presence.json";

afterEach(() => {
  closeAllTabs();
  resetCollabForTests();
});

describe("presence chips", () => {
  test("project nothing while the platform offers no collaboration at all", () => {
    installMockPlatform();
    const tab = openTab({ document: structuredClone(PARAGRAPH_DOC), documentPath: PATH, id: PATH });
    expect(presenceProjection(tab)).toBeNull();
    expect(presenceProjection(null)).toBeNull();
  });

  test("project the sync status and one colored chip per peer", () => {
    installMockPlatform();
    const tab = openTab({ document: structuredClone(PARAGRAPH_DOC), documentPath: PATH, id: PATH });
    const state = collabState(tab);
    state.status = "synced";
    state.active = true;
    state.peers = [
      {
        clientId: 1,
        state: {
          focusedPath: PATH,
          structuralSelection: [["children", 0]],
          user: { color: "#e5484d", login: "octocat", name: "Octo Cat" },
        },
      },
      {
        clientId: 2,
        state: {
          focusedPath: "pages/other.json",
          structuralSelection: null,
          user: { color: "#30a46c", login: "viewer" },
        },
      },
    ];
    const projected = presenceProjection(tab)!;
    expect(projected.label).toBe("Live");
    expect(projected.status).toBe("synced");
    expect(projected.title).toContain("Undo only takes back your own edits");
    expect(projected.peers).toHaveLength(2);
    expect(projected.peers[0]).toMatchObject({
      color: "#e5484d",
      hasAvatar: false,
      initial: "O",
      key: 1,
    });
    expect(projected.peers[0]?.title).toContain("Octo Cat");
    // A peer focused elsewhere names the file it is in.
    expect(projected.peers[1]?.title).toContain("pages/other.json");
  });

  test("offline status is projected as itself", () => {
    installMockPlatform();
    const tab = openTab({ document: structuredClone(PARAGRAPH_DOC), documentPath: PATH, id: PATH });
    const state = collabState(tab);
    state.status = "offline";
    expect(presenceProjection(tab)?.status).toBe("offline");
    expect(presenceProjection(tab)?.label).toBe("Offline — changes sync on reconnect");
  });
});

describe("overlay presence boxes", () => {
  test("setPresence draws colored boxes with name tags and clears wholesale", () => {
    const overlay = createOverlayLayer(document);
    overlay.setPresence([
      {
        color: "#e5484d",
        label: "Octo Cat",
        placement: { height: 40, left: 10, top: 20, width: 100 },
      },
      { color: "#30a46c", label: "viewer", placement: { height: 8, left: 1, top: 2, width: 3 } },
    ]);
    const boxes = [...overlay.root.querySelectorAll(".overlay-presence")];
    expect(boxes).toHaveLength(2);
    const [first] = boxes;
    if (!(first instanceof HTMLElement)) {
      throw new TypeError("the first presence box is not an HTMLElement");
    }
    expect(first.style.left).toBe("10px");
    expect(first.querySelector(".overlay-presence-tag")?.textContent).toBe("Octo Cat");
    expect(first.style.outline).toContain("#e5484d");
    expect(first.querySelector<HTMLElement>(".overlay-presence-tag")?.style.fontFamily).toBe(
      "var(--jx-font-sans)",
    );

    overlay.setPresence([]);
    expect(overlay.root.querySelectorAll(".overlay-presence")).toHaveLength(0);
    overlay.dispose();
  });
});

describe("selection publishing", () => {
  test("the local structural selection rides awareness for peers to draw", async () => {
    const hub = createMockCollabHub();
    installMockPlatform({ collab: hub.capability });
    const tab = openTab({ document: structuredClone(PARAGRAPH_DOC), documentPath: PATH, id: PATH });
    await settleCollab();
    expect(collabState(tab).active).toBe(true);

    const peer = (await hub.capability(PATH))!;
    tab.session.selection = [["children", 0]];
    await settleCollab();

    // Every state on this awareness was published by a Studio session, under the shared contract.
    const states: Partial<CollabAwarenessState>[] = [...peer.awareness.getStates().values()];
    const published = states.find((s) => s.focusedPath === PATH);
    expect(published?.structuralSelection).toEqual([["children", 0]]);

    tab.session.selection = [];
    await settleCollab();
    const cleared: Partial<CollabAwarenessState>[] = [...peer.awareness.getStates().values()];
    expect(cleared.some((s) => s.structuralSelection === null)).toBe(true);
    peer.destroy();
  });
});

// ─── collab.md §4: the states co-editing could not announce ──────────────────
/* `"detached"` used to mean three things at once and say none of them — this build has no
   collaboration, this document is solo, and the attach was tried and FAILED. A freeze, meanwhile,
   was a three-second grey line, which is exactly what a bug looks like. */

describe("collab honesty", () => {
  function chips(patch: Partial<TabCollabState>) {
    installMockPlatform();
    const tab = openTab({ document: structuredClone(PARAGRAPH_DOC), documentPath: PATH, id: PATH });
    Object.assign(collabState(tab), patch);
    return presenceProjection(tab)!;
  }

  test("solo says Solo — it is not the same word as broken", () => {
    expect(chips({ active: false, status: "detached" }).label).toBe("Solo");
  });

  test("a failed attach says so, and carries the reason", () => {
    const projected = chips({ attachError: "relay unreachable", status: "failed" });
    expect(projected.label).toBe("Not connected");
    expect(projected.status).toBe("failed");
    expect(projected.title).toContain("relay unreachable");
    expect(projected.title).toContain("Collaborate: Share this document");
  });

  test("the source-canonical freeze gets a standing indicator, which the band draws as a flag", () => {
    expect(chips({ active: true, sourceCanonical: true, status: "synced" }).frozen).toBe(true);
  });

  test("a read-only guest is told before they type, not after", () => {
    expect(chips({ active: true, readOnly: true, status: "synced" }).readOnly).toBe(true);
  });

  test("statusTitle states the one undo fact nobody would guess", () => {
    expect(statusTitle("synced", "")).toContain("never a collaborator's");
    expect(statusTitle("offline", "")).toContain("never a collaborator's");
    expect(statusTitle("failed", "boom")).toContain("boom");
    expect(statusTitle("connecting", "")).toBe("Connecting…");
  });
});

// ─── collab.md §2.4: presence names the rooms a client holds ─────────────────

describe("presence names the rooms a client holds", () => {
  const A = "pages/a.json";
  const B = "pages/b.json";
  const C = "pages/c.json";

  /** Open one tab per path over one shared awareness, and return it with the tabs. */
  async function openAll(paths: string[]) {
    const hub = createMockCollabHub({ sharedAwareness: true });
    let awareness: CollabHandle["awareness"] | null = null;
    installMockPlatform({
      collab: async (path) => {
        const handle = await hub.capability(path);
        awareness ??= handle?.awareness ?? null;
        return handle;
      },
    });
    configureCollabSerializer((tab) => Promise.resolve(JSON.stringify(tab.doc.document)));
    const tabs = paths.map((path) =>
      openTab({ document: structuredClone(PARAGRAPH_DOC), documentPath: path, id: path }),
    );
    await settleCollab();
    /* SAFETY: every Studio client publishes a CollabAwarenessState through the setLocalState calls
       in collab-session.ts; `Partial` keeps each field optional for the test's reads. */
    const local = () => awareness!.getLocalState() as Partial<CollabAwarenessState> | null;
    return { local, tabs };
  }

  test("the state lists every document the client holds, in join order", async () => {
    const { local } = await openAll([A, B]);
    expect(local()?.rooms).toEqual([A, B]);
    expect(local()?.focusedPath).toBe(B);
    expect(local()?.mode).toBe("structure");
  });

  test("leaving the focused document focuses the most recently joined one still held", async () => {
    const { local, tabs } = await openAll([A, B, C]);
    expect(local()?.focusedPath).toBe(C);
    closeTab(tabs[2]!.id);
    await settleCollab();
    expect(local()?.rooms).toEqual([A, B]);
    expect(local()?.focusedPath).toBe(B);
    // Leaving one that is not focused leaves the focus alone.
    closeTab(tabs[0]!.id);
    await settleCollab();
    expect(local()?.rooms).toEqual([B]);
    expect(local()?.focusedPath).toBe(B);
  });

  test("leaving the last document withdraws presence", async () => {
    const { local, tabs } = await openAll([A]);
    expect(local()).not.toBeNull();
    closeTab(tabs[0]!.id);
    await settleCollab();
    expect(local()).toBeNull();
  });

  test("a background tab's selection is not published under another document", async () => {
    const { local, tabs } = await openAll([A, B]);
    tabs[0]!.session.selection = [["children", 0]];
    await settleCollab();
    expect(local()?.focusedPath).toBe(B);
    expect(local()?.structuralSelection).toBeNull();
    tabs[1]!.session.selection = [["children", 0]];
    await settleCollab();
    expect(local()?.structuralSelection).toEqual([["children", 0]]);
  });

  test("opening Code view focuses its document, and joining another keeps that focus", async () => {
    const { local, tabs } = await openAll([A, B]);
    expect(local()?.focusedPath).toBe(B);
    await collabSourceContext(tabs[0]!)!.enter();
    expect(local()?.focusedPath).toBe(A);
    expect(local()?.mode).toBe("source");
    openTab({ document: structuredClone(PARAGRAPH_DOC), documentPath: C, id: C });
    await settleCollab();
    expect(local()?.rooms).toEqual([A, B, C]);
    expect(local()?.focusedPath).toBe(A);
    expect(local()?.mode).toBe("source");
  });
});
