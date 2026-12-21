/**
 * Remote-secrets — the secrets a deployed Cloudflare Worker or Pages project holds, listed by name
 * and set through the Cloudflare REST API, so wrangler is not needed (extensions.md §13.2).
 *
 * A value goes one way only: from the author to Cloudflare. Nothing here reads one back, and every
 * answer is names. Which deployment is meant comes from the project: a Pages project from
 * `build.deploy`, a Worker from the `name` in its `wrangler.jsonc`.
 *
 * @docs framework/site/environment
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readJsonc } from "@jxsuite/create/scaffold";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonValue, ProjectConfig } from "@jxsuite/schema/types";
import type { KeyValuePatch, RemoteSecretsResponse, RemoteSecretsTarget } from "@jxsuite/protocol";

/** The deployment whose secrets are meant. */
export interface RemoteTarget {
  kind: RemoteSecretsTarget["kind"];
  accountId: string;
  /** The Pages project's name, or the Worker script's. */
  name: string;
}

/** What `fetch` is to this module, so a test can answer for Cloudflare. */
export type CloudflareFetch = (url: string, init: RequestInit) => Promise<Response>;

const API = "https://api.cloudflare.com/client/v4";

/** A name a secret may have: what wrangler and `.dev.vars` accept. */
const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** The `name` a project's wrangler.jsonc gives its Worker, or null. */
function wranglerName(root: string): string | null {
  const path = resolve(root, "wrangler.jsonc");
  if (!existsSync(path)) {
    return null;
  }
  try {
    const config = readJsonc(readFileSync(path, "utf8"));
    return isJsonObject(config) && isString(config.name) ? config.name : null;
  } catch {
    return null;
  }
}

/**
 * The deployment a project's secrets belong to.
 *
 * @param root - The project root.
 * @param config - The project configuration.
 * @param accountId - The account the author chose, used when the project names none.
 * @throws {Error} When the project is not built for Cloudflare, or names no deployment.
 */
export function remoteTarget(root: string, config: ProjectConfig, accountId: string): RemoteTarget {
  const adapter = config.build?.adapter;
  const deploy = config.build?.deploy;
  const account = deploy?.accountId ?? accountId;
  if (!/^[0-9a-f]{32}$/u.test(account)) {
    throw new Error("Choose a Cloudflare account before reading its secrets");
  }
  if (adapter === "cloudflare-pages") {
    const name = deploy?.projectName ?? wranglerName(root);
    if (name === null) {
      throw new Error("Connect a Cloudflare Pages project before reading its secrets");
    }
    return { accountId: account, kind: "pages", name };
  }
  if (adapter === "cloudflare-workers") {
    const name = wranglerName(root);
    if (name === null) {
      throw new Error("wrangler.jsonc names no Worker, so there is nothing to read secrets from");
    }
    return { accountId: account, kind: "workers", name };
  }
  throw new Error("The project is not built for Cloudflare (build.adapter)");
}

/** A path segment, refused when it could reach a different API path. */
function segment(value: string): string {
  if (!/^[\w-]+$/u.test(value)) {
    throw new Error(`"${value}" is not a Cloudflare name`);
  }
  return value;
}

/** Call the API, and answer the envelope's `result`, or throw its errors. */
async function call(
  fetchImpl: CloudflareFetch,
  token: string,
  path: string,
  method = "GET",
  body?: JsonValue,
): Promise<JsonValue> {
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  const init: RequestInit = { headers, method };
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
    init.body = JSON.stringify(body);
  }
  const res = await fetchImpl(`${API}${path}`, init);
  let envelope: JsonValue = null;
  try {
    /* SAFETY: Response.json parses with JSON.parse and no reviver, which can only build objects,
       arrays, strings, finite numbers, Booleans and null: exactly JsonValue. */
    envelope = (await res.json()) as JsonValue;
  } catch {
    // An answer that is not JSON is reported by its status below.
  }
  if (!res.ok || !isJsonObject(envelope) || envelope.success === false) {
    const errors = isJsonObject(envelope) && Array.isArray(envelope.errors) ? envelope.errors : [];
    const messages = errors.flatMap((error) =>
      isJsonObject(error) && isString(error.message) ? [error.message] : [],
    );
    throw new Error(`Cloudflare API: ${messages.join("; ") || `HTTP ${res.status}`}`);
  }
  return envelope.result ?? null;
}

/** The base path of a target's resource. */
function resourcePath(target: RemoteTarget): string {
  const account = `/accounts/${segment(target.accountId)}`;
  return target.kind === "workers"
    ? `${account}/workers/scripts/${segment(target.name)}/secrets`
    : `${account}/pages/projects/${segment(target.name)}`;
}

/** The secret names a Pages project's production deployment holds. */
function pagesSecretNames(project: JsonValue): string[] {
  const configs = isJsonObject(project) ? project.deployment_configs : null;
  const production = isJsonObject(configs) ? configs.production : null;
  const vars = isJsonObject(production) ? production.env_vars : null;
  return Object.entries(isJsonObject(vars) ? vars : {})
    .filter(([, value]) => isJsonObject(value) && value.type === "secret_text")
    .map(([name]) => name);
}

/**
 * The secrets a deployment holds, by name.
 *
 * @param target - The deployment.
 * @param token - A Cloudflare API token that may read it.
 * @param fetchImpl - What reaches Cloudflare.
 */
export async function listRemoteSecrets(
  target: RemoteTarget,
  token: string,
  fetchImpl: CloudflareFetch = fetch,
): Promise<RemoteSecretsResponse> {
  const result = await call(fetchImpl, token, resourcePath(target));
  const names =
    target.kind === "workers"
      ? (Array.isArray(result) ? result : []).flatMap((item) =>
          isJsonObject(item) && isString(item.name) ? [item.name] : [],
        )
      : pagesSecretNames(result);
  return { names: names.toSorted(), target: { kind: target.kind, name: target.name } };
}

/**
 * Set and remove a deployment's secrets, and answer the names it then holds.
 *
 * @param target - The deployment.
 * @param patch - The values to set, by name, and the names to remove.
 * @param token - A Cloudflare API token that may edit it.
 * @param fetchImpl - What reaches Cloudflare.
 * @throws {Error} When a name is not one a secret may have, or Cloudflare refuses.
 */
export async function setRemoteSecrets(
  target: RemoteTarget,
  patch: KeyValuePatch,
  token: string,
  fetchImpl: CloudflareFetch = fetch,
): Promise<RemoteSecretsResponse> {
  const set = Object.entries(patch.set ?? {});
  const remove = patch.remove ?? [];
  for (const name of [...set.map(([key]) => key), ...remove]) {
    if (!SECRET_NAME.test(name)) {
      throw new Error(`"${name}" is not a name a secret may have`);
    }
  }
  const base = resourcePath(target);
  if (target.kind === "workers") {
    for (const [name, text] of set) {
      await call(fetchImpl, token, base, "PUT", { name, text, type: "secret_text" });
    }
    for (const name of remove) {
      await call(fetchImpl, token, `${base}/${segment(name)}`, "DELETE");
    }
  } else if (set.length > 0 || remove.length > 0) {
    // A Pages project's variables change in one PATCH; null removes one.
    const envVars: Record<string, JsonValue> = {};
    for (const [name, value] of set) {
      envVars[name] = { type: "secret_text", value };
    }
    for (const name of remove) {
      envVars[name] = null;
    }
    await call(fetchImpl, token, base, "PATCH", {
      deployment_configs: { production: { env_vars: envVars } },
    });
  }
  return listRemoteSecrets(target, token, fetchImpl);
}
