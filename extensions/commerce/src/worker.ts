/**
 * Worker — the `/_jx/commerce` mount (extensions.md §13.4): opens a provider's checkout for the
 * lines a `Checkout` entry fixes, and takes the provider's notifications.
 *
 * `POST <basePath>/checkout` takes `{ entry, args }`: the key of a `Checkout` entry the mount
 * received through `stateClasses` (§11.2), and the visitor's fields. The mount prices the lines
 * from the content the connection points at (`references`), asks the connection's provider for a
 * checkout, and answers how the visitor reaches it. `POST <basePath>/webhook/<connection>` hands
 * the provider the notification to verify, and answers `400` when its signature does not.
 *
 * @docs framework/site/commerce
 */

import { isFunction, isJsonObject, isString } from "@jxsuite/schema/guards";
import { isJsonRequest } from "@jxsuite/schema/media-type";
import { errorMessage } from "@jxsuite/schema/parse";
import { serverActions } from "@jxsuite/schema/server-actions";
import type { JxServerContext } from "@jxsuite/schema/server-actions";
import { findProjectEntry, findSiblingEntry, findStateEntry } from "@jxsuite/schema/state-entry";
import type {
  EnvRequirement,
  HostEnvironment,
  MountHandler,
  MountOptions,
} from "@jxsuite/schema/format-registry";
import type { ReferenceView } from "@jxsuite/schema/reference-view";
import type { JsonObject } from "@jxsuite/schema/types";
import { lineItems, parseCheckout, payerEmail, sampleArguments } from "./checkout.ts";
import type { CheckoutEntry } from "./checkout.ts";
import { CommerceError, isProvider, majorUnits, parseConnection } from "./connection.ts";
import type {
  CheckoutInput,
  CheckoutIntent,
  CommerceConnectionEntry,
  CommerceEvent,
  CommerceProvider,
  ProviderExport,
} from "./connection.ts";

/** The mount's entries, keyed `<document path>#/state/<name>`. */
export type CommerceEntries = Readonly<Record<string, JsonObject>>;

/** The mount options this mount reads (extensions.md §11). */
export interface CommerceMountOptions {
  basePath: string;
  /** Provider classes by `connector.provider` id; a commerce one answers the provider contract. */
  connectors: Readonly<Record<string, ProviderExport>>;
  entries?: CommerceEntries;
  references?: MountOptions["references"];
}

/** What a mount hands the request handlers. */
interface Served {
  entries: CommerceEntries;
  connectors: CommerceMountOptions["connectors"];
  references: () => Promise<ReferenceView>;
  /** `<basePath>/return`, where a provider sends the visitor back. */
  returnPath: string;
  /** The shared server context, where other mounts publish the actions hooks run. */
  ctx: JxServerContext;
  /** The ids of the events whose hooks have run in this isolate. */
  handled: Set<string>;
}

function json(status: number, body: JsonObject): Response {
  return Response.json(body, { status });
}

interface Found<T> {
  key: string;
  value: T;
}

function checkoutFor(entries: CommerceEntries, key: string): Found<CheckoutEntry> {
  const found = findStateEntry(entries, key);
  const entry = found === undefined ? undefined : entries[found];
  if (found === undefined || entry?.$prototype !== "Checkout") {
    throw new CommerceError(404, `No Checkout entry "${key}"`);
  }
  const parsed = parseCheckout(entry);
  if (Array.isArray(parsed)) {
    throw new TypeError(`"${found}": ${parsed.join("; ")}`);
  }
  return { key: found, value: parsed };
}

function connectionAt(entries: CommerceEntries, key: string | undefined): CommerceConnectionEntry {
  const entry = key === undefined ? undefined : entries[key];
  if (key === undefined || entry?.$prototype !== "CommerceConnection") {
    throw new CommerceError(404, "No CommerceConnection by that name");
  }
  const connection = parseConnection(entry);
  if (Array.isArray(connection)) {
    throw new TypeError(`"${key}": ${connection.join("; ")}`);
  }
  return connection;
}

function providerFor(served: Served, connection: CommerceConnectionEntry): CommerceProvider {
  const provider = served.connectors[connection.provider];
  if (!isProvider(provider)) {
    throw new TypeError(
      `no commerce provider "${connection.provider}" is installed: add its extension, such as ` +
        `@jxsuite/commerce-${connection.provider}`,
    );
  }
  return provider;
}

/** A return URL as the provider needs it: absolute, against the site the request came to. */
function absolute(url: string, request: Request): string {
  return new URL(url, request.url).href;
}

interface CheckoutRequest {
  key: string;
  args: JsonObject;
  test: boolean;
}

async function readRequest(request: Request): Promise<CheckoutRequest> {
  if (!isJsonRequest(request)) {
    throw new CommerceError(415, "Send the checkout as application/json");
  }
  const body: unknown = await request.json().catch(() => null);
  if (!isJsonObject(body) || !isString(body.entry)) {
    throw new CommerceError(400, 'Send { "entry": "<key>", "args": { … } }');
  }
  return {
    args: isJsonObject(body.args) ? body.args : {},
    key: body.entry,
    test: body.test === true,
  };
}

async function checkout(request: Request, env: HostEnvironment, served: Served) {
  const { args, key, test } = await readRequest(request);
  if (test && !isString(env.JX_PROJECT_ROOT)) {
    throw new CommerceError(400, "Only the dev server opens a test checkout");
  }
  const found = checkoutFor(served.entries, key);
  const connection = connectionAt(
    served.entries,
    findSiblingEntry(served.entries, found.key, found.value.connection),
  );
  if (test && connection.mode === "live") {
    throw new CommerceError(400, "A test checkout needs a connection in test mode");
  }
  const view = await served.references();
  const sent = test ? sampleArguments(found.value, connection, view) : args;
  const back = new URL(served.returnPath, request.url);
  back.searchParams.set("entry", found.key);
  const input: CheckoutInput = {
    cancelUrl: absolute(connection.cancelUrl, request),
    currency: connection.currency,
    items: lineItems(found.value, connection, sent, view),
    mode: connection.mode,
    reference: found.key,
    returnUrl: back.href,
    successUrl: absolute(connection.successUrl, request),
  };
  const email = payerEmail(found.value, sent);
  if (email !== undefined) {
    input.email = email;
  }
  const intent: CheckoutIntent = await providerFor(served, connection).createCheckout(
    input,
    connection,
    env,
  );
  if (!test) {
    return json(200, intent);
  }
  const where = intent.kind === "redirect" ? intent.url : intent.action;
  return json(200, { ...intent, message: `Checkout opened at ${where}`, ok: true });
}

async function webhook(
  request: Request,
  env: HostEnvironment,
  served: Served,
  name: string,
): Promise<Response> {
  const key = findProjectEntry(served.entries, name);
  const connection = connectionAt(served.entries, key);
  const event = await providerFor(served, connection).verifyWebhook(request, connection, env);
  if (event === null) {
    return json(400, { error: "The notification's signature does not verify" });
  }
  const hooks = event.type === "other" ? [] : (connection.on[event.type] ?? []);
  const seen = event.id !== "" && served.handled.has(event.id);
  if (hooks.length > 0 && !seen && key !== undefined) {
    await runHooks(served, key, hooks, event, env);
    remember(served.handled, event.id);
  }
  return json(200, { received: true, type: event.type });
}

/** How many handled event ids an isolate remembers, so a provider's retry runs no hook twice. */
const REMEMBERED = 1000;

function remember(handled: Set<string>, id: string): void {
  if (id === "") {
    return;
  }
  handled.add(id);
  for (const old of handled) {
    if (handled.size <= REMEMBERED) {
      break;
    }
    handled.delete(old);
  }
}

/** What a hook is handed: the event, with its amount also in major units as `total`. */
function hookArguments(event: CommerceEvent): JsonObject {
  const args: JsonObject = { id: event.id, type: event.type };
  for (const field of ["orderId", "currency", "email"] as const) {
    const value = event[field];
    if (value !== undefined) {
      args[field] = value;
    }
  }
  if (event.amount !== undefined) {
    args.amount = event.amount;
    if (event.currency !== undefined) {
      args.total = majorUnits(event.amount, event.currency);
    }
  }
  return args;
}

/**
 * Run a connection's hooks for an event, in order, through the actions other mounts published
 * (extensions.md §11). A hook nobody published, or one that throws, fails the notification, so the
 * provider sends it again.
 */
async function runHooks(
  served: Served,
  from: string,
  names: string[],
  event: CommerceEvent,
  env: HostEnvironment,
): Promise<void> {
  const actions = serverActions(served.ctx);
  const args = hookArguments(event);
  for (const name of names) {
    const found = findSiblingEntry(actions, from, name);
    const action = found === undefined ? undefined : actions[found];
    if (action === undefined) {
      throw new TypeError(`"${from}": no mount runs the hook "${name}"`);
    }
    await action(args, env);
  }
}

/**
 * The visitor is back from the provider: let it complete the payment, then send them on to the
 * success page, or to the cancel page when it could not.
 */
async function returned(request: Request, env: HostEnvironment, served: Served): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const found = checkoutFor(served.entries, query.get("entry") ?? "");
  const connection = connectionAt(
    served.entries,
    findSiblingEntry(served.entries, found.key, found.value.connection),
  );
  const provider = providerFor(served, connection);
  let landing = connection.successUrl;
  if (provider.completeCheckout) {
    try {
      await provider.completeCheckout(query, connection, env);
    } catch (error) {
      console.error(`@jxsuite/commerce: ${errorMessage(error)}`);
      landing = connection.cancelUrl;
    }
  }
  return new Response(null, {
    headers: { Location: absolute(landing, request) },
    status: 303,
  });
}

/** Answer a refusal with its status, and anything else as a 500 that names no cause. */
async function answer(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof CommerceError) {
      return json(error.status, { error: error.message });
    }
    console.error(`@jxsuite/commerce: ${errorMessage(error)}`);
    return json(500, { error: "The checkout could not be opened" });
  }
}

/**
 * The variables the entries read: each connection's credentials, all secret.
 *
 * @param {CommerceEntries} entries
 * @returns {EnvRequirement[]}
 */
function envNeeds(entries: CommerceEntries): EnvRequirement[] {
  const needs = new Map<string, EnvRequirement>();
  for (const entry of Object.values(entries)) {
    const connection = entry.$prototype === "CommerceConnection" ? parseConnection(entry) : [];
    if (Array.isArray(connection)) {
      continue;
    }
    for (const [role, name] of Object.entries(connection.credentials)) {
      needs.set(name, {
        description: `${connection.provider} ${role}`,
        name,
        secret: true,
      });
    }
  }
  return [...needs.values()];
}

/**
 * Serve `<basePath>/checkout`, `<basePath>/return` and `<basePath>/webhook/<connection>` with the
 * mount's entries.
 *
 * @param {CommerceMountOptions} options
 * @param {JxServerContext} [ctx] - The shared server context
 * @returns {Promise<MountHandler>}
 */
async function mount(
  options: CommerceMountOptions,
  ctx: JxServerContext = {},
): Promise<MountHandler> {
  const { references } = options;
  const served: Served = {
    connectors: options.connectors,
    ctx,
    handled: new Set(),
    entries: options.entries ?? {},
    references: async () => (isFunction(references) ? references() : (references ?? {})),
    returnPath: `${options.basePath}/return`,
  };
  const checkoutPath = `${options.basePath}/checkout`;
  const webhookPrefix = `${options.basePath}/webhook/`;
  return async (request, env) => {
    const path = new URL(request.url).pathname;
    if (path === served.returnPath) {
      return request.method === "GET"
        ? answer(() => returned(request, env, served))
        : new Response(null, { headers: { Allow: "GET" }, status: 405 });
    }
    const name = path.startsWith(webhookPrefix) ? path.slice(webhookPrefix.length) : null;
    if (path !== checkoutPath && (name === null || !/^[\w$-]+$/u.test(name))) {
      return json(404, { error: "Not found" });
    }
    if (request.method !== "POST") {
      return new Response(null, { headers: { Allow: "POST" }, status: 405 });
    }
    return answer(() =>
      name === null ? checkout(request, env, served) : webhook(request, env, served, name),
    );
  };
}

/** The `/_jx/commerce` mount class: its roles, by name (extensions.md §8, §11). */
export const Commerce = { env: envNeeds, mount };
