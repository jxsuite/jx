/**
 * The Logic tab and an extension's handler classes (`$studio.handler`, specs/extensions.md §10): an
 * entry of one is bindable wherever a handler is, a bound one shows its own settings under the
 * binding so it is edited where it is bound, and the class's quick action creates one from the
 * selected form and binds it in one step.
 */
import { flush, installMockPlatform, pointer, resetWorkspaceWithTab } from "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { activeTab } from "../src/workspace/workspace";
import { bindLogicPanelHost } from "../src/panels/events-panel";
import { setExtensions } from "../src/format/format-host";
import { pluginSchemaCache } from "../src/services/code-services";
import { resetSchemaForms } from "../src/ui/schema-form";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { JxMutableNode, JxPath } from "@jxsuite/schema/types";

/** Where the message class's descriptor is said to live; its schema is seeded under it. */
const MESSAGE_CLASS = "/node_modules/@jxsuite/email/src/SendEmail.class.json";

/** A contact form, a message bound to it, and a plain function beside them. */
function contactPage(): JxMutableNode {
  return {
    children: [
      {
        children: [
          { attributes: { name: "name", required: true }, tagName: "input" },
          { attributes: { name: "email", required: "", type: "email" }, tagName: "input" },
          { attributes: { maxlength: "500", name: "message" }, tagName: "textarea" },
          { attributes: { name: "go", type: "submit" }, tagName: "input" },
          { attributes: { name: "" }, tagName: "input" },
          { children: [{ attributes: { name: "topic" }, tagName: "select" }], tagName: "label" },
          "loose text",
        ],
        tagName: "form",
      },
      { onclick: { $ref: "#/state/track" }, tagName: "button" },
      { onsubmit: { $ref: "#/state/lead" }, tagName: "form" },
    ],
    state: {
      lead: { $prototype: "SendEmail", subject: "Hello" },
      track: { $prototype: "Function", body: "", parameters: [] },
    },
    tagName: "div",
  };
}

let host: HTMLElement | null = null;

async function logic(doc: JxMutableNode, selection: JxPath): Promise<HTMLElement> {
  const tab = resetWorkspaceWithTab(doc);
  tab.session.selection = [selection];
  tab.documentPath = "pages/contact.json";
  host = document.createElement("div");
  document.body.append(host);
  bindLogicPanelHost(host);
  await flush(8);
  return host;
}

beforeEach(() => {
  installMockPlatform();
  setExtensions([
    {
      classes: [
        {
          handler: { event: "submit", label: "Send email…" },
          name: "SendEmail",
          path: MESSAGE_CLASS,
          state: true,
          stateDefaults: { fields: {}, subject: "", timing: "client" },
        },
        { name: "EmailConnection", path: "/ext/email/EmailConnection.class.json", state: true },
      ],
      contributions: [],
      name: "@jxsuite/email",
      specifier: "@jxsuite/email",
    },
  ]);
  pluginSchemaCache.set(`${MESSAGE_CLASS}::SendEmail`, {
    properties: { subject: { type: "string" } },
  });
});

afterEach(() => {
  bindLogicPanelHost(null);
  host?.remove();
  host = null;
  setExtensions([]);
  pluginSchemaCache.clear();
  resetSchemaForms();
});

describe("a handler class's quick action", () => {
  test("is offered on a form, and not on an element that does not submit", async () => {
    const onForm = await logic(contactPage(), ["children", 0]);
    expect(onForm.querySelector('[part="handler-action"]')?.textContent).toContain("Send email…");
    bindLogicPanelHost(null);
    host?.remove();

    const onButton = await logic(contactPage(), ["children", 1]);
    expect(onButton.querySelector('[part="handler-action"]')).toBeNull();
  });

  test("creates an entry from the form's fields and binds it to submit, in one step", async () => {
    const root = await logic(contactPage(), ["children", 0]);
    const action = root.querySelector('[part="handler-action"]');
    pointer(action!.querySelector('[part="control"]') ?? action!, "click");
    await flush(6);

    const doc = activeTab.value!.doc.document;
    expect(doc.state?.["$sendEmail"]).toEqual({
      $prototype: "SendEmail",
      fields: {
        email: { format: "email", required: true },
        message: { maxLength: 500 },
        name: { required: true },
        topic: {},
      },
      subject: "",
      timing: "client",
    });
    const [form] = Array.isArray(doc.children) ? doc.children : [];
    expect(isJsonObject(form) && form.onsubmit).toEqual({ $ref: "#/state/$sendEmail" });
  });
});

test("a quick action whose class went away before the click does nothing", async () => {
  const root = await logic(contactPage(), ["children", 0]);
  setExtensions([]);
  const action = root.querySelector('[part="handler-action"]');
  pointer(action!.querySelector('[part="control"]') ?? action!, "click");
  await flush(6);
  expect(activeTab.value!.doc.document.state?.["$sendEmail"]).toBeUndefined();
});

describe("a handler bound by name", () => {
  test("an entry of a handler class is offered, and its settings are drawn under the binding", async () => {
    const root = await logic(contactPage(), ["children", 2]);
    const binding = root.querySelector('[data-event="onsubmit"][part="binding"]')!;
    const labels = [...binding.querySelectorAll('[part="option"] [part="text"]')].map(
      (o) => o.textContent,
    );
    expect(labels).toEqual(expect.arrayContaining(["lead", "track"]));
    const entryHost = binding.querySelector('[part="entry-host"]');
    expect(entryHost?.children.length).toBeGreaterThan(0);
  });

  test("a form not yet fetched is asked for once, and drawn when it arrives", async () => {
    pluginSchemaCache.clear();
    let asked = 0;
    installMockPlatform({
      fetchPluginSchema: async () => {
        asked += 1;
        return { properties: { subject: { type: "string" } } };
      },
    });
    const root = await logic(contactPage(), ["children", 2]);
    await flush(8);
    expect(asked).toBe(1);
    const entryHost = root.querySelector('[data-event="onsubmit"] [part="entry-host"]');
    expect(entryHost?.children.length).toBeGreaterThan(0);
  });

  test("a plain function draws nothing there", async () => {
    const root = await logic(contactPage(), ["children", 1]);
    const entryHost = root.querySelector('[data-event="onclick"] [part="entry-host"]');
    expect(entryHost).not.toBeNull();
    expect(entryHost?.children.length).toBe(0);
  });
});
