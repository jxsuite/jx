import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { parseConnection } from "@jxsuite/commerce/CommerceConnection.class.jxn";
import type {
  CheckoutInput,
  CommerceConnectionEntry,
  CommerceEvent,
  CommerceMode,
} from "@jxsuite/commerce/CommerceConnection.class.jxn";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";
import { AuthorizeNet } from "../src/AuthorizeNet.class.jxn";

function connectionOf(mode: CommerceMode): CommerceConnectionEntry {
  const connection = parseConnection({
    credentials: {
      apiLoginId: "ANET_LOGIN",
      signatureKey: "ANET_SIGNATURE_KEY",
      transactionKey: "ANET_TRANSACTION_KEY",
    },
    mode,
    provider: "authorizenet",
  });
  if (Array.isArray(connection)) {
    throw new TypeError(connection.join("; "));
  }
  return connection;
}

const ENV = { ANET_LOGIN: "login", ANET_SIGNATURE_KEY: "ABCD12", ANET_TRANSACTION_KEY: "tkey" };

const INPUT: CheckoutInput = {
  cancelUrl: "https://shop.test/",
  currency: "usd",
  items: [
    { amount: 4250, name: "Garden shed", product: "shed", quantity: 2 },
    { amount: 99, name: "A bag with a name longer than thirty-one", quantity: 1 },
  ],
  mode: "test",
  reference: "pages/shop.json#/state/buy",
  returnUrl: "https://shop.test/_jx/commerce/return?entry=x",
  successUrl: "https://shop.test/thanks/",
};

/** The object at a key of a request that was sent, which the test fails without. */
function objectAt(parent: JsonObject, key: string): JsonObject {
  const value = parent[key];
  if (!isJsonObject(value)) {
    throw new TypeError(`no object at ${key}`);
  }
  return value;
}

const realFetch = globalThis.fetch;
let sent: { url: string; body: string }[] = [];

function answerWith(status: number, body: string) {
  sent = [];
  const answer = async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ body: String(init?.body), url: String(url) });
    return new Response(body, { status });
  };
  globalThis.fetch = Object.assign(answer, { preconnect: realFetch.preconnect });
}

const OK = '﻿{"token":"FORM-TOKEN","messages":{"resultCode":"Ok","message":[]}}';

beforeEach(() => {
  answerWith(200, OK);
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("createCheckout", () => {
  test("gets a hosted payment page token and has the browser post it", async () => {
    const intent = await AuthorizeNet.createCheckout(
      { ...INPUT, email: "buyer@example.com" },
      connectionOf("test"),
      ENV,
    );
    expect(intent).toEqual({
      action: "https://test.authorize.net/payment/payment",
      fields: { token: "FORM-TOKEN" },
      kind: "form-post",
    });
    expect(sent[0]?.url).toBe("https://apitest.authorize.net/xml/v1/request.api");
    const body: JsonObject = JSON.parse(sent[0]?.body ?? "{}");
    const request = objectAt(body, "getHostedPaymentPageRequest");
    expect(Object.keys(request)).toEqual([
      "merchantAuthentication",
      "transactionRequest",
      "hostedPaymentSettings",
    ]);
    expect(request.merchantAuthentication).toEqual({ name: "login", transactionKey: "tkey" });
    const transaction = objectAt(request, "transactionRequest");
    expect(Object.keys(transaction)).toEqual([
      "transactionType",
      "amount",
      "order",
      "lineItems",
      "customer",
    ]);
    expect(transaction).toEqual({
      amount: "85.99",
      customer: { email: "buyer@example.com" },
      lineItems: {
        lineItem: [
          { itemId: "shed", name: "Garden shed", quantity: "2", unitPrice: "42.50" },
          {
            itemId: "A bag with a name longer than t",
            name: "A bag with a name longer than t",
            quantity: "1",
            unitPrice: "0.99",
          },
        ],
      },
      order: { description: "pages/shop.json#/state/buy" },
      transactionType: "authCaptureTransaction",
    });
    expect(request.hostedPaymentSettings).toEqual({
      setting: [
        {
          settingName: "hostedPaymentReturnOptions",
          settingValue: JSON.stringify({
            cancelUrl: "https://shop.test/",
            cancelUrlText: "Cancel",
            showReceipt: true,
            url: "https://shop.test/thanks/",
            urlText: "Continue",
          }),
        },
      ],
    });
  });

  test("a live connection talks to production and posts to the production form", async () => {
    const intent = await AuthorizeNet.createCheckout(INPUT, connectionOf("live"), ENV);
    expect(sent[0]?.url).toBe("https://api.authorize.net/xml/v1/request.api");
    expect(intent).toMatchObject({ action: "https://accept.authorize.net/payment/payment" });
  });

  test("refuses a catalog price, too many lines, and what Authorize.Net refuses", async () => {
    const connection = connectionOf("test");
    const catalog = { ...INPUT, items: [{ name: "P-1", price: "P-1", quantity: 1 }] };
    expect(AuthorizeNet.createCheckout(catalog, connection, ENV)).rejects.toThrow(
      'Authorize.Net has no catalog prices: "P-1" must be a content product',
    );
    const many = { ...INPUT, items: Array.from({ length: 31 }, () => INPUT.items[0]!) };
    expect(AuthorizeNet.createCheckout(many, connection, ENV)).rejects.toThrow("at most 30 lines");
    answerWith(
      200,
      JSON.stringify({
        messages: { message: [{ text: "User authentication failed" }], resultCode: "Error" },
      }),
    );
    expect(AuthorizeNet.createCheckout(INPUT, connection, ENV)).rejects.toThrow(
      "Authorize.Net refused the checkout: User authentication failed",
    );
    answerWith(500, "down");
    expect(AuthorizeNet.createCheckout(INPUT, connection, ENV)).rejects.toThrow("no reason given");
  });
});

/** A notification as Authorize.Net signs it. */
function signed(payload: string, key = ENV.ANET_SIGNATURE_KEY, prefix = "sha512="): Request {
  const signature = createHmac("sha512", key).update(payload).digest("hex").toUpperCase();
  return new Request("https://shop.test/_jx/commerce/webhook/shop", {
    body: payload,
    headers: { "X-ANET-Signature": `${prefix}${signature}` },
    method: "POST",
  });
}

function notification(eventType: string, payload: JsonObject = {}): string {
  return JSON.stringify({ eventType, notificationId: "N1", payload });
}

describe("verifyWebhook", () => {
  test("reads a captured payment Authorize.Net signed, in either hex case", async () => {
    const body = notification("net.authorize.payment.authcapture.created", {
      authAmount: 85.99,
      id: "60123",
    });
    const expected: CommerceEvent = {
      amount: 8599,
      currency: "usd",
      id: "N1",
      orderId: "60123",
      type: "checkout.completed",
    };
    expect(await AuthorizeNet.verifyWebhook(signed(body), connectionOf("test"), ENV)).toEqual(
      expected,
    );
    const lower = signed(body);
    const header = lower.headers.get("x-anet-signature") ?? "";
    const request = new Request(lower.url, {
      body,
      headers: { "X-ANET-Signature": header.toLowerCase() },
      method: "POST",
    });
    expect(await AuthorizeNet.verifyWebhook(request, connectionOf("test"), ENV)).toEqual(expected);
  });

  test("normalizes a fraud decline, other types, and sparse notifications", async () => {
    const connection = connectionOf("test");
    const declined = notification("net.authorize.payment.fraud.declined");
    expect(await AuthorizeNet.verifyWebhook(signed(declined), connection, ENV)).toEqual({
      id: "N1",
      type: "payment.failed",
    });
    expect(await AuthorizeNet.verifyWebhook(signed("{}"), connection, ENV)).toEqual({
      id: "",
      type: "other",
    });
  });

  test("refuses a forged, unprefixed, unsigned or non-object notification", async () => {
    const connection = connectionOf("test");
    const body = notification("net.authorize.payment.authcapture.created");
    expect(await AuthorizeNet.verifyWebhook(signed(body, "other"), connection, ENV)).toBeNull();
    expect(
      await AuthorizeNet.verifyWebhook(signed(body, undefined, ""), connection, ENV),
    ).toBeNull();
    const unsigned = new Request("https://shop.test/x", { body, method: "POST" });
    expect(await AuthorizeNet.verifyWebhook(unsigned, connection, ENV)).toBeNull();
    expect(await AuthorizeNet.verifyWebhook(signed("[]"), connection, ENV)).toBeNull();
  });
});
