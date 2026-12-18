/**
 * Classes — the two state classes a page declares: `CommerceConnection` (which provider takes the
 * payment) and `Checkout` (what a button buys).
 *
 * Both compile away (extensions.md §8.3). A connection lowers to an empty value, because its
 * configuration is the mount's to read. A checkout lowers to a handler that posts the clicked
 * element's `data-*` fields, and its form's fields, to `/_jx/commerce/checkout`, naming the entry
 * by its key (§11.2), and then takes the visitor to the provider: by navigating, or by posting the
 * form the provider asks for. A refusal is announced on the element as a `jx-checkout-failed`
 * event. Lowering checks the entry first, so one the mount would refuse fails the build (§13.4).
 *
 * @docs framework/site/commerce
 */

import { stateEntryKey } from "@jxsuite/schema/state-entry";
import type { LowerContext } from "@jxsuite/schema/state-entry";
import type { JsonObject } from "@jxsuite/schema/types";
import { parseCheckout } from "./checkout.ts";
import { parseConnection } from "./connection.ts";

/** The route the mount opens checkouts on. */
export const CHECKOUT_PATH = "/_jx/commerce/checkout";

/** The lowered handler's body: post the fields, then go where the provider says. */
function handlerBody(key: string): string {
  return [
    "if (event && typeof event.preventDefault === 'function') event.preventDefault();",
    "var target = event && (event.currentTarget || event.target);",
    "var form = target && target.tagName === 'FORM' ? target : (target && target.form) || null;",
    "var args = Object.assign({}, form ? Object.fromEntries(new FormData(form)) : {},",
    "  target && target.dataset ? target.dataset : {});",
    `return fetch(${JSON.stringify(CHECKOUT_PATH)}, {`,
    "  method: 'POST',",
    "  headers: { 'Content-Type': 'application/json' },",
    `  body: JSON.stringify({ entry: ${JSON.stringify(key)}, args: args })`,
    "}).then(function (res) {",
    "  return res.json().catch(function () { return {}; }).then(function (body) {",
    "    if (res.ok && body.kind === 'redirect') { location.assign(body.url); return body; }",
    "    if (res.ok && body.kind === 'form-post') {",
    "      var post = document.createElement('form');",
    "      post.method = 'POST';",
    "      post.action = body.action;",
    "      Object.keys(body.fields).forEach(function (name) {",
    "        var input = document.createElement('input');",
    "        input.type = 'hidden';",
    "        input.name = name;",
    "        input.value = body.fields[name];",
    "        post.appendChild(input);",
    "      });",
    "      document.body.appendChild(post);",
    "      post.submit();",
    "      return body;",
    "    }",
    "    var detail = { ok: false, status: res.status, error: body && body.error };",
    "    if (target) target.dispatchEvent(new CustomEvent('jx-checkout-failed', " +
      "{ bubbles: true, detail: detail }));",
    "    return detail;",
    "  });",
    "});",
  ].join("\n");
}

/**
 * In Studio's canvas the entry's key is not known, so the handler opens nothing: it says why on the
 * element. A built or dev-served page checks out through the lowered handler.
 */
function canvasHandler(event?: Event): void {
  event?.preventDefault();
  const detail = { error: "Checkout runs on a built or served page", ok: false, status: 0 };
  event?.target?.dispatchEvent(new CustomEvent("jx-checkout-failed", { bubbles: true, detail }));
}

/** What one button buys: its lines are fixed here, and a visitor's request only fills them in. */
export class Checkout {
  config: JsonObject;
  /** The entry's value in Studio's canvas (spec.md §12.3). */
  value: (event?: Event) => void = canvasHandler;

  constructor(config: JsonObject) {
    this.config = config;
  }

  /**
   * Compile the entry into a client handler, failing the build on an entry the mount would refuse.
   *
   * @param {JsonObject} def - The entry as its document writes it
   * @param {LowerContext} context
   * @returns {JsonObject}
   */
  static lower(def: JsonObject, context: LowerContext = {}): JsonObject {
    const checkout = parseCheckout(def);
    if (Array.isArray(checkout)) {
      throw new TypeError(checkout.join("; "));
    }
    return {
      $prototype: "Function",
      body: handlerBody(stateEntryKey(context)),
      parameters: ["event"],
      timing: "client",
    };
  }
}

/** Which provider takes the payment, and how: read by the mount, never by the browser. */
export class CommerceConnection {
  config: JsonObject;
  /** A page has no use for a connection, in Studio's canvas as in a built page. */
  value = null;

  constructor(config: JsonObject) {
    this.config = config;
  }

  /**
   * Compile the entry away, failing the build on one the mount could not use.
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
