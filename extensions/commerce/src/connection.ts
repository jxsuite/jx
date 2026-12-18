/**
 * Connection — what a `CommerceConnection` entry says (extensions.md §13.4): which payment provider
 * takes the money, in which currency, where the visitor lands afterwards, which content type prices
 * the products, and the names of the variables holding the provider's credentials.
 *
 * Also the provider contract: what the mount hands a provider and what it answers. A provider is a
 * class carrying a `connector` block of kind `commerce` (§12).
 *
 * @docs framework/site/commerce
 */

import { isEnvName, isFunction, isJsonObject, isString } from "@jxsuite/schema/guards";
import type { HostEnvironment, ImplementationExport } from "@jxsuite/schema/format-registry";
import { parseRelationshipPointer } from "@jxsuite/schema/reference-view";
import type { RefTarget } from "@jxsuite/schema/reference-view";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";

/** `test` sends to the provider's sandbox; `live` takes real money. */
export type CommerceMode = "test" | "live";

/** The variable holding each credential, by the role the provider reads it as. */
export type Credentials = Readonly<Record<string, string>>;

/** A connection, checked. */
export interface CommerceConnectionEntry {
  /** The `connector.provider` id of the class that takes the payment. */
  provider: string;
  /** A test checkout refuses a `live` connection. */
  mode: CommerceMode;
  /** ISO 4217, lowercase. */
  currency: string;
  /** Where the visitor lands after paying: absolute, or a path on the site. */
  successUrl: string;
  /** Where the visitor lands after giving up. */
  cancelUrl: string;
  /** The content type a product is an entry of. */
  products: RefTarget | null;
  /** The product field holding its price, in major units (`42.5`). */
  priceField: string;
  /** The product field holding its name. */
  nameField: string;
  /** The variables holding the provider's credentials, by the role the provider reads them as. */
  credentials: Credentials;
  /**
   * The state entries to run when a verified notification reports an event, by event: their names,
   * from `{ "$ref": "#/state/<name>" }`, in the order written (extensions.md §13.3).
   */
  on: Hooks;
}

/** The events a connection's hooks answer. */
export type HookEvent = "checkout.completed" | "payment.failed";

/** A connection's hooks: the names of the entries to run, by event. */
export type Hooks = Partial<Record<HookEvent, string[]>>;

const HOOK_EVENTS: readonly HookEvent[] = ["checkout.completed", "payment.failed"];

/**
 * The name a `{ "$ref": "#/state/<name>" }` points at, or null.
 *
 * @param {JsonValue | undefined} value
 * @returns {string | null}
 */
export function stateRefName(value: JsonValue | undefined): string | null {
  const ref = isJsonObject(value) ? value.$ref : undefined;
  return isString(ref) ? (/^#\/state\/([^/]+)$/u.exec(ref)?.[1] ?? null) : null;
}

/** Read `on`: each event's hook, or list of hooks, as entry names. */
function hooksOf(value: JsonValue | undefined, problems: string[]): Hooks {
  const hooks: Hooks = {};
  if (value === undefined) {
    return hooks;
  }
  if (!isJsonObject(value)) {
    problems.push('on must map an event to the entries it runs: { "checkout.completed": … }');
    return hooks;
  }
  for (const [event, given] of Object.entries(value)) {
    const known = HOOK_EVENTS.find((name) => name === event);
    const names = (Array.isArray(given) ? given : [given]).map((ref) => stateRefName(ref));
    if (known === undefined) {
      problems.push(`on.${event} is not an event; use ${HOOK_EVENTS.join(" or ")}`);
    } else if (names.length === 0 || names.includes(null)) {
      problems.push(`on.${known} must point at state entries: { "$ref": "#/state/<name>" }`);
    } else {
      hooks[known] = names.filter((name) => name !== null);
    }
  }
  return hooks;
}

/** One line of a checkout, priced. */
export interface LineItem {
  name: string;
  quantity: number;
  /** Unit price in the currency's minor units, read from the product's content entry. */
  amount?: number;
  /** A price the provider's own catalog holds, when the checkout names one. */
  price?: string;
  /** The content entry's id, when it came from one. */
  product?: string;
}

/** What the mount asks a provider for. */
export interface CheckoutInput {
  items: LineItem[];
  currency: string;
  mode: CommerceMode;
  successUrl: string;
  cancelUrl: string;
  /**
   * The mount's return route for this checkout, for a provider that completes the payment when the
   * visitor comes back (`completeCheckout`); it then sends them on to `successUrl`.
   */
  returnUrl: string;
  /** The checkout entry's key, so the provider can carry it to the order. */
  reference: string;
  /** The payer's address, when the checkout reads one. */
  email?: string;
}

/** How the visitor gets to the provider's payment page. */
export type CheckoutIntent =
  | { kind: "redirect"; url: string }
  | { kind: "form-post"; action: string; fields: Record<string, string> };

/** A provider's notification, verified and normalized. */
export interface CommerceEvent {
  id: string;
  type: "checkout.completed" | "payment.failed" | "other";
  orderId?: string;
  amount?: number;
  currency?: string;
  email?: string;
}

/** What a commerce provider class answers. */
export interface CommerceProvider {
  createCheckout: (
    input: CheckoutInput,
    connection: CommerceConnectionEntry,
    env: HostEnvironment,
  ) => Promise<CheckoutIntent>;
  verifyWebhook: (
    request: Request,
    connection: CommerceConnectionEntry,
    env: HostEnvironment,
  ) => Promise<CommerceEvent | null>;
  /**
   * Complete a payment the visitor approved at the provider, given the query the provider sent them
   * back with. A provider that takes the payment on its own page leaves this out.
   */
  completeCheckout?: (
    query: URLSearchParams,
    connection: CommerceConnectionEntry,
    env: HostEnvironment,
  ) => Promise<void>;
}

/** A refusal the mount answers with its status. */
export class CommerceError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "CommerceError";
    this.status = status;
  }
}

const CURRENCY = /^[a-z]{3}$/u;
const URL_OR_PATH = /^(?:https?:\/\/|\/)/u;

/** A provider class as a host hands it over: checked with {@link isProvider} before it is called. */
export type ProviderExport = CommerceProvider | ImplementationExport | null | undefined;

/** Whether a class answers the provider contract. */
export function isProvider(value: ProviderExport): value is CommerceProvider {
  return (
    (typeof value === "function" || isJsonObject(value)) &&
    "createCheckout" in value &&
    isFunction(value.createCheckout) &&
    "verifyWebhook" in value &&
    isFunction(value.verifyWebhook)
  );
}

function text(value: JsonValue | undefined, fallback: string): string {
  return isString(value) && value !== "" ? value : fallback;
}

function credentialsOf(value: JsonValue | undefined, problems: string[]) {
  if (!isJsonObject(value)) {
    problems.push("credentials must name the variable each credential is read from");
    return {};
  }
  const named = new Map<string, string>();
  for (const [role, name] of Object.entries(value)) {
    if (isEnvName(name)) {
      named.set(role, name);
    } else {
      problems.push(`credentials.${role} must be a variable name`);
    }
  }
  return Object.fromEntries(named);
}

/**
 * Check a `CommerceConnection` entry.
 *
 * @param {JsonObject} entry - The entry as its document writes it
 * @returns {CommerceConnectionEntry | string[]} The connection, or what is wrong with it
 */
export function parseConnection(entry: JsonObject): CommerceConnectionEntry | string[] {
  const problems: string[] = [];
  const provider = isString(entry.provider) && entry.provider !== "" ? entry.provider : "";
  if (provider === "") {
    problems.push("provider must name a commerce provider, such as stripe");
  }
  const mode = entry.mode ?? "test";
  if (mode !== "test" && mode !== "live") {
    problems.push('mode must be "test" or "live"');
  }
  const currency = text(entry.currency, "usd").toLowerCase();
  if (!CURRENCY.test(currency)) {
    problems.push("currency must be an ISO 4217 code, such as usd");
  }
  const successUrl = text(entry.successUrl, "/");
  const cancelUrl = text(entry.cancelUrl, "/");
  for (const [key, url] of [
    ["successUrl", successUrl],
    ["cancelUrl", cancelUrl],
  ] as const) {
    if (!URL_OR_PATH.test(url)) {
      problems.push(`${key} must be an http(s) URL or a path starting with /`);
    }
  }
  let products: RefTarget | null = null;
  if (entry.products !== undefined) {
    products = isJsonObject(entry.products) ? parseRelationshipPointer(entry.products.$ref) : null;
    if (products === null) {
      problems.push('products must point at a content type: { "$ref": "#/content/<type>" }');
    }
  }
  const credentials = credentialsOf(entry.credentials, problems);
  const on = hooksOf(entry.on, problems);
  if (problems.length > 0) {
    return problems;
  }
  return {
    cancelUrl,
    credentials,
    currency,
    mode: mode === "live" ? "live" : "test",
    nameField: text(entry.nameField, "title"),
    on,
    priceField: text(entry.priceField, "price"),
    products,
    provider,
    successUrl,
  };
}

/**
 * The value of a credential, or a refusal naming the variable that is not set.
 *
 * @param {CommerceConnectionEntry} connection
 * @param {HostEnvironment} env
 * @param {string} role - The credential, as the provider reads it (`secretKey`)
 * @returns {string}
 */
export function credential(
  connection: CommerceConnectionEntry,
  env: HostEnvironment,
  role: string,
): string {
  const name = connection.credentials[role];
  if (name === undefined) {
    throw new CommerceError(500, `The connection names no variable for its ${role}`);
  }
  const value = env[name];
  if (!isString(value) || value === "") {
    throw new CommerceError(503, `${name} is not set`);
  }
  return value;
}

/** Currencies whose minor unit is the major unit (ISO 4217 exponent 0). */
const ZERO_DECIMAL = new Set([
  "bif",
  "clp",
  "djf",
  "gnf",
  "jpy",
  "kmf",
  "krw",
  "mga",
  "pyg",
  "rwf",
  "ugx",
  "vnd",
  "vuv",
  "xaf",
  "xof",
  "xpf",
]);

/**
 * A price in major units as the currency's minor units: `42.5` usd is `4250`, `500` jpy is `500`.
 *
 * @param {number} price
 * @param {string} currency - Lowercase ISO 4217
 * @returns {number}
 */
export function minorUnits(price: number, currency: string): number {
  return Math.round(ZERO_DECIMAL.has(currency) ? price : price * 100);
}

/**
 * Minor units as the decimal text a provider that prices in major units reads: `4250` usd is
 * `"42.50"`, `500` jpy is `"500"`.
 *
 * @param {number} amount - In the currency's minor units
 * @param {string} currency - Lowercase ISO 4217
 * @returns {string}
 */
export function majorUnits(amount: number, currency: string): string {
  return ZERO_DECIMAL.has(currency) ? String(amount) : (amount / 100).toFixed(2);
}
