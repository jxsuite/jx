/**
 * PayPal — the `paypal` commerce provider (extensions.md §13.3): an Orders v2 order for the lines
 * the mount priced, captured when the visitor comes back through the mount's return route, and
 * webhook notifications that PayPal itself verifies.
 *
 * The connection's `credentials` name the variables holding the REST app's client id (`clientId`)
 * and secret (`clientSecret`), and the webhook's id (`webhookId`). A `test` connection talks to
 * PayPal's sandbox. PayPal has no catalog prices in an order, so a line must be a content product.
 *
 * @docs framework/site/commerce
 */

import { CommerceError, credential, majorUnits, minorUnits } from "@jxsuite/commerce/connection";
import type {
  CheckoutInput,
  CheckoutIntent,
  CommerceConnectionEntry,
  CommerceEvent,
} from "@jxsuite/commerce/connection";
import { answerOf } from "@jxsuite/commerce/signature";
import type { HostEnvironment } from "@jxsuite/schema/format-registry";
import { isJsonObject, isNumber, isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";

/** An access token, and when it stops working (ms since the epoch). */
interface CachedToken {
  token: string;
  expires: number;
}

/** Access tokens in this isolate, by mode and client id. */
const tokens = new Map<string, CachedToken>();

/** Forget every cached access token (test hook). */
export function resetTokens(): void {
  tokens.clear();
}

function host(connection: CommerceConnectionEntry): string {
  return connection.mode === "live"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";
}

/** PayPal's own words for a refusal. */
function refusal(body: JsonObject): string {
  const [detail] = Array.isArray(body.details) ? body.details : [];
  const issue = isJsonObject(detail) ? detail.issue : undefined;
  const said = issue ?? body.message ?? body.error_description;
  return isString(said) ? said : "no reason given";
}

/** An access token for the app, reused until a minute before it expires. */
async function accessToken(
  connection: CommerceConnectionEntry,
  env: HostEnvironment,
): Promise<string> {
  const id = credential(connection, env, "clientId");
  const key = `${connection.mode}:${id}`;
  const cached = tokens.get(key);
  if (cached && cached.expires > Date.now()) {
    return cached.token;
  }
  const res = await fetch(`${host(connection)}/v1/oauth2/token`, {
    body: "grant_type=client_credentials",
    headers: {
      Authorization: `Basic ${btoa(`${id}:${credential(connection, env, "clientSecret")}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    method: "POST",
  });
  const body = await answerOf(res);
  if (!res.ok || !isString(body.access_token)) {
    throw new CommerceError(502, `PayPal refused the credentials: ${refusal(body)}`);
  }
  const seconds = isNumber(body.expires_in) ? body.expires_in : 0;
  tokens.set(key, { expires: Date.now() + (seconds - 60) * 1000, token: body.access_token });
  return body.access_token;
}

/** A call to the REST API with the app's token. */
async function call(
  connection: CommerceConnectionEntry,
  env: HostEnvironment,
  path: string,
  body: JsonObject,
): Promise<{ ok: boolean; body: JsonObject }> {
  const res = await fetch(`${host(connection)}${path}`, {
    body: JSON.stringify(body),
    headers: {
      Authorization: `Bearer ${await accessToken(connection, env)}`,
      "Content-Type": "application/json",
    },
    method: "POST",
  });
  return { body: await answerOf(res), ok: res.ok };
}

/** The order's one purchase unit: the lines, and their total, in major units. */
function purchaseUnit(input: CheckoutInput): JsonObject {
  const currency = input.currency.toUpperCase();
  const money = (amount: number) => ({
    currency_code: currency,
    value: majorUnits(amount, input.currency),
  });
  let total = 0;
  const items = input.items.map((item) => {
    if (item.amount === undefined) {
      throw new TypeError(`PayPal has no catalog prices: "${item.name}" must be a content product`);
    }
    total += item.amount * item.quantity;
    return { name: item.name, quantity: String(item.quantity), unit_amount: money(item.amount) };
  });
  return {
    amount: { ...money(total), breakdown: { item_total: money(total) } },
    custom_id: input.reference.slice(0, 255),
    items,
  };
}

/**
 * Create an order and send the visitor to PayPal to approve it. PayPal sends them back to the
 * mount's return route, which captures it ({@link completeCheckout}).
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
  const context: JsonObject = {
    cancel_url: input.cancelUrl,
    return_url: input.returnUrl,
    user_action: "PAY_NOW",
  };
  const paypal: JsonObject = { experience_context: context };
  if (input.email !== undefined) {
    paypal.email_address = input.email;
  }
  const { body, ok } = await call(connection, env, "/v2/checkout/orders", {
    intent: "CAPTURE",
    payment_source: { paypal },
    purchase_units: [purchaseUnit(input)],
  });
  if (!ok) {
    throw new CommerceError(502, `PayPal refused the checkout: ${refusal(body)}`);
  }
  const links = Array.isArray(body.links) ? body.links.filter((link) => isJsonObject(link)) : [];
  const approve =
    links.find((link) => link.rel === "payer-action") ??
    links.find((link) => link.rel === "approve");
  if (!isString(approve?.href)) {
    throw new CommerceError(502, "PayPal answered with no approval link");
  }
  return { kind: "redirect", url: approve.href };
}

/**
 * Capture the order the visitor approved. PayPal names it in the return URL's `token`.
 *
 * @param {URLSearchParams} query
 * @param {CommerceConnectionEntry} connection
 * @param {HostEnvironment} env
 * @returns {Promise<void>}
 */
async function completeCheckout(
  query: URLSearchParams,
  connection: CommerceConnectionEntry,
  env: HostEnvironment,
): Promise<void> {
  const order = query.get("token") ?? "";
  if (!/^[A-Z0-9]{1,36}$/u.test(order)) {
    throw new CommerceError(400, "PayPal named no order to capture");
  }
  const { body, ok } = await call(connection, env, `/v2/checkout/orders/${order}/capture`, {});
  if (!ok || body.status !== "COMPLETED") {
    throw new CommerceError(502, `PayPal did not capture order ${order}: ${refusal(body)}`);
  }
}

const TYPES = new Map<string, CommerceEvent["type"]>([
  ["PAYMENT.CAPTURE.COMPLETED", "checkout.completed"],
  ["PAYMENT.CAPTURE.DECLINED", "payment.failed"],
  ["PAYMENT.CAPTURE.DENIED", "payment.failed"],
]);

/** A verified notification, normalized. */
function eventOf(body: JsonObject): CommerceEvent {
  const resource = isJsonObject(body.resource) ? body.resource : {};
  const event: CommerceEvent = {
    id: isString(body.id) ? body.id : "",
    type: (isString(body.event_type) ? TYPES.get(body.event_type) : undefined) ?? "other",
  };
  const supplementary = isJsonObject(resource.supplementary_data)
    ? resource.supplementary_data
    : {};
  const related = isJsonObject(supplementary.related_ids) ? supplementary.related_ids : {};
  const order = related.order_id ?? resource.id;
  if (isString(order)) {
    event.orderId = order;
  }
  const amount = isJsonObject(resource.amount) ? resource.amount : {};
  if (isString(amount.currency_code) && isString(amount.value)) {
    event.currency = amount.currency_code.toLowerCase();
    event.amount = minorUnits(Number(amount.value), event.currency);
  }
  return event;
}

/** The transmission headers PayPal signs a notification with, by the field the API reads them as. */
const TRANSMISSION = [
  ["auth_algo", "paypal-auth-algo"],
  ["cert_url", "paypal-cert-url"],
  ["transmission_id", "paypal-transmission-id"],
  ["transmission_sig", "paypal-transmission-sig"],
  ["transmission_time", "paypal-transmission-time"],
] as const;

/**
 * Have PayPal verify a notification against the webhook it was sent for, and read it.
 *
 * @param {Request} request
 * @param {CommerceConnectionEntry} connection
 * @param {HostEnvironment} env
 * @returns {Promise<CommerceEvent | null>} The event, or null when PayPal does not verify it
 */
async function verifyWebhook(
  request: Request,
  connection: CommerceConnectionEntry,
  env: HostEnvironment,
): Promise<CommerceEvent | null> {
  const webhookId = credential(connection, env, "webhookId");
  const parsed: unknown = JSON.parse(await request.text());
  if (!isJsonObject(parsed)) {
    return null;
  }
  const check: JsonObject = { webhook_event: parsed, webhook_id: webhookId };
  for (const [field, header] of TRANSMISSION) {
    const value = request.headers.get(header);
    if (value === null) {
      return null;
    }
    check[field] = value;
  }
  const { body, ok } = await call(
    connection,
    env,
    "/v1/notifications/verify-webhook-signature",
    check,
  );
  return ok && body.verification_status === "SUCCESS" ? eventOf(parsed) : null;
}

/** The `paypal` provider class (extensions.md §12, §13.3). */
export const PayPal = { completeCheckout, createCheckout, verifyWebhook };
