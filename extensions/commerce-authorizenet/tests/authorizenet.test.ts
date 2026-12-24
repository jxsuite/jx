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
          {
            description: "shed",
            itemId: "shed",
            name: "Garden shed",
            quantity: "2",
            unitPrice: "42.50",
          },
          {
            itemId: "A bag with a name longer than t",
            name: "A bag with a name longer than t",
            quantity: "1",
            unitPrice: "0.99",
          },
        ],
      },
      order: { description: "Garden shed; A bag with a name longer than thirty-one" },
      transactionType: "authCaptureTransaction",
    });
    const lines = objectAt(transaction, "lineItems").lineItem;
    const shed = Array.isArray(lines) && isJsonObject(lines[0]) ? lines[0] : {};
    expect(Object.keys(shed)).toEqual(["itemId", "name", "description", "quantity", "unitPrice"]);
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
        {
          settingName: "hostedPaymentCustomerOptions",
          settingValue: JSON.stringify({
            addPaymentProfile: false,
            requiredEmail: true,
            showEmail: true,
          }),
        },
        {
          settingName: "hostedPaymentBillingAddressOptions",
          settingValue: JSON.stringify({ required: true, show: true }),
        },
      ],
    });
  });

  test("a long product id is whole in its line's description", async () => {
    const product = "garden-shed-with-loft-and-workbench-0042";
    const items = [{ amount: 39_850, name: "Garden shed with loft", product, quantity: 1 }];
    await AuthorizeNet.createCheckout({ ...INPUT, items }, connectionOf("test"), ENV);
    const body: JsonObject = JSON.parse(sent[0]?.body ?? "{}");
    const transaction = objectAt(
      objectAt(body, "getHostedPaymentPageRequest"),
      "transactionRequest",
    );
    expect(objectAt(transaction, "lineItems").lineItem).toEqual([
      {
        description: product,
        itemId: product.slice(0, 31),
        name: "Garden shed with loft",
        quantity: "1",
        unitPrice: "398.50",
      },
    ]);
    expect(transaction.order).toEqual({ description: "Garden shed with loft" });
  });

  test("a live connection talks to production and posts to the production form", async () => {
    const intent = await AuthorizeNet.createCheckout(INPUT, connectionOf("live"), ENV);
    expect(sent[0]?.url).toBe("https://api.authorize.net/xml/v1/request.api");
    expect(intent).toMatchObject({ action: "https://accept.authorize.net/payment/payment" });
  });

  test("refuses a catalog price, too many lines, and what Authorize.Net refuses", async () => {
    const connection = connectionOf("test");
    const catalog = { ...INPUT, items: [{ name: "P-1", price: "P-1", quantity: 1 }] };
    await expect(AuthorizeNet.createCheckout(catalog, connection, ENV)).rejects.toThrow(
      'Authorize.Net has no catalog prices: "P-1" must be a content product',
    );
    const many = { ...INPUT, items: Array.from({ length: 31 }, () => INPUT.items[0]!) };
    await expect(AuthorizeNet.createCheckout(many, connection, ENV)).rejects.toThrow(
      "at most 30 lines",
    );
    answerWith(
      200,
      JSON.stringify({
        messages: { message: [{ text: "User authentication failed" }], resultCode: "Error" },
      }),
    );
    await expect(AuthorizeNet.createCheckout(INPUT, connection, ENV)).rejects.toThrow(
      "Authorize.Net refused the checkout: User authentication failed",
    );
    answerWith(500, "down");
    await expect(AuthorizeNet.createCheckout(INPUT, connection, ENV)).rejects.toThrow(
      "no reason given",
    );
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

/** Authorize.Net's answer to getTransactionDetails, describing a captured payment. */
function details(transaction: JsonObject): string {
  return JSON.stringify({ messages: { message: [], resultCode: "Ok" }, transaction });
}

describe("verifyWebhook", () => {
  test("reads a captured payment Authorize.Net signed, in either hex case", async () => {
    const body = notification("net.authorize.payment.authcapture.created", {
      authAmount: 85.99,
      id: "60123",
    });
    answerWith(200, details({}));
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

  test("reads a captured payment back for its email and the products its lines carry", async () => {
    const connection = connectionOf("test");
    const body = notification("net.authorize.payment.authcapture.created", {
      authAmount: 398.5,
      id: "60124",
    });
    answerWith(
      200,
      details({
        customer: { email: "buyer@example.com" },
        lineItems: [
          { description: "barn-1", itemId: "barn-1" },
          { itemId: "no-description" },
          { description: "", itemId: "empty" },
          "not a line",
          { description: "barn-2", itemId: "barn-2" },
        ],
      }),
    );
    expect(await AuthorizeNet.verifyWebhook(signed(body), connection, ENV)).toEqual({
      amount: 39_850,
      currency: "usd",
      email: "buyer@example.com",
      id: "N1",
      orderId: "60124",
      products: ["barn-1", "barn-2"],
      type: "checkout.completed",
    });
    const request: JsonObject = JSON.parse(sent[0]?.body ?? "{}");
    expect(request).toEqual({
      getTransactionDetailsRequest: {
        merchantAuthentication: { name: "login", transactionKey: "tkey" },
        transId: "60124",
      },
    });
    expect(sent[0]?.url).toBe("https://apitest.authorize.net/xml/v1/request.api");

    answerWith(
      200,
      details({ customer: { email: "" }, lineItems: { lineItem: { description: "barn-3" } } }),
    );
    expect(await AuthorizeNet.verifyWebhook(signed(body), connection, ENV)).toMatchObject({
      products: ["barn-3"],
    });
    answerWith(
      200,
      details({ customer: {}, lineItems: { lineItem: [{ description: "barn-4" }] } }),
    );
    const wrapped = await AuthorizeNet.verifyWebhook(signed(body), connection, ENV);
    expect(wrapped).toMatchObject({ products: ["barn-4"] });
    expect(wrapped).not.toHaveProperty("email");
  });

  test("a payment Authorize.Net will not describe fails the notification, to be sent again", async () => {
    const connection = connectionOf("test");
    const body = notification("net.authorize.payment.authcapture.created", { id: "60125" });
    answerWith(
      200,
      JSON.stringify({
        messages: { message: [{ text: "The record cannot be found." }], resultCode: "Error" },
      }),
    );
    await expect(AuthorizeNet.verifyWebhook(signed(body), connection, ENV)).rejects.toThrow(
      "Authorize.Net did not describe the payment: The record cannot be found.",
    );
    answerWith(503, "down");
    await expect(AuthorizeNet.verifyWebhook(signed(body), connection, ENV)).rejects.toThrow(
      "no reason given",
    );
    answerWith(200, JSON.stringify({ messages: { resultCode: "Ok" } }));
    await expect(AuthorizeNet.verifyWebhook(signed(body), connection, ENV)).rejects.toThrow(
      "did not describe the payment",
    );
  });

  test("a captured payment with no transaction id is not read back", async () => {
    const body = notification("net.authorize.payment.authcapture.created", { authAmount: 1 });
    expect(await AuthorizeNet.verifyWebhook(signed(body), connectionOf("test"), ENV)).toEqual({
      amount: 100,
      currency: "usd",
      id: "N1",
      type: "checkout.completed",
    });
    expect(sent).toEqual([]);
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
