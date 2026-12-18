/**
 * Server-request.ts — runs a `$prototype: "Request"` state entry with `timing: "server"` (spec.md
 * §11.3): the declarative server call, a request written as data and sent from the server, so the
 * secret it carries never reaches the browser.
 *
 * One module serves every host: the generated site worker imports it by path (compiler.md §6.3),
 * and `jx dev` and the `/__jx_server__` proxy call it in process (server.md §2, §3.3). Its own
 * imports resolve from the compiler's directory, so the worker bundle needs nothing the project did
 * not install.
 *
 * A definition is data the build read from a document, never from the request. What the caller
 * sends is `args`, and only the names the entry declares in `arguments` are read from it. A
 * template reads three roots and nothing else: `${env.NAME}` (one platform variable),
 * `${args.name}` (a declared argument) and `${steps.name.path}` (an earlier step's answer). A
 * string that is one template whole takes the value's own type; any other string interpolates its
 * text. In `url` every substituted value is percent-encoded, and an argument may not reach the
 * scheme or authority, so a caller can never choose the host a secret is sent to.
 *
 * @docs framework/concepts/timing
 */

import { isJsonObject, isNumber, isString } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import type { JsonObject, JsonValue, JxServerRequestDef } from "@jxsuite/schema/types";

/** One request: the entry itself, or one of its `steps`. */
export interface ServerRequestStep {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: JsonValue;
  /** How an object `body` is written: `json` (the default) or `form`. */
  encoding?: JxServerRequestDef["encoding"];
  /** A JSON Pointer (RFC 6901) into the answer; the entry's value is what it names. */
  pick?: string;
  /** Seconds a step's answer is reused by this isolate for the same resolved request. */
  cache?: number;
}

/** A server `Request` entry as a document declares it, once {@link isRunnableServerRequest} holds. */
export interface ServerRequestDef extends ServerRequestStep {
  $prototype: "Request";
  timing: "server";
  /** The arguments a caller may send, by name; the values are the page's, not read here. */
  arguments?: JsonObject;
  /** Requests sent first, in key order; each answer is `${steps.<key>…}` to the ones after it. */
  steps?: Record<string, ServerRequestStep>;
}

/** One route the site worker serves: a module's export, or a server `Request` it inlines. */
export interface SiteServerEntry {
  exportName: string;
  /**
   * A `./` path from the project root, a document's server script by its qualified specifier, or a
   * bare specifier, exactly as the worker bundle reads it. Empty for a server `Request`.
   */
  src: string;
  /** A server `Request`'s definition, which the host sends itself. */
  request?: ServerRequestDef;
  /**
   * The keys of the state entries it serves (`pages/shop.json#/state/record`), under which the host
   * publishes it as an action other mounts run (extensions.md §11).
   */
  stateKeys?: string[];
}

/**
 * The platform environment's variables: a Worker's `env` or the dev host's `process.env` merge. A
 * template reads text only, so a Worker's binding objects, which share `env`, are never read.
 */
export type ServerRequestEnv = Readonly<Record<string, string | undefined>>;

/** A failed call, with the status the route answers it with. */
export class ServerRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ServerRequestError";
    this.status = status;
  }
}

/** The template a string holds whole, or one inside it: `${root.path}`. */
const TEMPLATE = /\$\{\s*([A-Za-z_$][\w$]*)((?:\.[\w$-]+)*)\s*\}/g;
const WHOLE = /^\$\{\s*([A-Za-z_$][\w$]*)((?:\.[\w$-]+)*)\s*\}$/;
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
/** How long one upstream call may take before the entry fails. */
const TIMEOUT_MS = 30_000;

/** Values the per-isolate step cache holds, keyed by the resolved request. */
const stepCache = new Map<string, { value: JsonValue; expires: number }>();

/** Forget every cached step answer: a test's reset, and nothing else needs it. */
export function clearServerRequestCache(): void {
  stepCache.clear();
}

/** A template's root and path segments, as the source wrote them. */
interface TemplateRef {
  root: string;
  path: string[];
}

/** One `${…}` match as a {@link TemplateRef}. */
function refOf(root = "", path = ""): TemplateRef {
  return { path: path.split(".").filter(Boolean), root };
}

/** Every template in a value. */
function templatesIn(value: JsonValue | undefined): TemplateRef[] {
  if (isString(value)) {
    return [...value.matchAll(TEMPLATE)].map(([, root, path]) => refOf(root, path));
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => templatesIn(item));
  }
  if (isJsonObject(value)) {
    return Object.values(value).flatMap((item) => templatesIn(item));
  }
  return [];
}

/** What one template may read, by root, at one place in the entry. */
interface Readable {
  args: ReadonlySet<string>;
  steps: ReadonlySet<string>;
}

/** Why one template cannot be read here, or null when it can. */
function templateProblem({ root, path }: TemplateRef, readable: Readable): string | null {
  const [name] = path;
  if (root !== "env" && root !== "args" && root !== "steps") {
    return `\${${root}…} is not env, args or steps`;
  }
  if (name === undefined) {
    return `\${${root}} names nothing`;
  }
  if (root === "env" && path.length > 1) {
    return `\${env.${name}} reads a variable, and has no path below it`;
  }
  if (root === "args" && !readable.args.has(name)) {
    return `\${args.${name}} is not a declared argument`;
  }
  if (root === "steps" && !readable.steps.has(name)) {
    return `\${steps.${name}} is not an earlier step`;
  }
  return null;
}

/** The problems one request's members have, each prefixed with where it is. */
function stepProblems(step: JsonValue | undefined, where: string, readable: Readable): string[] {
  if (!isJsonObject(step)) {
    return [`${where} is not an object`];
  }
  const problems: string[] = [];
  const { url, method, encoding, headers, pick, cache } = step;
  if (!isString(url) || !/^https?:\/\//i.test(url)) {
    problems.push(`${where}: url must be a string that starts with https:// or http://`);
  } else {
    const authority = url.slice(url.indexOf("//") + 2).split("/")[0] ?? "";
    if (templatesIn(authority).some(({ root }) => root !== "env")) {
      problems.push(`${where}: url may read only env in its host`);
    }
  }
  if (method !== undefined && (!isString(method) || !METHODS.has(method.toUpperCase()))) {
    problems.push(`${where}: method must be one of ${[...METHODS].join(", ")}`);
  }
  if (encoding !== undefined && encoding !== "json" && encoding !== "form") {
    problems.push(`${where}: encoding must be "json" or "form"`);
  }
  if (headers !== undefined && !isJsonObject(headers)) {
    problems.push(`${where}: headers must be an object of strings`);
  }
  if (pick !== undefined && (!isString(pick) || (pick !== "" && !pick.startsWith("/")))) {
    problems.push(`${where}: pick must be a JSON Pointer such as /data/0`);
  }
  if (cache !== undefined && (!isNumber(cache) || cache <= 0)) {
    problems.push(`${where}: cache must be a number of seconds above 0`);
  }
  for (const ref of templatesIn([url ?? null, headers ?? null, step.body ?? null])) {
    const problem = templateProblem(ref, readable);
    if (problem !== null) {
      problems.push(`${where}: ${problem}`);
    }
  }
  return problems;
}

/**
 * Everything wrong with a server `Request` entry, for the build to refuse it with. An empty list
 * means every host can run it.
 *
 * @param {JsonObject} def - The entry as a document holds it, unchecked
 * @returns {string[]}
 */
export function serverRequestProblems(def: JsonObject): string[] {
  const args = new Set(isJsonObject(def.arguments) ? Object.keys(def.arguments) : []);
  if (def.steps !== undefined && !isJsonObject(def.steps)) {
    return ["steps must be an object of requests"];
  }
  const steps = isJsonObject(def.steps) ? Object.entries(def.steps) : [];
  const names = steps.map(([name]) => name);
  return [
    ...steps.flatMap(([name, step], index) =>
      stepProblems(step, `steps.${name}`, { args, steps: new Set(names.slice(0, index)) }),
    ),
    ...stepProblems(def, "the request", { args, steps: new Set(names) }),
  ];
}

/**
 * Whether an entry is a server `Request` every host can run: the shape {@link runServerRequest}
 * reads, with none of {@link serverRequestProblems}.
 *
 * @param {JsonObject} def
 * @returns {boolean}
 */
export function isRunnableServerRequest(def: JsonObject): def is JsonObject & ServerRequestDef {
  return (
    def.$prototype === "Request" &&
    def.timing === "server" &&
    serverRequestProblems(def).length === 0
  );
}

/** Read `path` under `value`, or undefined where it does not reach. */
function walk(value: JsonValue | undefined, path: readonly string[]): JsonValue | undefined {
  let at = value;
  for (const segment of path) {
    if (Array.isArray(at) && /^\d+$/.test(segment)) {
      at = at[Number(segment)];
    } else if (isJsonObject(at) && Object.hasOwn(at, segment)) {
      at = at[segment];
    } else {
      return undefined;
    }
  }
  return at;
}

/** What a template's root holds when one request is resolved. */
interface Scope {
  env: ServerRequestEnv;
  args: JsonObject;
  steps: JsonObject;
}

/** The value `${root.path}` names: an environment variable is read only when it is text. */
function lookup(scope: Scope, { root, path }: TemplateRef): JsonValue | undefined {
  if (root === "env") {
    const value = scope.env[path[0] ?? ""];
    return isString(value) ? value : undefined;
  }
  if (root === "args" || root === "steps") {
    return walk(scope[root], path);
  }
  throw new ServerRequestError(500, `\${${root}…} is not env, args or steps`);
}

/** A value as the text a template puts in a string. */
function textOf(value: JsonValue | undefined): string {
  if (value === undefined || value === null) {
    return "";
  }
  return isString(value) ? value : JSON.stringify(value);
}

/** Resolve every template in `value`; `encode` wraps each interpolated text (the url's). */
function resolveValue(
  value: JsonValue,
  scope: Scope,
  encode?: (text: string) => string,
): JsonValue {
  if (isString(value)) {
    const whole = encode ? null : WHOLE.exec(value);
    if (whole) {
      return lookup(scope, refOf(whole[1], whole[2])) ?? null;
    }
    return value.replaceAll(TEMPLATE, (_match, root: string, path: string) => {
      const text = textOf(lookup(scope, refOf(root, path)));
      return encode ? encode(text) : text;
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveValue(item, scope, encode));
  }
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolveValue(item, scope, encode)]),
    );
  }
  return value;
}

/** One request as `fetch` takes it. */
interface Outgoing {
  url: string;
  init: RequestInit;
}

/** The request one step sends, every template resolved. */
function requestOf(step: ServerRequestStep, scope: Scope): Outgoing {
  const url = textOf(resolveValue(step.url, scope, encodeURIComponent));
  const method = (step.method ?? (step.body === undefined ? "GET" : "POST")).toUpperCase();
  const headers = new Headers();
  for (const [name, value] of Object.entries(step.headers ?? {})) {
    headers.set(name, textOf(resolveValue(value, scope)));
  }
  const init: RequestInit = { headers, method };
  if (step.body !== undefined && method !== "GET" && method !== "HEAD") {
    const body = resolveValue(step.body, scope);
    if (step.encoding === "form" && isJsonObject(body)) {
      init.body = new URLSearchParams(
        Object.entries(body).map(([key, item]) => [key, textOf(item)]),
      ).toString();
      if (!headers.has("content-type")) {
        headers.set("content-type", "application/x-www-form-urlencoded");
      }
    } else if (isString(body)) {
      init.body = body;
    } else {
      init.body = JSON.stringify(body);
      if (!headers.has("content-type")) {
        headers.set("content-type", "application/json");
      }
    }
  }
  return { init, url };
}

/**
 * The value a JSON Pointer (RFC 6901) names in `value`, or null where it names nothing.
 *
 * @param {JsonValue} value
 * @param {string} [pointer]
 * @returns {JsonValue}
 */
export function pickPointer(value: JsonValue, pointer?: string): JsonValue {
  if (pointer === undefined || pointer === "") {
    return value;
  }
  const path = pointer
    .slice(1)
    .split("/")
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));
  return walk(value, path) ?? null;
}

/** An answer's body: parsed JSON when it reads as JSON, its text otherwise. */
function parseAnswer(text: string, contentType: string): JsonValue {
  if (!/\bjson\b/i.test(contentType) && !/^\s*[[{]/.test(text)) {
    return text;
  }
  try {
    /* SAFETY: `JSON.parse` returns a JSON value by definition. */
    return JSON.parse(text) as JsonValue;
  } catch {
    return text;
  }
}

/** Send one step and read its answer, from this isolate's cache when the step allows it. */
async function send(
  step: ServerRequestStep,
  scope: Scope,
  fetchImpl: typeof fetch,
  where: string,
): Promise<JsonValue> {
  const { url, init } = requestOf(step, scope);
  const key = step.cache
    ? JSON.stringify([url, init.method, [...new Headers(init.headers)], init.body])
    : "";
  const held = key ? stepCache.get(key) : undefined;
  if (held && held.expires > Date.now()) {
    return held.value;
  }
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new ServerRequestError(502, `${where} could not be sent: ${errorMessage(error)}`);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new ServerRequestError(502, `${where} was answered ${res.status}`);
  }
  const value = pickPointer(parseAnswer(text, res.headers.get("content-type") ?? ""), step.pick);
  if (key) {
    stepCache.set(key, { expires: Date.now() + (step.cache ?? 0) * 1000, value });
  }
  return value;
}

/**
 * Run a server `Request` entry: each step in order, then the request itself, and answer the value
 * its `pick` names. Only the arguments the entry declares are read from `args`.
 *
 * @param {ServerRequestDef} def - The entry, as the build read it
 * @param {JsonObject} args - What the caller sent
 * @param {ServerRequestEnv} env - The platform environment
 * @param {typeof fetch} [fetchImpl] - The fetch to send with
 * @returns {Promise<JsonValue>}
 * @throws {ServerRequestError} When a step or the request fails, or answers other than 2xx
 */
export async function runServerRequest(
  def: ServerRequestDef,
  args: JsonObject,
  env: ServerRequestEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<JsonValue> {
  const declared = Object.keys(isJsonObject(def.arguments) ? def.arguments : {});
  const scope: Scope = {
    args: Object.fromEntries(declared.map((name) => [name, args[name] ?? null])),
    env,
    steps: {},
  };
  for (const [name, step] of Object.entries(def.steps ?? {})) {
    scope.steps[name] = await send(step, scope, fetchImpl, `Step "${name}"`);
  }
  return send(def, scope, fetchImpl, "The request");
}
