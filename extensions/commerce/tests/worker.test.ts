import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { HostEnvironment } from "@jxsuite/schema/format-registry";
import { isString } from "@jxsuite/schema/guards";
import type { ReferenceView } from "@jxsuite/schema/reference-view";
import { publishAction } from "@jxsuite/schema/server-actions";
import type { JsonObject } from "@jxsuite/schema/types";
import type {
  CheckoutInput,
  CheckoutIntent,
  CommerceEvent,
} from "../src/CommerceConnection.class.jxn";
import { CommerceError } from "../src/CommerceConnection.class.jxn";
import { Commerce } from "../src/Commerce.class.jxn";
import type { CommerceEntries, CommerceMountOptions } from "../src/Commerce.class.jxn";

/** What the fake provider was asked. */
const asked: CheckoutInput[] = [];
let intent: CheckoutIntent = { kind: "redirect", url: "https://pay.example/s/1" };
let refuse: Error | null = null;
let verified: CommerceEvent | null = { id: "evt_1", type: "checkout.completed" };

const provider = {
  async createCheckout(input: CheckoutInput): Promise<CheckoutIntent> {
    asked.push(input);
    if (refuse) {
      throw refuse;
    }
    return intent;
  },
  async verifyWebhook(): Promise<CommerceEvent | null> {
    return verified;
  },
};

/** What the capturing provider was given back, and whether it fails. */
const completed: string[] = [];
let completeFails = false;

const capturing = {
  ...provider,
  async completeCheckout(query: URLSearchParams): Promise<void> {
    completed.push(query.get("token") ?? "");
    if (completeFails) {
      throw new CommerceError(502, "capture refused");
    }
  },
};

const view: ReferenceView = {
  content: { products: [{ data: { price: 12, title: "Coop" }, id: "coop" }] },
};

const ENTRIES: CommerceEntries = {
  "pages/live.json#/state/buy": {
    $prototype: "Checkout",
    connection: { $ref: "#/state/till" },
    items: [{ price: "price_1" }],
  },
  "pages/live.json#/state/till": {
    $prototype: "CommerceConnection",
    credentials: { secretKey: "LIVE_KEY" },
    mode: "live",
    provider: "stripe",
  },
  "pages/shop.json#/state/broken": { $prototype: "Checkout", items: [] },
  "pages/shop.json#/state/buy": {
    $prototype: "Checkout",
    connection: { $ref: "#/state/shop" },
    email: "${args.email}",
    items: [{ product: "${args.product}", quantity: "${args.count}" }],
  },
  "pages/shop.json#/state/elsewhere": {
    $prototype: "Checkout",
    connection: { $ref: "#/state/paypal" },
    items: [{ price: "p" }],
  },
  "pages/shop.json#/state/note": { $prototype: "Note" },
  "pages/shop.json#/state/orphan": {
    $prototype: "Checkout",
    connection: { $ref: "#/state/nowhere" },
    items: [{ price: "p" }],
  },
  "pages/pp.json#/state/buy": {
    $prototype: "Checkout",
    connection: { $ref: "#/state/pp" },
    items: [{ price: "p" }],
  },
  "pages/pp.json#/state/pp": {
    $prototype: "CommerceConnection",
    cancelUrl: "/cart/",
    credentials: {},
    provider: "capture",
    successUrl: "/paid/",
  },
  "project.json#/state/bad": { $prototype: "CommerceConnection", provider: "stripe" },
  "project.json#/state/paypal": {
    $prototype: "CommerceConnection",
    credentials: { secretKey: "PAYPAL_SECRET" },
    provider: "paypal",
  },
  "project.json#/state/shop": {
    $prototype: "CommerceConnection",
    credentials: { secretKey: "STRIPE_SECRET_KEY", webhookSecret: "STRIPE_WEBHOOK_SECRET" },
    products: { $ref: "#/content/products" },
    provider: "stripe",
    successUrl: "/thanks/",
  },
  "project.json#/state/usesBad": {
    $prototype: "Checkout",
    connection: { $ref: "#/state/bad" },
    items: [{ price: "p" }],
  },
};

const BASE = { basePath: "/_jx/commerce", connectors: { capture: capturing, stripe: provider } };
const options: CommerceMountOptions = { ...BASE, entries: ENTRIES, references: () => view };

const DEV: HostEnvironment = { JX_PROJECT_ROOT: "/site" };

async function call(
  path: string,
  body?: JsonObject | string,
  env: HostEnvironment = {},
  mounted: CommerceMountOptions = options,
): Promise<{ status: number; body: unknown }> {
  const handler = await Commerce.mount(mounted);
  const init: RequestInit =
    body === undefined
      ? { method: "GET" }
      : {
          body: isString(body) ? body : JSON.stringify(body),
          headers: { "Content-Type": isString(body) ? "text/plain" : "application/json" },
          method: "POST",
        };
  const res = await handler(new Request(`http://shop.test${path}`, init), env);
  return { body: res.status === 405 ? null : await res.json(), status: res.status };
}

/** The status an answer came with. */
async function statusOf(answer: Promise<{ status: number }>): Promise<number> {
  const { status } = await answer;
  return status;
}

function checkout(entry: string, args: JsonObject = {}, env: HostEnvironment = {}) {
  return call("/_jx/commerce/checkout", { args, entry }, env);
}

let errors: ReturnType<typeof spyOn>;

beforeEach(() => {
  asked.length = 0;
  completed.length = 0;
  completeFails = false;
  intent = { kind: "redirect", url: "https://pay.example/s/1" };
  refuse = null;
  verified = { id: "evt_1", type: "checkout.completed" };
  errors = spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  errors.mockRestore();
});

describe("POST /checkout", () => {
  test("opens the provider's checkout for the priced lines", async () => {
    const answer = await checkout("pages/shop.json#/state/buy", {
      count: "2",
      email: "buyer@example.com",
      product: "coop",
    });
    expect(answer).toEqual({
      body: { kind: "redirect", url: "https://pay.example/s/1" },
      status: 200,
    });
    expect(asked).toEqual([
      {
        cancelUrl: "http://shop.test/",
        currency: "usd",
        email: "buyer@example.com",
        items: [{ amount: 1200, name: "Coop", product: "coop", quantity: 2 }],
        mode: "test",
        reference: "pages/shop.json#/state/buy",
        returnUrl: "http://shop.test/_jx/commerce/return?entry=pages%2Fshop.json%23%2Fstate%2Fbuy",
        successUrl: "http://shop.test/thanks/",
      },
    ]);
  });

  test("finds an entry the project file declares, from any page", async () => {
    expect(await statusOf(checkout("pages/any.json#/state/usesBad"))).toBe(500);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  test("refuses what it cannot serve, naming no cause for its own faults", async () => {
    expect(await call("/_jx/commerce/checkout", "entry")).toEqual({
      body: { error: "Send the checkout as application/json" },
      status: 415,
    });
    expect(await call("/_jx/commerce/checkout", { args: {} })).toEqual({
      body: { error: 'Send { "entry": "<key>", "args": { … } }' },
      status: 400,
    });
    expect(await statusOf(checkout("pages/shop.json#/state/gone"))).toBe(404);
    expect(await statusOf(checkout("pages/shop.json#/state/note"))).toBe(404);
    expect(await statusOf(checkout("pages/shop.json#/state/orphan"))).toBe(404);
    expect(await statusOf(checkout("pages/shop.json#/state/buy", { product: "boat" }))).toBe(404);
    for (const key of ["broken", "elsewhere"]) {
      expect(await checkout(`pages/shop.json#/state/${key}`)).toEqual({
        body: { error: "The checkout could not be opened" },
        status: 500,
      });
    }
    expect(errors).toHaveBeenCalledTimes(2);
  });

  test("refuses a JSON body that does not parse", async () => {
    const handler = await Commerce.mount(options);
    const res = await handler(
      new Request("http://shop.test/_jx/commerce/checkout", {
        body: "{",
        headers: { "Content-Type": "application/json" },
        method: "POST",
      }),
      {},
    );
    expect(res.status).toBe(400);
  });

  test("answers a provider's refusal with its status", async () => {
    refuse = new CommerceError(503, "STRIPE_SECRET_KEY is not set");
    expect(await checkout("pages/shop.json#/state/buy", { product: "coop" })).toEqual({
      body: { error: "STRIPE_SECRET_KEY is not set" },
      status: 503,
    });
  });

  test("reads a body whose args are not an object as no args", async () => {
    const answer = await call("/_jx/commerce/checkout", {
      args: "coop",
      entry: "pages/shop.json#/state/buy",
    });
    expect(answer.body).toEqual({ error: "product is required" });
  });

  test("reads products from a references snapshot, and none without one", async () => {
    const snapshot = { ...options, references: view };
    const answer = await call(
      "/_jx/commerce/checkout",
      { args: { product: "coop" }, entry: "pages/shop.json#/state/buy" },
      {},
      snapshot,
    );
    expect(answer.status).toBe(200);
    const bare = { ...BASE, entries: ENTRIES };
    const none = await call(
      "/_jx/commerce/checkout",
      { args: { product: "coop" }, entry: "pages/shop.json#/state/buy" },
      {},
      bare,
    );
    expect(none.status).toBe(404);
  });
});

describe("a test checkout", () => {
  test("only the dev server opens one", async () => {
    const answer = await call("/_jx/commerce/checkout", {
      entry: "pages/shop.json#/state/buy",
      test: true,
    });
    expect(answer).toEqual({
      body: { error: "Only the dev server opens a test checkout" },
      status: 400,
    });
  });

  test("buys one of the first product, and says where", async () => {
    const answer = await call(
      "/_jx/commerce/checkout",
      { entry: "pages/shop.json#/state/buy", test: true },
      DEV,
    );
    expect(answer.body).toEqual({
      kind: "redirect",
      message: "Checkout opened at https://pay.example/s/1",
      ok: true,
      url: "https://pay.example/s/1",
    });
    expect(asked[0]?.items).toEqual([{ amount: 1200, name: "Coop", product: "coop", quantity: 1 }]);
  });

  test("names the form a form-post provider opens", async () => {
    intent = { action: "https://pay.example/form", fields: { token: "t" }, kind: "form-post" };
    const answer = await call(
      "/_jx/commerce/checkout",
      { entry: "pages/shop.json#/state/buy", test: true },
      DEV,
    );
    expect(answer.body).toMatchObject({ message: "Checkout opened at https://pay.example/form" });
  });

  test("refuses a live connection", async () => {
    const answer = await call(
      "/_jx/commerce/checkout",
      { entry: "pages/live.json#/state/buy", test: true },
      DEV,
    );
    expect(answer).toEqual({
      body: { error: "A test checkout needs a connection in test mode" },
      status: 400,
    });
  });
});

describe("GET /return", () => {
  async function back(query: string, method = "GET") {
    const handler = await Commerce.mount(options);
    const res = await handler(
      new Request(`http://shop.test/_jx/commerce/return?${query}`, { method }),
      {},
    );
    return { location: res.headers.get("location"), status: res.status };
  }

  test("lets the provider complete the payment, then sends the visitor to the success page", async () => {
    const entry = encodeURIComponent("pages/pp.json#/state/buy");
    expect(await back(`entry=${entry}&token=ORDER1`)).toEqual({
      location: "http://shop.test/paid/",
      status: 303,
    });
    expect(completed).toEqual(["ORDER1"]);
  });

  test("sends the visitor to the cancel page when the provider cannot complete it", async () => {
    completeFails = true;
    const entry = encodeURIComponent("pages/pp.json#/state/buy");
    expect(await back(`entry=${entry}&token=ORDER1`)).toEqual({
      location: "http://shop.test/cart/",
      status: 303,
    });
    expect(errors).toHaveBeenCalledTimes(1);
  });

  test("a provider that takes payment on its own page has nothing to complete", async () => {
    const entry = encodeURIComponent("pages/shop.json#/state/buy");
    expect(await back(`entry=${entry}`)).toEqual({
      location: "http://shop.test/thanks/",
      status: 303,
    });
  });

  test("refuses an unknown checkout, and anything but GET", async () => {
    const unknown = await back("entry=nope");
    const posted = await back("", "POST");
    expect(unknown.status).toBe(404);
    expect(posted.status).toBe(405);
  });
});

describe("POST /webhook/<connection>", () => {
  test("answers a verified notification with its type", async () => {
    expect(await call("/_jx/commerce/webhook/shop", "{}")).toEqual({
      body: { received: true, type: "checkout.completed" },
      status: 200,
    });
  });

  test("refuses a notification that does not verify, and an unknown connection", async () => {
    verified = null;
    expect(await call("/_jx/commerce/webhook/shop", "{}")).toEqual({
      body: { error: "The notification's signature does not verify" },
      status: 400,
    });
    expect(await statusOf(call("/_jx/commerce/webhook/nobody", "{}"))).toBe(404);
  });
});

describe("hooks", () => {
  const HOOKED: CommerceMountOptions = {
    ...BASE,
    entries: {
      "project.json#/state/hooked": {
        $prototype: "CommerceConnection",
        credentials: {},
        on: {
          "checkout.completed": [{ $ref: "#/state/confirm" }, { $ref: "#/state/record" }],
          "payment.failed": { $ref: "#/state/missing" },
        },
        provider: "stripe",
      },
    },
  };

  /** What each published action was handed, in order. */
  let ran: [string, JsonObject][] = [];
  let recordFails = false;

  /** A mount on a context where another mount published `confirm` and `record`. */
  async function hooked() {
    const ctx = {};
    publishAction(ctx, "project.json#/state/confirm", async (args) => {
      ran.push(["confirm", args]);
    });
    publishAction(ctx, "project.json#/state/record", async (args) => {
      if (recordFails) {
        throw new Error("the order store is down");
      }
      ran.push(["record", args]);
    });
    const handler = await Commerce.mount(HOOKED, ctx);
    return async () => {
      const res = await handler(
        new Request("http://shop.test/_jx/commerce/webhook/hooked", { body: "{}", method: "POST" }),
        {},
      );
      return res.status;
    };
  }

  beforeEach(() => {
    ran = [];
    recordFails = false;
  });

  test("a verified event runs its hooks in order, with the event and its total", async () => {
    verified = {
      amount: 8599,
      currency: "usd",
      email: "buyer@example.com",
      id: "evt_9",
      orderId: "O1",
      products: ["shed"],
      type: "checkout.completed",
    };
    const notify = await hooked();
    expect(await notify()).toBe(200);
    const args = {
      amount: 8599,
      currency: "usd",
      email: "buyer@example.com",
      id: "evt_9",
      orderId: "O1",
      products: ["shed"],
      total: "85.99",
      type: "checkout.completed",
    };
    expect(ran).toEqual([
      ["confirm", args],
      ["record", args],
    ]);
  });

  test("a provider's retry of a handled event runs no hook twice", async () => {
    const notify = await hooked();
    await notify();
    await notify();
    expect(ran.map(([name]) => name)).toEqual(["confirm", "record"]);
  });

  test("a failed hook fails the notification, so the provider retries it", async () => {
    recordFails = true;
    const notify = await hooked();
    expect(await notify()).toBe(500);
    recordFails = false;
    expect(await notify()).toBe(200);
    expect(ran.map(([name]) => name)).toEqual(["confirm", "confirm", "record"]);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  test("a hook no mount runs fails the notification", async () => {
    verified = { id: "evt_2", type: "payment.failed" };
    const notify = await hooked();
    expect(await notify()).toBe(500);
    expect(String(errors.mock.calls[0]?.[0])).toContain('no mount runs the hook "missing"');
  });

  test("an event with no hooks, or with no id, runs what it has and remembers nothing", async () => {
    verified = { id: "", type: "other" };
    const notify = await hooked();
    expect(await notify()).toBe(200);
    verified = { id: "", type: "checkout.completed" };
    await notify();
    await notify();
    expect(ran.map(([name]) => name)).toEqual(["confirm", "record", "confirm", "record"]);
    expect(ran[0]?.[1]).toEqual({ id: "", type: "checkout.completed" });
  });

  test("remembers a bounded number of events", async () => {
    const notify = await hooked();
    for (let at = 0; at <= 1000; at += 1) {
      verified = { id: `evt_${at}`, type: "checkout.completed" };
      await notify();
    }
    ran = [];
    verified = { id: "evt_0", type: "checkout.completed" };
    await notify();
    expect(ran).toHaveLength(2);
  });

  test("an amount with no currency has no total", async () => {
    verified = { amount: 5, id: "evt_3", type: "checkout.completed" };
    const notify = await hooked();
    await notify();
    expect(ran[0]?.[1]).toEqual({ amount: 5, id: "evt_3", type: "checkout.completed" });
  });
});

describe("routing", () => {
  test("answers only its own routes, and only to POST", async () => {
    expect(await statusOf(call("/_jx/commerce/other", {}))).toBe(404);
    expect(await statusOf(call("/_jx/commerce/webhook/a/b", {}))).toBe(404);
    expect(await call("/_jx/commerce/checkout")).toEqual({ body: null, status: 405 });
  });

  test("mounts with no entries", async () => {
    const answer = await call("/_jx/commerce/checkout", { entry: "x#/state/y" }, {}, BASE);
    expect(answer.status).toBe(404);
  });
});

describe("env", () => {
  test("lists each connection's credentials once, all secret", () => {
    expect(Commerce.env(ENTRIES)).toEqual([
      { description: "stripe secretKey", name: "LIVE_KEY", secret: true },
      { description: "paypal secretKey", name: "PAYPAL_SECRET", secret: true },
      { description: "stripe secretKey", name: "STRIPE_SECRET_KEY", secret: true },
      { description: "stripe webhookSecret", name: "STRIPE_WEBHOOK_SECRET", secret: true },
    ]);
  });
});
