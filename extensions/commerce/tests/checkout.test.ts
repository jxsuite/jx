import { describe, expect, test } from "bun:test";
import { lineItems, parseCheckout, payerEmail, sampleArguments } from "../src/Checkout.class.jxn";
import type { CheckoutEntry } from "../src/Checkout.class.jxn";
import { CommerceError, parseConnection } from "../src/CommerceConnection.class.jxn";
import type { CommerceConnectionEntry } from "../src/CommerceConnection.class.jxn";
import type { ReferenceView } from "@jxsuite/schema/reference-view";
import type { JsonObject } from "@jxsuite/schema/types";

const SHOP = { $ref: "#/state/shop" };

function checkoutOf(entry: JsonObject): CheckoutEntry {
  const checkout = parseCheckout(entry);
  if (Array.isArray(checkout)) {
    throw new TypeError(checkout.join("; "));
  }
  return checkout;
}

function connectionOf(entry: JsonObject): CommerceConnectionEntry {
  const connection = parseConnection({ credentials: {}, provider: "stripe", ...entry });
  if (Array.isArray(connection)) {
    throw new TypeError(connection.join("; "));
  }
  return connection;
}

const connection = connectionOf({ products: { $ref: "#/content/products" } });
const view: ReferenceView = {
  content: {
    products: [
      { data: { price: 42.5, title: "Garden shed" }, id: "shed" },
      { data: { price: "a lot" }, id: "barn" },
      { data: { price: 3 }, id: "nameless" },
    ],
  },
};

describe("parseCheckout", () => {
  test("reads fixed and requested products, catalog prices, quantities and the payer's field", () => {
    expect(
      parseCheckout({
        connection: SHOP,
        email: "${args.email}",
        items: [
          { product: "shed", quantity: 2 },
          { product: "${args.product}", quantity: "${args.count}" },
          { price: "price_123" },
        ],
        maxQuantity: 5,
      }),
    ).toEqual({
      connection: "shop",
      email: "email",
      items: [
        { product: { fixed: "shed" }, quantity: { fixed: 2 } },
        { product: { arg: "product" }, quantity: { arg: "count" } },
        { price: "price_123", quantity: { fixed: 1 } },
      ],
      maxQuantity: 5,
    });
  });

  test("says everything wrong with a checkout", () => {
    expect(parseCheckout({})).toEqual([
      'connection must point at a CommerceConnection: { "$ref": "#/state/<name>" }',
      "items must list at least one line",
    ]);
    expect(
      parseCheckout({
        connection: SHOP,
        email: "buyer@example.com",
        items: [
          "shed",
          { price: "${args.price}" },
          { price: "price_1", product: "shed" },
          { product: "shed", quantity: 0 },
        ],
        maxQuantity: 1000,
      }),
    ).toEqual([
      "items[0] must be an object",
      "items[1].price must name a catalog price, never a request field",
      "items[1] must name exactly one of product and price",
      "items[2] must name exactly one of product and price",
      "items[3].quantity must be a whole number from 1, or ${args.<field>}",
      "maxQuantity must be a whole number from 1 to 999",
      "email must be read from a request field: ${args.<field>}",
    ]);
    expect(parseCheckout({ connection: { $ref: "#/content/x" }, items: [] })).toHaveLength(2);
  });
});

describe("lineItems", () => {
  test("prices each product from its content entry, in minor units", () => {
    const checkout = checkoutOf({
      connection: SHOP,
      items: [{ product: "shed", quantity: 50 }, { product: "${args.product}" }, { price: "p_1" }],
      maxQuantity: 3,
    });
    expect(lineItems(checkout, connection, { product: "nameless" }, view)).toEqual([
      { amount: 4250, name: "Garden shed", product: "shed", quantity: 3 },
      { amount: 300, name: "nameless", product: "nameless", quantity: 1 },
      { name: "p_1", price: "p_1", quantity: 1 },
    ]);
  });

  test("reads a requested quantity, as text or a number, within bounds", () => {
    const checkout = checkoutOf({
      connection: SHOP,
      items: [{ product: "shed", quantity: "${args.count}" }],
      maxQuantity: 10,
    });
    expect(lineItems(checkout, connection, { count: 4 }, view)[0]?.quantity).toBe(4);
    expect(lineItems(checkout, connection, {}, view)[0]?.quantity).toBe(1);
    for (const count of ["0", "11", "two"]) {
      expect(() => lineItems(checkout, connection, { count }, view)).toThrow(
        "count must be a whole number from 1 to 10",
      );
    }
  });

  test("refuses a missing or unknown product, and a product with no price", () => {
    const checkout = checkoutOf({ connection: SHOP, items: [{ product: "${args.product}" }] });
    expect(() => lineItems(checkout, connection, {}, view)).toThrow("product is required");
    expect(() => lineItems(checkout, connection, { product: "" }, view)).toThrow(
      "product is required",
    );
    expect(() => lineItems(checkout, connection, { product: "boat" }, view)).toThrow(
      'No product "boat"',
    );
    expect(() => lineItems(checkout, connection, { product: "barn" }, view)).toThrow(
      '"barn" is not for sale',
    );
    expect(() => lineItems(checkout, connection, { product: "barn" }, view)).toThrow(
      expect.objectContaining({ name: "CommerceError", status: 409 }),
    );
    expect(() => lineItems(checkout, connection, { product: "barn" }, view)).toThrow(CommerceError);
    expect(() => lineItems(checkout, connectionOf({}), { product: "shed" }, view)).toThrow(
      "names no products content type",
    );
  });
});

describe("payerEmail", () => {
  const checkout = checkoutOf({
    connection: SHOP,
    email: "${args.email}",
    items: [{ price: "p" }],
  });

  test("reads the field the checkout names, when it is filled in", () => {
    expect(payerEmail(checkout, { email: " buyer@example.com " })).toBe("buyer@example.com");
    expect(payerEmail(checkout, { email: "" })).toBeUndefined();
    expect(
      payerEmail(checkoutOf({ connection: SHOP, items: [{ price: "p" }] }), {}),
    ).toBeUndefined();
  });

  test("refuses what is not an address", () => {
    expect(() => payerEmail(checkout, { email: "nobody" })).toThrow(
      "email must be an email address",
    );
  });
});

describe("sampleArguments", () => {
  test("asks for the first product and one of each", () => {
    const checkout = checkoutOf({
      connection: SHOP,
      items: [{ product: "${args.product}", quantity: "${args.count}" }, { product: "shed" }],
    });
    expect(sampleArguments(checkout, connection, view)).toEqual({ count: "1", product: "shed" });
    expect(sampleArguments(checkout, connectionOf({}), view)).toEqual({ count: "1" });
  });
});
