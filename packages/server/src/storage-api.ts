/**
 * Storage-api — an external store as an editing host shows and changes it (specs/storage.md §9):
 * one page of a folder for the media library, a file's bytes at its site URL for the canvas and
 * previews, and the writes Studio makes to a file.
 *
 * The server is core and never imports a storage extension: every store is opened through the
 * project's registry ({@link projectStores}). No answer names a credential.
 */

import {
  STORE_THUMB_PARAM,
  StoreError,
  parseStoreUrl,
  storeUrl,
} from "@jxsuite/schema/asset-store";
import type { AssetStore, StoreEntry, StoreErrorCode } from "@jxsuite/schema/asset-store";
import type { FormatRegistry } from "@jxsuite/schema/format-registry";
import { storeOpener } from "@jxsuite/compiler/asset-stores";
import { makeStoreSizes, optimizeStore, pruneStore } from "@jxsuite/compiler/store-sizes";
import { isBoolean, isJsonObject, isString } from "@jxsuite/schema/guards";
import { mediaTypeForPath } from "@jxsuite/schema/media-type";
import { errorMessage } from "@jxsuite/schema/parse";
import type { JsonValue } from "@jxsuite/schema/types";
import { join } from "node:path";
import type {
  StoreRef,
  MediaStoreInfo,
  MediaStoreListRequest,
  MediaStoreMoveRequest,
  MediaStoreOptimizeProgress,
  MediaStorePruneRequest,
  MediaStorePruneResult,
  MediaStoreWriteRequest,
  ProblemTypeName,
  StoreListing,
} from "@jxsuite/protocol";
import { resolveProjectRoot } from "./data-api.ts";
import { fileResponse, hostMediaType } from "./file-response.ts";
import { problem } from "./problem.ts";
import { applyRename } from "./refactor/apply.ts";
import type { RenameReport } from "./refactor/apply.ts";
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

/** A declared store, opened. */
async function openStore(projectRoot: string, name: string): Promise<AssetStore> {
  const open = storeOpener(() => projectStores(projectRoot));
  try {
    return await open(name);
  } catch (error) {
    // Undeclared, or a definition its extension refused: the message says which.
    throw new StoreError("config", errorMessage(error));
  }
}

/** One page of a folder of a declared store. */
export async function listMediaStore(
  projectRoot: string,
  request: MediaStoreListRequest,
): Promise<StoreListing> {
  const store = await openStore(projectRoot, request.store);
  return await store.list(request.dir, request.cursor);
}

/** What a declared store lets Studio do, and how it is set up. */
export async function describeMediaStore(
  projectRoot: string,
  name: string,
): Promise<MediaStoreInfo> {
  const store = await openStore(projectRoot, name);
  const info: MediaStoreInfo = {
    capabilities: await store.capabilities(),
    delivery: store.delivery,
  };
  if (store.maxWidth !== undefined) {
    info.maxWidth = store.maxWidth;
  }
  return info;
}

/** The absolute path of a local copy of a store's file, as the store has it now. */
export async function readMediaStoreFile(projectRoot: string, request: StoreRef): Promise<string> {
  const store = await openStore(projectRoot, request.store);
  return await store.materialize(request.path);
}

/** The images whose sizes are still being made, one after another: encoding fills every core. */
let sizing: Promise<void> = Promise.resolve();

/** Run one image's encoding after every one asked for before it. */
function inTurn<Answer>(work: () => Promise<Answer>): Promise<Answer> {
  const before = sizing;
  const result = (async () => {
    await before;
    return await work();
  })();
  sizing = (async () => {
    await result.catch(() => null);
  })();
  return result;
}

/**
 * Make an added image's sizes once everything added before it has its own. Nobody waits for them:
 * the original is usable already, and a build makes whichever are missing.
 */
function queueSizes(store: AssetStore, entry: StoreEntry, projectRoot: string): void {
  void inTurn(async () => {
    try {
      await makeStoreSizes(store, entry, projectRoot);
    } catch (error) {
      console.warn(
        `The sizes of ${storeUrl(store.name, entry.path)} were not made, so the next build ` +
          `makes them: ${errorMessage(error)}`,
      );
    }
  });
}

/** Resolves when every size queued so far is made, for a host that is about to stop. */
export async function storeSizesMade(): Promise<void> {
  await sizing;
}

/** The last pass over each store's images since this host started, by project and store. */
const passes = new Map<string, MediaStoreOptimizeProgress>();

const passKey = (projectRoot: string, store: string) => `${projectRoot}\n${store}`;

/** Go over a store's images, keeping `pass` in step. How it ended is part of the pass. */
async function runPass(
  store: AssetStore,
  projectRoot: string,
  pass: MediaStoreOptimizeProgress,
): Promise<void> {
  try {
    await optimizeStore(store, projectRoot, {
      onProgress: (progress) => {
        Object.assign(pass, progress);
      },
      turn: inTurn,
    });
  } catch (error) {
    pass.error = errorMessage(error);
  }
  pass.running = false;
}

/**
 * Start making the sizes a store's images lack, or join the pass already running. Answers at once,
 * because a large store takes longer than a request may.
 */
export async function optimizeMediaStore(
  projectRoot: string,
  name: string,
): Promise<MediaStoreOptimizeProgress> {
  const store = await openStore(projectRoot, name);
  const key = passKey(projectRoot, name);
  const current = passes.get(key);
  if (current?.running) {
    return current;
  }
  const pass = { ...NO_PASS, running: true };
  passes.set(key, pass);
  void runPass(store, projectRoot, pass);
  return pass;
}

const NO_PASS: MediaStoreOptimizeProgress = {
  done: 0,
  failures: [],
  made: 0,
  running: false,
  total: 0,
};

/** How far the last pass over a store's images is. */
export function mediaStoreProgress(projectRoot: string, name: string): MediaStoreOptimizeProgress {
  return passes.get(passKey(projectRoot, name)) ?? NO_PASS;
}

/** Remove the sizes no image of a store has any more, or only list them. */
export async function pruneMediaStore(
  projectRoot: string,
  { dryRun, store: name }: MediaStorePruneRequest,
): Promise<MediaStorePruneResult> {
  const store = await openStore(projectRoot, name);
  return { paths: await pruneStore(store, dryRun) };
}

/**
 * Write a file of a store, making its sizes afterwards. Answers null when `ifAbsent` was asked for
 * and the name is in use.
 */
export async function writeMediaStoreFile(
  projectRoot: string,
  { ifAbsent = false, path, store: name }: MediaStoreWriteRequest,
  body: Blob,
): Promise<StoreEntry | null> {
  const store = await openStore(projectRoot, name);
  /* By the name and not by the body's own type: a store may serve the file to visitors with the type
     it is given here, the desktop app sends none, and Bun calls every request's body plain text. */
  const mediaType = mediaTypeForPath(path) ?? hostMediaType(path);
  let entry: StoreEntry;
  try {
    entry = await store.write(path, body, { ifAbsent, mediaType });
  } catch (error) {
    if (ifAbsent && error instanceof StoreError && error.code === "exists") {
      return null;
    }
    throw error;
  }
  queueSizes(store, entry, projectRoot);
  return entry;
}

/** Remove a file of a store. Its sizes stay, for the published site (specs/storage.md §6.3). */
export async function removeMediaStoreFile(projectRoot: string, request: StoreRef): Promise<void> {
  const store = await openStore(projectRoot, request.store);
  await store.remove(request.path);
}

/**
 * Rename a file of a store, then rewrite the project's references to it. The rename has happened by
 * the time references are read, so a pass that fails is part of the answer and not a failed
 * rename.
 */
export async function moveMediaStoreFile(
  projectRoot: string,
  request: MediaStoreMoveRequest,
  formats: () => Promise<FormatRegistry>,
): Promise<RenameReport> {
  const store = await openStore(projectRoot, request.store);
  const entry = await store.move(request.from, request.to);
  queueSizes(store, entry, projectRoot);
  // The engine reads a store's file as the project path its site URL would be.
  const key = (path: string) => `storage/${store.name}/${path}`;
  const from = key(request.from);
  const to = key(entry.path);
  try {
    return await applyRename({
      absFrom: join(projectRoot, from),
      absTo: join(projectRoot, to),
      registry: await formats(),
      root: projectRoot,
    });
  } catch (error) {
    return {
      errors: [{ error: errorMessage(error), path: to }],
      from,
      isDir: false,
      ok: true,
      references: { files: [], filesChanged: 0, refsUpdated: 0 },
      to,
    };
  }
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

/** A move as its body asks for it, or null when a member is missing. */
function moveRequestOf(body: JsonValue): MediaStoreMoveRequest | null {
  if (!isJsonObject(body)) {
    return null;
  }
  const { from, store, to } = body;
  return isString(from) && isString(store) && isString(to) ? { from, store, to } : null;
}

/** A request's body, or null when it is not JSON. */
async function bodyOf(req: Request): Promise<JsonValue> {
  /* SAFETY: `json()` resolves to exactly the JSON type, and rejects on anything else. */
  return (await req.json().catch(() => null)) as JsonValue;
}

/** The rows that change what a store holds beside its files: its optimized sizes. */
async function answerUpkeep(row: string, req: Request, projectRoot: string): Promise<Response> {
  const body = await bodyOf(req);
  const { dryRun, store } = isJsonObject(body) ? body : { dryRun: null, store: null };
  if (!isString(store)) {
    return problem("invalidRequest", "Expected store");
  }
  if (row === "POST optimize") {
    return Response.json(await optimizeMediaStore(projectRoot, store));
  }
  // Said and not assumed: a request that forgot it must not remove anything.
  return isBoolean(dryRun)
    ? Response.json(await pruneMediaStore(projectRoot, { dryRun, store }))
    : problem("invalidRequest", "Expected dryRun");
}

/** The rows of `/__studio/storage/*`, once the project they act on is known. */
async function answer(
  req: Request,
  url: URL,
  projectRoot: string,
  formats: (projectRoot: string) => Promise<FormatRegistry>,
): Promise<Response | null> {
  const row = `${req.method} ${url.pathname.slice(STORAGE_ROUTES.length)}`;
  if (row === "POST move") {
    const request = moveRequestOf(await bodyOf(req));
    return request === null
      ? problem("invalidRequest", "Expected store, from and to")
      : Response.json(await moveMediaStoreFile(projectRoot, request, () => formats(projectRoot)));
  }
  if (row === "POST optimize" || row === "POST prune") {
    return await answerUpkeep(row, req, projectRoot);
  }
  if (!ROWS.has(row)) {
    return null;
  }
  const store = url.searchParams.get("store");
  if (!store) {
    return problem("invalidRequest", "Missing store");
  }
  if (row === "GET list") {
    /* `folder`, because `dir` is the project directory on every route that takes one. */
    const request: MediaStoreListRequest = { dir: url.searchParams.get("folder") ?? "", store };
    const cursor = url.searchParams.get("cursor");
    if (cursor) {
      request.cursor = cursor;
    }
    return Response.json(await listMediaStore(projectRoot, request));
  }
  if (row === "GET info") {
    return Response.json(await describeMediaStore(projectRoot, store));
  }
  if (row === "GET optimize") {
    return Response.json(mediaStoreProgress(projectRoot, store));
  }
  const path = url.searchParams.get("path");
  if (!path) {
    return problem("invalidRequest", "Missing path");
  }
  if (row === "PUT file") {
    const ifAbsent = url.searchParams.get("new") === "1";
    const entry = await writeMediaStoreFile(
      projectRoot,
      { ifAbsent, path, store },
      await req.blob(),
    );
    return entry === null
      ? problem("conflict", `Store "${store}" already has a file "${path}".`)
      : Response.json(entry);
  }
  if (row === "DELETE file") {
    await removeMediaStoreFile(projectRoot, { path, store });
    return Response.json({ ok: true });
  }
  const res = await fileResponse(await readMediaStoreFile(projectRoot, { path, store }));
  if (res === null) {
    return problem("internalError", "The local copy of this file is gone; ask again");
  }
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Content-Type", "application/octet-stream");
  return res;
}

const STORAGE_ROUTES = "/__studio/storage/";

const ROWS: ReadonlySet<string> = new Set([
  "GET list",
  "GET info",
  "GET file",
  "GET optimize",
  "PUT file",
  "DELETE file",
]);

export interface StorageApiOptions {
  activeProjectRoot?: string | null;
  /** The project's formats, whose documents a rename reads for references. */
  formats: (projectRoot: string) => Promise<FormatRegistry>;
}

/** Serve `/__studio/storage/*`; null for any other path. */
export async function handleStorageApi(
  req: Request,
  url: URL,
  root: string,
  { activeProjectRoot = null, formats }: StorageApiOptions,
): Promise<Response | null> {
  if (!url.pathname.startsWith(STORAGE_ROUTES)) {
    return null;
  }
  let projectRoot: string;
  try {
    projectRoot = resolveProjectRoot(url, root, activeProjectRoot);
  } catch (error) {
    return problem("invalidRequest", errorMessage(error));
  }
  try {
    return await answer(req, url, projectRoot, formats);
  } catch (error) {
    return storeProblem(error);
  }
}
