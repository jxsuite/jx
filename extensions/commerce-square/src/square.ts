/**
 * Square — the `square` commerce provider (extensions.md §13.3): a payment link for the lines the
 * mount priced, and Square's signed webhook notifications, verified with WebCrypto.
 *
 * The connection's `credentials` name the variables holding the access token (`accessToken`), the
 * location the order is taken at (`locationId`) and the subscription's signature key
 * (`signatureKey`). A `test` connection talks to Square's sandbox.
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
import { answerOf, bytesFromBase64, hmacSigned } from "@jxsuite/commerce/signature";
import type { HostEnvironment } from "@jxsuite/schema/format-registry";
import { isJsonObject, isNumber, isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";

/** The API version the requests are written against. */
export const SQUARE_VERSION = "2026-12-16";

function host(connection: CommerceConnectionEntry): string {
  return connection.mode === "live"
    ? "https://connect.squareup.com"
    : "https://connect.squareupsandbox.com";
}

/** One order line: a catalog item variation, or a named price. */
function lineOf(item: CheckoutInput["items"][number], currency: string): JsonObject {
  const quantity = String(item.quantity);
  if (item.price !== undefined) {
    return { catalog_object_id: item.price, quantity };
  }
  return {
    base_price_money: { amount: item.amount ?? 0, currency: currency.toUpperCase() },
    name: item.name,
    quantity,
  };
}

/** Square's first error, as it words it. */
function refusal(body: JsonObject): string {
  const [first] = Array.isArray(body.errors) ? body.errors : [];
  const said = isJsonObject(first) ? (first.detail ?? first.code) : undefined;
  return isString(said) ? said : "no reason given";
}

/**
 * Create a payment link and send the visitor to it.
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
  const request: JsonObject = {
    checkout_options: { redirect_url: input.successUrl },
    idempotency_key: crypto.randomUUID(),
    order: {
      line_items: input.items.map((item) => lineOf(item, input.currency)),
      location_id: credential(connection, env, "locationId"),
    },
    payment_note: input.reference.slice(0, 500),
  };
  if (input.email !== undefined) {
    request.pre_populated_data = { buyer_email: input.email };
  }
  const res = await fetch(`${host(connection)}/v2/online-checkout/payment-links`, {
    body: JSON.stringify(request),
    headers: {
      Authorization: `Bearer ${credential(connection, env, "accessToken")}`,
      "Content-Type": "application/json",
      "Square-Version": SQUARE_VERSION,
    },
    method: "POST",
  });
  const body = await answerOf(res);
  if (!res.ok) {
    throw new CommerceError(502, `Square refused the checkout: ${refusal(body)}`);
  }
  const url = isJsonObject(body.payment_link) ? body.payment_link.url : undefined;
  if (!isString(url)) {
    throw new CommerceError(502, "Square answered with no payment link");
  }
  return { kind: "redirect", url };
}

/** What a payment's status says about the checkout. */
function typeOf(status: string | undefined): CommerceEvent["type"] {
  if (status === "COMPLETED") {
    return "checkout.completed";
  }
  return status === "FAILED" || status === "CANCELED" ? "payment.failed" : "other";
}

/** A verified notification, normalized. */
function eventOf(body: JsonObject): CommerceEvent {
  const data = isJsonObject(body.data) && isJsonObject(body.data.object) ? body.data.object : {};
  const payment = isJsonObject(data.payment) ? data.payment : {};
  const event: CommerceEvent = {
    id: isString(body.event_id) ? body.event_id : "",
    type: typeOf(isString(payment.status) ? payment.status : undefined),
  };
  if (isString(payment.order_id)) {
    event.orderId = payment.order_id;
  }
  const money = isJsonObject(payment.total_money) ? payment.total_money : {};
  if (isNumber(money.amount)) {
    event.amount = money.amount;
  }
  if (isString(money.currency)) {
    event.currency = money.currency.toLowerCase();
  }
  if (isString(payment.buyer_email_address)) {
    event.email = payment.buyer_email_address;
  }
  return event;
}

/**
 * Verify a notification's `x-square-hmacsha256-signature`: the base64 HMAC-SHA256, under the
 * subscription's signature key, of the notification URL followed by the raw body. The URL is the
 * one the request was sent to, so it must be the URL the subscription names.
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
  const key = credential(connection, env, "signatureKey");
  const payload = await request.text();
  const signature = bytesFromBase64(request.headers.get("x-square-hmacsha256-signature") ?? "");
  if (!(await hmacSigned("SHA-256", key, `${request.url}${payload}`, [signature]))) {
    return null;
  }
  const body: unknown = JSON.parse(payload);
  return isJsonObject(body) ? eventOf(body) : null;
}

/** The `square` provider class (extensions.md §12, §13.3). */
export const Square = { createCheckout, verifyWebhook };
