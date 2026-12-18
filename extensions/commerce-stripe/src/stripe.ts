/**
 * Stripe — the `stripe` commerce provider (extensions.md §13.4): a Checkout Session for the lines
 * the mount priced, and Stripe's signed webhook notifications, verified with WebCrypto, so it runs
 * on Workers with no SDK.
 *
 * The connection's `credentials.secretKey` names the variable holding the secret key, and
 * `credentials.webhookSecret` the one holding the endpoint's signing secret. A connection in `test`
 * mode refuses a live key, and one in `live` mode a test key, so a sandbox site never charges a
 * card.
 *
 * @docs framework/site/commerce
 */

import { CommerceError, credential } from "@jxsuite/commerce/connection";
import type {
  CheckoutInput,
  CheckoutIntent,
  CommerceConnectionEntry,
  CommerceEvent,
} from "@jxsuite/commerce/connection";
import type { HostEnvironment } from "@jxsuite/schema/format-registry";
import { isJsonObject, isNumber, isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";

const API = "https://api.stripe.com/v1";
/** How old a notification's timestamp may be, in seconds (Stripe's default tolerance). */
const TOLERANCE = 300;

/** The secret key, checked against the connection's mode. */
function secretKey(connection: CommerceConnectionEntry, env: HostEnvironment): string {
  const key = credential(connection, env, "secretKey");
  const live = /^(?:sk|rk)_live_/u.test(key);
  if (live !== (connection.mode === "live")) {
    throw new CommerceError(
      503,
      `${connection.credentials.secretKey} is a ${live ? "live" : "test"} key, and the connection is in ${connection.mode} mode`,
    );
  }
  return key;
}

/** The session's form fields, in Stripe's bracketed encoding. */
function sessionForm(input: CheckoutInput): URLSearchParams {
  const form = new URLSearchParams({
    cancel_url: input.cancelUrl,
    "metadata[jx_entry]": input.reference,
    mode: "payment",
    success_url: input.successUrl,
  });
  for (const [at, item] of input.items.entries()) {
    const line = `line_items[${at}]`;
    form.set(`${line}[quantity]`, String(item.quantity));
    if (item.price === undefined) {
      form.set(`${line}[price_data][currency]`, input.currency);
      form.set(`${line}[price_data][unit_amount]`, String(item.amount ?? 0));
      form.set(`${line}[price_data][product_data][name]`, item.name);
    } else {
      form.set(`${line}[price]`, item.price);
    }
  }
  if (input.email !== undefined) {
    form.set("customer_email", input.email);
  }
  return form;
}

/** Stripe's error message from an error answer, when it gave one. */
function refusal(body: JsonObject): string {
  const error = isJsonObject(body.error) ? body.error.message : undefined;
  return isString(error) ? error : "no reason given";
}

/**
 * Open a Checkout Session and send the visitor to it.
 *
 * @param {CheckoutInput} input
 * @param {CommerceConnectionEntry} connection
 * @param {HostEnvironment} env
 * @returns {Promise<CheckoutIntent>}
 */
async function createCheckout(
  input: CheckoutInput,
  connection: CommerceConnectionEntry,
  env: HostEnvironment,
): Promise<CheckoutIntent> {
  const res = await fetch(`${API}/checkout/sessions`, {
    body: sessionForm(input),
    headers: { Authorization: `Bearer ${secretKey(connection, env)}` },
    method: "POST",
  });
  const answered: unknown = await res.json().catch(() => null);
  const body = isJsonObject(answered) ? answered : {};
  if (!res.ok) {
    throw new CommerceError(502, `Stripe refused the checkout: ${refusal(body)}`);
  }
  const { url } = body;
  if (!isString(url)) {
    throw new CommerceError(502, "Stripe answered with no checkout URL");
  }
  return { kind: "redirect", url };
}

/** What a `Stripe-Signature` header says: when it was signed, and each `v1` signature. */
interface SignatureHeader {
  timestamp: number;
  signatures: string[];
}

function signatureParts(header: string): SignatureHeader {
  let timestamp = Number.NaN;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [name, value = ""] = part.trim().split("=", 2);
    if (name === "t") {
      timestamp = Number(value);
    } else if (name === "v1" && /^(?:[0-9a-f]{2})+$/u.test(value)) {
      signatures.push(value);
    }
  }
  return { signatures, timestamp };
}

function bytesOf(hex: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(hex.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
}

/**
 * Whether one of the signatures is the payload's HMAC-SHA256 under the secret, compared by the
 * platform in constant time.
 */
async function signedBy(secret: string, payload: string, signatures: string[]): Promise<boolean> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { hash: "SHA-256", name: "HMAC" },
    false,
    ["verify"],
  );
  const data = encoder.encode(payload);
  for (const signature of signatures) {
    if (await crypto.subtle.verify("HMAC", key, bytesOf(signature), data)) {
      return true;
    }
  }
  return false;
}

/** Stripe's event types, as the commerce mount names them. */
const TYPES = new Map<string, CommerceEvent["type"]>([
  ["checkout.session.async_payment_failed", "payment.failed"],
  ["checkout.session.async_payment_succeeded", "checkout.completed"],
  ["checkout.session.completed", "checkout.completed"],
  ["payment_intent.payment_failed", "payment.failed"],
]);

/** A verified notification, normalized. */
function eventOf(body: JsonObject): CommerceEvent {
  const object = isJsonObject(body.data) && isJsonObject(body.data.object) ? body.data.object : {};
  const event: CommerceEvent = {
    id: isString(body.id) ? body.id : "",
    type: (isString(body.type) ? TYPES.get(body.type) : undefined) ?? "other",
  };
  if (isString(object.id)) {
    event.orderId = object.id;
  }
  if (isNumber(object.amount_total)) {
    event.amount = object.amount_total;
  }
  if (isString(object.currency)) {
    event.currency = object.currency;
  }
  const details = isJsonObject(object.customer_details) ? object.customer_details.email : undefined;
  const email = isString(details) ? details : object.customer_email;
  if (isString(email)) {
    event.email = email;
  }
  return event;
}

/**
 * Verify a webhook notification's `Stripe-Signature`, and read it.
 *
 * @param {Request} request
 * @param {CommerceConnectionEntry} connection
 * @param {HostEnvironment} env
 * @returns {Promise<CommerceEvent | null>} The event, or null when the signature does not verify
 */
async function verifyWebhook(
  request: Request,
  connection: CommerceConnectionEntry,
  env: HostEnvironment,
): Promise<CommerceEvent | null> {
  const secret = credential(connection, env, "webhookSecret");
  const payload = await request.text();
  const { signatures, timestamp } = signatureParts(request.headers.get("stripe-signature") ?? "");
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > TOLERANCE) {
    return null;
  }
  if (!(await signedBy(secret, `${timestamp}.${payload}`, signatures))) {
    return null;
  }
  const body: unknown = JSON.parse(payload);
  return isJsonObject(body) ? eventOf(body) : null;
}

/** The `stripe` provider class (extensions.md §12, §13.4). */
export const Stripe = { createCheckout, verifyWebhook };
