/**
 * AuthorizeNet — the `authorizenet` commerce provider (extensions.md §13.3): an Accept Hosted
 * payment form for the lines the mount priced, which the visitor's browser posts to, and webhook
 * notifications signed with the account's signature key, verified with WebCrypto.
 *
 * The connection's `credentials` name the variables holding the API login id (`apiLoginId`), the
 * transaction key (`transactionKey`) and the signature key (`signatureKey`). A `test` connection
 * talks to the sandbox. Authorize.Net has no catalog, so a line must be a content product, and the
 * account's own currency is the one it charges in.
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
import { answerOf, bytesFromHex, hmacSigned } from "@jxsuite/commerce/signature";
import type { HostEnvironment } from "@jxsuite/schema/format-registry";
import { isJsonObject, isNumber, isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";

/** The most line items a transaction takes, and the longest id and name one may carry. */
const MAX_LINES = 30;
const MAX_LINE_TEXT = 31;

function api(connection: CommerceConnectionEntry): string {
  return connection.mode === "live"
    ? "https://api.authorize.net/xml/v1/request.api"
    : "https://apitest.authorize.net/xml/v1/request.api";
}

function form(connection: CommerceConnectionEntry): string {
  return connection.mode === "live"
    ? "https://accept.authorize.net/payment/payment"
    : "https://test.authorize.net/payment/payment";
}

/** Authorize.Net's first message, as it words it. */
function refusal(body: JsonObject): string {
  const messages = isJsonObject(body.messages) ? body.messages : {};
  const [first] = Array.isArray(messages.message) ? messages.message : [];
  const said = isJsonObject(first) ? first.text : undefined;
  return isString(said) ? said : "no reason given";
}

/**
 * The transaction: its total and lines, in the element order the API requires (its JSON is read as
 * XML, so order matters).
 */
function transaction(input: CheckoutInput): JsonObject {
  if (input.items.length > MAX_LINES) {
    throw new TypeError(`Authorize.Net takes at most ${MAX_LINES} lines in one checkout`);
  }
  let total = 0;
  const lineItem = input.items.map((item) => {
    if (item.amount === undefined) {
      throw new TypeError(
        `Authorize.Net has no catalog prices: "${item.name}" must be a content product`,
      );
    }
    total += item.amount * item.quantity;
    return {
      itemId: (item.product ?? item.name).slice(0, MAX_LINE_TEXT),
      name: item.name.slice(0, MAX_LINE_TEXT),
      quantity: String(item.quantity),
      unitPrice: majorUnits(item.amount, input.currency),
    };
  });
  const request: JsonObject = {
    transactionType: "authCaptureTransaction",
    amount: majorUnits(total, input.currency),
    order: { description: input.reference.slice(0, 255) },
    lineItems: { lineItem },
  };
  if (input.email !== undefined) {
    request.customer = { email: input.email };
  }
  return request;
}

/**
 * Get a hosted payment page token and have the visitor's browser post it to Authorize.Net.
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
  const returnOptions = {
    cancelUrl: input.cancelUrl,
    cancelUrlText: "Cancel",
    showReceipt: true,
    url: input.successUrl,
    urlText: "Continue",
  };
  const res = await fetch(api(connection), {
    body: JSON.stringify({
      getHostedPaymentPageRequest: {
        merchantAuthentication: {
          name: credential(connection, env, "apiLoginId"),
          transactionKey: credential(connection, env, "transactionKey"),
        },
        transactionRequest: transaction(input),
        hostedPaymentSettings: {
          setting: [
            {
              settingName: "hostedPaymentReturnOptions",
              settingValue: JSON.stringify(returnOptions),
            },
          ],
        },
      },
    }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  const body = await answerOf(res);
  const messages = isJsonObject(body.messages) ? body.messages : {};
  if (!res.ok || messages.resultCode !== "Ok" || !isString(body.token)) {
    throw new CommerceError(502, `Authorize.Net refused the checkout: ${refusal(body)}`);
  }
  return { action: form(connection), fields: { token: body.token }, kind: "form-post" };
}

const TYPES = new Map<string, CommerceEvent["type"]>([
  ["net.authorize.payment.authcapture.created", "checkout.completed"],
  ["net.authorize.payment.fraud.declined", "payment.failed"],
]);

/** A verified notification, normalized; amounts are in the connection's currency. */
function eventOf(body: JsonObject, currency: string): CommerceEvent {
  const payload = isJsonObject(body.payload) ? body.payload : {};
  const event: CommerceEvent = {
    id: isString(body.notificationId) ? body.notificationId : "",
    type: (isString(body.eventType) ? TYPES.get(body.eventType) : undefined) ?? "other",
  };
  if (isString(payload.id)) {
    event.orderId = payload.id;
  }
  if (isNumber(payload.authAmount)) {
    event.amount = minorUnits(payload.authAmount, currency);
    event.currency = currency;
  }
  return event;
}

/**
 * Verify a notification's `X-ANET-Signature`: `sha512=` and the hex HMAC-SHA512 of the raw body,
 * under the signature key as written.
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
  const header = request.headers.get("x-anet-signature") ?? "";
  const signature = /^sha512=/iu.test(header) ? bytesFromHex(header.slice(7)) : null;
  if (!(await hmacSigned("SHA-512", key, payload, [signature]))) {
    return null;
  }
  const body: unknown = JSON.parse(payload);
  return isJsonObject(body) ? eventOf(body, connection.currency) : null;
}

/** The `authorizenet` provider class (extensions.md §12, §13.3). */
export const AuthorizeNet = { createCheckout, verifyWebhook };
