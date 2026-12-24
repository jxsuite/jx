import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { parseConnection } from "@jxsuite/commerce/CommerceConnection.class.jxn";
import type {
  CheckoutInput,
  CommerceConnectionEntry,
  CommerceMode,
} from "@jxsuite/commerce/CommerceConnection.class.jxn";
import type { JsonObject } from "@jxsuite/schema/types";
import { PayPal, resetTokens } from "../src/PayPal.class.jxn";

function connectionOf(mode: CommerceMode): CommerceConnectionEntry {
  const connection = parseConnection({
    credentials: {
      clientId: "PAYPAL_CLIENT_ID",
      clientSecret: "PAYPAL_CLIENT_SECRET",
      webhookId: "PAYPAL_WEBHOOK_ID",
    },
    mode,
    provider: "paypal",
  });
  if (Array.isArray(connection)) {
    throw new TypeError(connection.join("; "));
  }
  return connection;
}

const ENV = { PAYPAL_CLIENT_ID: "cid", PAYPAL_CLIENT_SECRET: "sec", PAYPAL_WEBHOOK_ID: "WH1" };

const INPUT: CheckoutInput = {
  cancelUrl: "https://shop.test/",
  currency: "usd",
  items: [
    { amount: 4250, name: "Garden shed", product: "shed", quantity: 2 },
    { amount: 99, name: "Bag", product: "bag", quantity: 1 },
  ],
  mode: "test",
  reference: "pages/shop.json#/state/buy",
  returnUrl: "https://shop.test/_jx/commerce/return?entry=x",
  successUrl: "https://shop.test/thanks/",
};

/** One request the provider sent: where, its path there, its headers, and its body. */
interface Sent {
  url: string;
  path: string;
  headers: Headers;
  body: string;
}

const realFetch = globalThis.fetch;
let sent: Sent[] = [];
/** What the fake PayPal answers, by request path. */
type Answers = Map<string, () => Response>;

/** Answers by path; the token call always succeeds unless replaced. */
let answers: Answers = new Map();

const TOKEN = () => Response.json({ access_token: "A21", expires_in: 3600 });

beforeEach(() => {
  resetTokens();
  sent = [];
  answers = new Map([
    ["/v1/oauth2/token", TOKEN],
    [
      "/v2/checkout/orders",
      () =>
        Response.json(
          {
            id: "ORDER1",
            links: [
              { href: "https://api/self", rel: "self" },
              {
                href: "https://www.sandbox.paypal.com/checkoutnow?token=ORDER1",
                rel: "payer-action",
              },
            ],
            status: "PAYER_ACTION_REQUIRED",
          },
          { status: 200 },
        ),
    ],
  ]);
  const answer = async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    const path = new URL(target).pathname;
    sent.push({
      body: String(init?.body),
      headers: new Headers(init?.headers),
      path,
      url: target,
    });
    return (answers.get(path) ?? (() => new Response("none", { status: 404 })))();
  };
  globalThis.fetch = Object.assign(answer, { preconnect: realFetch.preconnect });
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("createCheckout", () => {
  test("creates an order for the priced lines and sends the visitor to approve it", async () => {
    const intent = await PayPal.createCheckout(
      { ...INPUT, email: "buyer@example.com" },
      connectionOf("test"),
      ENV,
    );
    expect(intent).toEqual({
      kind: "redirect",
      url: "https://www.sandbox.paypal.com/checkoutnow?token=ORDER1",
    });
    const [token, order] = sent;
    expect(token?.url).toBe("https://api-m.sandbox.paypal.com/v1/oauth2/token");
    expect(token?.headers.get("authorization")).toBe(`Basic ${btoa("cid:sec")}`);
    expect(token?.body).toBe("grant_type=client_credentials");
    expect(order?.headers.get("authorization")).toBe("Bearer A21");
    const body: JsonObject = JSON.parse(order?.body ?? "{}");
    expect(body).toEqual({
      intent: "CAPTURE",
      payment_source: {
        paypal: {
          email_address: "buyer@example.com",
          experience_context: {
            cancel_url: "https://shop.test/",
            return_url: "https://shop.test/_jx/commerce/return?entry=x",
            user_action: "PAY_NOW",
          },
        },
      },
      purchase_units: [
        {
          amount: {
            breakdown: { item_total: { currency_code: "USD", value: "85.99" } },
            currency_code: "USD",
            value: "85.99",
          },
          custom_id: "pages/shop.json#/state/buy",
          items: [
            {
              name: "Garden shed",
              quantity: "2",
              unit_amount: { currency_code: "USD", value: "42.50" },
            },
            { name: "Bag", quantity: "1", unit_amount: { currency_code: "USD", value: "0.99" } },
          ],
        },
      ],
    });
  });

  test("reuses its token, and a live connection talks to production", async () => {
    await PayPal.createCheckout(INPUT, connectionOf("live"), ENV);
    await PayPal.createCheckout(INPUT, connectionOf("live"), ENV);
    expect(sent.map((call) => call.path)).toEqual([
      "/v1/oauth2/token",
      "/v2/checkout/orders",
      "/v2/checkout/orders",
    ]);
    expect(sent[0]?.url).toStartWith("https://api-m.paypal.com/");
  });

  test("asks again for a token that has expired, and takes an approve link", async () => {
    answers.set("/v1/oauth2/token", () => Response.json({ access_token: "A21" }));
    answers.set("/v2/checkout/orders", () =>
      Response.json({ links: [{ href: "https://paypal/approve", rel: "approve" }] }),
    );
    const first = await PayPal.createCheckout(INPUT, connectionOf("test"), ENV);
    await PayPal.createCheckout(INPUT, connectionOf("test"), ENV);
    expect(first).toEqual({ kind: "redirect", url: "https://paypal/approve" });
    expect(sent.filter((call) => call.url.endsWith("/token"))).toHaveLength(2);
  });

  test("refuses a catalog price, refused credentials, a refused order, and no link", async () => {
    const catalog = { ...INPUT, items: [{ name: "P-1", price: "P-1", quantity: 1 }] };
    await expect(PayPal.createCheckout(catalog, connectionOf("test"), ENV)).rejects.toThrow(
      'PayPal has no catalog prices: "P-1" must be a content product',
    );
    answers.set("/v2/checkout/orders", () =>
      Response.json({ details: [{ issue: "CURRENCY_NOT_SUPPORTED" }] }, { status: 422 }),
    );
    await expect(PayPal.createCheckout(INPUT, connectionOf("test"), ENV)).rejects.toThrow(
      "PayPal refused the checkout: CURRENCY_NOT_SUPPORTED",
    );
    answers.set("/v2/checkout/orders", () => Response.json({ links: "none" }));
    await expect(PayPal.createCheckout(INPUT, connectionOf("test"), ENV)).rejects.toThrow(
      "PayPal answered with no approval link",
    );
    resetTokens();
    answers.set("/v1/oauth2/token", () =>
      Response.json({ error_description: "Client Authentication failed" }, { status: 401 }),
    );
    await expect(PayPal.createCheckout(INPUT, connectionOf("test"), ENV)).rejects.toThrow(
      "PayPal refused the credentials: Client Authentication failed",
    );
    answers.set("/v1/oauth2/token", () => new Response("down", { status: 500 }));
    await expect(PayPal.createCheckout(INPUT, connectionOf("test"), ENV)).rejects.toThrow(
      "no reason given",
    );
  });
});

describe("completeCheckout", () => {
  test("captures the order PayPal names in the return URL", async () => {
    answers.set("/v2/checkout/orders/ORDER1/capture", () =>
      Response.json({ status: "COMPLETED" }, { status: 201 }),
    );
    await PayPal.completeCheckout(new URLSearchParams("token=ORDER1"), connectionOf("test"), ENV);
    expect(sent.at(-1)?.url).toBe(
      "https://api-m.sandbox.paypal.com/v2/checkout/orders/ORDER1/capture",
    );
  });

  test("refuses no order, and a capture that did not complete", async () => {
    const connection = connectionOf("test");
    for (const query of ["", "token=../x"]) {
      await expect(
        PayPal.completeCheckout(new URLSearchParams(query), connection, ENV),
      ).rejects.toThrow("PayPal named no order to capture");
    }
    answers.set("/v2/checkout/orders/ORDER1/capture", () =>
      Response.json({ details: [{ issue: "PAYER_ACTION_REQUIRED" }] }, { status: 422 }),
    );
    await expect(
      PayPal.completeCheckout(new URLSearchParams("token=ORDER1"), connection, ENV),
    ).rejects.toThrow("PayPal did not capture order ORDER1: PAYER_ACTION_REQUIRED");
  });
});

const HEADERS = {
  "paypal-auth-algo": "SHA256withRSA",
  "paypal-cert-url": "https://api.paypal.com/cert",
  "paypal-transmission-id": "T1",
  "paypal-transmission-sig": "SIG",
  "paypal-transmission-time": "2026-12-18T00:00:00Z",
};

const COMPLETED = {
  event_type: "PAYMENT.CAPTURE.COMPLETED",
  id: "WH-EVT-1",
  resource: {
    amount: { currency_code: "USD", value: "85.99" },
    id: "CAPTURE1",
    supplementary_data: { related_ids: { order_id: "ORDER1" } },
  },
};

function notification(body: JsonObject, headers: Record<string, string> = HEADERS) {
  return raw(JSON.stringify(body), headers);
}

function raw(body: string, headers: Record<string, string> = HEADERS) {
  return new Request("https://shop.test/_jx/commerce/webhook/shop", {
    body,
    headers,
    method: "POST",
  });
}

describe("verifyWebhook", () => {
  test("has PayPal verify the notification, then reads it", async () => {
    answers.set("/v1/notifications/verify-webhook-signature", () =>
      Response.json({ verification_status: "SUCCESS" }),
    );
    expect(await PayPal.verifyWebhook(notification(COMPLETED), connectionOf("test"), ENV)).toEqual({
      amount: 8599,
      currency: "usd",
      id: "WH-EVT-1",
      orderId: "ORDER1",
      type: "checkout.completed",
    });
    const check: JsonObject = JSON.parse(sent.at(-1)?.body ?? "{}");
    expect(check).toEqual({
      auth_algo: "SHA256withRSA",
      cert_url: "https://api.paypal.com/cert",
      transmission_id: "T1",
      transmission_sig: "SIG",
      transmission_time: "2026-12-18T00:00:00Z",
      webhook_event: COMPLETED,
      webhook_id: "WH1",
    });
  });

  test("normalizes declines, other types, and sparse resources", async () => {
    answers.set("/v1/notifications/verify-webhook-signature", () =>
      Response.json({ verification_status: "SUCCESS" }),
    );
    const connection = connectionOf("test");
    const declined = { event_type: "PAYMENT.CAPTURE.DECLINED", id: "E2", resource: { id: "C2" } };
    expect(await PayPal.verifyWebhook(notification(declined), connection, ENV)).toEqual({
      id: "E2",
      orderId: "C2",
      type: "payment.failed",
    });
    expect(await PayPal.verifyWebhook(notification({ event_type: 3 }), connection, ENV)).toEqual({
      id: "",
      type: "other",
    });
  });

  test("refuses what PayPal does not verify, a missing header, and a non-object body", async () => {
    const connection = connectionOf("test");
    answers.set("/v1/notifications/verify-webhook-signature", () =>
      Response.json({ verification_status: "FAILURE" }),
    );
    expect(await PayPal.verifyWebhook(notification(COMPLETED), connection, ENV)).toBeNull();
    const { "paypal-transmission-sig": _dropped, ...partial } = HEADERS;
    expect(
      await PayPal.verifyWebhook(notification(COMPLETED, partial), connection, ENV),
    ).toBeNull();
    expect(await PayPal.verifyWebhook(raw("[]"), connection, ENV)).toBeNull();
  });
});
