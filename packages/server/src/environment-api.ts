/**
 * Environment-api — the `/__studio/environment` and `/__studio/cf/secrets` routes behind Studio's
 * Environment section (extensions.md §13.2), and the same two answers for a host without HTTP.
 *
 * The first lists every variable the project's server code reads. The second lists and sets the
 * deployed Worker's or Pages project's secrets through the Cloudflare API, with the token Studio
 * holds sent per request in `X-CF-Token` and the chosen account in `X-CF-Account`. Neither is
 * stored here, and no answer carries a secret's value.
 *
 * @docs framework/site/environment
 */

import { collectEnvironment } from "@jxsuite/compiler/environment";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import { readProjectFile } from "@jxsuite/schema/project-file/node";
import type { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
import type { JsonObject, ProjectConfig } from "@jxsuite/schema/types";
import type {
  CloudflareAuth,
  EnvironmentResponse,
  KeyValuePatch,
  RemoteSecretsResponse,
} from "@jxsuite/protocol";
import { resolveProjectRoot } from "./data-api.ts";
import { problem } from "./problem.ts";
import type { CloudflareFetch } from "./remote-secrets.ts";
import { listRemoteSecrets, remoteTarget, setRemoteSecrets } from "./remote-secrets.ts";

/** What the routes need from their host. */
export interface EnvironmentApiOptions {
  /** The project's extension registry. */
  registry: (projectRoot: string) => Promise<ExtensionRegistry>;
  /** What reaches Cloudflare; `fetch` unless a test answers for it. */
  fetchImpl?: CloudflareFetch;
}

/** A refusal, and whether it was the request's or Cloudflare's. */
export class EnvironmentError extends Error {
  readonly upstream: boolean;

  constructor(message: string, upstream = false) {
    super(message);
    this.name = "EnvironmentError";
    this.upstream = upstream;
  }
}

/** The project's configuration. */
function projectConfig(projectRoot: string): ProjectConfig {
  const read = readProjectFile(projectRoot);
  if (read === null) {
    throw new EnvironmentError("The folder has no project file");
  }
  if ("error" in read) {
    throw new EnvironmentError(read.error);
  }
  return read.config;
}

/** A patch from a request body: string values to set, names to remove; anything else is dropped. */
function patchOf(body: JsonObject): KeyValuePatch {
  const patch: KeyValuePatch = {};
  if (isJsonObject(body.set)) {
    patch.set = Object.fromEntries(
      Object.entries(body.set).filter((entry): entry is [string, string] => isString(entry[1])),
    );
  }
  if (Array.isArray(body.remove)) {
    patch.remove = body.remove.filter(isString);
  }
  return patch;
}

/**
 * Every variable the project's server code reads.
 *
 * @param projectRoot - The project root.
 * @param options - Its registry.
 * @throws {EnvironmentError} When the project file does not read.
 */
export async function environmentOf(
  projectRoot: string,
  options: EnvironmentApiOptions,
): Promise<EnvironmentResponse> {
  const config = projectConfig(projectRoot);
  const registry = await options.registry(projectRoot);
  return { vars: await collectEnvironment(projectRoot, config, registry) };
}

/**
 * The deployment's secret names, after setting and removing what `patch` names.
 *
 * @param projectRoot - The project root.
 * @param auth - Studio's Cloudflare connection.
 * @param patch - What to set and remove, or nothing to only list.
 * @param options - What reaches Cloudflare.
 * @throws {EnvironmentError} When the project names no deployment, or Cloudflare refuses.
 */
export async function remoteSecretsOf(
  projectRoot: string,
  auth: CloudflareAuth,
  patch: KeyValuePatch | null,
  options: EnvironmentApiOptions,
): Promise<RemoteSecretsResponse> {
  const config = projectConfig(projectRoot);
  if (auth.token === "") {
    throw new EnvironmentError("Connect Cloudflare first");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const target = remoteTarget(projectRoot, config, auth.accountId);
    return patch === null
      ? await listRemoteSecrets(target, auth.token, fetchImpl)
      : await setRemoteSecrets(target, patch, auth.token, fetchImpl);
  } catch (error) {
    const message = errorMessage(error);
    throw new EnvironmentError(message, message.startsWith("Cloudflare API:"));
  }
}

/**
 * Handle an environment or remote-secrets request; null when the path is neither.
 *
 * @param req - The request.
 * @param url - Its URL.
 * @param root - The server root.
 * @param activeProjectRoot - The activated Studio project, when any.
 * @param options - The registry, and what reaches Cloudflare.
 */
export async function handleEnvironmentApi(
  req: Request,
  url: URL,
  root: string,
  activeProjectRoot: string | null,
  options: EnvironmentApiOptions,
): Promise<Response | null> {
  const path = url.pathname;
  if (path !== "/__studio/environment" && path !== "/__studio/cf/secrets") {
    return null;
  }
  const allowed = path === "/__studio/environment" ? ["GET"] : ["GET", "PUT"];
  if (!allowed.includes(req.method)) {
    return problem("methodNotAllowed");
  }
  try {
    const projectRoot = resolveProjectRoot(url, root, activeProjectRoot);
    if (path === "/__studio/environment") {
      return Response.json(await environmentOf(projectRoot, options));
    }
    const token = req.headers.get("X-CF-Token");
    if (!token) {
      return problem("unauthorized", "Connect Cloudflare first (missing X-CF-Token header)");
    }
    const auth = { accountId: req.headers.get("X-CF-Account") ?? "", token };
    let patch: KeyValuePatch | null = null;
    if (req.method === "PUT") {
      const body: unknown = await req.json().catch(() => null);
      patch = isJsonObject(body) ? patchOf(body) : {};
    }
    return Response.json(await remoteSecretsOf(projectRoot, auth, patch, options));
  } catch (error) {
    if (error instanceof EnvironmentError && error.upstream) {
      return problem("upstreamFailure", error.message, { upstream: "cloudflare" });
    }
    return problem("invalidRequest", errorMessage(error));
  }
}
