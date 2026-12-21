/**
 * Server-request.ts — how a development host answers a server `Request` (spec.md §11.3): `jx dev`'s
 * stand-in for the site worker's route, and the `/__jx_server__` proxy an interpreting runtime
 * calls (server.md §3.3).
 *
 * The proxy is told which entry to run by the document's address and the entry's state key, and
 * reads the definition from the project's own files: never from the request, because a definition
 * the browser chose could send a secret anywhere.
 *
 * @docs framework/concepts/timing
 */

import { readFileSync } from "node:fs";
import {
  ServerRequestError,
  isRunnableServerRequest,
  runServerRequest,
} from "@jxsuite/compiler/server-request";
import type { ServerRequestDef, ServerRequestEnv } from "@jxsuite/compiler/server-request";
import { isJsonObject, isNonNullObject, isServerRequestDef } from "@jxsuite/schema/guards";
import { parseNativeDocument } from "@jxsuite/schema/jxn";
import { errorMessage } from "@jxsuite/schema/parse";
import { readProjectFile } from "@jxsuite/schema/project-file/node";
import type {
  JsonObject,
  JxElement,
  JxMutableNode,
  JxStateDefinition,
} from "@jxsuite/schema/types";
import { problem } from "./problem.ts";

/**
 * Run a server `Request` and answer as the site worker does: its value as JSON, `null` for none. A
 * failure answers `{ ok: false, error }` with the status the runner gave it, the cause included,
 * because this is a development host.
 *
 * @param {ServerRequestDef} def - The entry, read from the project
 * @param {JsonObject} args - What the caller sent
 * @param {ServerRequestEnv} env - The development environment
 * @param {typeof fetch} [fetchImpl] - The fetch to send with
 * @returns {Promise<Response>}
 */
export async function answerServerRequest(
  def: ServerRequestDef,
  args: JsonObject,
  env: ServerRequestEnv,
  fetchImpl?: typeof fetch,
): Promise<Response> {
  try {
    return Response.json((await runServerRequest(def, args, env, fetchImpl)) ?? null);
  } catch (error) {
    const status = error instanceof ServerRequestError ? error.status : 500;
    return Response.json({ error: errorMessage(error), ok: false }, { status });
  }
}

/** The first state entry named `key` in a document tree, depth first. */
function stateEntry(
  node: JxElement | JxMutableNode | string,
  key: string,
): JxStateDefinition | undefined {
  if (!isNonNullObject(node)) {
    return undefined;
  }
  const { state, children } = node;
  if (state && Object.hasOwn(state, key)) {
    return state[key];
  }
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = stateEntry(child, key);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

/** What {@link findServerRequest} answers: the entry, or the problem response to send instead. */
export type FoundServerRequest =
  | { ok: true; def: ServerRequestDef }
  | { ok: false; response: Response };

/**
 * The server `Request` named `key`: in the document at `documentPath`, else in the project's
 * `state`, which every page inherits.
 *
 * @param {string} documentPath - The document the runtime interpreted, already contained
 * @param {string} key - The entry's state key
 * @param {string} projectRoot - The active project
 * @returns {FoundServerRequest}
 */
export function findServerRequest(
  documentPath: string,
  key: string,
  projectRoot: string,
): FoundServerRequest {
  let entry: JxStateDefinition | undefined;
  try {
    entry = stateEntry(parseNativeDocument(readFileSync(documentPath, "utf8"), documentPath), key);
  } catch (error) {
    return { ok: false, response: problem("invalidRequest", errorMessage(error)) };
  }
  if (entry === undefined) {
    const read = readProjectFile(projectRoot);
    const state = read !== null && "config" in read ? read.config.state : undefined;
    entry = isJsonObject(state) ? state[key] : undefined;
  }
  if (!isServerRequestDef(entry)) {
    return {
      ok: false,
      response: problem("notFound", `No server Request "${key}" in the document or project state`),
    };
  }
  if (!isJsonObject(entry) || !isRunnableServerRequest(entry)) {
    return {
      ok: false,
      response: problem("invalidRequest", `Server Request "${key}" is not well-formed`),
    };
  }
  return { def: entry, ok: true };
}
