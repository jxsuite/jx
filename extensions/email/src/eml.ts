/**
 * Eml — a message as an RFC 5322 file, for the dev server's outbox.
 *
 * A header value that is not ASCII is an RFC 2047 encoded word, and each body part is UTF-8 in
 * base64, so no line of the file is longer than 78 characters. With both `text` and `html` the body
 * is `multipart/alternative` (RFC 2046 §5.1.4), plain text first.
 *
 * @docs framework/site/email
 */

import type { OutgoingMessage } from "./message.ts";

const NEWLINE = "\r\n";

/** Text as UTF-8 in base64, with the platform's own `btoa`, so a worker needs no `Buffer`. */
function base64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary);
}

/** A header value, as an encoded word when it is not printable ASCII. */
function headerText(value: string): string {
  return /^[\u0020-\u007E]*$/u.test(value) ? value : `=?UTF-8?B?${base64(value)}?=`;
}

/** An address with its display name, as a header writes it. */
function mailbox(email: string, name?: string): string {
  return name === undefined ? email : `${headerText(JSON.stringify(name))} <${email}>`;
}

/** UTF-8 base64, in lines of 76. */
function base64Lines(text: string): string {
  return (base64(text).match(/.{1,76}/gu) ?? [""]).join(NEWLINE);
}

/** One body part's headers and content. */
function part(type: "plain" | "html", text: string): string {
  return [
    `Content-Type: text/${type}; charset=utf-8`,
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(text),
  ].join(NEWLINE);
}

/**
 * The message as an `.eml` file.
 *
 * @param {OutgoingMessage} message
 * @param {Date} date - When it was written
 * @returns {string}
 */
export function toEml(message: OutgoingMessage, date: Date): string {
  const headers = [
    `Date: ${date.toUTCString().replace("GMT", "+0000")}`,
    `From: ${mailbox(message.from.email, message.from.name)}`,
    `To: ${message.to.join(", ")}`,
    ...(message.cc.length > 0 ? [`Cc: ${message.cc.join(", ")}`] : []),
    ...(message.bcc.length > 0 ? [`Bcc: ${message.bcc.join(", ")}`] : []),
    ...(message.replyTo === undefined ? [] : [`Reply-To: ${message.replyTo}`]),
    `Subject: ${headerText(message.subject)}`,
    "MIME-Version: 1.0",
  ];
  const { html, text } = message;
  if (html !== undefined && text !== undefined) {
    const boundary = `jx-${crypto.randomUUID()}`;
    return [
      ...headers,
      // Folded (RFC 5322 §2.2.3): the boundary would take the line past 78 characters.
      "Content-Type: multipart/alternative;",
      ` boundary="${boundary}"`,
      "",
      `--${boundary}`,
      part("plain", text),
      `--${boundary}`,
      part("html", html),
      `--${boundary}--`,
      "",
    ].join(NEWLINE);
  }
  const body = html === undefined ? part("plain", text ?? "") : part("html", html);
  return [...headers, body, ""].join(NEWLINE);
}
