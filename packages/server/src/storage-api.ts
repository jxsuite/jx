/**
 * Storage-api — an external store as an editing host shows it (specs/storage.md §9): one page of a
 * folder for the media library, and a file's bytes at its site URL for the canvas and previews.
 *
 * The server is core and never imports a storage extension: every store is opened through the
 * project's registry ({@link projectStores}). Neither answer names a credential.
 */

import {
  STORE_THUMB_PARAM,
  StoreError,
  parseStoreUrl,
  storeUrl,
} from "@jxsuite/schema/asset-store";
import type { AssetStore, StoreEntry, StoreErrorCode } from "@jxsuite/schema/asset-store";
import { storeOpener } from "@jxsuite/compiler/asset-stores";
import { errorMessage } from "@jxsuite/schema/parse";
import type { MediaStoreListRequest, ProblemTypeName, StoreListing } from "@jxsuite/protocol";
import { resolveProjectRoot } from "./data-api.ts";
import { fileResponse } from "./file-response.ts";
import { problem } from "./problem.ts";
import { projectStores } from "./resolve.ts";

/** The problem type each refusal is reported as. */
const PROBLEMS: Readonly<Record<StoreErrorCode, ProblemTypeName>> = {
  config: "invalidRequest",
  denied: "upstreamFailure",
  exists: "conflict",
  "invalid-path": "invalidRequest",
  "not-found": "notFound",
  reserved: "invalidRequest",
  unavailable: "upstreamFailure",
  unsupported: "capabilityUnavailable",
};

function storeProblem(cause: unknown): Response {
  return problem(
    cause instanceof StoreError ? PROBLEMS[cause.code] : "internalError",
    errorMessage(cause),
  );
}

/** One page of a folder of a declared store. */
export async function listMediaStore(
  projectRoot: string,
  request: MediaStoreListRequest,
): Promise<StoreListing> {
  const open = storeOpener(() => projectStores(projectRoot));
  let store: AssetStore;
  try {
    store = await open(request.store);
  } catch (error) {
    // Undeclared, or a definition its extension refused: the message says which.
    throw new StoreError("config", errorMessage(error));
  }
  return store.list(request.dir, request.cursor);
}

/** Types a browser runs as a document of the serving origin when it is navigated to. */
const SCRIPTABLE = /html|xml|svg/;

/** The local file that answers a request, and whether it is a stored size. */
interface ServedFile {
  file: string;
  small: boolean;
}

/** The smallest stored size when a thumbnail was asked for and there is one, else the original. */
async function servedFile(
  store: AssetStore,
  entry: StoreEntry,
  thumb: boolean,
): Promise<ServedFile> {
  if (thumb) {
    const stored = await store.derived.find(entry);
    const [smallest] = (stored?.variants ?? []).toSorted((a, b) => a.width - b.width);
    if (smallest) {
      return { file: await store.derived.materialize(smallest), small: true };
    }
  }
  return { file: await store.materialize(entry), small: false };
}

/**
 * The file a `/storage/<store>/<path>` URL names, from its local copy, or null when the URL names
 * no store the project declares.
 *
 * A stored size asked for by the original's current revision never changes, so it may be kept;
 * anything else is asked for again.
 */
export async function serveStoreFile(url: URL, projectRoot: string): Promise<Response | null> {
  const ref = parseStoreUrl(url.pathname);
  if (!ref) {
    return null;
  }
  const { stores } = await projectStores(projectRoot);
  const store = stores.find(({ name }) => name === ref.store);
  if (!store) {
    return null;
  }
  try {
    const entry = await store.stat(ref.path);
    if (entry?.type !== "file") {
      return problem("notFound", `${storeUrl(ref.store, ref.path)} is not in the store`);
    }
    const asked = url.searchParams.get(STORE_THUMB_PARAM);
    const { file, small } = await servedFile(store, entry, asked !== null);
    const res = await fileResponse(file);
    if (!res) {
      return problem("internalError", "The local copy of this file is gone; ask again");
    }
    const kept = small && entry.revision !== "" && asked === entry.revision;
    res.headers.set("Cache-Control", kept ? "private, max-age=31536000, immutable" : "no-cache");
    res.headers.set("X-Content-Type-Options", "nosniff");
    /* A store can hold files the project's author never saw, and this origin also answers the
       editor's own routes: a page or drawing opened from one runs no script here. */
    if (SCRIPTABLE.test(res.headers.get("Content-Type") ?? "")) {
      res.headers.set("Content-Security-Policy", "sandbox");
    }
    return res;
  } catch (error) {
    return storeProblem(error);
  }
}

/** Serve `/__studio/storage/*`; null for any other path. */
export async function handleStorageApi(
  req: Request,
  url: URL,
  root: string,
  activeProjectRoot: string | null = null,
): Promise<Response | null> {
  if (url.pathname !== "/__studio/storage/list" || req.method !== "GET") {
    return null;
  }
  const store = url.searchParams.get("store");
  if (!store) {
    return problem("invalidRequest", "Missing store");
  }
  let projectRoot: string;
  try {
    projectRoot = resolveProjectRoot(url, root, activeProjectRoot);
  } catch (error) {
    return problem("invalidRequest", errorMessage(error));
  }
  /* `folder`, because `dir` is the project directory on every route that takes one. */
  const request: MediaStoreListRequest = { dir: url.searchParams.get("folder") ?? "", store };
  const cursor = url.searchParams.get("cursor");
  if (cursor) {
    request.cursor = cursor;
  }
  try {
    return Response.json(await listMediaStore(projectRoot, request));
  } catch (error) {
    return storeProblem(error);
  }
}
