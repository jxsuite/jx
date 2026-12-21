import { describe, expect, test } from "bun:test";
import {
  CommerceError,
  credential,
  isProvider,
  majorUnits,
  minorUnits,
  parseConnection,
} from "../src/CommerceConnection.class.jxn";
import type {
  CheckoutIntent,
  CommerceConnectionEntry,
  CommerceEvent,
} from "../src/CommerceConnection.class.jxn";

const STRIPE = { credentials: { secretKey: "STRIPE_SECRET_KEY" }, provider: "stripe" };

function connected(): CommerceConnectionEntry {
  const connection = parseConnection(STRIPE);
  if (Array.isArray(connection)) {
    throw new TypeError(connection.join("; "));
  }
  return connection;
}

describe("parseConnection", () => {
  test("fills what a connection leaves out", () => {
    expect(parseConnection(STRIPE)).toEqual({
      cancelUrl: "/",
      credentials: { secretKey: "STRIPE_SECRET_KEY" },
      currency: "usd",
      mode: "test",
      nameField: "title",
      on: {},
      priceField: "price",
      products: null,
      provider: "stripe",
      successUrl: "/",
    });
  });

  test("reads every setting it is given", () => {
    expect(
      parseConnection({
        ...STRIPE,
        cancelUrl: "https://shop.example/cart",
        currency: "EUR",
        mode: "live",
        nameField: "name",
        priceField: "cost",
        products: { $ref: "#/content/products" },
        successUrl: "/thanks/",
      }),
    ).toMatchObject({
      cancelUrl: "https://shop.example/cart",
      currency: "eur",
      mode: "live",
      nameField: "name",
      priceField: "cost",
      products: { name: "products", section: "content" },
      successUrl: "/thanks/",
    });
  });

  test("says everything wrong with a connection", () => {
    expect(parseConnection({})).toEqual([
      "provider must name a commerce provider, such as stripe",
      "credentials must name the variable each credential is read from",
    ]);
    expect(
      parseConnection({
        ...STRIPE,
        cancelUrl: "ftp://x",
        credentials: { secretKey: "not a name" },
        currency: "us",
        mode: "sandbox",
        products: { $ref: "content/products" },
        successUrl: "thanks",
      }),
    ).toEqual([
      'mode must be "test" or "live"',
      "currency must be an ISO 4217 code, such as usd",
      "successUrl must be an http(s) URL or a path starting with /",
      "cancelUrl must be an http(s) URL or a path starting with /",
      'products must point at a content type: { "$ref": "#/content/<type>" }',
      "credentials.secretKey must be a variable name",
    ]);
    expect(parseConnection({ ...STRIPE, products: "#/content/products" })).toEqual([
      'products must point at a content type: { "$ref": "#/content/<type>" }',
    ]);
  });
});

describe("credential", () => {
  test("reads the variable a role names", () => {
    expect(credential(connected(), { STRIPE_SECRET_KEY: "sk_test_1" }, "secretKey")).toBe(
      "sk_test_1",
    );
  });

  test("refuses a role with no variable, and a variable that is not set", () => {
    expect(() => credential(connected(), {}, "webhookSecret")).toThrow(
      new CommerceError(500, "The connection names no variable for its webhookSecret"),
    );
    let refused: unknown;
    try {
      credential(connected(), { STRIPE_SECRET_KEY: "" }, "secretKey");
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(CommerceError);
    expect(refused).toMatchObject({ message: "STRIPE_SECRET_KEY is not set", status: 503 });
  });
});

describe("minorUnits", () => {
  test("counts cents, and a zero-decimal currency's own units", () => {
    expect(minorUnits(42.5, "usd")).toBe(4250);
    expect(minorUnits(19.99, "eur")).toBe(1999);
    expect(minorUnits(500, "jpy")).toBe(500);
  });
});

describe("on", () => {
  const base = { credentials: {}, provider: "stripe" };

  test("reads each event's hook, or list of hooks, as entry names", () => {
    const connection = parseConnection({
      ...base,
      on: {
        "checkout.completed": [{ $ref: "#/state/confirm" }, { $ref: "#/state/record" }],
        "payment.failed": { $ref: "#/state/sorry" },
      },
    });
    expect(Array.isArray(connection) ? connection : connection.on).toEqual({
      "checkout.completed": ["confirm", "record"],
      "payment.failed": ["sorry"],
    });
    const none = parseConnection(base);
    expect(Array.isArray(none) ? none : none.on).toEqual({});
  });

  test("refuses what is not a map of events to state entries", () => {
    expect(parseConnection({ ...base, on: "confirm" })).toEqual([
      'on must map an event to the entries it runs: { "checkout.completed": … }',
    ]);
    expect(
      parseConnection({
        ...base,
        on: {
          "checkout.completed": [],
          "order.shipped": { $ref: "#/state/x" },
          "payment.failed": [{ $ref: "#/content/x" }],
        },
      }),
    ).toEqual([
      'on.checkout.completed must point at state entries: { "$ref": "#/state/<name>" }',
      "on.order.shipped is not an event; use checkout.completed or payment.failed",
      'on.payment.failed must point at state entries: { "$ref": "#/state/<name>" }',
    ]);
  });
});

describe("majorUnits", () => {
  test("writes minor units as the decimal a provider reads", () => {
    expect(majorUnits(4250, "usd")).toBe("42.50");
    expect(majorUnits(7, "eur")).toBe("0.07");
    expect(majorUnits(500, "jpy")).toBe("500");
  });
});

describe("isProvider", () => {
  test("is a class or object with both provider methods", () => {
    const createCheckout = async (): Promise<CheckoutIntent> => ({ kind: "redirect", url: "x" });
    const verifyWebhook = async (): Promise<CommerceEvent | null> => null;
    expect(isProvider({ createCheckout, verifyWebhook })).toBe(true);
    class Provider {
      static createCheckout = createCheckout;
      static verifyWebhook = verifyWebhook;
    }
    expect(isProvider(Provider)).toBe(true);
    expect(isProvider({ createCheckout: null })).toBe(false);
    expect(isProvider(null)).toBe(false);
  });
});
