/**
 * Classes — the two state classes a page declares: `EmailConnection` (how the site sends) and
 * `SendEmail` (one message, bound to an event such as a form's `onsubmit`).
 *
 * Both compile away (extensions.md §8.3). A connection lowers to an empty value, because its
 * configuration is the mount's to read and the browser has no use for it. A message lowers to a
 * handler that posts the submitting form's fields to `/_jx/email/send`, naming the entry by its key
 * (§11.2), and announces the answer on the form as a `jx-email-sent` or `jx-email-failed` event.
 * Lowering checks the message first, so one the mount would refuse fails the build (§13.3).
 *
 * @docs framework/site/email
 */

import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";
import { parseConnection } from "./connection.ts";
import { parseMessage } from "./message.ts";

/** What a host passes `lower` (extensions.md §8.3). */
export interface LowerContext {
  key?: string;
  root?: string;
  route?: { sourcePath?: string };
}

/** The route the mount answers sends on. */
export const SEND_PATH = "/_jx/email/send";

/**
 * The key a host gives the entry being lowered: `<document path>#/state/<name>`, the path relative
 * to the project root with forward slashes.
 *
 * @param {LowerContext} context
 * @returns {string}
 */
export function entryKey(context: LowerContext): string {
  const { key, root, route } = context;
  const source = route?.sourcePath;
  if (!isString(key) || !isString(root) || !isString(source)) {
    throw new Error("the host did not say which document and key the entry is declared under");
  }
  const path = source.replaceAll("\\", "/");
  const prefix = `${root.replaceAll("\\", "/").replace(/\/$/u, "")}/`;
  if (!path.startsWith(prefix)) {
    throw new Error(`"${source}" is not inside the project`);
  }
  return `${path.slice(prefix.length)}#/state/${key}`;
}

/** The lowered handler's body: post the form's fields, then say how it went. */
function handlerBody(key: string): string {
  return [
    "if (event && typeof event.preventDefault === 'function') event.preventDefault();",
    "var target = event && event.target;",
    "var form = target && target.tagName === 'FORM' ? target : (target && target.form) || null;",
    "var args = form ? Object.fromEntries(new FormData(form)) : {};",
    `return fetch(${JSON.stringify(SEND_PATH)}, {`,
    "  method: 'POST',",
    "  headers: { 'Content-Type': 'application/json' },",
    `  body: JSON.stringify({ entry: ${JSON.stringify(key)}, args: args })`,
    "}).then(function (res) {",
    "  return res.json().catch(function () { return {}; }).then(function (body) {",
    "    var detail = { ok: res.ok, status: res.status, error: body && body.error };",
    "    if (res.ok && form && typeof form.reset === 'function') form.reset();",
    "    if (form) form.dispatchEvent(new CustomEvent(res.ok ? 'jx-email-sent' : " +
      "'jx-email-failed', { bubbles: true, detail: detail }));",
    "    return detail;",
    "  });",
    "});",
  ].join("\n");
}

/**
 * In Studio's canvas the entry's key is not known, so the handler sends nothing: it stops the
 * submit and says why on the form. A built or dev-served page sends through the lowered handler.
 */
function canvasHandler(event?: Event): void {
  event?.preventDefault();
  const detail = { error: "Email is sent from a built or served page", ok: false, status: 0 };
  event?.target?.dispatchEvent(new CustomEvent("jx-email-failed", { bubbles: true, detail }));
}

/** One message: what it says is fixed here, and a visitor's request fills its declared fields. */
export class SendEmail {
  config: JsonObject;
  /** The entry's value in Studio's canvas (spec.md §12.3). */
  value: (event?: Event) => void = canvasHandler;

  constructor(config: JsonObject) {
    this.config = config;
  }

  /**
   * Compile the entry into a client handler (extensions.md §8.3), failing the build on an entry the
   * mount would refuse (§13.3).
   *
   * @param {JsonObject} def - The entry as its document writes it
   * @param {LowerContext} context
   * @returns {JsonObject}
   */
  static lower(def: JsonObject, context: LowerContext = {}): JsonObject {
    const message = parseMessage(def);
    if (Array.isArray(message)) {
      throw new TypeError(message.join("; "));
    }
    return {
      $prototype: "Function",
      body: handlerBody(entryKey(context)),
      parameters: ["event"],
      timing: "client",
    };
  }
}

/** How a site sends, and as whom: read by the mount, never by the browser. */
export class EmailConnection {
  config: JsonObject;
  /** A page has no use for a connection, in Studio's canvas as in a built page. */
  value = null;

  constructor(config: JsonObject) {
    this.config = config;
  }

  /**
   * Compile the entry away, failing the build on one the mount could not send through.
   *
   * @param {JsonObject} def - The entry as its document writes it
   * @returns {JsonObject}
   */
  static lower(def: JsonObject): JsonObject {
    const connection = parseConnection(def);
    if (Array.isArray(connection)) {
      throw new TypeError(connection.join("; "));
    }
    return { default: null };
  }
}
