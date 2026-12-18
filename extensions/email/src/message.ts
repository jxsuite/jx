/**
 * Message — what a `SendEmail` entry says, checked and filled in (extensions.md §13.3).
 *
 * An entry fixes the message at build: sender (through its connection), recipients, subject and
 * body. A visitor's request supplies only the `fields` the entry declares, and each lands in the
 * message through a `${args.name}` template: HTML-escaped in `html`, refused when it would put a
 * line break in a header. A recipient read from a field needs a `guard`, which {@link parseMessage}
 * enforces, so the build fails through `lower` before the mount ever sees such an entry.
 *
 * @docs framework/site/email
 */

import { isJsonObject, isNumber, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";

/** One declared field: what a visitor's request may send under its name. */
export interface FieldRule {
  /** The request must carry a non-empty value. */
  required: boolean;
  /** At most this many characters. */
  maxLength: number;
  /** The value must be one address. */
  email: boolean;
}

/** What protects an entry whose recipient a visitor chooses. */
export interface Guard {
  /** A field a person leaves empty and a form-filling bot does not: a filled one is dropped. */
  honeypot?: string;
  /** Verify the request's `cf-turnstile-response` with Turnstile. */
  turnstile: boolean;
}

/** A `SendEmail` entry, checked. */
export interface MessageEntry {
  /** The name of the `EmailConnection` entry, from `{ "$ref": "#/state/<name>" }`. */
  connection: string;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo?: string;
  subject: string;
  text?: string;
  html?: string;
  fields: Map<string, FieldRule>;
  guard: Guard;
  /**
   * Sent only by another mount's action, such as a payment's confirmation (extensions.md §11,
   * §13.3), never by a visitor's request: its fields come from the server, so a recipient read from
   * one needs no guard.
   */
  serverOnly: boolean;
}

/** A message ready for a transport: every template filled. */
export interface OutgoingMessage {
  from: { email: string; name?: string };
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo?: string;
  subject: string;
  text?: string;
  html?: string;
}

/** The checked arguments of one request, by field name. */
export type MessageArguments = ReadonlyMap<string, string>;

/** A request the mount refuses, with the status it answers and a sentence the caller may read. */
export class MessageError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "MessageError";
    this.status = status;
  }
}

/** `${args.name}`, the one template a message reads. */
const ARG = /\$\{args\.([A-Za-z_$][\w$]*)\}/gu;
/** Any `${…}`, to find one that is not `${args.name}`. */
const ANY_TEMPLATE = /\$\{([^}]*)\}/gu;
/** One address, as HTML's `type=email` accepts it (the WHATWG valid e-mail address). */
const EMAIL =
  /^[\w.!#$%&'*+/=?^`{|}~-]+@[a-zA-Z\d](?:[a-zA-Z\d-]{0,61}[a-zA-Z\d])?(?:\.[a-zA-Z\d](?:[a-zA-Z\d-]{0,61}[a-zA-Z\d])?)*$/u;
const DEFAULT_MAX = 5000;

/** The strings a list-or-string member holds, or `null` when it holds anything else. */
function stringList(value: JsonValue | undefined): string[] | null {
  if (value === undefined) {
    return [];
  }
  if (isString(value)) {
    return [value];
  }
  return Array.isArray(value) && value.every((item) => isString(item)) ? value : null;
}

/** Every field name the `${args.name}` templates of a string read. */
function argsRead(text: string): string[] {
  return [...text.matchAll(ARG)].map((match) => match[1] ?? "");
}

/** The declared fields, read from `fields`. */
function fieldRules(value: JsonValue | undefined, problems: string[]): Map<string, FieldRule> {
  const rules = new Map<string, FieldRule>();
  if (value === undefined) {
    return rules;
  }
  if (!isJsonObject(value)) {
    problems.push('"fields" must be an object of field rules');
    return rules;
  }
  for (const [name, rule] of Object.entries(value)) {
    const given = isJsonObject(rule) ? rule : {};
    const { maxLength } = given;
    rules.set(name, {
      email: given.format === "email",
      maxLength: isNumber(maxLength) && maxLength > 0 ? maxLength : DEFAULT_MAX,
      required: given.required === true,
    });
  }
  return rules;
}

/** The guard, read from `guard`. */
function guardOf(value: JsonValue | undefined): Guard {
  const given = isJsonObject(value) ? value : {};
  const guard: Guard = { turnstile: given.turnstile === true };
  if (isString(given.honeypot) && given.honeypot !== "") {
    guard.honeypot = given.honeypot;
  }
  return guard;
}

/** The `#/state/<name>` a connection reference names, or `null`. */
function connectionName(value: JsonValue | undefined): string | null {
  const ref = isJsonObject(value) ? value.$ref : undefined;
  return isString(ref) && /^#\/state\/[^/]+$/u.test(ref) ? ref.slice("#/state/".length) : null;
}

/** Each template in `texts` that reads anything but a declared field, as a problem. */
function templateProblems(texts: string[], fields: Map<string, FieldRule>): string[] {
  const problems: string[] = [];
  for (const text of texts) {
    for (const [, inner = ""] of text.matchAll(ANY_TEMPLATE)) {
      const name = /^args\.([A-Za-z_$][\w$]*)$/u.exec(inner)?.[1];
      if (name === undefined) {
        problems.push(`"\${${inner}}" is not a template a message reads: use "\${args.<field>}"`);
      } else if (!fields.has(name)) {
        problems.push(`"\${args.${name}}" reads a field "fields" does not declare`);
      }
    }
  }
  return problems;
}

/**
 * A `SendEmail` entry as the mount uses it, or the sentences saying why it cannot be sent: the
 * build fails on any (extensions.md §13.3).
 *
 * @param {JsonObject} entry - The entry as its document writes it
 * @returns {MessageEntry | string[]}
 */
export function parseMessage(entry: JsonObject): MessageEntry | string[] {
  const problems: string[] = [];
  const connection = connectionName(entry.connection);
  if (connection === null) {
    problems.push('"connection" must be { "$ref": "#/state/<name>" }');
  }
  const { html, replyTo, subject, text } = entry;
  if (!isString(subject)) {
    problems.push('"subject" is required');
  }
  if (!isString(text) && !isString(html)) {
    problems.push('give "text", "html" or both');
  }
  const [to, cc, bcc] = [entry.to, entry.cc, entry.bcc].map((value) => stringList(value));
  if (to === null || cc === null || bcc === null || entry.to === undefined) {
    problems.push('"to" is required, and every recipient is a string');
  }
  if (replyTo !== undefined && !isString(replyTo)) {
    problems.push('"replyTo" must be a string');
  }
  const fields = fieldRules(entry.fields, problems);
  const recipients = [...(to ?? []), ...(cc ?? []), ...(bcc ?? [])];
  const texts = [subject, text, html, replyTo, ...recipients].filter((value) => isString(value));
  problems.push(...templateProblems(texts, fields));
  const guard = guardOf(entry.guard);
  const serverOnly = entry.serverOnly === true;
  // A reply-to read from a field is where an answer goes, not a recipient, so it needs no guard.
  const visitorChosen = recipients.some((value) => argsRead(value).length > 0);
  if (visitorChosen && !serverOnly && guard.honeypot === undefined && !guard.turnstile) {
    problems.push(
      'a recipient read from a field needs a "guard" (a "honeypot" field or "turnstile": true)',
    );
  }
  if (problems.length > 0 || connection === null || !isString(subject)) {
    return problems;
  }
  const message: MessageEntry = {
    bcc: bcc ?? [],
    cc: cc ?? [],
    connection,
    fields,
    guard,
    serverOnly,
    subject,
    to: to ?? [],
  };
  if (isString(replyTo)) {
    message.replyTo = replyTo;
  }
  if (isString(text)) {
    message.text = text;
  }
  if (isString(html)) {
    message.html = html;
  }
  return message;
}

/** Escape a value for HTML text or an attribute value. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** A sent value as text: a string trimmed, nothing as empty, anything else as JSON writes it. */
function asText(value: JsonValue | undefined): string {
  if (value === undefined || value === null) {
    return "";
  }
  return isString(value) ? value.trim() : JSON.stringify(value);
}

/**
 * The arguments a request may send, checked against the entry's `fields`: an undeclared name is
 * dropped, and a value that breaks its rule is a `400`.
 *
 * @param {MessageEntry} entry
 * @param {JsonObject} sent - The request's arguments
 * @returns {MessageArguments}
 */
export function checkArguments(entry: MessageEntry, sent: JsonObject): MessageArguments {
  const args = new Map<string, string>();
  for (const [name, rule] of entry.fields) {
    const value = asText(sent[name]);
    if (value === "" && rule.required) {
      throw new MessageError(400, `"${name}" is required`);
    }
    if (value.length > rule.maxLength) {
      throw new MessageError(400, `"${name}" is too long`);
    }
    if (value !== "" && rule.email && !EMAIL.test(value)) {
      throw new MessageError(400, `"${name}" is not an email address`);
    }
    args.set(name, value);
  }
  return args;
}

/** Fill a template; `escape` decides how a value lands. */
function fill(text: string, args: MessageArguments, escape: (value: string) => string): string {
  return text.replaceAll(ARG, (_match, name: string) => escape(args.get(name) ?? ""));
}

/** A header value may hold no line break: one would start another header. */
function headerValue(value: string): string {
  if (/[\r\n]/u.test(value)) {
    throw new MessageError(400, "A value placed in a header may not hold a line break");
  }
  return value;
}

/** A recipient list, filled, with every address checked and an empty one left out. */
function addresses(values: string[], args: MessageArguments): string[] {
  const out: string[] = [];
  for (const value of values) {
    const address = fill(value, args, headerValue).trim();
    if (address === "") {
      continue;
    }
    if (!EMAIL.test(address)) {
      throw new MessageError(400, `"${address}" is not an email address`);
    }
    out.push(address);
  }
  return out;
}

/**
 * The message an entry sends for these arguments.
 *
 * @param {MessageEntry} entry
 * @param {MessageArguments} args - Checked by {@link checkArguments}
 * @param {OutgoingMessage["from"]} from - The connection's sender
 * @returns {OutgoingMessage}
 */
export function renderMessage(
  entry: MessageEntry,
  args: MessageArguments,
  from: OutgoingMessage["from"],
): OutgoingMessage {
  const message: OutgoingMessage = {
    bcc: addresses(entry.bcc, args),
    cc: addresses(entry.cc, args),
    from,
    subject: fill(entry.subject, args, headerValue),
    to: addresses(entry.to, args),
  };
  if (message.to.length + message.cc.length + message.bcc.length === 0) {
    throw new MessageError(400, "The message has no recipient");
  }
  const [replyTo] = addresses(entry.replyTo === undefined ? [] : [entry.replyTo], args);
  if (replyTo !== undefined) {
    message.replyTo = replyTo;
  }
  if (entry.text !== undefined) {
    message.text = fill(entry.text, args, (value) => value);
  }
  if (entry.html !== undefined) {
    message.html = fill(entry.html, args, escapeHtml);
  }
  return message;
}

/**
 * Arguments that pass every field's rule, for a test send: an address for a field that must hold
 * one, and `Test <field>` cut to the field's length for the rest.
 *
 * @param {MessageEntry} entry
 * @returns {JsonObject}
 */
export function sampleArguments(entry: MessageEntry): JsonObject {
  const args: JsonObject = {};
  for (const [name, rule] of entry.fields) {
    args[name] = rule.email ? "test@example.com" : `Test ${name}`.slice(0, rule.maxLength);
  }
  return args;
}

/** Whether a recipient reads a field: the case the guard and the rate limit cover. */
export function choosesRecipient(entry: MessageEntry): boolean {
  return [...entry.to, ...entry.cc, ...entry.bcc].some((value) => argsRead(value).length > 0);
}
