/**
 * Server-actions — what one mount does for another on the shared server context (extensions.md
 * §11): a mount that serves state entries publishes an action under an entry's key, and a later
 * mount runs it with arguments of its own, so one extension acts through another without depending
 * on it: a mount that sends messages publishes each one, and another mount's event hooks run them
 * (§13.3).
 *
 * @docs extending/extensions/server
 */

import type { HostEnvironment } from "./format-registry.ts";
import type { JsonObject } from "../types.ts";

/** An action another mount runs: it resolves once done, and throws what stopped it. */
export type ServerAction = (args: JsonObject, env: HostEnvironment) => Promise<void>;

/** The actions published so far, by `<document path>#/state/<name>`. */
export type ServerActions = Readonly<Record<string, ServerAction>>;

/**
 * The one mutable object a worker isolate hands every mount, in `order` (extensions.md §11). Mounts
 * communicate through it: the auth mount sets `auth`, and mounts publish `actions`.
 */
export interface JxServerContext {
  actions?: Map<string, ServerAction>;
}

/**
 * Publish an action under a state entry's key, replacing one published before.
 *
 * @param {JxServerContext} ctx - The shared server context
 * @param {string} key - `<document path>#/state/<name>`
 * @param {ServerAction} action
 * @returns {void}
 */
export function publishAction(ctx: JxServerContext, key: string, action: ServerAction): void {
  ctx.actions ??= new Map();
  ctx.actions.set(key, action);
}

/**
 * Every action published so far, by key.
 *
 * @param {JxServerContext} ctx - The shared server context
 * @returns {ServerActions}
 */
export function serverActions(ctx: JxServerContext): ServerActions {
  return Object.fromEntries(ctx.actions ?? []);
}
