/**
 * Tests for src/panels/chat-panel.ts — the assistant, hosted by the Inspector dock's fourth tab.
 *
 * The panel must render with NO document and NO project (the whole point of it), keep a single
 * persistent host container, stamp the `inspector.assistant` region three screenshot shots crop to,
 * and consume a pending agent prompt as soon as the workspace adopts the project root it was stored
 * for (the New Project / bootstrap handoff) — which now REVEALS the tab instead of opening a dock.
 */
import {
  clearSeededSettings,
  flush,
  resetStudioState,
  resetWorkspaceWithTab,
  seedSettings,
} from "./harness";
import { reactive } from "@vue/reactivity";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { initShellRefs } from "../src/store";
import { closeAllTabs, setWorkspaceProject } from "../src/workspace/workspace";
import type { ChatState } from "@jxsuite/ai/chat-state";
import { setPendingAgentPrompt } from "../src/services/agent-seed";
import { shell } from "../src/shell";
import { inspectorTab, setInspectorTab } from "../src/panels/right-panel";

// Chat-panel hosts ai-panel, which instantiates a document assistant at module load. Mock it
// (before the dynamic import below) so no send ever touches the network.
/** The members of the assistant's chat state that the panel reads. */
interface AssistantChatStateFixture {
  contextWarning: boolean;
  error: string | null;
  messages: { role: string; content: string }[];
  status: ChatState;
  tokenCount: number;
}
const initialChatState: AssistantChatStateFixture = {
  contextWarning: false,
  error: null,
  messages: [],
  status: "idle",
  tokenCount: 0,
};
const assistantChatState = reactive(initialChatState);
const assistantSend = mock(async (_text: string) => {});
const { createInteractionStore } = await import("../src/services/harness/interaction-store");

void mock.module("../src/services/document-assistant", () => ({
  createDocumentAssistant: () => ({
    activeSessionId: () => null,
    chatState: assistantChatState,
    interactions: createInteractionStore(),
    deleteSession: () => {},
    isTurnActive: () => assistantChatState.status === "streaming",
    whenTurnEnds: () => Promise.resolve(),
    listSessions: () => [],
    newChat: () => {},
    openSession: () => {},
    sendMessage: assistantSend,
    stop: () => {},
  }),
}));

/* Keep the credentials gate deterministic: no managed proxy, no configured proxy, no probe fetch.
   hasAiCredentials still tracks the stored key, since these tests drive the gate through it. */
void mock.module("../src/services/ai-models", () => ({
  aiConnection: () => ({ apiKey: "", baseUrl: "" }),
  backendProviders: () => ["openai-compat"],
  cachedModels: () => null,
  preferredModel: () => "gpt-4o",
  ensureProxyProbe: () => {},
  fetchAvailableModels: async () => {},
  getProxyDefaultModel: () => "",
  hasAiCredentials: () => Boolean(globalThis.localStorage.getItem("jx.ai.openaiKey")),
  resetModelCache: () => {},
  isManagedProxy: () => false,
  isProxyConfigured: () => false,
  modelContextWindow: () => {},
  modelToolSupport: () => {},
  // Every named export ai-managed-connect.ts imports must be here: a partial mock.module() of a
  // Module someone else imports is a SyntaxError at link time, not a missing stub at call time.
  proxyStateCode: () => {},
  proxyActionOffer: () => null,
  proxyListingFailure: () => null,
}));

const { mount, unmount } = await import("../src/panels/chat-panel");
const { renderAiPanel: render } = await import("../src/panels/ai-panel");

// The pending-prompt seed and `assistant.focus` both defer via requestAnimationFrame.
const origRaf = globalThis.requestAnimationFrame;
// A Bun timer coerces to its numeric id, which `clearTimeout` still accepts as a cancel handle.
globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => Number(setTimeout(() => cb(0), 0));

/**
 * The Assistant tab's body, as `right-panel.ts` builds it.
 *
 * A bare div here rather than the real Inspector: this file is about the tenant, not the host, and
 * `mount(host)` taking its container as an argument is exactly what makes that separable.
 */
function chatHost(): HTMLElement {
  const host = document.querySelector("#assistant-tab");
  if (!(host instanceof HTMLElement)) {
    throw new TypeError("beforeEach builds the #assistant-tab host");
  }
  return host;
}

beforeEach(() => {
  document.body.innerHTML = `<div id="app">
    <div id="toolbar"></div><div id="activity-bar"></div><div id="left-panel"></div>
    <div class="pane-stage" data-jx-region="pane.primary"></div><div id="right-panel"><div id="assistant-tab"></div></div>
    <div id="statusbar"></div>
  </div>`;
  initShellRefs();
  resetStudioState();
  closeAllTabs();
  setWorkspaceProject(null);
  localStorage.clear();
  clearSeededSettings();
  shell.docks.right.collapsed = false;
  assistantSend.mockClear();
});

afterEach(() => {
  unmount();
  closeAllTabs();
  setWorkspaceProject(null);
});

afterEach(() => {
  globalThis.requestAnimationFrame = origRaf;
});

describe("chat panel", () => {
  /* The surface document binds on the FIRST SHOW of the Assistant tab, so these render tests
     select the tab the way the strip does (`setInspectorTab`) before asking for its body. */
  test("renders the chat with no tab and no project, offering the settings action", async () => {
    mount(chatHost());
    setInspectorTab("assistant");
    await flush(4);
    const container = chatHost().querySelector(".ai-panel-host");
    expect(container).toBeInstanceOf(HTMLElement);
    // No key stored and no configured proxy → still a chat, with the setup action beneath it.
    // The credentials form itself lives in Preferences › Assistant, not in this tab.
    expect(container?.querySelector('[part="ai-creds-form"]')).toBeNull();
    expect(container?.querySelector('[part="header"]')).toBeTruthy();
    expect(container?.querySelector('[part="setup"]')).toBeTruthy();
  });

  test("renders the chat view once a key exists, with or without an open tab", async () => {
    seedSettings({ "jx.ai.openaiKey": "sk-test" });
    mount(chatHost());
    setInspectorTab("assistant");
    render();
    await flush(4);
    const container = chatHost().querySelector(".ai-panel-host");
    expect(container?.querySelector('[part="header"]')).toBeTruthy();

    // Opening a document changes nothing about the panel's availability.
    resetWorkspaceWithTab();
    render();
    await flush(4);
    expect(container?.querySelector('[part="header"]')).toBeTruthy();
  });

  test("consumes a pending agent prompt when the workspace adopts its project root", async () => {
    seedSettings({ "jx.ai.openaiKey": "sk-test" });
    shell.docks.right.collapsed = true;
    setPendingAgentPrompt("/proj-c", "build a landing page");
    mount(chatHost());
    await flush(4);
    expect(assistantSend).not.toHaveBeenCalled();

    setWorkspaceProject("/proj-c", { name: "Proj C" });
    await flush(6);

    // The Inspector opens, the Assistant tab is selected, the localStorage entry is consumed, and
    // The prompt is sent.
    expect(shell.docks.right.collapsed).toBe(false);
    expect(inspectorTab()).toBe("assistant");
    expect(globalThis.localStorage.getItem("jx.ai.pendingAgentPrompt:/proj-c")).toBeNull();
    expect(assistantSend).toHaveBeenCalledWith("build a landing page");
  });

  test("a project root without a pending prompt does not seed anything", async () => {
    setInspectorTab("properties");
    mount(chatHost());
    setWorkspaceProject("/proj-d");
    await flush(4);
    // Nothing revealed the Assistant tab, and nothing was sent.
    expect(inspectorTab()).toBe("properties");
    expect(assistantSend).not.toHaveBeenCalled();
  });

  test("mount is idempotent per host and render after unmount is a no-op", async () => {
    const host = chatHost();
    mount(host);
    await flush(2);
    const container = host.querySelector(".ai-panel-host");
    mount(host); // Same host → keeps the existing container, and the document standing in it.
    expect(host.querySelector(".ai-panel-host")).toBe(container);

    unmount();
    expect(host.querySelector(".ai-panel-host")).toBeNull();
    expect(() => render()).not.toThrow();
  });

  test("stamps `inspector.assistant` — the region three shots crop to", async () => {
    // The id survived the fifth column being deleted and now survives the `#chat-panel` div being
    // Deleted: it names the ROLE, so it is stamped by whoever hosts the assistant.
    mount(chatHost());
    await flush(2);
    const { resolveRegion } = await import("../src/ui/regions");
    expect(resolveRegion("inspector.assistant")).toBe(chatHost().querySelector(".ai-panel-host"));
  });

  test("a mount with no host is inert", () => {
    expect(() => mount(null)).not.toThrow();
  });

  test("an unmount that races the mount leaves nothing standing", async () => {
    /* `mountSurface` settles a turn later, so a tab torn down in the same tick it was built hands
       the runtime a document nobody wants. It is disposed on arrival rather than left running
       against a container that has gone. */
    const host = chatHost();
    mount(host);
    unmount();
    await flush(4);
    expect(host.querySelector(".ai-panel-host")).toBeNull();
    expect(host.textContent).toBe("");
  });
});
