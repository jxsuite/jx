import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { parseConnection } from "@jxsuite/commerce/CommerceConnection.class.jxn";
import type {
  CheckoutInput,
  CommerceConnectionEntry,
  CommerceMode,
} from "@jxsuite/commerce/CommerceConnection.class.jxn";
import { Stripe } from "../src/Stripe.class.jxn";

function connectionOf(mode: CommerceMode): CommerceConnectionEntry {
  const connection = parseConnection({
    credentials: { secretKey: "STRIPE_SECRET_KEY", webhookSecret: "STRIPE_WEBHOOK_SECRET" },
    mode,
    provider: "stripe",
  });
  if (Array.isArray(connection)) {
    throw new TypeError(connection.join("; "));
  }
  return connection;
}

const INPUT: CheckoutInput = {
  cancelUrl: "https://shop.test/",
  currency: "usd",
  items: [
    { amount: 4250, name: "Garden shed", product: "shed", quantity: 2 },
    { name: "price_1", price: "price_1", quantity: 1 },
  ],
  mode: "test",
  reference: "pages/shop.json#/state/buy",
  returnUrl: "https://shop.test/_jx/commerce/return?entry=x",
  successUrl: "https://shop.test/thanks/",
};

/** What was sent to Stripe. */
interface Sent {
  url: string;
  authorization: string | null;
  form: Record<string, string>;
}

let sent: Sent[] = [];

/** What one call sent, read off its init. */
function sentBy(url: string | URL | Request, init?: RequestInit): Sent {
  const form = new URLSearchParams(String(init?.body));
  return {
    authorization: new Headers(init?.headers).get("authorization"),
    form: Object.fromEntries(form),
    url: String(url),
  };
}

const realFetch = globalThis.fetch;

function answerWith(status: number, body: string) {
  sent = [];
  const answer = async (url: string | URL | Request, init?: RequestInit) => {
    sent.push(sentBy(url, init));
    return new Response(body, { status });
  };
  globalThis.fetch = Object.assign(answer, { preconnect: realFetch.preconnect });
}

beforeEach(() => {
  answerWith(200, JSON.stringify({ id: "cs_1", url: "https://checkout.stripe.com/c/cs_1" }));
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("createCheckout", () => {
  test("opens a session for the priced lines and redirects to it", async () => {
    const intent = await Stripe.createCheckout(
      { ...INPUT, email: "buyer@example.com" },
      connectionOf("test"),
      { STRIPE_SECRET_KEY: "sk_test_abc" },
    );
    expect(intent).toEqual({ kind: "redirect", url: "https://checkout.stripe.com/c/cs_1" });
    expect(sent).toEqual([
      {
        authorization: "Bearer sk_test_abc",
        form: {
          cancel_url: "https://shop.test/",
          customer_email: "buyer@example.com",
          "line_items[0][price_data][currency]": "usd",
          "line_items[0][price_data][product_data][name]": "Garden shed",
          "line_items[0][price_data][unit_amount]": "4250",
          "line_items[0][quantity]": "2",
          "line_items[1][price]": "price_1",
          "line_items[1][quantity]": "1",
          "metadata[jx_entry]": "pages/shop.json#/state/buy",
          mode: "payment",
          success_url: "https://shop.test/thanks/",
        },
        url: "https://api.stripe.com/v1/checkout/sessions",
      },
    ]);
  });

  test("a line with no amount is sent at zero", async () => {
    await Stripe.createCheckout(
      { ...INPUT, items: [{ name: "Gift", quantity: 1 }] },
      connectionOf("test"),
      { STRIPE_SECRET_KEY: "rk_test_abc" },
    );
    expect(sent[0]?.form["line_items[0][price_data][unit_amount]"]).toBe("0");
  });

  test("refuses a key of the other mode", async () => {
    await expect(
      Stripe.createCheckout(INPUT, connectionOf("test"), { STRIPE_SECRET_KEY: "sk_live_abc" }),
    ).rejects.toThrow("STRIPE_SECRET_KEY is a live key, and the connection is in test mode");
    await expect(
      Stripe.createCheckout(INPUT, connectionOf("live"), { STRIPE_SECRET_KEY: "sk_test_abc" }),
    ).rejects.toThrow("STRIPE_SECRET_KEY is a test key, and the connection is in live mode");
    const live = await Stripe.createCheckout(INPUT, connectionOf("live"), {
      STRIPE_SECRET_KEY: "sk_live_abc",
    });
    expect(live.kind).toBe("redirect");
  });

  test("reports Stripe's refusal, and an answer with no URL", async () => {
    const env = { STRIPE_SECRET_KEY: "sk_test_abc" };
    answerWith(400, JSON.stringify({ error: { message: "No such price: 'price_1'" } }));
    await expect(Stripe.createCheckout(INPUT, connectionOf("test"), env)).rejects.toThrow(
      "Stripe refused the checkout: No such price: 'price_1'",
    );
    answerWith(500, "down");
    await expect(Stripe.createCheckout(INPUT, connectionOf("test"), env)).rejects.toThrow(
      "Stripe refused the checkout: no reason given",
    );
    answerWith(200, JSON.stringify({ id: "cs_1" }));
    await expect(Stripe.createCheckout(INPUT, connectionOf("test"), env)).rejects.toThrow(
      "Stripe answered with no checkout URL",
    );
  });
});

const SECRET = "whsec_test_secret";
const ENV = { STRIPE_WEBHOOK_SECRET: SECRET };

/** A notification as Stripe signs it: `t=<seconds>,v1=<hex HMAC-SHA256 of "t.payload">`. */
function signed(payload: string, at = Math.floor(Date.now() / 1000), secret = SECRET): Request {
  const v1 = createHmac("sha256", secret).update(`${at}.${payload}`).digest("hex");
  return new Request("https://shop.test/_jx/commerce/webhook/shop", {
    body: payload,
    headers: { "Stripe-Signature": `t=${at},v1=ffff,v1=${v1},v0=old` },
    method: "POST",
  });
}

const COMPLETED = JSON.stringify({
  data: {
    object: {
      amount_total: 8500,
      currency: "usd",
      customer_details: { email: "buyer@example.com" },
      id: "cs_1",
    },
  },
  id: "evt_1",
  type: "checkout.session.completed",
});

describe("verifyWebhook", () => {
  test("reads a notification Stripe signed", async () => {
    expect(await Stripe.verifyWebhook(signed(COMPLETED), connectionOf("test"), ENV)).toEqual({
      amount: 8500,
      currency: "usd",
      email: "buyer@example.com",
      id: "evt_1",
      orderId: "cs_1",
      type: "checkout.completed",
    });
  });

  test("normalizes failures, other types, and sparse objects", async () => {
    const failed = JSON.stringify({
      data: { object: { customer_email: "x@example.com" } },
      id: "evt_2",
      type: "payment_intent.payment_failed",
    });
    expect(await Stripe.verifyWebhook(signed(failed), connectionOf("test"), ENV)).toEqual({
      email: "x@example.com",
      id: "evt_2",
      type: "payment.failed",
    });
    for (const payload of [{ type: 7 }, { data: {}, type: "customer.created" }]) {
      const request = signed(JSON.stringify(payload));
      expect(await Stripe.verifyWebhook(request, connectionOf("test"), ENV)).toEqual({
        id: "",
        type: "other",
      });
    }
  });

  test("refuses a stale, forged, unsigned or non-object notification", async () => {
    const connection = connectionOf("test");
    const old = Math.floor(Date.now() / 1000) - 600;
    expect(await Stripe.verifyWebhook(signed(COMPLETED, old), connection, ENV)).toBeNull();
    expect(
      await Stripe.verifyWebhook(signed(COMPLETED, undefined, "whsec_other"), connection, ENV),
    ).toBeNull();
    const unsigned = new Request("https://shop.test/", { body: COMPLETED, method: "POST" });
    expect(await Stripe.verifyWebhook(unsigned, connection, ENV)).toBeNull();
    expect(await Stripe.verifyWebhook(signed("[]"), connection, ENV)).toBeNull();
  });

  test("needs the signing secret", async () => {
    await expect(Stripe.verifyWebhook(signed(COMPLETED), connectionOf("test"), {})).rejects.toThrow(
      "STRIPE_WEBHOOK_SECRET is not set",
    );
  });
});
