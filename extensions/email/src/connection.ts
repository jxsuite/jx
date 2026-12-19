/**
 * Connection — an `EmailConnection` state entry: how a site sends, and as whom.
 *
 * `transport: "binding"` (the default) sends through the Workers `send_email` binding named
 * `binding` (default `EMAIL`), which the build writes into `wrangler.jsonc`. `transport: "api"`
 * sends through the Email Sending REST API with the account id and API token read from the env
 * variables the entry names, which works on any adapter. An entry names variables, never a value
 * (extensions.md §13).
 *
 * @docs framework/site/email
 */

import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import type { OutgoingMessage } from "./message.ts";

/** A connection sending through the `send_email` binding. */
export interface BindingConnection {
  transport: "binding";
  /** The binding's name. */
  binding: string;
  from: OutgoingMessage["from"];
}

/** A connection sending through the REST API. */
export interface ApiConnection {
  transport: "api";
  /** The variable holding the Cloudflare account id. */
  accountIdEnv: string;
  /** The variable holding an API token with Email Sending permission: a secret. */
  apiTokenEnv: string;
  from: OutgoingMessage["from"];
}

/** An `EmailConnection` entry, checked. */
export type EmailConnectionEntry = BindingConnection | ApiConnection;

/** A variable or binding name, as wrangler and `.dev.vars` accept it. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** The sender an entry's `from` names, or `null`. */
function senderOf(from: JsonValue | undefined): OutgoingMessage["from"] | null {
  if (isString(from)) {
    return from.includes("@") ? { email: from } : null;
  }
  if (!isJsonObject(from) || !isString(from.email) || !from.email.includes("@")) {
    return null;
  }
  return isString(from.name) && from.name !== ""
    ? { email: from.email, name: from.name }
    : { email: from.email };
}

/** A member that must name a variable, or the problem with it. */
function variable(entry: JsonObject, key: string, problems: string[]): string {
  const value = entry[key];
  if (isString(value) && NAME.test(value)) {
    return value;
  }
  problems.push(`"${key}" must name an env variable`);
  return "";
}

/**
 * An `EmailConnection` entry as the mount uses it, or the sentences saying what is wrong with it.
 *
 * @param {JsonObject} entry - The entry as its document writes it
 * @returns {EmailConnectionEntry | string[]}
 */
export function parseConnection(entry: JsonObject): EmailConnectionEntry | string[] {
  const problems: string[] = [];
  const from = senderOf(entry.from);
  if (from === null) {
    problems.push('"from" must be an address, or { "email", "name" }');
  }
  const { binding = "EMAIL", transport = "binding" } = entry;
  let connection: EmailConnectionEntry | null = null;
  if (transport === "api") {
    const accountIdEnv = variable(entry, "accountIdEnv", problems);
    const apiTokenEnv = variable(entry, "apiTokenEnv", problems);
    connection = { accountIdEnv, apiTokenEnv, from: from ?? { email: "" }, transport };
  } else if (transport !== "binding") {
    problems.push('"transport" is "binding" or "api"');
  } else if (!isString(binding) || !NAME.test(binding)) {
    problems.push('"binding" must be a binding name');
  } else {
    connection = { binding, from: from ?? { email: "" }, transport };
  }
  return problems.length > 0 || connection === null ? problems : connection;
}
