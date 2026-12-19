/**
 * Message.test.ts — what a SendEmail entry may say, and how a request's fields fill it
 * (extensions.md §13.3).
 */

import { describe, expect, test } from "bun:test";
import type { JsonObject } from "@jxsuite/schema/types";
import {
  MessageError,
  checkArguments,
  choosesRecipient,
  escapeHtml,
  parseMessage,
  renderMessage,
  sampleArguments,
} from "../src/SendEmail.class.jxn";
import type { MessageEntry } from "../src/SendEmail.class.jxn";

const lead: JsonObject = {
  connection: { $ref: "#/state/mail" },
  fields: { email: { format: "email", required: true }, message: { maxLength: 20 }, name: {} },
  html: "<p>${args.name} says ${args.message}</p>",
  replyTo: "${args.email}",
  subject: "Lead from ${args.name}",
  text: "${args.name}: ${args.message}",
  to: "owner@example.com",
};

/** Parse an entry the test knows is valid. */
function parsed(entry: JsonObject): MessageEntry {
  const message = parseMessage(entry);
  if (Array.isArray(message)) {
    throw new TypeError(message.join("; "));
  }
  return message;
}

/** The status a throwing call refuses with. */
function refusal(run: () => void): number {
  try {
    run();
  } catch (error) {
    return error instanceof MessageError ? error.status : -1;
  }
  return 0;
}

describe("parseMessage", () => {
  test("reads a valid entry, with its fields' rules and an unguarded reply-to", () => {
    const message = parsed(lead);
    expect(message.connection).toBe("mail");
    expect(message.to).toEqual(["owner@example.com"]);
    expect(message.fields.get("email")).toEqual({ email: true, maxLength: 5000, required: true });
    expect(message.fields.get("message")).toEqual({ email: false, maxLength: 20, required: false });
    expect(message.guard).toEqual({ turnstile: false });
    expect(message.replyTo).toBe("${args.email}");
  });

  test("names every problem with an entry", () => {
    expect(
      parseMessage({
        connection: "mail",
        fields: [],
        replyTo: 3,
        to: [1],
        text: "${state.x} ${args.y}",
      }),
    ).toEqual([
      '"connection" must be { "$ref": "#/state/<name>" }',
      '"subject" is required',
      '"to" is required, and every recipient is a string',
      '"replyTo" must be a string',
      '"fields" must be an object of field rules',
      '"${state.x}" is not a template a message reads: use "${args.<field>}"',
      '"${args.y}" reads a field "fields" does not declare',
    ]);
    expect(parseMessage({ connection: { $ref: "#/state/m" }, subject: "s", to: "a@b.co" })).toEqual(
      ['give "text", "html" or both'],
    );
  });

  test("a recipient read from a field needs a guard", () => {
    const visitor = { ...lead, cc: ["${args.email}"] };
    expect(parseMessage(visitor)).toEqual([
      'a recipient read from a field needs a "guard" (a "honeypot" field or "turnstile": true)',
    ]);
    expect(parsed({ ...visitor, guard: { honeypot: "website" } }).guard).toEqual({
      honeypot: "website",
      turnstile: false,
    });
    expect(parsed({ ...visitor, guard: { honeypot: "", turnstile: true } }).guard).toEqual({
      turnstile: true,
    });
    expect(choosesRecipient(parsed({ ...visitor, guard: { turnstile: true } }))).toBe(true);
    const serverOnly = parsed({ ...visitor, serverOnly: true });
    expect([serverOnly.serverOnly, serverOnly.guard]).toEqual([true, { turnstile: false }]);
    expect(parsed(lead).serverOnly).toBe(false);
    expect(choosesRecipient(parsed(lead))).toBe(false);
  });
});

describe("checkArguments", () => {
  const message = parsed(lead);

  test("keeps the declared fields, trimmed, and drops any other", () => {
    const args = checkArguments(message, {
      email: " a@b.co ",
      extra: "dropped",
      message: 42,
      name: null,
    });
    expect([...args]).toEqual([
      ["email", "a@b.co"],
      ["message", "42"],
      ["name", ""],
    ]);
  });

  test("refuses a value that breaks its field's rule", () => {
    expect(refusal(() => checkArguments(message, {}))).toBe(400);
    expect(refusal(() => checkArguments(message, { email: "nope" }))).toBe(400);
    expect(
      refusal(() => checkArguments(message, { email: "a@b.co", message: "x".repeat(21) })),
    ).toBe(400);
  });
});

describe("renderMessage", () => {
  const from = { email: "site@example.com" };
  const fill = (entry: JsonObject, sent: JsonObject) => {
    const message = parsed(entry);
    return renderMessage(message, checkArguments(message, sent), from);
  };

  test("fills each template, escaping a value only where HTML lands", () => {
    expect(fill(lead, { email: "a@b.co", message: "<hi>", name: "Ann & Co" })).toEqual({
      bcc: [],
      cc: [],
      from,
      html: "<p>Ann &amp; Co says &lt;hi&gt;</p>",
      replyTo: "a@b.co",
      subject: "Lead from Ann & Co",
      text: "Ann & Co: <hi>",
      to: ["owner@example.com"],
    });
  });

  test("an empty reply-to and an empty recipient are left out", () => {
    const { html: _html, ...plain } = lead;
    const entry = { ...plain, fields: { email: {} }, subject: "s", text: "t" };
    const message = fill({ ...entry, cc: "${args.email}", guard: { turnstile: true } }, {});
    expect(message.cc).toEqual([]);
    expect(message.replyTo).toBeUndefined();
  });

  test("refuses a line break in a header and an address that is not one", () => {
    expect(refusal(() => fill(lead, { email: "a@b.co", name: "x\r\nBcc: z@z.co" }))).toBe(400);
    const visitor = { ...lead, guard: { turnstile: true }, to: "${args.name}" };
    expect(refusal(() => fill(visitor, { email: "a@b.co", name: "not an address" }))).toBe(400);
  });

  test("refuses a message that ends with no recipient", () => {
    const visitor = { ...lead, guard: { turnstile: true }, to: ["${args.name}"] };
    expect(refusal(() => fill(visitor, { email: "a@b.co" }))).toBe(400);
  });
});

describe("sampleArguments", () => {
  test("fills each field so that it passes its rule", () => {
    const fields = {
      code: { maxLength: 3 },
      email: { format: "email", required: true },
      message: { maxLength: 20 },
      name: {},
    };
    const message = parsed({ ...lead, fields });
    const args = sampleArguments(message);
    expect(args).toEqual({
      code: "Tes",
      email: "test@example.com",
      message: "Test message",
      name: "Test name",
    });
    expect(refusal(() => checkArguments(message, args))).toBe(0);
  });
});

describe("escapeHtml", () => {
  test("escapes every character that could leave text or an attribute", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
    );
  });
});
