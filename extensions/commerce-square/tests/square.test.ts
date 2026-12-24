import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { parseConnection } from "@jxsuite/commerce/CommerceConnection.class.jxn";
import type {
  CheckoutInput,
  CommerceConnectionEntry,
  CommerceEvent,
  CommerceMode,
} from "@jxsuite/commerce/CommerceConnection.class.jxn";
import type { JsonObject } from "@jxsuite/schema/types";
import { SQUARE_VERSION, Square } from "../src/Square.class.jxn";

function connectionOf(mode: CommerceMode): CommerceConnectionEntry {
  const connection = parseConnection({
    credentials: {
      accessToken: "SQUARE_ACCESS_TOKEN",
      locationId: "SQUARE_LOCATION_ID",
      signatureKey: "SQUARE_SIGNATURE_KEY",
    },
    mode,
    provider: "square",
  });
  if (Array.isArray(connection)) {
    throw new TypeError(connection.join("; "));
  }
  return connection;
}

const ENV = {
  SQUARE_ACCESS_TOKEN: "EAAA-token",
  SQUARE_LOCATION_ID: "L1",
  SQUARE_SIGNATURE_KEY: "sig-key",
};

const INPUT: CheckoutInput = {
  cancelUrl: "https://shop.test/",
  currency: "usd",
  items: [
    { amount: 4250, name: "Garden shed", product: "shed", quantity: 2 },
    { name: "VAR1", price: "VAR1", quantity: 1 },
  ],
  mode: "test",
  reference: "pages/shop.json#/state/buy",
  returnUrl: "https://shop.test/_jx/commerce/return?entry=x",
  successUrl: "https://shop.test/thanks/",
};

/** What was sent to Square. */
interface Sent {
  url: string;
  headers: Headers;
  body: JsonObject;
}

const realFetch = globalThis.fetch;
let sent: Sent[] = [];

function answerWith(status: number, body: string) {
  sent = [];
  const answer = async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({
      body: JSON.parse(String(init?.body)),
      headers: new Headers(init?.headers),
      url: String(url),
    });
    return new Response(body, { status });
  };
  globalThis.fetch = Object.assign(answer, { preconnect: realFetch.preconnect });
}

beforeEach(() => {
  answerWith(200, JSON.stringify({ payment_link: { url: "https://square.link/u/abc" } }));
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("createCheckout", () => {
  test("creates a payment link for the priced lines at the location", async () => {
    const intent = await Square.createCheckout(
      { ...INPUT, email: "buyer@example.com" },
      connectionOf("test"),
      ENV,
    );
    expect(intent).toEqual({ kind: "redirect", url: "https://square.link/u/abc" });
    const [call] = sent;
    expect(call?.url).toBe("https://connect.squareupsandbox.com/v2/online-checkout/payment-links");
    expect(call?.headers.get("authorization")).toBe("Bearer EAAA-token");
    expect(call?.headers.get("square-version")).toBe(SQUARE_VERSION);
    expect(call?.body).toMatchObject({
      checkout_options: { redirect_url: "https://shop.test/thanks/" },
      order: {
        line_items: [
          {
            base_price_money: { amount: 4250, currency: "USD" },
            name: "Garden shed",
            quantity: "2",
          },
          { catalog_object_id: "VAR1", quantity: "1" },
        ],
        location_id: "L1",
      },
      payment_note: "pages/shop.json#/state/buy",
      pre_populated_data: { buyer_email: "buyer@example.com" },
    });
    expect(call?.body.idempotency_key).toBeString();
  });

  test("a live connection talks to production, and a line with no amount is free", async () => {
    await Square.createCheckout(
      { ...INPUT, items: [{ name: "Gift", quantity: 1 }] },
      connectionOf("live"),
      ENV,
    );
    expect(sent[0]?.url).toStartWith("https://connect.squareup.com/");
    expect(sent[0]?.body).toMatchObject({
      order: { line_items: [{ base_price_money: { amount: 0 } }] },
    });
    expect(sent[0]?.body.pre_populated_data).toBeUndefined();
  });

  test("reports Square's refusal, and an answer with no link", async () => {
    answerWith(400, JSON.stringify({ errors: [{ code: "X", detail: "Bad location" }] }));
    await expect(Square.createCheckout(INPUT, connectionOf("test"), ENV)).rejects.toThrow(
      "Square refused the checkout: Bad location",
    );
    answerWith(400, JSON.stringify({ errors: [{ code: "INVALID_EMAIL_ADDRESS" }] }));
    await expect(Square.createCheckout(INPUT, connectionOf("test"), ENV)).rejects.toThrow(
      "Square refused the checkout: INVALID_EMAIL_ADDRESS",
    );
    answerWith(500, "down");
    await expect(Square.createCheckout(INPUT, connectionOf("test"), ENV)).rejects.toThrow(
      "no reason given",
    );
    answerWith(200, "{}");
    await expect(Square.createCheckout(INPUT, connectionOf("test"), ENV)).rejects.toThrow(
      "Square answered with no payment link",
    );
  });
});

const URL_ = "https://shop.test/_jx/commerce/webhook/shop";

/** A notification as Square signs it: base64 HMAC-SHA256 of the URL and the body. */
function signed(payload: string, key = ENV.SQUARE_SIGNATURE_KEY): Request {
  const signature = createHmac("sha256", key).update(`${URL_}${payload}`).digest("base64");
  return new Request(URL_, {
    body: payload,
    headers: { "x-square-hmacsha256-signature": signature },
    method: "POST",
  });
}

function payment(status: string, extra: JsonObject = {}): string {
  return JSON.stringify({
    data: { object: { payment: { status, ...extra } } },
    event_id: "evt_1",
    type: "payment.updated",
  });
}

describe("verifyWebhook", () => {
  test("reads a completed payment Square signed", async () => {
    const body = payment("COMPLETED", {
      buyer_email_address: "buyer@example.com",
      order_id: "O1",
      total_money: { amount: 8500, currency: "USD" },
    });
    expect(await Square.verifyWebhook(signed(body), connectionOf("test"), ENV)).toEqual({
      amount: 8500,
      currency: "usd",
      email: "buyer@example.com",
      id: "evt_1",
      orderId: "O1",
      type: "checkout.completed",
    });
  });

  test("normalizes failures, other statuses, and sparse notifications", async () => {
    const connection = connectionOf("test");
    const cases: [string, CommerceEvent["type"]][] = [
      ["FAILED", "payment.failed"],
      ["CANCELED", "payment.failed"],
      ["APPROVED", "other"],
    ];
    for (const [status, type] of cases) {
      const request = signed(payment(status));
      expect(await Square.verifyWebhook(request, connection, ENV)).toEqual({
        id: "evt_1",
        type,
      });
    }
    const sparse = await Square.verifyWebhook(signed(JSON.stringify({})), connection, ENV);
    expect(sparse).toEqual({ id: "", type: "other" });
    const odd = JSON.stringify({ data: { object: { payment: { status: 1 } } } });
    expect(await Square.verifyWebhook(signed(odd), connection, ENV)).toEqual({
      id: "",
      type: "other",
    });
  });

  test("refuses a forged, unsigned or non-object notification", async () => {
    const connection = connectionOf("test");
    const forged = signed(payment("COMPLETED"), "other");
    expect(await Square.verifyWebhook(forged, connection, ENV)).toBeNull();
    const unsigned = new Request(URL_, { body: payment("COMPLETED"), method: "POST" });
    expect(await Square.verifyWebhook(unsigned, connection, ENV)).toBeNull();
    expect(await Square.verifyWebhook(signed("[]"), connection, ENV)).toBeNull();
  });
});
