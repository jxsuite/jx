/**
 * Worker — the `/_jx/email` mount: sends the message a `SendEmail` entry fixes (extensions.md
 * §13.3).
 *
 * `POST <basePath>/send` takes `{ entry, args }`: the key of a `SendEmail` entry the mount received
 * through `stateClasses` (§11.2), and the submitting form's fields. The mount checks the entry's
 * guard, fills its templates with the fields it declares, and sends through the entry's
 * `EmailConnection`: the Workers `send_email` binding, or the Email Sending REST API. In the dev
 * server, a connection with no credentials writes the message to `.jx/outbox/` instead.
 *
 * @docs framework/site/email
 */

import { isFunction, isJsonObject, isNonNullObject, isString } from "@jxsuite/schema/guards";
import { isJsonRequest } from "@jxsuite/schema/media-type";
import { errorMessage } from "@jxsuite/schema/parse";
import { publishAction } from "@jxsuite/schema/server-actions";
import type { JxServerContext } from "@jxsuite/schema/server-actions";
import { findSiblingEntry, findStateEntry } from "@jxsuite/schema/state-entry";
import type {
  EnvRequirement,
  HostEnvironment,
  MountHandler,
  MountOptions,
} from "@jxsuite/schema/format-registry";
import type { JsonObject } from "@jxsuite/schema/types";
import { parseConnection } from "./connection.ts";
import type { EmailConnectionEntry } from "./connection.ts";
import { toEml } from "./eml.ts";
import {
  MessageError,
  checkArguments,
  choosesRecipient,
  parseMessage,
  renderMessage,
  sampleArguments,
} from "./message.ts";
import type { MessageEntry, OutgoingMessage } from "./message.ts";

/** The mount's entries, keyed `<document path>#/state/<name>`. */
export type EmailEntries = Readonly<Record<string, JsonObject>>;

/** The part of the Workers `send_email` binding the mount calls. */
interface SendEmailBinding {
  send: (message: JsonObject) => Promise<object>;
}

/** The part of `node:fs/promises` the outbox writes with. */
interface OutboxFs {
  mkdir: (path: string, options: { recursive: true }) => Promise<string | undefined>;
  writeFile: (path: string, data: string, encoding: "utf8") => Promise<void>;
}

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
/** How many messages one isolate sends to one visitor-chosen address in {@link WINDOW_MS}. */
const PER_ADDRESS = 3;
const WINDOW_MS = 10 * 60 * 1000;

/** Sends to visitor-chosen addresses in this isolate, by address. */
const recentSends = new Map<string, number[]>();

/** Forget every send the rate limit counts (test hook). */
export function resetRateLimit(): void {
  recentSends.clear();
}

function json(status: number, body: JsonObject): Response {
  return Response.json(body, { status });
}

/** A message entry, with the key it was found under. */
interface FoundMessage {
  key: string;
  message: MessageEntry;
}

function messageFor(entries: EmailEntries, key: string): FoundMessage {
  const found = findStateEntry(entries, key);
  const entry = found === undefined ? undefined : entries[found];
  if (found === undefined || entry?.$prototype !== "SendEmail") {
    throw new MessageError(404, `No SendEmail entry "${key}"`);
  }
  const message = parseMessage(entry);
  if (Array.isArray(message)) {
    throw new TypeError(`"${found}": ${message.join("; ")}`);
  }
  return { key: found, message };
}

/** The connection a message names, resolved from the document that holds the message. */
function connectionFor(
  entries: EmailEntries,
  messageKey: string,
  message: MessageEntry,
): EmailConnectionEntry {
  const found = findSiblingEntry(entries, messageKey, message.connection);
  const entry = found === undefined ? undefined : entries[found];
  if (found === undefined || entry?.$prototype !== "EmailConnection") {
    throw new Error(
      `"${messageKey}" names "${message.connection}", which is not an EmailConnection`,
    );
  }
  const connection = parseConnection(entry);
  if (Array.isArray(connection)) {
    throw new TypeError(`"${found}": ${connection.join("; ")}`);
  }
  return connection;
}

/** Refuse a visitor-chosen recipient this isolate has sent to too often. */
function rateLimit(message: OutgoingMessage, now: number): void {
  for (const address of [...message.to, ...message.cc, ...message.bcc]) {
    const recent = (recentSends.get(address) ?? []).filter((at) => now - at < WINDOW_MS);
    if (recent.length >= PER_ADDRESS) {
      throw new MessageError(429, "Too many messages to this address; try again later");
    }
    recent.push(now);
    recentSends.set(address, recent);
  }
}

/** Ask Turnstile whether the request's token is a person's. */
async function turnstilePasses(sent: JsonObject, env: HostEnvironment): Promise<boolean> {
  const secret = env.TURNSTILE_SECRET_KEY;
  const token = sent["cf-turnstile-response"];
  if (!isString(secret) || !isString(token) || token === "") {
    return false;
  }
  const answer = await fetch(SITEVERIFY, {
    body: new URLSearchParams({ response: token, secret }),
    method: "POST",
  });
  const verdict: unknown = await answer.json();
  return isJsonObject(verdict) && verdict.success === true;
}

/** The members both transports share, under the names `names` gives each. */
function messageBody(message: OutgoingMessage, replyToName: "replyTo" | "reply_to"): JsonObject {
  const body: JsonObject = { subject: message.subject, to: message.to };
  const optional: [string, JsonObject[string] | undefined][] = [
    ["cc", message.cc.length > 0 ? message.cc : undefined],
    ["bcc", message.bcc.length > 0 ? message.bcc : undefined],
    [replyToName, message.replyTo],
    ["text", message.text],
    ["html", message.html],
  ];
  for (const [name, value] of optional) {
    if (value !== undefined) {
      body[name] = value;
    }
  }
  return body;
}

function isBinding(value: unknown): value is SendEmailBinding {
  return isNonNullObject(value) && "send" in value && isFunction(value.send);
}

/** Send through the connection; `false` when it has no credentials in this environment. */
async function deliver(
  connection: EmailConnectionEntry,
  message: OutgoingMessage,
  env: HostEnvironment,
): Promise<boolean> {
  const { from } = message;
  if (connection.transport === "binding") {
    const binding: unknown = env[connection.binding];
    if (!isBinding(binding)) {
      return false;
    }
    // The binding takes `from` as an address, or `{ email, name }` with both present.
    const sender = from.name === undefined ? from.email : { email: from.email, name: from.name };
    await binding.send({ ...messageBody(message, "replyTo"), from: sender });
    return true;
  }
  const account = env[connection.accountIdEnv];
  const token = env[connection.apiTokenEnv];
  if (!isString(account) || !isString(token) || account === "" || token === "") {
    return false;
  }
  // The REST API names the sender `{ address, name }` and the reply-to `reply_to`.
  const sender = from.name === undefined ? from.email : { address: from.email, name: from.name };
  const answer = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/email/sending/send`,
    {
      body: JSON.stringify({ ...messageBody(message, "reply_to"), from: sender }),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      method: "POST",
    },
  );
  if (!answer.ok) {
    throw new Error(`Email Sending answered ${answer.status}: ${await answer.text()}`);
  }
  return true;
}

/** Load `node:fs/promises`, which only the dev server has. */
async function loadFs(): Promise<OutboxFs> {
  // A specifier in a variable keeps the worker bundle from reaching for node:fs.
  const specifier = "node:fs/promises";
  const fs: unknown = await import(specifier);
  /* SAFETY: only the dev server writes an outbox (it alone sets JX_PROJECT_ROOT), and it runs on
     Bun, whose node:fs/promises has both functions with Node's own signatures. */
  return fs as OutboxFs;
}

/** Write the message into `<root>/.jx/outbox/`; the path written, relative to the root. */
async function toOutbox(root: string, message: OutgoingMessage, now: Date): Promise<string> {
  const fs = await loadFs();
  const stamp = now.toISOString().replaceAll(/[:.]/gu, "-");
  const name = `.jx/outbox/${stamp}-${crypto.randomUUID().slice(0, 8)}.eml`;
  await fs.mkdir(`${root}/.jx/outbox`, { recursive: true });
  await fs.writeFile(`${root}/${name}`, toEml(message, now), "utf8");
  return name;
}

/** What a send request asks: which entry, the fields as sent, and whether it is a test. */
interface SendRequest {
  key: string;
  sent: JsonObject;
  test: boolean;
}

/** Which entry a send request names, the fields as sent, and whether it asks for a test. */
async function readRequest(request: Request): Promise<SendRequest> {
  if (!isJsonRequest(request)) {
    throw new MessageError(400, "Body must be JSON");
  }
  const body: unknown = await request.json().catch(() => null);
  if (!isJsonObject(body) || !isString(body.entry)) {
    throw new MessageError(400, 'Name the entry to send: { "entry": "<key>", "args": { … } }');
  }
  return {
    key: body.entry,
    sent: isJsonObject(body.args) ? body.args : {},
    test: body.test === true,
  };
}

/** The project root the dev server names, under which its outbox is; undefined in a worker. */
function projectRoot(env: HostEnvironment): string | undefined {
  return isString(env.JX_PROJECT_ROOT) ? env.JX_PROJECT_ROOT : undefined;
}

/**
 * Send one message for another mount (extensions.md §11): its fields from the caller, checked by
 * the message's rules, with no guard and no rate limit, since no visitor sent the request. With no
 * credentials, the dev server writes it to the outbox.
 */
async function sendForServer(
  entries: EmailEntries,
  key: string,
  args: JsonObject,
  env: HostEnvironment,
): Promise<void> {
  const found = messageFor(entries, key);
  const connection = connectionFor(entries, found.key, found.message);
  const outgoing = renderMessage(
    found.message,
    checkArguments(found.message, args),
    connection.from,
  );
  if (await deliver(connection, outgoing, env)) {
    return;
  }
  const root = projectRoot(env);
  if (root === undefined) {
    throw new Error(`the connection for "${found.key}" has no credentials in this environment`);
  }
  await toOutbox(root, outgoing, new Date());
}

/** Send one request's message, or throw the reason it is refused. */
async function send(
  request: Request,
  env: HostEnvironment,
  entries: EmailEntries,
): Promise<Response> {
  const { key, sent, test } = await readRequest(request);
  const found = messageFor(entries, key);
  const { message } = found;
  const connection = connectionFor(entries, found.key, message);
  const root = projectRoot(env);
  if (test) {
    return sendTest(message, connection, env, root);
  }
  if (message.serverOnly) {
    throw new MessageError(404, `No SendEmail entry "${key}" a visitor may send`);
  }
  const { honeypot, turnstile } = message.guard;
  if (honeypot !== undefined && isString(sent[honeypot]) && sent[honeypot] !== "") {
    // A bot filled the field a person cannot see: answer as if sent, and send nothing.
    return json(200, { ok: true });
  }
  if (turnstile && !(await turnstilePasses(sent, env))) {
    throw new MessageError(403, "The request did not pass the check that a person sent it");
  }
  const outgoing = renderMessage(message, checkArguments(message, sent), connection.from);
  if (choosesRecipient(message)) {
    rateLimit(outgoing, Date.now());
  }
  if (await deliver(connection, outgoing, env)) {
    return json(200, { ok: true });
  }
  if (root === undefined) {
    throw new Error(`the connection for "${found.key}" has no credentials in this environment`);
  }
  return json(202, { ok: true, outbox: await toOutbox(root, outgoing, new Date()) });
}

/**
 * Send a test of one message, which only the dev server answers: the entry's own fields filled with
 * {@link sampleArguments}, its guard not asked, since the request comes from the site's author. A
 * message sent to an address a field supplies goes to the outbox, so a test never mails the sample
 * address; the rest is sent, or written to the outbox when the connection has no credentials.
 */
async function sendTest(
  message: MessageEntry,
  connection: EmailConnectionEntry,
  env: HostEnvironment,
  root: string | undefined,
): Promise<Response> {
  if (root === undefined) {
    throw new MessageError(400, "Only the dev server sends a test");
  }
  const outgoing = renderMessage(
    message,
    checkArguments(message, sampleArguments(message)),
    connection.from,
  );
  if (!choosesRecipient(message) && (await deliver(connection, outgoing, env))) {
    return json(200, { message: `Sent to ${outgoing.to.join(", ")}`, ok: true });
  }
  const outbox = await toOutbox(root, outgoing, new Date());
  return json(202, { message: `Written to ${outbox}`, ok: true, outbox });
}

/**
 * Answer one send request: `200` sent, `202` written to the dev outbox, `4xx` with the reason, or
 * `500` with a fixed sentence and the cause in the log (extensions.md §13).
 *
 * @param {Request} request
 * @param {HostEnvironment} env
 * @param {EmailEntries} entries - The mount's `options.entries`
 * @returns {Promise<Response>}
 */
export async function handleSend(
  request: Request,
  env: HostEnvironment,
  entries: EmailEntries,
): Promise<Response> {
  try {
    return await send(request, env, entries);
  } catch (error) {
    if (error instanceof MessageError) {
      return json(error.status, { error: error.message });
    }
    console.error(`@jxsuite/email: ${errorMessage(error)}`);
    return json(500, { error: "The message could not be sent" });
  }
}

/** The entries of one class. */
function entriesOf(entries: EmailEntries, prototype: string): JsonObject[] {
  return Object.values(entries).filter((entry) => entry.$prototype === prototype);
}

/**
 * The variables the entries read (extensions.md §13.2): each REST connection's account id and API
 * token, and Turnstile's secret when a message is guarded by it.
 *
 * @param {EmailEntries} entries
 * @returns {EnvRequirement[]}
 */
function envNeeds(entries: EmailEntries): EnvRequirement[] {
  const needs: EnvRequirement[] = [];
  for (const entry of entriesOf(entries, "EmailConnection")) {
    const connection = parseConnection(entry);
    if (!Array.isArray(connection) && connection.transport === "api") {
      needs.push(
        { description: "Cloudflare account that sends email", name: connection.accountIdEnv },
        {
          description: "API token with Email Sending permission",
          name: connection.apiTokenEnv,
          secret: true,
        },
      );
    }
  }
  const guarded = entriesOf(entries, "SendEmail").some(
    (entry) => isJsonObject(entry.guard) && entry.guard.turnstile === true,
  );
  if (guarded) {
    needs.push({ description: "Turnstile secret key", name: "TURNSTILE_SECRET_KEY", secret: true });
  }
  return needs;
}

/**
 * The `send_email` binding each binding connection sends through, for `wrangler.jsonc`.
 *
 * @param {EmailEntries} entries
 * @returns {JsonObject}
 */
function bindings(entries: EmailEntries): JsonObject {
  const names = new Set<string>();
  for (const entry of entriesOf(entries, "EmailConnection")) {
    const connection = parseConnection(entry);
    if (!Array.isArray(connection) && connection.transport === "binding") {
      names.add(connection.binding);
    }
  }
  return names.size === 0 ? {} : { send_email: [...names].map((name) => ({ name })) };
}

/**
 * Serve `<basePath>/send` with the mount's entries, and publish each `SendEmail` as an action other
 * mounts run (extensions.md §11).
 *
 * @param {MountOptions} options
 * @param {JxServerContext} [ctx] - The shared server context
 * @returns {Promise<MountHandler>}
 */
async function mount(options: MountOptions, ctx: JxServerContext = {}): Promise<MountHandler> {
  const entries = options.entries ?? {};
  for (const [key, entry] of Object.entries(entries)) {
    if (entry.$prototype === "SendEmail") {
      publishAction(ctx, key, (args, env) => sendForServer(entries, key, args, env));
    }
  }
  const sendPath = `${options.basePath}/send`;
  return async (request, hostEnv) => {
    if (new URL(request.url).pathname !== sendPath) {
      return json(404, { error: "Not found" });
    }
    if (request.method !== "POST") {
      return new Response(null, { headers: { Allow: "POST" }, status: 405 });
    }
    return handleSend(request, hostEnv, entries);
  };
}

/** The `/_jx/email` mount class: its roles, by name (extensions.md §8, §11). */
export const Email = { bindings, env: envNeeds, mount };
