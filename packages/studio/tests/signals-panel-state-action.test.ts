/**
 * An extension's state class in the Data panel: an entry of one is named rather than sourced, so it
 * gets its settings form from the manifest's descriptor, and the class's `$studio.stateAction` puts
 * one button on it that runs the action against the saved entry (specs/extensions.md §10).
 */
import { drawSignals, editorFor, openEntry, press, settle } from "./signals-panel-fixture";
import { installMockPlatform, resetStudioState } from "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setExtensions } from "../src/format/format-host";
import { pluginSchemaCache } from "../src/services/code-services";
import type { StateActionAnswer } from "../src/types";

const DESCRIPTOR = "/ext/email/SendEmail.class.json";

/** The email extension as the backend describes it: a message class with an action. */
function emailExtension(): void {
  setExtensions([
    {
      classes: [
        {
          name: "SendEmail",
          path: DESCRIPTOR,
          state: true,
          stateAction: { icon: "paper-plane-tilt", label: "Send test", post: "/_jx/email/send" },
        },
        { name: "EmailConnection", path: "/ext/email/EmailConnection.class.json", state: true },
      ],
      contributions: [],
      name: "@jxsuite/email",
      specifier: "@jxsuite/email",
    },
  ]);
}

/** What a mount answers next, and the requests it was sent. */
let answer: Promise<StateActionAnswer>;
let asked: [string, string][];

beforeEach(() => {
  resetStudioState();
  asked = [];
  answer = Promise.resolve({
    body: { message: "Written to .jx/outbox/1.eml", ok: true },
    status: 202,
  });
  installMockPlatform({
    stateAction: async (post, entry) => {
      asked.push([post, entry]);
      return answer;
    },
  });
  emailExtension();
  pluginSchemaCache.set(`${DESCRIPTOR}::SendEmail`, {
    properties: { subject: { type: "string" } },
  });
});

afterEach(() => {
  setExtensions([]);
  pluginSchemaCache.clear();
});

describe("an entry of an extension's state class", () => {
  test("is named, not sourced, and draws the settings form its descriptor describes", async () => {
    const { panel } = await drawSignals(
      { lead: { $prototype: "SendEmail", subject: "Hi" } },
      { documentPath: "pages/contact.json" },
    );
    const editor = await openEntry(panel, "lead");
    expect(editor.querySelector('[data-prop="Source"]')).toBeNull();
    expect(editor.querySelector('[part="slot-host"][data-slot="schema"]')).not.toBeNull();
  });

  test("its action runs against the saved entry, and the panel says what came of it", async () => {
    const { panel } = await drawSignals(
      { lead: { $prototype: "SendEmail" } },
      { documentPath: "pages/contact.json" },
    );
    const editor = await openEntry(panel, "lead");
    const button = editor.querySelector('[part="bar-button"][data-action="run"]');
    expect(button?.querySelector('[part="control"]')?.getAttribute("aria-label")).toBe("Send test");

    await press(button);
    await settle();
    expect(asked).toEqual([["/_jx/email/send", "pages/contact.json#/state/lead"]]);
    expect(editorFor(panel, "lead").textContent).toContain("Written to .jx/outbox/1.eml");

    // A refusal is said in the mount's own words.
    answer = Promise.resolve({ body: { error: "Only the dev server sends a test" }, status: 400 });
    await press(editorFor(panel, "lead").querySelector('[part="bar-button"][data-action="run"]'));
    await settle();
    expect(editorFor(panel, "lead").textContent).toContain("Only the dev server sends a test");
  });

  test("a class with no action, or a document never saved, gets no button", async () => {
    const saved = await drawSignals(
      { mail: { $prototype: "EmailConnection" } },
      { documentPath: "pages/contact.json" },
    );
    const connection = await openEntry(saved.panel, "mail");
    expect(connection.querySelector('[part="bar-button"][data-action="run"]')).toBeNull();

    const unsaved = await drawSignals({ lead: { $prototype: "SendEmail" } });
    const message = await openEntry(unsaved.panel, "lead");
    expect(message.querySelector('[part="bar-button"][data-action="run"]')).toBeNull();
  });
});
