/**
 * Worker.test.ts — the /_jx/email mount (extensions.md §13.3): what a send request may do, both
 * transports, the guards, the rate limit, the dev outbox, and the env and bindings it asks for.
 */

import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostEnvironment, MountHandler } from "@jxsuite/schema/format-registry";
import { isJsonObject } from "@jxsuite/schema/guards";
import { serverActions } from "@jxsuite/schema/server-actions";
import type { JsonObject } from "@jxsuite/schema/types";
import { Email, resetRateLimit } from "../src/Email.class.jxn";

const ROOT = mkdtempSync(join(tmpdir(), "jx-email-outbox-"));

const entries = {
  "pages/api.json#/state/mail": {
    $prototype: "EmailConnection",
    accountIdEnv: "CF_ACCOUNT",
    apiTokenEnv: "CF_EMAIL_TOKEN",
    from: { email: "site@example.com", name: "Site" },
    transport: "api",
  },
  "pages/api.json#/state/notify": {
    $prototype: "SendEmail",
    connection: { $ref: "#/state/mail" },
    subject: "Ping",
    text: "Ping",
    to: "owner@example.com",
  },
  "pages/broken.json#/state/bad": { $prototype: "SendEmail", connection: "mail" },
  "pages/contact.json#/state/confirm": {
    $prototype: "SendEmail",
    connection: { $ref: "#/state/mail" },
    fields: { email: { format: "email", required: true } },
    guard: { honeypot: "website", turnstile: true },
    subject: "Thanks",
    text: "We got it",
    to: "${args.email}",
  },
  "pages/contact.json#/state/lead": {
    $prototype: "SendEmail",
    connection: { $ref: "#/state/mail" },
    fields: { email: { format: "email", required: true }, name: {} },
    replyTo: "${args.email}",
    subject: "Lead from ${args.name}",
    text: "${args.name} wrote",
    to: "owner@example.com",
  },
  "pages/contact.json#/state/receipt": {
    $prototype: "SendEmail",
    connection: { $ref: "#/state/mail" },
    fields: { email: { format: "email", required: true }, orderId: {} },
    serverOnly: true,
    subject: "Order ${args.orderId}",
    text: "Paid",
    to: "${args.email}",
  },
  "pages/contact.json#/state/orphan": {
    $prototype: "SendEmail",
    connection: { $ref: "#/state/nothing" },
    subject: "s",
    text: "t",
    to: "owner@example.com",
  },
  "pages/odd.json#/state/mail": { $prototype: "EmailConnection", from: "nobody" },
  "pages/odd.json#/state/oddSend": {
    $prototype: "SendEmail",
    connection: { $ref: "#/state/mail" },
    subject: "s",
    text: "t",
    to: "owner@example.com",
  },
  "project.json#/state/mail": {
    $prototype: "EmailConnection",
    from: "site@example.com",
    transport: "binding",
  },
} satisfies Record<string, JsonObject>;

/** What a stand-in `send_email` binding was asked to send. */
const sent: JsonObject[] = [];
const binding = {
  send: async (message: JsonObject) => {
    sent.push(message);
    return { messageId: "m1" };
  },
};

let handler: MountHandler;
let errors: ReturnType<typeof spyOn>;
const realFetch = globalThis.fetch;

/** What the stand-in `fetch` was sent: where, with which token, and the body. */
interface SentToApi {
  url: string;
  authorization: string | null;
  body: string;
}

/** A host environment as a test gives it: variables, and the stand-in binding. */
type TestEnv = Readonly<Record<string, string | typeof binding>>;

/** A test environment as the host's. */
function hostEnv(env: TestEnv): HostEnvironment {
  /* SAFETY: a real host's environment holds bindings beside strings; the mount reads each member
     as unknown, so a stand-in binding is a faithful environment. */
  return env as HostEnvironment;
}

/** Post a send request, with `env` as the host's environment. */
async function post(entry: string, args: JsonObject, env: TestEnv = {}, type = "application/json") {
  const request = new Request("http://site.test/_jx/email/send", {
    body: JSON.stringify({ args, entry }),
    headers: { "Content-Type": type },
    method: "POST",
  });
  /* SAFETY: a real host's environment holds bindings beside strings; the mount reads each member
     as unknown, so a stand-in binding is a faithful environment. */
  const response = await handler(request, env as HostEnvironment);
  return { body: await response.json(), status: response.status };
}

/** Post a test send of `entry`, with `env` as the host's environment. */
async function postTest(entry: string, env: TestEnv = {}) {
  const request = new Request("http://site.test/_jx/email/send", {
    body: JSON.stringify({ entry, test: true }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  // SAFETY: as in `post`.
  const response = await handler(request, env as HostEnvironment);
  return { body: await response.json(), status: response.status };
}

/** The status a send request is answered with. */
async function statusOf(entry: string, args: JsonObject, env: TestEnv = {}, type?: string) {
  const { status } = await post(entry, args, env, type);
  return status;
}

/** Route `fetch` to `answer` for the rest of the test. */
function fetchAnswers(answer: (url: string, init?: RequestInit) => Response) {
  globalThis.fetch = Object.assign(
    async (url: string | URL | Request, init?: RequestInit) => answer(String(url), init),
    { preconnect: realFetch.preconnect },
  );
}

beforeEach(async () => {
  handler = await Email.mount({ basePath: "/_jx/email", connectors: {}, entries, sections: {} });
  sent.length = 0;
  resetRateLimit();
  errors = spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  globalThis.fetch = realFetch;
  errors.mockRestore();
});

afterAll(() => {
  rmSync(ROOT, { force: true, recursive: true });
});

describe("actions for other mounts", () => {
  /** The context a mount published its actions on. */
  async function published() {
    const ctx = {};
    await Email.mount({ basePath: "/_jx/email", connectors: {}, entries, sections: {} }, ctx);
    return serverActions(ctx);
  }

  test("each SendEmail is published under its key, and sends what the caller fills", async () => {
    const actions = await published();
    const keys = Object.keys(actions);
    expect(keys).toContain("pages/contact.json#/state/receipt");
    expect(keys).not.toContain("project.json#/state/mail");
    const receipt = actions["pages/contact.json#/state/receipt"];
    await receipt?.({ email: "buyer@example.com", orderId: "O1" }, hostEnv({ EMAIL: binding }));
    expect(sent).toEqual([
      {
        from: "site@example.com",
        subject: "Order O1",
        text: "Paid",
        to: ["buyer@example.com"],
      },
    ]);
  });

  test("an action refuses fields its message's rules refuse, as a send request does", async () => {
    const actions = await published();
    const receipt = actions["pages/contact.json#/state/receipt"];
    await expect(receipt?.({ email: "nope" }, {})).rejects.toThrow();
  });

  test("an action with no credentials writes to the dev outbox, and fails in a worker", async () => {
    const actions = await published();
    const notify = actions["pages/api.json#/state/notify"];
    await notify?.({}, { JX_PROJECT_ROOT: ROOT });
    expect(readdirSync(join(ROOT, ".jx", "outbox")).length).toBeGreaterThan(0);
    await expect(notify?.({}, {})).rejects.toThrow("has no credentials in this environment");
  });

  test("a visitor's request cannot send a server-only message, though a test send can", async () => {
    const answer = await post("pages/contact.json#/state/receipt", { email: "a@b.co" });
    expect(answer).toEqual({
      body: { error: 'No SendEmail entry "pages/contact.json#/state/receipt" a visitor may send' },
      status: 404,
    });
    const tried = await postTest("pages/contact.json#/state/receipt", { JX_PROJECT_ROOT: ROOT });
    expect(tried.status).toBe(202);
  });
});

describe("routing", () => {
  test("answers only POST <basePath>/send", async () => {
    const other = await handler(new Request("http://site.test/_jx/email/other"), {});
    expect(other.status).toBe(404);
    const get = await handler(new Request("http://site.test/_jx/email/send"), {});
    expect([get.status, get.headers.get("Allow")]).toEqual([405, "POST"]);
  });

  test("a mount with no entries answers that the entry does not exist", async () => {
    handler = await Email.mount({ basePath: "/_jx/email", connectors: {}, sections: {} });
    expect(await post("pages/contact.json#/state/lead", {})).toEqual({
      body: { error: 'No SendEmail entry "pages/contact.json#/state/lead"' },
      status: 404,
    });
  });
});

describe("what a request may do", () => {
  test("a body that is not JSON, or names no entry, is refused", async () => {
    expect(await statusOf("x", {}, {}, "text/plain")).toBe(400);
    const request = new Request("http://site.test/_jx/email/send", {
      body: "{",
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const answer = await handler(request, {});
    expect(answer.status).toBe(400);
  });

  test("an entry that is not a SendEmail is not found", async () => {
    expect(await statusOf("project.json#/state/mail", {})).toBe(404);
    expect(await statusOf("pages/none.json#/state/nothing", {})).toBe(404);
    expect(await statusOf("not a key", {})).toBe(404);
  });

  test("a broken entry or connection is a 500 with a fixed sentence, and its cause is logged", async () => {
    for (const key of [
      "pages/broken.json#/state/bad",
      "pages/contact.json#/state/orphan",
      "pages/odd.json#/state/oddSend",
    ]) {
      expect(await post(key, {})).toEqual({
        body: { error: "The message could not be sent" },
        status: 500,
      });
    }
    expect(errors).toHaveBeenCalledTimes(3);
  });

  test("a field that breaks its rule is a 400 naming it", async () => {
    expect(
      await post("pages/contact.json#/state/lead", { email: "nope" }, { EMAIL: binding }),
    ).toEqual({ body: { error: '"email" is not an email address' }, status: 400 });
  });
});

describe("the binding transport", () => {
  test("sends through the binding the project's connection names, inherited by the page", async () => {
    const answer = await post(
      "pages/contact.json#/state/lead",
      { email: "ann@example.com", name: "Ann", other: "ignored" },
      { EMAIL: binding },
    );
    expect(answer).toEqual({ body: { ok: true }, status: 200 });
    expect(sent).toEqual([
      {
        from: "site@example.com",
        replyTo: "ann@example.com",
        subject: "Lead from Ann",
        text: "Ann wrote",
        to: ["owner@example.com"],
      },
    ]);
  });

  test("with no binding and no project root, the send fails", async () => {
    expect(await statusOf("pages/contact.json#/state/lead", { email: "a@b.co" })).toBe(500);
  });

  test("in the dev server, with no binding, the message goes to the outbox", async () => {
    const answer = await post(
      "pages/contact.json#/state/lead",
      { email: "a@b.co", name: "Ann" },
      { JX_PROJECT_ROOT: ROOT },
    );
    expect(answer.status).toBe(202);
    const { body } = answer;
    const path = isJsonObject(body) ? String(body.outbox) : "";
    expect(path).toMatch(/^\.jx\/outbox\/.+\.eml$/u);
    expect(existsSync(join(ROOT, path))).toBe(true);
    expect(readFileSync(join(ROOT, path), "utf8")).toContain("Subject: Lead from Ann");
  });
});

describe("a test send", () => {
  test("only the dev server answers one", async () => {
    const answer = await postTest("pages/contact.json#/state/lead", { EMAIL: binding });
    expect(answer.status).toBe(400);
    expect(sent).toEqual([]);
  });

  test("sends the message with each field filled to pass its rule", async () => {
    const answer = await postTest("pages/contact.json#/state/lead", {
      EMAIL: binding,
      JX_PROJECT_ROOT: ROOT,
    });
    expect(answer).toEqual({
      body: { message: "Sent to owner@example.com", ok: true },
      status: 200,
    });
    expect(sent).toEqual([
      {
        from: "site@example.com",
        replyTo: "test@example.com",
        subject: "Lead from Test name",
        text: "Test name wrote",
        to: ["owner@example.com"],
      },
    ]);
  });

  test("a message to the visitor goes to the outbox, its guard not asked", async () => {
    const answer = await postTest("pages/contact.json#/state/confirm", {
      EMAIL: binding,
      JX_PROJECT_ROOT: ROOT,
    });
    expect(answer.status).toBe(202);
    expect(sent).toEqual([]);
    const { body } = answer;
    const path = isJsonObject(body) ? String(body.outbox) : "";
    expect(readFileSync(join(ROOT, path), "utf8")).toContain("To: test@example.com");
    expect(isJsonObject(body) && body.message).toBe(`Written to ${path}`);
  });
});

describe("the REST transport", () => {
  test("posts the message with the account and token the env names", async () => {
    const call: SentToApi = { authorization: null, body: "", url: "" };
    fetchAnswers((url, init) => {
      call.authorization = new Headers(init?.headers).get("Authorization");
      call.body = String(init?.body);
      call.url = url;
      return Response.json({ success: true });
    });
    const env = { CF_ACCOUNT: "acc", CF_EMAIL_TOKEN: "tok" };
    expect(await statusOf("pages/api.json#/state/notify", {}, env)).toBe(200);
    expect(call.url).toBe("https://api.cloudflare.com/client/v4/accounts/acc/email/sending/send");
    expect(call.authorization).toBe("Bearer tok");
    expect(JSON.parse(call.body)).toEqual({
      from: { address: "site@example.com", name: "Site" },
      subject: "Ping",
      text: "Ping",
      to: ["owner@example.com"],
    });
  });

  test("a refusal from the API is a 500, and its answer is logged", async () => {
    fetchAnswers(() => new Response("denied", { status: 403 }));
    const env = { CF_ACCOUNT: "acc", CF_EMAIL_TOKEN: "tok" };
    expect(await statusOf("pages/api.json#/state/notify", {}, env)).toBe(500);
    expect(String(errors.mock.calls[0]?.[0])).toContain("Email Sending answered 403: denied");
  });

  test("with no credentials, the dev server writes the outbox", async () => {
    const answer = await post("pages/api.json#/state/notify", {}, { JX_PROJECT_ROOT: ROOT });
    expect(answer.status).toBe(202);
  });
});

describe("a recipient the visitor chooses", () => {
  const key = "pages/contact.json#/state/confirm";

  test("a filled honeypot is answered as sent, and nothing is sent", async () => {
    const answer = await post(key, { email: "a@b.co", website: "spam" }, { EMAIL: binding });
    expect(answer).toEqual({ body: { ok: true }, status: 200 });
    expect(sent).toEqual([]);
  });

  test("Turnstile must pass", async () => {
    let verified: string | undefined;
    fetchAnswers((_url, init) => {
      verified = String(init?.body);
      return Response.json({ success: verified.includes("response=good") });
    });
    const env = { EMAIL: binding, TURNSTILE_SECRET_KEY: "secret" };
    expect(await statusOf(key, { "cf-turnstile-response": "bad", email: "a@b.co" }, env)).toBe(403);
    expect(await statusOf(key, { email: "a@b.co" }, env)).toBe(403);
    expect(await statusOf(key, { "cf-turnstile-response": "good", email: "a@b.co" }, {})).toBe(403);
    expect(await statusOf(key, { "cf-turnstile-response": "good", email: "a@b.co" }, env)).toBe(
      200,
    );
    expect(verified).toContain("secret=secret");
  });

  test("one address is sent to at most three times in ten minutes per isolate", async () => {
    fetchAnswers(() => Response.json({ success: true }));
    const env = { EMAIL: binding, TURNSTILE_SECRET_KEY: "secret" };
    const args = { "cf-turnstile-response": "ok", email: "a@b.co" };
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      statuses.push(await statusOf(key, args, env));
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
  });
});

describe("env and bindings", () => {
  test("names each REST connection's variables, and Turnstile's secret when a message uses it", () => {
    expect(Email.env(entries)).toEqual([
      { description: "Cloudflare account that sends email", name: "CF_ACCOUNT" },
      {
        description: "API token with Email Sending permission",
        name: "CF_EMAIL_TOKEN",
        secret: true,
      },
      { description: "Turnstile secret key", name: "TURNSTILE_SECRET_KEY", secret: true },
    ]);
    expect(Email.env({})).toEqual([]);
  });

  test("asks wrangler for each binding connection's send_email binding", () => {
    expect(Email.bindings(entries)).toEqual({ send_email: [{ name: "EMAIL" }] });
    expect(Email.bindings({})).toEqual({});
  });
});
