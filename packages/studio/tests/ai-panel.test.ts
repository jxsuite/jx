/**
 * Tests for src/panels/ai-panel.ts — the assistant tab orchestrator: the chat ↔ sessions view
 * machine, the hand-off to Preferences › Assistant where the provider key now lives, the rAF render
 * loop driven by the reactive chat-state watcher, stick-to-bottom auto-scroll, and the
 * seedAssistantPrompt hand-off.
 *
 * The document assistant is mocked (reactive chat-state, recorded session API); the panel module
 * holds singleton state, so these tests run as one ordered scenario.
 */
import type { ImportBrief } from "../src/services/import-seed";
import {
  clearSeededSettings,
  flush,
  installMockPlatform,
  key,
  pointer,
  resetWorkspaceWithTab,
  seedSettings,
  setValue,
} from "./harness";
import { hintOf } from "./kit-readers";
import { reactive } from "@vue/reactivity";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ChatState } from "@jxsuite/ai/chat-state";
import type { LiveMessage } from "@jxsuite/ai/messages";
import type { SessionMeta } from "../src/services/ai-session-store";
import type { Tab } from "../src/tabs/tab";
import { fetchAvailableModels, resetModelCache } from "../src/services/ai-models";

const { platform: mockPlatform } = installMockPlatform();

/** Answer every `fetch` from `answer`, keeping Bun's `preconnect` so the stub is a whole `fetch`. */
function stubFetch(answer: () => Promise<Response>) {
  globalThis.fetch = Object.assign(answer, { preconnect: globalThis.fetch.preconnect });
}

// Model-picker fetches resolve instantly with one model.
stubFetch(async () => Response.json({ models: [{ id: "gpt-4o" }] }, { status: 200 }));

/* Deterministic rAF for the panel's coalesced render loop. The handle is a plain counter: the
   panel never cancels a frame, so nothing reads it back. */
let frameHandle = 0;
globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
  setTimeout(() => cb(0), 0);
  frameHandle += 1;
  return frameHandle;
};

// ─── Document-assistant mock ─────────────────────────────────────────────────

/** The members of the assistant's chat state that the panel reads and this file drives. */
interface MockChatState {
  contextWarning: boolean;
  error: string | null;
  messages: LiveMessage[];
  status: ChatState;
  tokenCount: number;
  retryLast: () => void;
}

const chatState = reactive<MockChatState>({
  contextWarning: false,
  error: null,
  messages: [],
  status: "idle",
  /* Both have been computed by `services/context-manager.ts` on every turn since it was written
     and stored by `chat-state.ts` with no reader anywhere; the header is the first. */
  tokenCount: 0,
  /* The real one pops the failed assistant turn AND the user message that caused it, on the
     contract that the caller re-sends. It has been exported with zero callers since it was
     written (ai.md §3.2); the panel's Retry is the first. */
  retryLast() {
    while (chatState.messages.length > 0 && chatState.messages.at(-1)!.role !== "user") {
      chatState.messages.pop();
    }
    chatState.messages.pop();
    chatState.error = null;
    chatState.status = "idle";
  },
});

/* The assistant's turn fact: true from an accepted send until its loop ends, tools and questions
   included. A test that only flips `chatState.status` to "streaming" is a turn too. */
const liveTurn = reactive({ active: false });
/** Who is waiting for the live turn to end, the way `whenTurnEnds` callers wait. */
let turnEndWaiters: (() => void)[] = [];
/** End the live turn: its loop has unwound, so anyone waiting on it may go. */
function endLiveTurn() {
  liveTurn.active = false;
  const waiters = turnEndWaiters;
  turnEndWaiters = [];
  for (const settle of waiters) {
    settle();
  }
}

let msgCounter = 0;
function pushMessage(role: LiveMessage["role"], content: string, extra: Partial<LiveMessage> = {}) {
  msgCounter += 1;
  const message: LiveMessage = {
    content,
    id: `m${msgCounter}`,
    role,
    timestamp: msgCounter,
    ...extra,
  };
  chatState.messages.push(message);
}

let activeId: string | null = null;
let sessionList: SessionMeta[] = [];
const sendMessage = mock(async (text: string) => {
  pushMessage("user", text);
});
const stopMock = mock(() => {});
const newChatMock = mock(() => {
  chatState.messages.length = 0;
  activeId = null;
});
const openSessionMock = mock((id: string) => {
  activeId = id;
  chatState.messages.length = 0;
  pushMessage("user", `restored from ${id}`);
});
const deleteSessionMock = mock((id: string) => {
  sessionList = sessionList.filter((s) => s.id !== id);
});

/* The assistant's interaction store is real: the panel reads and settles it exactly as it does the
   live assistant's. */
const { createInteractionStore } = await import("../src/services/harness/interaction-store");
const interactions = createInteractionStore();

void mock.module("../src/services/document-assistant", () => ({
  createDocumentAssistant: () => ({
    activeSessionId: () => activeId,
    chatState,
    interactions,
    deleteSession: deleteSessionMock,
    isTurnActive: () => liveTurn.active || chatState.status === "streaming",
    whenTurnEnds: () =>
      liveTurn.active
        ? new Promise<void>((settle) => {
            turnEndWaiters.push(settle);
          })
        : Promise.resolve(),
    listSessions: () => sessionList,
    newChat: newChatMock,
    openSession: openSessionMock,
    sendMessage,
    stop: stopMock,
  }),
}));

const {
  assistantCommands,
  bindAiPanelHost,
  handleRestore,
  buildImportTurn,
  isAssistantStreaming,
  isAssistantWaiting,
  mountAiPanel,
  renderAiPanel,
  revealAssistant,
  revealImportHandoff,
  seedAssistantMessages,
  seedAssistantPrompt,
} = await import("../src/panels/ai-panel");
const { closePreferences } = await import("../src/settings/preferences-dialog");
const { initLayers } = await import("../src/ui/layers");

/*
 * The `Assistant:` family, in a real registry (ai.md §3.0).
 *
 * The chat header's two buttons and the error row's Retry are RENDERED FROM the registry now, so a
 * panel with no registry draws none of them — which is the contract, and which means these tests
 * have to compose one exactly as `studio.ts` does. The context is a plain mutable record so a test
 * can state "a provider is connected" or "a turn is in flight" instead of standing up the app.
 */
const { createCommandRegistry } = await import("../src/commands/registry");
const { makeContext } = await import("../src/commands/context");
const { setActiveRegistry } = await import("../src/commands/active-registry");
const { hasAiCredentials } = await import("../src/services/ai-models");
const { answerAsk, pendingAsk, resetAsk } = await import("./harness/ask");

/** Put `request` to the panel's store, as a running turn does; settles with the person's answer. */
function askUser(question: { id: string; question: string; options: string[]; context: string }) {
  if (interactions.strategy.mode !== "inline") {
    throw new Error("the store resolves inline");
  }
  return interactions.strategy
    .resolve(
      {
        context: question.context,
        kind: "question",
        options: question.options,
        question: question.question,
      },
      { callId: question.id, signal: new AbortController().signal },
    )
    .then((response) => {
      if (response.kind !== "question") {
        throw new Error("a question was answered as an approval");
      }
      return { answer: response.answer, skipped: response.skipped };
    });
}
const { splitAttachedContext } = await import("../src/panels/ai-chat/attached-context");

/** How many nodes the canvas has selected, as `live-context.ts` would report it. */
let selectionCount = 0;

const registry = createCommandRegistry({
  // Derived per evaluation from the same two probes `live-context.ts` reads, so a test that flips
  // `chatState.status` moves `ctx.ai.streaming` without restating anything.
  getContext: () =>
    makeContext({
      ai: {
        configured: hasAiCredentials(),
        streaming: isAssistantStreaming(),
        waiting: isAssistantWaiting(),
      },
      editor: { kind: "canvas" },
      selection: { count: selectionCount },
    }),
  mac: true,
});
registry.registerAll(assistantCommands());
setActiveRegistry(registry);

// The panel renders into its bound host via the rAF loop, exactly as in the app.
const host = document.createElement("div");
document.body.append(host);
bindAiPanelHost(host);
mountAiPanel();
mountAiPanel(); // Idempotent

// The credentials form left the panel for Preferences, so these tests need the overlay layers.
for (const id of ["layer-popover", "layer-modal", "layer-dialog"]) {
  if (!document.querySelector(`#${id}`)) {
    const el = document.createElement("div");
    el.id = id;
    document.body.append(el);
  }
}
initLayers();

function q<T extends Element = HTMLElement>(sel: string) {
  return host.querySelector<T>(sel);
}

/** Every node matching, in document order. */
function nodes<T extends Element = HTMLElement>(sel: string) {
  return [...host.querySelectorAll<T>(sel)];
}

/**
 * The newest user turn.
 *
 * `:last-of-type` cannot ask this any more: a row is a `<div>` and so are the empty-state and error
 * slots beside it, so the pseudo-class answers about the wrong element. The rows carry `data-kind`,
 * which is the fact the question is actually about.
 */
function lastUserRow(): HTMLElement | undefined {
  return nodes('[part="row"][data-kind="user"]').at(-1);
}

/** Query inside the dialog layer — where Preferences renders. */
function d<T extends Element = HTMLElement>(sel: string) {
  return document.querySelector<T>(`#layer-dialog ${sel}`);
}

/**
 * The dialog's button whose label contains `label`.
 *
 * One family now. It matched `sp-button` beside `jx-button` while the dialog layer was shared with
 * lit surfaces over Spectrum; there are none, so that half of the selector matched nothing and a
 * union that can never fire on one side reads as a substrate still in play.
 */
function dialogButton(label: string) {
  return [...document.querySelectorAll<HTMLElement>("#layer-dialog jx-button")].find((b) =>
    b.textContent.includes(label),
  );
}

/**
 * The managed-connect offer inside Preferences › Assistant.
 *
 * It is a mounted Jx document rather than part of the sheet's own template, so it is addressed by
 * `part` and its button is the kit's native control rather than an `<sp-button>`.
 */
function managedConnect() {
  return d('[part="managed-connect"]');
}

/**
 * Open Preferences › Assistant from the in-panel notice and settle its first render.
 *
 * Six turns rather than three: the managed-connect offer on that sheet is a mounted document, and
 * `mountSurface` settles when the document has rendered, with each kit element's own template one
 * `connectedCallback` after that.
 */
async function openSettingsFromNotice() {
  pointer(q('[part="setup-action"]')!, "click");
  await flush(6);
}

/** Dismiss whatever Preferences sheet is up, and let the panel repaint. */
async function closeSettings() {
  closePreferences();
  await flush(3);
}

beforeEach(() => {
  resetWorkspaceWithTab();
  selectionCount = 0;
  liveTurn.active = false;
  turnEndWaiters = [];
});

// ─── Ordered scenario (module-level singleton state) ─────────────────────────

describe("ai-panel", () => {
  test("keeps the chat and offers the settings action when no key is stored", async () => {
    localStorage.clear();
    clearSeededSettings();
    pushMessage("user", "pre-existing");
    await flush(3); // Watcher → rAF render
    // The panel is a chat, not a credentials form — the transcript and composer are both up.
    expect(q('[part="messages"]')).not.toBeNull();
    expect(q('[part="composer-input"]')).not.toBeNull();
    expect(q('[part="ai-creds-form"]')).toBeNull();
    // …with one line and the action that fixes it.
    expect(q('[part="setup"]')!.textContent).toContain("No AI provider is connected yet.");
    // The action is Preferences, not a dialog of the panel's own: a provider key is an
    // Application setting, and the surface that owns those can also list and revoke it.
    expect(q('[part="setup-action"]')!.textContent).toContain("Open Preferences…");
    chatState.messages.length = 0;
  });

  test("the notice opens Preferences on the Assistant section; Close dismisses it", async () => {
    localStorage.clear();
    clearSeededSettings();
    await flush(3);
    await openSettingsFromNotice();
    expect(d('[part="ai-creds-form"]')).not.toBeNull();
    expect(d('jx-dialog[part="preferences"] [part="headline"]')!.textContent).toBe("Preferences");
    // The form is kit controls, and the key one masks.
    expect(
      document.querySelectorAll('#layer-dialog [part="ai-creds-form"] jx-textfield').length,
    ).toBeGreaterThan(0);
    expect(d('[part="key"] [part="input"]')!.getAttribute("type")).toBe("password");

    d('jx-dialog[part="preferences"]')!.dispatchEvent(new Event("close", { bubbles: true }));
    await flush(3);
    expect(d('[part="ai-creds-form"]')).toBeNull();
    expect(q('[part="setup"]')).not.toBeNull();
  });

  test("saving a key retires the notice — and leaves Preferences open", async () => {
    localStorage.clear();
    clearSeededSettings();
    await flush(3);
    await openSettingsFromNotice();
    const field = d<HTMLInputElement>('[part="key"] [part="input"]')!;
    field.value = "sk-from-dialog";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    pointer(dialogButton("Save")!, "click");
    await flush(3);
    expect(globalThis.localStorage.getItem("jx.ai.openaiKey")).toBe("sk-from-dialog");
    // Preferences is a PLACE, not a wizard step: it stays up, and the panel behind it has
    // Already dropped the notice because the save announced itself.
    expect(d('[part="ai-creds-form"]')).not.toBeNull();
    expect(q('[part="setup"]')).toBeNull();
    await closeSettings();
    localStorage.clear();
    clearSeededSettings();
    await flush(3);
  });

  test("offers Connect Cloudflare in the dialog and retires the notice after connecting", async () => {
    localStorage.clear();
    clearSeededSettings();
    const realFetch = globalThis.fetch;
    // Managed platform, Workers AI not yet connected.
    stubFetch(async () =>
      Response.json({ models: [], configured: false, managed: true }, { status: 200 }),
    );
    await fetchAvailableModels({ force: true });
    const cfConnect = mock(async () => ({
      status: "connected" as const,
      connection: { connected: true, accountId: "acc-1" },
    }));
    mockPlatform.cfConnect = cfConnect;
    pushMessage("user", "nudge render");
    await flush(3);
    await openSettingsFromNotice();
    // Both real paths show: the managed connect CTA above the BYOK form.
    expect(managedConnect()).not.toBeNull();
    expect(d('[part="ai-creds-form"]')).not.toBeNull();

    // Connecting flips /models to configured — the notice retires.
    stubFetch(async () =>
      Response.json(
        { models: [{ id: "@cf/meta/llama-4" }], configured: true, managed: true },
        { status: 200 },
      ),
    );
    pointer(d('[part="managed-connect"] [part="connect"] [part="control"]')!, "click");
    await flush(6);
    expect(cfConnect).toHaveBeenCalledTimes(1);
    expect(managedConnect()).toBeNull();
    expect(q('[part="setup"]')).toBeNull();
    expect(q('[part="composer-input"]')).not.toBeNull();

    await closeSettings();
    chatState.messages.length = 0;
    delete mockPlatform.cfConnect;
    resetModelCache();
    globalThis.fetch = realFetch;
    await flush(3);
  });

  test("no notice at all when the proxy reports itself configured (managed platforms)", async () => {
    localStorage.clear();
    clearSeededSettings();
    const realFetch = globalThis.fetch;
    stubFetch(async () =>
      Response.json(
        { models: [{ id: "@cf/meta/llama-4" }], configured: true, managed: true },
        { status: 200 },
      ),
    );
    await fetchAvailableModels({ force: true });
    pushMessage("user", "cloud hello");
    await flush(3);
    expect(q('[part="setup"]')).toBeNull();
    expect(q('[part="composer-input"]')).not.toBeNull();
    chatState.messages.length = 0;
    resetModelCache();
    globalThis.fetch = realFetch;
    await flush(3);
  });

  test("shows the chat view once a key exists, and streams reactively into it", async () => {
    seedSettings({ "jx.ai.openaiKey": "sk-test" });
    pushMessage("user", "hello");
    await flush(3);
    expect(q('[part="setup"]')).toBeNull();
    expect(q('[part="header"]')).not.toBeNull();
    expect(q('[part="composer-input"]')).not.toBeNull();
    expect(q('[part="row"][data-kind="user"]')!.textContent).toContain("hello");
    // A fresh unsaved chat titles as "New chat".
    expect(q('[part="title"]')!.textContent).toBe("New chat");

    // Streaming: tail renders as plain text, header shows the spinner, Send morphs to Stop.
    chatState.status = "streaming";
    pushMessage("assistant", "**partial");
    await flush(3);
    expect(q('[part="streaming"]')!.textContent).toBe("**partial");
    expect(q('[part="busy"]')).not.toBeNull();
    expect(q('[part="composer-stop"]')).not.toBeNull();
    expect(q('[part="composer-send"]')).toBeNull();

    // Token growth repaints through the watcher.
    chatState.messages.at(-1)!.content += " more**";
    await flush(3);
    expect(q('[part="streaming"]')!.textContent).toBe("**partial more**");

    // Finalize: markdown parses, spinner clears.
    chatState.status = "idle";
    await flush(3);
    expect(q('[part="streaming"]')).toBeNull();
    expect(q('[part="md"] strong')!.textContent).toBe("partial more");
    expect(q('[part="busy"]')).toBeNull();
  });

  /* The loop attaches each result to its request's record after the tool runs. From the second call
     of a round on, the tail is an earlier call's `tool` reply rather than the request, so an effect
     that tracked only the tail left the chip pending until something else happened to repaint. */
  test("a result that lands behind its round's replies repaints the chip it belongs to", async () => {
    seedSettings({ "jx.ai.openaiKey": "sk-test" });
    chatState.messages.length = 0;
    pushMessage("user", "do both");
    pushMessage("assistant", "", {
      toolCalls: [
        { arguments: "{}", id: "c1", name: "first", result: null },
        { arguments: "{}", id: "c2", name: "second", result: null },
      ],
    });
    const request = chatState.messages.at(-1)!;
    request.toolCalls![0]!.result = { success: true, summary: "First done." };
    pushMessage("tool", JSON.stringify({ success: true, summary: "First done." }), {
      toolCallId: "c1",
    });
    await flush(3);
    const outcomes = () => nodes('[part="tool-chip"]').map((chip) => chip.dataset.outcome);
    expect(outcomes()).toEqual(["ok", "pending"]);

    // Nothing but the record moves: no message is pushed and the tail is unchanged.
    request.toolCalls![1]!.result = { error: "No node.", success: false };
    await flush(3);
    expect(outcomes()).toEqual(["ok", "failed"]);
  });

  test("a usage count repaints the header's token figure on its own", async () => {
    seedSettings({ "jx.ai.openaiKey": "sk-test" });
    chatState.messages.length = 0;
    chatState.tokenCount = 0;
    pushMessage("user", "hi");
    await flush(3);
    expect(q('[part="tokens"]')).toBeNull();

    chatState.tokenCount = 1234;
    await flush(3);
    expect(q('[part="tokens"]')).not.toBeNull();
    chatState.tokenCount = 0;
    await flush(3);
  });

  test("chat errors render with recovery advice", async () => {
    chatState.error = "429 rate limit";
    chatState.status = "error";
    await flush(3);
    expect(q('[part="error-card"]')!.textContent).toContain("429 rate limit");
    expect(q('[part="error-advice"]')!.textContent).toContain("rate limit");
    chatState.error = null;
    chatState.status = "idle";
    await flush(3);
  });

  test("composer sends flow into the assistant and Stop stops it", async () => {
    const ta = q<HTMLTextAreaElement>('[part="composer-input"]')!;
    setValue(ta, "add a hero section");
    key(ta, "Enter");
    await flush(3);
    expect(sendMessage).toHaveBeenCalledWith("add a hero section");
    expect(lastUserRow()).toBeDefined();

    chatState.status = "streaming";
    await flush(3);
    pointer(q('[part="composer-stop"]')!, "click");
    expect(stopMock).toHaveBeenCalledTimes(1);
    chatState.status = "idle";
    await flush(3);
  });

  test("history button opens the sessions view; rows open/delete sessions", async () => {
    sessionList = [
      { createdAt: 1, id: "s1", messageCount: 4, title: "First chat", updatedAt: 2 },
      { createdAt: 3, id: "s2", messageCount: 2, title: "Second chat", updatedAt: 4 },
    ];
    pointer(q('[data-command="assistant.history"]')!, "click");
    await flush(3);
    expect(q('[part="sessions"]')).not.toBeNull();
    expect(host.querySelectorAll('[part="session-row"]')).toHaveLength(2);
    expect(q('[part="session-title"]')!.textContent).toBe("First chat");

    // Deleting a session stays on the sessions view.
    pointer(host.querySelectorAll('[part="session-delete"]')[1]!, "click");
    await flush(3);
    expect(deleteSessionMock).toHaveBeenCalledWith("s2");
    expect(host.querySelectorAll('[part="session-row"]')).toHaveLength(1);

    // Opening a session returns to the chat view with its messages and title. The row is a BUTTON
    // Now, where the lit one was a `<div>` with a click handler and no role at all.
    pointer(q('[part="session-open"]')!, "click");
    await flush(3);
    expect(openSessionMock).toHaveBeenCalledWith("s1");
    expect(q('[part="messages"]')).not.toBeNull();
    expect(q('[part="row"][data-kind="user"]')!.textContent).toContain("restored from s1");
    expect(q('[part="title"]')!.textContent).toBe("First chat");
  });

  test("New Chat clears to a fresh unsaved chat from either view", async () => {
    pointer(q('[data-command="assistant.history"]')!, "click");
    await flush(3);
    pointer(q('[data-command="assistant.newChat"]')!, "click");
    await flush(3);
    expect(newChatMock).toHaveBeenCalledTimes(1);
    expect(q('[part="messages"]')).not.toBeNull();
    expect(q('[part="title"]')!.textContent).toBe("New chat");
  });

  test("the composer gear opens Preferences; the chat behind it is untouched", async () => {
    pointer(q('[part="composer-settings"]')!, "click");
    await flush(3);
    expect(d('[part="ai-creds-form"]')).not.toBeNull();
    // The chat behind the sheet never went anywhere — that is the whole point of the move.
    expect(q('[part="messages"]')).not.toBeNull();
    // The form shows what is stored, so there is nothing to Cancel until the reader changes it.
    expect(dialogButton("Cancel")).toBeUndefined();
    const endpoint = d<HTMLInputElement>('[part="endpoint"] [part="input"]')!;
    endpoint.value = "http://changed.test/v1";
    endpoint.dispatchEvent(new Event("input", { bubbles: true }));
    await flush(2);
    // Cancel puts the stored drafts back, takes itself away with the edit, and leaves the sheet up.
    pointer(dialogButton("Cancel")!, "click");
    await flush(3);
    expect(dialogButton("Cancel")).toBeUndefined();
    expect(d('[part="ai-creds-form"]')).not.toBeNull();
    await closeSettings();
    expect(d('[part="ai-creds-form"]')).toBeNull();
    expect(q('[part="messages"]')).not.toBeNull();
  });

  test("seedAssistantPrompt ignores blank prompts and sends real ones", async () => {
    sendMessage.mockClear();
    await seedAssistantPrompt("   ");
    expect(sendMessage).not.toHaveBeenCalled();

    await seedAssistantPrompt("build the project brief");
    expect(sendMessage).toHaveBeenCalledWith("build the project brief");
    await flush(3);
    expect(lastUserRow()!.textContent).toContain("build the project brief");

    // While streaming, seeds are dropped rather than queued.
    chatState.status = "streaming";
    sendMessage.mockClear();
    await seedAssistantPrompt("dropped");
    expect(sendMessage).not.toHaveBeenCalled();
    chatState.status = "idle";
    await flush(3);
  });

  test("sticks to the bottom while streaming unless the user scrolls up", async () => {
    const scroller = q('[part="messages"]')!;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 400 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 100 });

    pushMessage("assistant", "first");
    await flush(3);

    // User scrolls up → auto-follow disengages; new messages don't yank the view down.
    scroller.scrollTop = 100;
    scroller.dispatchEvent(new Event("scroll"));
    pushMessage("assistant", "while you were reading");
    await flush(3);
    expect(scroller.scrollTop).toBe(100);

    // Scrolling back near the bottom re-engages; the next render pins to the bottom.
    scroller.scrollTop = 380;
    scroller.dispatchEvent(new Event("scroll"));
    pushMessage("assistant", "caught up");
    await flush(3);
    expect(scroller.scrollTop).toBe(400);
  });

  test("keeps following when a card grows before the pinned scroll event lands", async () => {
    const scroller = q('[part="messages"]')!;
    let height = 400;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 100 });
    scroller.scrollTop = 300;
    scroller.dispatchEvent(new Event("scroll"));

    // The card's buttons lay out after the pin: same position, now well short of the end.
    height = 470;
    scroller.dispatchEvent(new Event("scroll"));
    pushMessage("assistant", "after the card");
    await flush(3);
    expect(scroller.scrollTop).toBe(470);
  });

  test("stops following on a downward scroll when not pinned since it was shown", async () => {
    const scroller = q('[part="messages"]')!;
    let height = 400;
    let shown = 100;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => shown });
    scroller.scrollTop = 300;
    scroller.dispatchEvent(new Event("scroll"));
    pushMessage("assistant", "pinned");
    await flush(3);

    shown = 0;
    height = 900;
    pushMessage("assistant", "while hidden");
    await flush(3);

    // Shown again, the reader scrolls down from the top and stops short of the end.
    shown = 100;
    scroller.scrollTop = 500;
    scroller.dispatchEvent(new Event("scroll"));
    pushMessage("assistant", "while you were reading");
    await flush(3);
    expect(scroller.scrollTop).toBe(500);
  });

  test("follows a card that grows after its row was pinned", async () => {
    const scroller = q('[part="messages"]')!;
    let height = 400;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 100 });
    const frames: FrameRequestCallback[] = [];
    const real = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (frame) => frames.push(frame);
    try {
      scroller.scrollTop = 400;
      scroller.dispatchEvent(new Event("scroll"));
      pushMessage("assistant", "a card");
      await flush(3);
      height = 520;
      for (const frame of frames.splice(0)) {
        frame(0);
      }
      expect(scroller.scrollTop).toBe(520);
    } finally {
      globalThis.requestAnimationFrame = real;
    }
  });

  test("renderAiPanel re-projects into the standing document rather than repainting it", async () => {
    /* The frame loop is gone: `chat-panel.ts` and the pending-prompt hand-off both call this, and
       what it does is recompute the projection. The document is the same one — its root node
       survives, which is the whole reason a streaming token cannot take the caret out of the
       composer. */
    const root = q('[part="assistant"]');
    expect(root).not.toBeNull();
    renderAiPanel();
    await flush(3);
    expect(q('[part="assistant"]')).toBe(root);
  });

  test("seedAssistantMessages stages a canned conversation and retires the notice", async () => {
    localStorage.clear();
    clearSeededSettings();
    chatState.messages.length = 0;
    await flush(3); // With no key the setup notice is back.
    expect(q('[part="setup"]')).not.toBeNull();

    seedAssistantMessages([
      {
        content:
          'Make the hero friendlier\n\n---- attached context ----\nPage: pages/index.md\nSelected element at ["children",0]: <h1>',
        role: "user",
      },
      {
        content: "Done — I softened the headline.",
        role: "assistant",
        toolCalls: [{ arguments: '{"path":["children",0]}', name: "set_text" }],
      },
    ]);
    await flush(3);
    // The inert demo key landed (localStorage only — no request fires)…
    expect(globalThis.localStorage.getItem("jx.ai.openaiKey")).toBe("sk-demo");
    expect(q('[part="setup"]')).toBeNull();
    // …and the canned transcript renders with context chips and tool chips.
    expect(q('[part="row"][data-kind="user"]')!.textContent).toContain("Make the hero friendlier");
    expect(q('[part="context-chip"]')!.textContent).toContain("Page: pages/index.md");
    expect(q('[part="row"][data-kind="assistant"]')!.textContent).toContain(
      "softened the headline",
    );
    expect(q('[part="tool-chip"]')!.textContent).toContain('set_text: ["children",0]');
  });
});

// ─── ai.md §3.2: Retry and Restore to here ───────────────────────────────────

const { fileTurn, resetAiWrites } = await import("../src/services/ai-writes");
const { problems, resetNotifications, toasts } = await import("../src/services/notify");
const { activeTab, closeAllTabs } = await import("../src/workspace/workspace");
const { mutateUpdateProperty, openBatchLane, transactDoc } = await import("../src/tabs/transact");
const { createTab, disposeTab } = await import("../src/tabs/tab");

/** File a ledger entry against a message id, the way the agent loop does. */
function ledger(id: string, writes: { disk: boolean; ok: boolean; path: string }[]) {
  fileTurn(
    id,
    writes.map((w) => ({ ...w, tool: "write_file" })),
  );
}

/** Run a turn the way the loop does: write `tab` inside the turn's batch lane and file its receipts. */
function assistantTurn(id: string, tab: Tab) {
  const actor = { id: "assistant:local:t1", kind: "assistant", turnId: "t1" } as const;
  const lane = openBatchLane(actor);
  transactDoc(tab, (t) => mutateUpdateProperty(t, [], "title", "assistant"), { actor });
  const writes = [{ disk: false, ok: true, path: tab.documentPath ?? "(untitled)", tool: "x" }];
  fileTurn(id, writes, lane.close());
}

/* The loop files its ledger in its `finally`. After a Stop mid-stream the turn's last reactive write
   (`cancelStream`) lands microtasks before that, so the coalesced projection has already drawn the
   reply by the time its changes are filed. */
describe("a turn's changes, filed as it settles", () => {
  test("a summary filed after the panel last repainted still appears", async () => {
    seedSettings({ "jx.ai.openaiKey": "sk-test" });
    resetAiWrites();
    chatState.messages.length = 0;
    chatState.error = null;
    chatState.status = "idle";
    sendMessage.mockImplementationOnce(async (text: string) => {
      pushMessage("user", text);
      pushMessage("assistant", "", {
        toolCalls: [
          { arguments: "{}", id: "c1", name: "edit", result: { success: true, summary: "Done." } },
        ],
      });
      const request = chatState.messages.at(-1)!;
      await flush(3);
      // Nothing reactive moves from here on: only the ledger.
      ledger(request.id, [{ disk: false, ok: true, path: "/pages/index.json" }]);
    });
    const ta = q<HTMLTextAreaElement>('[part="composer-input"]')!;
    setValue(ta, "edit it");
    key(ta, "Enter");
    await flush(8);
    expect(q('[part="changes-summary"]')?.textContent).toContain("Changed 1 file");
    resetAiWrites();
  });
});

function notices(): string[] {
  return [...toasts, ...problems].map((n) => n.message);
}

describe("retry", () => {
  test("the error row's Retry re-sends the last user message", async () => {
    chatState.messages.length = 0;
    chatState.error = "429 rate limit";
    chatState.status = "error";
    pushMessage("user", "make it blue");
    pushMessage("assistant", "");
    await flush(3);

    sendMessage.mockClear();
    pointer(q('[part="error-retry"]')!, "click");
    await flush(4);
    expect(sendMessage).toHaveBeenCalledWith("make it blue");
    chatState.error = null;
    chatState.status = "idle";
  });

  test("Retry with nothing to re-send does nothing", async () => {
    chatState.messages.length = 0;
    chatState.error = "boom";
    chatState.status = "error";
    await flush(3);
    sendMessage.mockClear();
    pointer(q('[part="error-retry"]')!, "click");
    await flush(4);
    // Nothing was sent, and there was nothing to send.
    expect(sendMessage.mock.calls).toEqual([]);
    chatState.error = null;
    chatState.status = "idle";
  });
});

describe("restore to here", () => {
  beforeEach(() => {
    resetAiWrites();
    resetNotifications();
    chatState.messages.length = 0;
    chatState.error = null;
    chatState.status = "idle";
  });

  test("a transactional turn restores through the tab's history, and offers Redo", async () => {
    pushMessage("assistant", "Done.");
    const { id } = chatState.messages.at(-1)!;
    const tab = activeTab.value!;
    expect(tab).toBeDefined();
    const before = tab.history.index;
    assistantTurn(id, tab);
    await flush(3);
    pointer(q('[part="changes-restore"]')!, "click");
    await flush(3);
    expect(notices()).toContain("Restored to before that turn.");
    expect(tab.history.index).toBe(before);
    expect(toasts.at(-1)!.action).toBe("edit.redo");
  });

  test("a turn restored in a tab that is not the active one offers no Redo", () => {
    pushMessage("assistant", "Done.");
    const { id } = chatState.messages.at(-1)!;
    const tab = createTab({
      document: { tagName: "div" },
      documentPath: "pages/other.json",
      id: "other",
    });
    assistantTurn(id, tab);
    handleRestore(id);
    expect(notices().at(-1)).toBe("Restored to before that turn.");
    expect(toasts.at(-1)!.action).toBeUndefined();
    disposeTab(tab);
  });

  test("a turn with no ledger left says so instead of restoring something else", async () => {
    pushMessage("assistant", "Done.");
    const { id } = chatState.messages.at(-1)!;
    ledger(id, [{ disk: false, ok: true, path: "pages/index.json" }]);
    await flush(3);
    resetAiWrites();
    pointer(q('[part="changes-restore"]')!, "click");
    await flush(3);
    expect(notices()).toContain("There is no longer a record of what that turn changed.");
  });

  test("a turn that touched disk offers no button, and refuses if called anyway", async () => {
    pushMessage("assistant", "Done.");
    const { id } = chatState.messages.at(-1)!;
    ledger(id, [{ disk: true, ok: true, path: "layouts/base.json" }]);
    await flush(3);
    /* Not rendered — but the ledger can be trimmed between a render and a click, so the handler
       guards again rather than trusting the renderer. */
    expect(q('[part="changes-restore"]')).toBeNull();
    handleRestore(id);
    const refusal = notices().at(-1);
    expect(refusal).toContain("layouts/base.json");
    expect(refusal).toContain("undo cannot reach");
  });

  test("a turn whose document was closed says so rather than restoring something else", () => {
    pushMessage("assistant", "Done.");
    const { id } = chatState.messages.at(-1)!;
    const tab = activeTab.value!;
    assistantTurn(id, tab);
    const path = tab.documentPath ?? "(untitled)";
    closeAllTabs();
    handleRestore(id);
    expect(notices().at(-1)).toBe(`Cannot restore: ${path} was closed after that turn.`);
  });
});

// ─── ai.md §3.0: the `Assistant:` command family ─────────────────────────────

const { shell } = await import("../src/shell");
const { inspectorTab } = await import("../src/panels/right-panel");
const { emptyContext, makeContext: ctxWith } = await import("../src/commands/context");

/** The record with this id, straight off the factory — the declaration, not the registry's copy. */
function record(id: string) {
  return assistantCommands().find((c) => c.id === id)!;
}

describe("the Assistant command family", () => {
  beforeEach(() => {
    resetNotifications();
    seedSettings({ "jx.ai.openaiKey": "sk-test" });
    chatState.messages.length = 0;
    chatState.error = null;
    chatState.status = "idle";
    shell.docks.right.collapsed = true;
    newChatMock.mockClear();
    stopMock.mockClear();
    sendMessage.mockClear();
  });

  test("six records, every one Assistant + application + palette", () => {
    /* Application by §13.2 — a record is filed by the level of the state it WRITES. The chat
       session outlives the open document and survives project close, and `attachSelection` is the
       case that proves it: it READS the canvas selection and writes a chip into the composer. */
    const all = assistantCommands();
    expect(all.map((c) => c.id)).toEqual([
      "assistant.focus",
      "assistant.newChat",
      "assistant.history",
      "assistant.attachSelection",
      "assistant.retry",
      "assistant.stop",
    ]);
    for (const command of all) {
      expect(command.category).toBe("Assistant");
      expect(command.level).toBe("application");
      expect(command.menus).toEqual(["palette"]);
      // The assistant does not get to end its own conversation: none of these is an agent tool.
      expect(command.aiTool).toBeUndefined();
    }
    // Every gated record says why in one sentence — the disabled tooltip, the palette subtitle and
    // The agent's refusal all read it. An ungated one has no refusal to explain.
    for (const command of all) {
      expect(Boolean(command.requires)).toBe(Boolean(command.when ?? command.enablement));
    }
  });

  test("revealAssistant opens the Inspector and selects its fourth tab", () => {
    revealAssistant();
    expect(shell.docks.right.collapsed).toBe(false);
    expect(inspectorTab()).toBe("assistant");
  });

  test("`assistant.focus` reveals, leaves the sessions view, and lands the caret", async () => {
    // Start on the sessions list, which has no composer to focus at all.
    await registry.run("assistant.history");
    await flush(3);
    expect(q('[part="sessions"]')).not.toBeNull();

    await registry.run("assistant.focus");
    await flush(4);
    expect(shell.docks.right.collapsed).toBe(false);
    const ta = q<HTMLTextAreaElement>('[part="composer-input"]')!;
    expect(ta).not.toBeNull();
    expect(document.activeElement).toBe(ta);
  });

  test("⌘⇧A is its chord, and its title is not `Show Assistant`", () => {
    /* `inspector.focus.assistant` is DOCUMENT-level and refuses with nothing open — the state the
       assistant is most wanted in — and `view.setAssistant` is `menus: ["never"]`. Neither puts a
       caret anywhere. A distinct title is required: two palette rows printing one sentence is the
       defect `tests/app-commands-composition.test.ts` refuses. */
    expect(record("assistant.focus").keybinding).toBe("mod+shift+a");
    expect(record("assistant.focus").title).toBe("Focus Composer");
  });

  test("`assistant.newChat` and `assistant.history` reveal before they act", async () => {
    await registry.run("assistant.newChat");
    await flush(3);
    expect(newChatMock).toHaveBeenCalledTimes(1);
    expect(inspectorTab()).toBe("assistant");
    expect(q('[part="messages"]')).not.toBeNull();

    shell.docks.right.collapsed = true;
    await registry.run("assistant.history");
    await flush(3);
    expect(shell.docks.right.collapsed).toBe(false);
    expect(q('[part="sessions"]')).not.toBeNull();
    await registry.run("assistant.newChat");
    await flush(3);
  });

  test("`assistant.attachSelection` attaches the canvas selection as a chip", async () => {
    const tab = resetWorkspaceWithTab();
    tab.session.selection = [["children", 0]];
    selectionCount = 1;
    expect(registry.isEnabled("assistant.attachSelection")).toBe(true);

    await registry.run("assistant.attachSelection");
    await flush(4);
    const chip = q('[part="composer-chip"]')!;
    expect(chip.textContent).toContain("<p>");
    // The chip is the attach menu's own, so a send carries the same delimiter block.
    expect(chip.getAttribute("title")).toContain('Selected element at ["children",0]');
  });

  test("an attached element quotes the text its children spell", async () => {
    const tab = resetWorkspaceWithTab({
      children: [
        { children: ["Meet ", { children: ["the"], tagName: "em" }, " Team"], tagName: "h1" },
      ],
      tagName: "div",
    });
    tab.session.selection = [["children", 0]];
    selectionCount = 1;

    await registry.run("assistant.attachSelection");
    await flush(4);

    expect(q('[part="composer-chip"]')!.getAttribute("title")).toContain('<h1> "Meet the Team"');
  });

  test("with nothing selected it is refused, and refuses again if called anyway", async () => {
    resetWorkspaceWithTab();
    selectionCount = 0;
    expect(registry.isEnabled("assistant.attachSelection")).toBe(false);
    expect(registry.refusalMessage("assistant.attachSelection")).toContain(
      "an element selected on the canvas",
    );
    // `when` is asked of a snapshot; the selection can go away before the run. A silent no-op
    // Would look exactly like a chip that had landed.
    /* SAFETY: `record()` returns the stored `AnyCommand`, whose args are erased to `never`;
       assistant.attachSelection declares no `args`, so the registry hands its `run` undefined too. */
    void record("assistant.attachSelection").run(emptyContext(), undefined as never);
    expect(notices().at(-1)).toBe("Nothing is selected to attach.");
  });

  test("`assistant.retry` needs a provider and an idle turn — and then re-sends", async () => {
    expect(record("assistant.retry").enablement!(ctxWith({ ai: { configured: false } }))).toBe(
      false,
    );
    expect(
      record("assistant.retry").enablement!(ctxWith({ ai: { configured: true, streaming: true } })),
    ).toBe(false);

    chatState.error = "429 rate limit";
    chatState.status = "error";
    pushMessage("user", "make it blue");
    pushMessage("assistant", "");
    await flush(3);
    await registry.run("assistant.retry");
    await flush(4);
    expect(sendMessage).toHaveBeenCalledWith("make it blue");
    chatState.error = null;
    chatState.status = "idle";
  });

  /* The chat's status belongs to the token stream and reads idle while a round's tools run. The
     turn is still in flight, so Stop stays on offer and a second send starts nothing (D2). */
  test("a turn's tools keep Stop on offer, and a send is refused until the turn ends", async () => {
    seedSettings({ "jx.ai.openaiKey": "sk-test" });
    chatState.status = "idle";
    liveTurn.active = true;
    await flush(3);
    expect(q('[part="composer-stop"]')).not.toBeNull();
    expect(registry.isEnabled("assistant.stop")).toBe(true);
    expect(registry.isEnabled("assistant.retry")).toBe(false);

    sendMessage.mockClear();
    const ta = q<HTMLTextAreaElement>('[part="composer-input"]')!;
    setValue(ta, "another thing");
    key(ta, "Enter");
    await flush(3);
    expect(sendMessage).not.toHaveBeenCalled();

    liveTurn.active = false;
    await flush(3);
    expect(q('[part="composer-send"]')).not.toBeNull();
    expect(registry.isEnabled("assistant.stop")).toBe(false);
  });

  test("`assistant.stop` is live only while a turn is in flight", async () => {
    // `ctx.ai.streaming` had ZERO readers and no producer: `live-context.ts` declared the probe
    // Optional and `studio.ts` never passed one, so this predicate would have been false forever.
    expect(isAssistantStreaming()).toBe(false);
    expect(registry.isEnabled("assistant.stop")).toBe(false);
    expect(registry.refusalMessage("assistant.stop")).toContain("a turn in flight");

    chatState.status = "streaming";
    expect(isAssistantStreaming()).toBe(true);
    expect(registry.isEnabled("assistant.stop")).toBe(true);
    await registry.run("assistant.stop");
    expect(stopMock).toHaveBeenCalledTimes(1);
    chatState.status = "idle";
    await flush(3);
  });
});

describe("a turn waiting on the author's leave to run a call", () => {
  /* A disk write that replaces a file is put to the author before it runs (ai.md §3.11), and the
     call's own chip is the card that asks. */
  async function raiseApproval() {
    pushMessage("assistant", "", {
      toolCalls: [{ arguments: '{"path":"pages/about.json"}', id: "w1", name: "write_file" }],
    });
    liveTurn.active = true;
    if (interactions.strategy.mode !== "inline") {
      throw new Error("Studio's strategy waits within the turn");
    }
    const settled = interactions.strategy.resolve(
      {
        kind: "approval",
        reason: "not-undoable",
        summary: 'Replace "pages/about.json"?',
        title: "Write a file",
        tool: "write_file",
      },
      { callId: "w1", signal: new AbortController().signal },
    );
    await flush(3);
    return { settled };
  }

  beforeEach(() => {
    resetAsk(interactions);
    liveTurn.active = false;
    chatState.messages.length = 0;
  });

  test("the call's chip asks, with three answers and no way to leave it to the assistant", async () => {
    const { settled } = await raiseApproval();
    expect(q('[part="ask-question"]')!.textContent!.trim()).toBe('Replace "pages/about.json"?');
    expect(q('[part="ask-context"]')!.textContent).toContain("cannot be undone");
    const labels = [...host.querySelectorAll('[part="ask-option"]')].map((option) =>
      option.textContent!.trim(),
    );
    expect(labels).toEqual(["Allow", "Allow for this chat", "Decline"]);
    expect(q('[part="ask-skip"]')).toBeNull();

    resetAsk(interactions);
    expect(await settled).toEqual({ approved: false, kind: "approval" });
  });

  test("pressing Allow lets the call run", async () => {
    const { settled } = await raiseApproval();
    const [allow] = host.querySelectorAll('[part="ask-option"]');
    pointer(allow!, "click");
    await flush(3);
    expect(await settled).toEqual({ approved: true, kind: "approval" });
    // The card is gone with the question: the chip is a chip again.
    expect(q('[part="ask-option"]')).toBeNull();
  });
});

describe("a turn suspended on a question", () => {
  /** Put a question on screen the way the tool does, and settle the panel's rAF render. */
  async function raiseQuestion(options: string[] = []) {
    pushMessage("assistant", "", {
      toolCalls: [
        {
          arguments: JSON.stringify({ options, question: "Which pages matter?" }),
          id: "q1",
          name: "ask_user",
        },
      ],
    });
    // A question is put by a turn that is still running.
    liveTurn.active = true;
    /* Wrapped, NOT returned bare: `await raiseQuestion()` would unwrap a returned promise and
       wait for the answer this helper exists to set up. */
    const settled = askUser({ context: "", id: "q1", options, question: "Which pages matter?" });
    await flush(3);
    return { settled };
  }

  beforeEach(() => {
    resetAsk(interactions);
    liveTurn.active = false;
    chatState.messages.length = 0;
    sendMessage.mockClear();
  });

  test("the composer becomes the answer field", async () => {
    const { settled } = await raiseQuestion();
    expect(isAssistantWaiting()).toBe(true);
    expect(q('[part="composer-input"]')!.getAttribute("placeholder")).toContain(
      "Answer the assistant",
    );
    expect(q('[part="ask-question"]')!.textContent!.trim()).toBe("Which pages matter?");

    answerAsk("done", interactions);
    await settled;
    await flush(3);
    expect(q('[part="composer-input"]')!.getAttribute("placeholder")).toContain(
      "Ask the assistant",
    );
  });

  test("a send answers the question instead of opening a new turn", async () => {
    /* The answer must NOT become a user message: `toMessagesArray` serialises verbatim and a
       provider requires the `tool` reply to follow its `tool_calls` request. */
    const { settled } = await raiseQuestion();
    const composer = q('[part="composer-input"]');
    if (!(composer instanceof HTMLTextAreaElement)) {
      throw new TypeError("the composer is not a textarea");
    }
    setValue(composer, "the pricing page only");
    key(q('[part="composer-input"]')!, "Enter");
    await flush(3);

    /* The BODY, because the composer's attach chips ride along on an answer exactly as they do
       on a message — this file is one ordered scenario and an earlier test attached one. What is
       under test is where the text went, not what else was stapled to it. */
    const { answer, skipped } = await settled;
    expect(splitAttachedContext(answer!).body).toBe("the pricing page only");
    expect(skipped).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(pendingAsk(interactions)).toBeNull();
  });

  test("an option button answers it", async () => {
    const { settled } = await raiseQuestion(["All of them", "Just the marketing pages"]);
    const option = [...host.querySelectorAll('[part="ask-option"]')].at(1);
    if (!option) {
      throw new Error("the question offers no second option");
    }
    pointer(option, "click");
    await flush(3);
    expect(await settled).toEqual({ answer: "Just the marketing pages", skipped: false });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  test("You decide settles it as skipped", async () => {
    const { settled } = await raiseQuestion();
    pointer(q('[part="ask-skip"]')!, "click");
    await flush(3);
    expect(await settled).toEqual({ answer: null, skipped: true });
  });

  test("`assistant.stop` is enabled while a turn waits on a question", async () => {
    /* A suspended turn moves no tokens, so the chat's status reads idle, but it is still the turn,
       and it is exactly the one a reader who does not want to answer needs to end. */
    const { settled } = await raiseQuestion();
    expect(chatState.status).toBe("idle");
    expect(isAssistantStreaming()).toBe(true);
    expect(registry.isEnabled("assistant.stop")).toBe(true);

    interactions.cancel();
    expect(await settled).toEqual({ answer: null, skipped: false });
    liveTurn.active = false; // The loop ends once its question is settled.
    await flush(3);
    expect(registry.isEnabled("assistant.stop")).toBe(false);
  });
});

describe("the New Project Import hand-off", () => {
  const BRIEF = {
    aiComponents: true,
    breakpoints: { count: 3, mode: "limit" as const, rounding: "nearest" as const },
    depth: 1,
    directory: "/home/dev/Sites/example",
    maxPages: 20,
    minFidelity: 25,
    model: "o3-import",
    name: "Example",
    prompt: "Modernise the typography",
    url: "https://example.com/",
    verify: false,
  };

  test("the turn reads as the user's own brief, with the parameters attached", () => {
    /* The attach-context convention, because message content is the only channel the streaming
       payload carries — and because the reader should see what they asked for rather than a form
       submission. */
    const turn = buildImportTurn(BRIEF);
    const { body, contextLines } = splitAttachedContext(turn);
    expect(body).toBe("Modernise the typography");
    const context = contextLines.join(" ");
    expect(context).toContain("url: https://example.com/");
    expect(context).toContain("destination: /home/dev/Sites/example");
    expect(context).toContain("Call import_site with the url");
  });

  test("the breakpoint policy is a sentence the model can act on, in all three shapes", () => {
    /* A JSON blob in an attached-context line is a thing the model has to parse before it can
       decide anything; the wizard already made the decision, so the line says what it decided. */
    const line = (breakpoints: ImportBrief["breakpoints"]) =>
      splitAttachedContext(buildImportTurn({ ...BRIEF, breakpoints })).contextLines.join(" ");

    expect(line({ count: 4, mode: "limit", rounding: "down" })).toContain(
      "breakpoints: keep 4, evenly spaced (rounding down)",
    );
    expect(line({ mode: "explicit", rounding: "up", widths: [640, 1024] })).toContain(
      "breakpoints: 640, 1024 (rounding up)",
    );
    expect(line({ mode: "all" })).toContain("breakpoints: keep every one the site declares");
    // A policy that names neither a count nor a rounding still reads as a decision, not a gap.
    expect(line({ mode: "limit" })).toContain("keep 3, evenly spaced (rounding nearest)");
    expect(line({ mode: "explicit" })).toContain("breakpoints:  (rounding nearest)");
  });

  test("an empty brief still says what to do", () => {
    // The prompt field is optional; "import it" is a complete instruction on its own.
    const { body } = splitAttachedContext(buildImportTurn({ ...BRIEF, prompt: "   " }));
    expect(body).toContain("Import https://example.com/");
  });

  test("starts a fresh chat and sends the turn", async () => {
    pushMessage("user", "a conversation about the previous project");
    newChatMock.mockClear();
    sendMessage.mockClear();

    await revealImportHandoff(BRIEF);
    await flush(3);

    /* A fresh chat, deliberately: an import is the start of a project, and another project's
       document context in front of the model on its first decision is the wrong context. */
    expect(newChatMock).toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0]![0]).toContain("Modernise the typography");
    // It does NOT store the brief — the form that gathered it did, so `import_site` can read the
    // Destination whether or not this hand-off is what started the run.
    expect(sendMessage.mock.calls[0]![0]).toContain("/home/dev/Sites/example");
  });

  /* New Chat stops the running turn, but its loop unwinds afterwards, and the window holds one turn
     until it has. The hand-off waits for it rather than being refused and lost. */
  test("waits for a turn New Chat stopped to end, then sends the import", async () => {
    liveTurn.active = true;
    newChatMock.mockClear();
    sendMessage.mockClear();

    const handing = revealImportHandoff(BRIEF);
    await flush(3);
    expect(newChatMock).toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();

    endLiveTurn();
    await handing;
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0]![0]).toContain("Modernise the typography");
  });
});

// ─── The document's own behaviours ───────────────────────────────────────────

describe("the assistant as a mounted document", () => {
  beforeEach(async () => {
    seedSettings({ "jx.ai.openaiKey": "sk-test" });
    chatState.messages.length = 0;
    chatState.error = null;
    chatState.status = "idle";
    sendMessage.mockClear();
    await flush(3);
  });

  test("Enter sends and Shift+Enter opens a line — the one key a composer owns", async () => {
    const ta = q<HTMLTextAreaElement>('[part="composer-input"]')!;
    setValue(ta, "two lines");
    key(ta, "Enter", { shiftKey: true });
    await flush(2);
    expect(sendMessage).not.toHaveBeenCalled();
    // The draft is still there for the newline the reader just took.
    expect(ta.value).toBe("two lines");

    key(ta, "Enter");
    await flush(3);
    expect(sendMessage).toHaveBeenCalledWith("two lines");
    expect(ta.value).toBe("");
  });

  test("a streaming token never reaches the composer, so it cannot take the caret", async () => {
    /* The whole reason the lit panel needed a frame loop that bypassed the focus guard. A
       document's bindings re-run per property and skip a write equal to what is there, so the
       transcript moves and the field does not. */
    const ta = q<HTMLTextAreaElement>('[part="composer-input"]')!;
    ta.focus();
    setValue(ta, "half a thought");
    await flush(2);

    chatState.status = "streaming";
    pushMessage("assistant", "one");
    await flush(3);
    for (const token of [" two", " three", " four"]) {
      chatState.messages.at(-1)!.content += token;
      await flush(2);
    }
    expect(q('[part="streaming"]')!.textContent).toBe("one two three four");
    // Same node, same value, same caret.
    expect(q('[part="composer-input"]')).toBe(ta);
    expect(ta.value).toBe("half a thought");
    expect(document.activeElement).toBe(ta);

    chatState.status = "idle";
    setValue(ta, "");
    await flush(3);
  });

  test("the transcript is keyed on the message id: a token reconciles, it does not rebuild", async () => {
    pushMessage("user", "first");
    chatState.status = "streaming";
    pushMessage("assistant", "grow");
    await flush(3);
    const rows = nodes('[part="row"]');
    expect(rows).toHaveLength(2);

    chatState.messages.at(-1)!.content += "ing";
    await flush(3);
    const after = nodes('[part="row"]');
    expect(after[0]).toBe(rows[0]);
    expect(after[1]).toBe(rows[1]);
    chatState.status = "idle";
    await flush(3);
  });

  test("model output lands in the island, sanitized, and a script never does", async () => {
    pushMessage("assistant", "Use **bold** text\n\n<script>steal()</script>");
    await flush(3);
    const island = q('[part="md"]')!;
    expect(island.querySelector("strong")!.textContent).toBe("bold");
    expect(island.querySelector("script")).toBeNull();
  });

  test("an island already on screen is re-filled when its message changes under it", async () => {
    /* `onNodeCreated` fires once, and a finalized turn is normally immutable — but a tool round
       can append to an assistant message the transcript is already showing, and an island that
       only ever filled itself on creation would keep the older half of the reply forever. */
    pushMessage("assistant", "First half.");
    await flush(3);
    const island = q('[part="md"]')!;
    expect(island.textContent).toContain("First half.");

    chatState.messages.at(-1)!.content = "First half. Second half.";
    pushMessage("user", "nudge");
    await flush(3);
    // The same node, holding the whole reply.
    expect(q('[part="md"]')).toBe(island);
    expect(island.textContent).toContain("Second half.");
  });

  test("a kit button is a kit button: its own control, its own name, its own glyph", async () => {
    /* The label a projected command carries is a SPAN CHILD, never `textContent` on the element —
       a kit control renders its own template into its light DOM, and writing text onto the host
       replaces it with a bare text node that has no button, no glyph and no accessible name. */
    const newChat = q('[data-command="assistant.newChat"]')!;
    expect(newChat.localName).toBe("jx-action-button");
    const control = newChat.querySelector('[part="control"]')!;
    expect(control).not.toBeNull();
    expect(control.getAttribute("aria-label")).toBe("New Chat");
    expect(newChat.querySelector("jx-icon")).not.toBeNull();

    // An enabled button's hint is the tip it renders, read through the control's own description.
    const settings = q('[part="composer-settings"]')!;
    expect(hintOf(settings)).toBe("API key & endpoint");
    expect(settings.querySelector('[part="control"]')!.hasAttribute("title")).toBe(false);
  });

  test("the transcript is a labelled log a keyboard can reach", async () => {
    /* A scrollable region a pointer can reach and a keyboard cannot is one a keyboard reader
       cannot read at all. */
    const scroller = q('[part="messages"]')!;
    expect(scroller.getAttribute("role")).toBe("log");
    expect(scroller.getAttribute("aria-label")).toBe("Conversation");
    expect(scroller.getAttribute("tabindex")).toBe("0");
  });

  test("a composer chip can be dropped from the row it is drawn in", async () => {
    const tab = resetWorkspaceWithTab();
    tab.session.selection = [["children", 0]];
    selectionCount = 1;
    await registry.run("assistant.attachSelection");
    await flush(4);
    expect(q('[part="composer-chip"]')).not.toBeNull();

    pointer(q('[part="composer-chip-remove"]')!, "click");
    await flush(3);
    expect(q('[part="composer-chip"]')).toBeNull();
    selectionCount = 0;
  });
});

const { beginImportRun, recordImportProgress, resetImportRuns } =
  await import("../src/services/import-run");

describe("an import reports under the chip that started it", () => {
  beforeEach(async () => {
    seedSettings({ "jx.ai.openaiKey": "sk-test" });
    resetImportRuns();
    chatState.messages.length = 0;
    chatState.status = "idle";
    await flush(3);
  });

  test("the run's own log is drawn under the chip, and it is a log a keyboard can read", async () => {
    /* An import takes minutes and says a line at a time. It used to report into the New Project
       modal, which meant a successful run destroyed its own account of what it did at the moment it
       handed off. */
    pushMessage("assistant", "", {
      toolCalls: [{ arguments: '{"url":"https://example.com"}', id: "run1", name: "import_site" }],
    });
    beginImportRun("run1", { directory: "/home/dev/Sites/example", url: "https://example.com" });
    recordImportProgress("run1", { message: "Launching browser…", phase: "launch" });
    recordImportProgress("run1", { message: "Crawled 3 pages", phase: "crawl" });
    await flush(4);

    const panel = q('[part="import"]')!;
    expect(panel).not.toBeNull();
    // A running import is open: the reader should not have to ask for the thing they are waiting on.
    expect(panel.hasAttribute("open")).toBe(true);
    expect(q('[part="import-message"]')!.textContent).toContain("Crawled 3 pages");
    expect(nodes('[part="import-log-line"]')).toHaveLength(2);
    expect(q('[part="import-count"]')!.textContent).toBe("2");
    const log = q('[part="import-log"]')!;
    expect(log.getAttribute("role")).toBe("log");
    expect(log.getAttribute("tabindex")).toBe("0");
    // A run still in flight says so with a spinner rather than a percentage nobody can compute.
    expect(q('[part="import-spinner"]')).not.toBeNull();

    resetImportRuns();
    chatState.messages.length = 0;
    await flush(3);
  });
});
