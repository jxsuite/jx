/**
 * Checkout — what a `Checkout` entry says (extensions.md §13.4), and the line items a visitor's
 * request makes of it.
 *
 * The entry fixes what may be bought. A product is a content entry's id, written out or read from
 * the request (`${args.product}`); a quantity is a number, or read from the request too. Prices are
 * never read from the request: a product's comes from its content entry, and a `price` names one in
 * the provider's own catalog, which the visitor cannot choose.
 *
 * @docs framework/site/commerce
 */

import { isJsonObject, isNumber, isString } from "@jxsuite/schema/guards";
import { findReferencedEntry } from "@jxsuite/schema/reference-view";
import type { ReferenceView } from "@jxsuite/schema/reference-view";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import { CommerceError, minorUnits } from "./connection.ts";
import type { CommerceConnectionEntry, LineItem } from "./connection.ts";

/** A value written out, or read from the request's field of that name. */
export type Chosen<T> = { fixed: T } | { arg: string };

/** One line as the entry writes it. */
export interface ItemRule {
  product?: Chosen<string>;
  price?: string;
  quantity: Chosen<number>;
}

/** A checkout, checked. */
export interface CheckoutEntry {
  /** The `CommerceConnection` entry's name. */
  connection: string;
  items: ItemRule[];
  /** The most of one line a request may ask for. */
  maxQuantity: number;
  /** The request field holding the payer's address, when the checkout reads one. */
  email?: string;
}

const ARG = /^\$\{args\.([A-Za-z_$][\w$]*)\}$/u;
const EMAIL =
  /^[\w.!#$%&'*+/=?^`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/u;
const DEFAULT_MAX = 10;

function argOf(value: JsonValue | undefined): string | null {
  return isString(value) ? (ARG.exec(value)?.[1] ?? null) : null;
}

function connectionName(value: JsonValue | undefined): string | null {
  const ref = isJsonObject(value) ? value.$ref : undefined;
  return isString(ref) ? (/^#\/state\/([^/]+)$/u.exec(ref)?.[1] ?? null) : null;
}

function itemOf(value: JsonValue, at: number, problems: string[]): ItemRule | null {
  if (!isJsonObject(value)) {
    problems.push(`items[${at}] must be an object`);
    return null;
  }
  const rule: ItemRule = { quantity: { fixed: 1 } };
  const productArg = argOf(value.product);
  if (productArg !== null) {
    rule.product = { arg: productArg };
  } else if (isString(value.product) && value.product !== "") {
    rule.product = { fixed: value.product };
  }
  if (isString(value.price) && value.price !== "" && argOf(value.price) === null) {
    rule.price = value.price;
  } else if (value.price !== undefined) {
    problems.push(`items[${at}].price must name a catalog price, never a request field`);
  }
  if ((rule.product === undefined) === (rule.price === undefined)) {
    problems.push(`items[${at}] must name exactly one of product and price`);
  }
  const quantityArg = argOf(value.quantity);
  if (quantityArg !== null) {
    rule.quantity = { arg: quantityArg };
  } else if (Number.isInteger(value.quantity) && Number(value.quantity) >= 1) {
    rule.quantity = { fixed: Number(value.quantity) };
  } else if (value.quantity !== undefined) {
    problems.push(`items[${at}].quantity must be a whole number from 1, or \${args.<field>}`);
  }
  return rule;
}

/**
 * Check a `Checkout` entry.
 *
 * @param {JsonObject} entry - The entry as its document writes it
 * @returns {CheckoutEntry | string[]} The checkout, or what is wrong with it
 */
export function parseCheckout(entry: JsonObject): CheckoutEntry | string[] {
  const problems: string[] = [];
  const connection = connectionName(entry.connection);
  if (connection === null) {
    problems.push('connection must point at a CommerceConnection: { "$ref": "#/state/<name>" }');
  }
  const items: ItemRule[] = [];
  if (Array.isArray(entry.items) && entry.items.length > 0) {
    for (const [at, value] of entry.items.entries()) {
      const rule = itemOf(value, at, problems);
      if (rule) {
        items.push(rule);
      }
    }
  } else {
    problems.push("items must list at least one line");
  }
  const max = entry.maxQuantity ?? DEFAULT_MAX;
  if (!Number.isInteger(max) || Number(max) < 1 || Number(max) > 999) {
    problems.push("maxQuantity must be a whole number from 1 to 999");
  }
  const email = entry.email === undefined ? null : argOf(entry.email);
  if (entry.email !== undefined && email === null) {
    problems.push("email must be read from a request field: ${args.<field>}");
  }
  if (problems.length > 0 || connection === null) {
    return problems;
  }
  const checkout: CheckoutEntry = { connection, items, maxQuantity: Number(max) };
  if (email !== null) {
    checkout.email = email;
  }
  return checkout;
}

/** A request field as text: a form sends strings, a script may send numbers. */
function field(args: JsonObject, name: string): string | undefined {
  const value = args[name];
  return isString(value) ? value : isNumber(value) ? String(value) : undefined;
}

function chosenQuantity(rule: ItemRule, args: JsonObject, max: number): number {
  if ("fixed" in rule.quantity) {
    return Math.min(rule.quantity.fixed, max);
  }
  const raw = field(args, rule.quantity.arg) ?? "1";
  const quantity = /^\d{1,3}$/u.test(raw) ? Number(raw) : 0;
  if (quantity < 1 || quantity > max) {
    throw new CommerceError(400, `${rule.quantity.arg} must be a whole number from 1 to ${max}`);
  }
  return quantity;
}

function chosenProduct(product: Chosen<string>, args: JsonObject): string {
  if ("fixed" in product) {
    return product.fixed;
  }
  const id = field(args, product.arg);
  if (id === undefined || id === "") {
    throw new CommerceError(400, `${product.arg} is required`);
  }
  return id;
}

/** The line for a content product, priced from its entry. */
function productLine(
  id: string,
  quantity: number,
  connection: CommerceConnectionEntry,
  view: ReferenceView,
): LineItem {
  if (connection.products === null) {
    throw new TypeError("the connection names no products content type to price from");
  }
  const found = findReferencedEntry(view, connection.products, id);
  if (!found) {
    throw new CommerceError(404, `No product "${id}"`);
  }
  const price = found.data[connection.priceField];
  if (!isNumber(price) || !Number.isFinite(price) || price < 0) {
    throw new TypeError(`product "${id}" has no ${connection.priceField} to charge`);
  }
  const name = found.data[connection.nameField];
  return {
    amount: minorUnits(price, connection.currency),
    name: isString(name) && name !== "" ? name : id,
    product: id,
    quantity,
  };
}

/**
 * The lines a request buys: each product priced from its content entry, each quantity in bounds.
 *
 * @param {CheckoutEntry} checkout
 * @param {CommerceConnectionEntry} connection
 * @param {JsonObject} args - The request's fields
 * @param {ReferenceView} view - The content the connection's products point at
 * @returns {LineItem[]}
 */
export function lineItems(
  checkout: CheckoutEntry,
  connection: CommerceConnectionEntry,
  args: JsonObject,
  view: ReferenceView,
): LineItem[] {
  return checkout.items.map((rule) => {
    const quantity = chosenQuantity(rule, args, checkout.maxQuantity);
    if (rule.product !== undefined) {
      return productLine(chosenProduct(rule.product, args), quantity, connection, view);
    }
    // ParseCheckout gave every line without a product a catalog price.
    const price = rule.price ?? "";
    return { name: price, price, quantity };
  });
}

/**
 * The payer's address a request gives, when the checkout reads one.
 *
 * @param {CheckoutEntry} checkout
 * @param {JsonObject} args
 * @returns {string | undefined}
 */
export function payerEmail(checkout: CheckoutEntry, args: JsonObject): string | undefined {
  if (checkout.email === undefined) {
    return undefined;
  }
  const email = field(args, checkout.email)?.trim() ?? "";
  if (email === "") {
    return undefined;
  }
  if (!EMAIL.test(email)) {
    throw new CommerceError(400, `${checkout.email} must be an email address`);
  }
  return email;
}

/**
 * Request fields a test checkout sends: the first product for a product read from the request, one
 * of each, and no address.
 *
 * @param {CheckoutEntry} checkout
 * @param {CommerceConnectionEntry} connection
 * @param {ReferenceView} view
 * @returns {JsonObject}
 */
export function sampleArguments(
  checkout: CheckoutEntry,
  connection: CommerceConnectionEntry,
  view: ReferenceView,
): JsonObject {
  const first =
    connection.products === null
      ? undefined
      : view[connection.products.section]?.[connection.products.name]?.[0]?.id;
  const args: JsonObject = {};
  for (const rule of checkout.items) {
    if (rule.product !== undefined && "arg" in rule.product && first !== undefined) {
      args[rule.product.arg] = first;
    }
    if ("arg" in rule.quantity) {
      args[rule.quantity.arg] = "1";
    }
  }
  return args;
}
