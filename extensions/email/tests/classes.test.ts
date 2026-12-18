/**
 * Classes.test.ts — SendEmail and EmailConnection compile away (extensions.md §8.3): a message to a
 * handler naming its entry by key, a connection to an empty value, and each refuses an entry the
 * mount would (§13.3).
 */

import { describe, expect, test } from "bun:test";
import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";
import { EmailConnection, SEND_PATH, SendEmail, entryKey } from "../src/classes";

const message: JsonObject = {
  connection: { $ref: "#/state/mail" },
  fields: { name: {} },
  subject: "Hi ${args.name}",
  text: "Hello",
  to: "owner@example.com",
};
const context = {
  key: "sendLead",
  root: "/site",
  route: { sourcePath: "/site/pages/contact.json" },
};

/** What the lowered handler did, and what it was answered. */
interface Run {
  url: string;
  init: RequestInit | undefined;
  events: CustomEvent[];
  resets: number;
  result: SendDetail | undefined;
}

/** What the lowered handler resolves to and announces. */
interface SendDetail {
  ok: boolean;
  status: number;
  error: string | undefined;
}

/** The event the lowered handler reads: it stops the default, and finds the form from the target. */
interface LoweredEvent {
  preventDefault: () => void;
  target: object;
}

/** A form as the handler reads it: a tag name, `reset` and `dispatchEvent`. */
function fakeForm(run: Run) {
  return {
    dispatchEvent: (event: CustomEvent) => run.events.push(event) > 0,
    reset: () => {
      run.resets += 1;
    },
    tagName: "FORM",
  };
}

/** Run a lowered body against a stand-in fetch answering `status` with `body`. */
async function runLowered(
  def: JsonObject,
  status: number,
  body: string,
  onField = false,
): Promise<Run> {
  const run: Run = { events: [], init: undefined, resets: 0, result: undefined, url: "" };
  const form = fakeForm(run);
  const fetchStandIn = async (url: string, init?: RequestInit) => {
    run.url = url;
    run.init = init;
    return new Response(body, { status });
  };
  // A FormData stand-in: the fields the form holds, as entries.
  const FormDataStandIn = function FormDataStandIn() {
    return [["name", "Ann"]];
  };
  const loweredBody = def.body;
  if (!isString(loweredBody)) {
    throw new TypeError("a lowered body was expected");
  }
  // SAFETY: the lowered body is a function body over `event`; the other parameters shadow the
  // globals it reads, so the run touches nothing real.
  const handler = new Function("event", "fetch", "FormData", loweredBody) as (
    event: LoweredEvent,
    fetchImpl: typeof fetchStandIn,
    formData: typeof FormDataStandIn,
  ) => Promise<SendDetail>;
  const target = onField ? { form, tagName: "BUTTON" } : form;
  run.result = await handler({ preventDefault: () => {}, target }, fetchStandIn, FormDataStandIn);
  return run;
}

describe("SendEmail.lower", () => {
  test("posts the form's fields under the entry's key, then resets the form and says so", async () => {
    const lowered = SendEmail.lower(message, context);
    expect(lowered.$prototype).toBe("Function");
    expect(lowered.parameters).toEqual(["event"]);
    expect(lowered.timing).toBe("client");
    const run = await runLowered(lowered, 200, JSON.stringify({ ok: true }));
    expect(run.url).toBe(SEND_PATH);
    expect(JSON.parse(String(run.init?.body))).toEqual({
      args: { name: "Ann" },
      entry: "pages/contact.json#/state/sendLead",
    });
    expect(run.resets).toBe(1);
    expect(run.events.map((event) => [event.type, event.detail])).toEqual([
      ["jx-email-sent", { error: undefined, ok: true, status: 200 }],
    ]);
  });

  test("a refusal is announced with its reason, and the form keeps what was typed", async () => {
    const run = await runLowered(SendEmail.lower(message, context), 400, "not json", true);
    expect(run.resets).toBe(0);
    expect(run.events.map((event) => [event.type, event.detail])).toEqual([
      ["jx-email-failed", { error: undefined, ok: false, status: 400 }],
    ]);
    expect(run.result).toEqual({ error: undefined, ok: false, status: 400 });
  });

  test("fails the build on a message the mount would refuse", () => {
    expect(() => SendEmail.lower({ ...message, to: "${args.name}" }, context)).toThrow(
      'a recipient read from a field needs a "guard"',
    );
  });

  test("in Studio's canvas, the handler stops the submit and says why", () => {
    const events: Event[] = [];
    let prevented = false;
    const target = new EventTarget();
    target.addEventListener("jx-email-failed", (event) => events.push(event));
    const event = new Event("submit", { cancelable: true });
    Object.defineProperty(event, "target", { value: target });
    Object.defineProperty(event, "preventDefault", { value: () => (prevented = true) });
    new SendEmail(message).value(event);
    expect(prevented).toBe(true);
    expect(events).toHaveLength(1);
    new SendEmail(message).value();
  });
});

describe("entryKey", () => {
  test("is the document's path under the root, with forward slashes", () => {
    expect(
      entryKey({
        key: "a",
        root: "C:/site/",
        route: { sourcePath: String.raw`C:\site\pages\x.json` },
      }),
    ).toBe("pages/x.json#/state/a");
  });

  test("refuses a context that does not say where the entry is", () => {
    expect(() => entryKey({ root: "/site" })).toThrow("did not say which document");
    expect(() => entryKey({ ...context, route: { sourcePath: "/elsewhere/x.json" } })).toThrow(
      "is not inside the project",
    );
    expect(() => SendEmail.lower(message)).toThrow("did not say which document");
  });
});

describe("EmailConnection.lower", () => {
  test("compiles away to an empty value", () => {
    expect(EmailConnection.lower({ from: "site@example.com" })).toEqual({ default: null });
    expect(new EmailConnection({ from: "site@example.com" }).value).toBeNull();
  });

  test("fails the build on a connection the mount could not send through", () => {
    expect(() => EmailConnection.lower({ from: "nobody" })).toThrow('"from" must be an address');
  });
});
