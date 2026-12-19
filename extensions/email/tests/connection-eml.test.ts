/** Connection-eml.test.ts — what an EmailConnection entry may say, and a message as an .eml file. */

import { describe, expect, test } from "bun:test";
import { parseConnection } from "../src/EmailConnection.class.jxn";
import { toEml } from "../src/Email.class.jxn";

describe("parseConnection", () => {
  test("a binding connection, with the default binding name", () => {
    expect(parseConnection({ from: "site@example.com" })).toEqual({
      binding: "EMAIL",
      from: { email: "site@example.com" },
      transport: "binding",
    });
    expect(
      parseConnection({ binding: "MAIL", from: { email: "s@example.com", name: "Site" } }),
    ).toEqual({
      binding: "MAIL",
      from: { email: "s@example.com", name: "Site" },
      transport: "binding",
    });
  });

  test("an API connection names its variables", () => {
    expect(
      parseConnection({
        accountIdEnv: "CF_ACCOUNT",
        apiTokenEnv: "CF_EMAIL_TOKEN",
        from: { email: "s@example.com", name: "" },
        transport: "api",
      }),
    ).toEqual({
      accountIdEnv: "CF_ACCOUNT",
      apiTokenEnv: "CF_EMAIL_TOKEN",
      from: { email: "s@example.com" },
      transport: "api",
    });
  });

  test("names every problem with an entry", () => {
    expect(
      parseConnection({ accountIdEnv: "not a name", from: "nobody", transport: "api" }),
    ).toEqual([
      '"from" must be an address, or { "email", "name" }',
      '"accountIdEnv" must name an env variable',
      '"apiTokenEnv" must name an env variable',
    ]);
    expect(parseConnection({ from: { email: 3 }, transport: "smtp" })).toEqual([
      '"from" must be an address, or { "email", "name" }',
      '"transport" is "binding" or "api"',
    ]);
    expect(parseConnection({ binding: "a-b", from: "s@example.com" })).toEqual([
      '"binding" must be a binding name',
    ]);
  });
});

describe("toEml", () => {
  const date = new Date("2026-12-18T10:00:00Z");
  /** A base64 body line, decoded. */
  const decoded = (text: string) => new TextDecoder().decode(Uint8Array.fromBase64(text));

  test("a plain message, with every header it has", () => {
    const eml = toEml(
      {
        bcc: ["b@example.com"],
        cc: ["c@example.com"],
        from: { email: "s@example.com", name: "Site" },
        replyTo: "r@example.com",
        subject: "Hello",
        text: "Hi",
        to: ["t@example.com", "u@example.com"],
      },
      date,
    );
    const [head = "", body = ""] = eml.split("\r\n\r\n");
    expect(head.split("\r\n")).toEqual([
      "Date: Fri, 18 Dec 2026 10:00:00 +0000",
      'From: "Site" <s@example.com>',
      "To: t@example.com, u@example.com",
      "Cc: c@example.com",
      "Bcc: b@example.com",
      "Reply-To: r@example.com",
      "Subject: Hello",
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
    ]);
    expect(decoded(body.trim())).toBe("Hi");
  });

  test("a subject or name that is not ASCII is an encoded word", () => {
    const eml = toEml(
      {
        bcc: [],
        cc: [],
        from: { email: "s@example.com", name: "Zoë" },
        subject: "Grüße",
        to: ["t@example.com"],
      },
      date,
    );
    // '"Zoë"' as UTF-8, in base64.
    expect(eml).toContain("From: =?UTF-8?B?Ilpvw6si?= <s@example.com>");
    expect(eml).toContain("Subject: =?UTF-8?B?R3LDvMOfZQ==?=");
    expect(eml).toContain("Content-Type: text/plain");
  });

  test("an HTML-only message, and one with both parts", () => {
    const base = {
      bcc: [],
      cc: [],
      from: { email: "s@example.com" },
      subject: "S",
      to: ["t@example.com"],
    };
    expect(toEml({ ...base, html: "<p>x</p>" }, date)).toContain("Content-Type: text/html");
    const both = toEml({ ...base, html: "<p>x</p>", text: "x".repeat(100) }, date);
    const boundary = /boundary="([^"]+)"/u.exec(both)?.[1] ?? "";
    expect(both.split(`--${boundary}`)).toHaveLength(4);
    expect(both).toContain("Content-Type: text/plain");
    expect(both).toContain("Content-Type: text/html");
    expect(both.split("\r\n").every((line) => line.length <= 78)).toBe(true);
  });
});
