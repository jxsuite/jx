/** Requests to the Drive API (v3): the access token, the retries, and what a refusal says. */

import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import { StoreError, sendRequest } from "@jxsuite/storage/provider";
import type { StoreErrorCode, StoreRequest } from "@jxsuite/storage/provider";
import { JWT_GRANT, TOKEN_ENDPOINT, signAssertion } from "./service-account.ts";
import type { ServiceAccount } from "./service-account.ts";

const ORIGIN = "https://www.googleapis.com";
const API = `${ORIGIN}/drive/v3/files`;
const UPLOAD = `${ORIGIN}/upload/drive/v3/files`;

/** The media type a folder has. */
export const FOLDER = "application/vnd.google-apps.folder";

/** What is asked of every file. */
export const FILE_FIELDS =
  "id,name,mimeType,createdTime,modifiedTime,size,md5Checksum,description,parents";

/** The largest file sent in one request; a larger one opens an upload session first. */
const ONE_REQUEST = 5 * 1024 * 1024;

/** The first wait after a refusal for asking too often. Drive counts requests by the minute. */
const DELAY_MS = 1000;

/** A token is renewed this long before it ends, so none ends on its way. */
const MARGIN_MS = 60_000;

/** How many ids are asked for at once. */
const IDS = 50;

/** A file or folder, as the API answers {@link FILE_FIELDS}. */
export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  createdTime: string;
  modifiedTime: string;
  /** Bytes, as a decimal string. A folder and a Google document have none. */
  size?: string;
  md5Checksum?: string;
  description?: string;
  parents?: string[];
}

interface Call {
  /** After the files address: `/<id>`, or nothing. */
  path?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: Blob;
  /** Send to the address files are uploaded at. */
  upload?: boolean;
  /** Statuses the caller reads itself; any other failure rejects. */
  expect?: number[];
}

/** The bytes of a file to store, and their type. */
export interface Upload {
  body: Blob;
  mediaType: string;
}

interface Token {
  value: string;
  ends: number;
}

/** The body of an answer that is read as JSON, or null when it is not JSON. */
async function jsonOf(response: Response): Promise<JsonValue> {
  try {
    /* SAFETY: Body.json() is JSON.parse of the body, a JSON value by construction. */
    return (await response.json()) as JsonValue;
  } catch {
    return null;
  }
}

/** A refusal's reason and message, from the API's error body. */
async function refusalOf(response: Response): Promise<{ message: string; reason: string }> {
  const answer = await jsonOf(response);
  const error = isJsonObject(answer) && isJsonObject(answer.error) ? answer.error : {};
  const [first] = Array.isArray(error.errors) ? error.errors : [];
  return {
    message: isString(error.message) ? error.message : `HTTP ${response.status}`,
    reason: isJsonObject(first) && isString(first.reason) ? first.reason : "",
  };
}

const TOO_OFTEN = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);

/** Whether a 403 means "slower" and not "no". Reads a copy, so the caller still has the body. */
async function isBusy(response: Response): Promise<boolean> {
  if (response.status !== 403) {
    return false;
  }
  const { reason } = await refusalOf(response.clone());
  return TOO_OFTEN.has(reason);
}

/** The one error a retried creation meets when the attempt before it had succeeded. */
function isMade(cause: unknown): boolean {
  return cause instanceof StoreError && cause.code === "exists";
}

export class DriveClient {
  readonly #store: string;
  readonly #account: ServiceAccount;
  readonly #ids: string[] = [];
  #token: Promise<Token> | null = null;

  /**
   * @param {string} store - The store's name, for messages
   * @param {ServiceAccount} account
   */
  constructor(store: string, account: ServiceAccount) {
    this.#store = store;
    this.#account = account;
  }

  /** A file's fields, or the answer to a listing. */
  async get<T>(path: string, query: Record<string, string>): Promise<T> {
    const response = await this.#send("GET", { path, query });
    return await this.#read<T>(response);
  }

  /** A file's bytes. A range nothing of the file is in answers 416, which is the caller's to read. */
  download(id: string, headers: Record<string, string>): Promise<Response> {
    return this.#send("GET", { expect: [416], headers, path: `/${id}`, query: { alt: "media" } });
  }

  /** Change a file's name, folder or trashed mark. */
  async update(id: string, changes: JsonObject, query: Record<string, string> = {}) {
    const body = new Blob([JSON.stringify(changes)], { type: "application/json" });
    const response = await this.#send("PATCH", {
      body,
      path: `/${id}`,
      query: { fields: FILE_FIELDS, ...query },
    });
    return await this.#read<DriveFile>(response);
  }

  /** Replace a file's bytes. It keeps its id, so whatever links to it in Drive still does. */
  async replace(id: string, upload: Upload): Promise<DriveFile> {
    return await this.#read<DriveFile>(await this.#upload("PATCH", `/${id}`, {}, upload));
  }

  /**
   * Add a file, or a folder when there is nothing to upload.
   *
   * Its id is chosen first. A request made again after its answer was lost then names a file that
   * is already there, where without one it would add a second file of the same name.
   */
  async create(metadata: JsonObject, upload?: Upload): Promise<DriveFile> {
    const id = await this.#newId();
    const named = { ...metadata, id };
    try {
      const response = upload
        ? await this.#upload("POST", "", named, upload)
        : await this.#send("POST", {
            body: new Blob([JSON.stringify(named)], { type: "application/json" }),
            query: { fields: FILE_FIELDS },
          });
      return await this.#read<DriveFile>(response);
    } catch (error) {
      if (isMade(error)) {
        return await this.get<DriveFile>(`/${id}`, { fields: FILE_FIELDS });
      }
      throw error;
    }
  }

  async #newId(): Promise<string> {
    if (this.#ids.length === 0) {
      const query = { count: String(IDS), space: "drive" };
      const { ids } = await this.get<{ ids: string[] }>("/generateIds", query);
      this.#ids.push(...ids);
    }
    const id = this.#ids.pop();
    if (id === undefined) {
      throw this.#error("unavailable", "Google Drive gave no id for a new file");
    }
    return id;
  }

  async #upload(method: string, path: string, metadata: JsonObject, { body, mediaType }: Upload) {
    const query = { fields: FILE_FIELDS };
    const described = JSON.stringify(metadata);
    if (body.size <= ONE_REQUEST) {
      const boundary = `jx-${crypto.randomUUID()}`;
      const parts = new Blob([
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${described}\r\n`,
        `--${boundary}\r\nContent-Type: ${mediaType}\r\n\r\n`,
        body,
        `\r\n--${boundary}--`,
      ]);
      return await this.#send(method, {
        body: parts,
        headers: { "content-type": `multipart/related; boundary=${boundary}` },
        path,
        query: { ...query, uploadType: "multipart" },
        upload: true,
      });
    }
    // Each attempt opens a session of its own, so none depends on how far the last one got.
    const response = await sendRequest(this.#store, async (): Promise<StoreRequest> => {
      const opened = await this.#send(method, {
        body: new Blob([described]),
        headers: {
          "content-type": "application/json; charset=UTF-8",
          "x-upload-content-length": String(body.size),
          "x-upload-content-type": mediaType,
        },
        path,
        query: { ...query, uploadType: "resumable" },
        upload: true,
      });
      const session = opened.headers.get("location") ?? "";
      if (!URL.canParse(session) || new URL(session).origin !== ORIGIN) {
        throw this.#error("unavailable", "Google Drive opened no upload session");
      }
      return { body, headers: { "content-type": mediaType }, method: "PUT", url: session };
    });
    if (!response.ok) {
      throw await this.#failure(response);
    }
    return response;
  }

  async #send(method: string, call: Call): Promise<Response> {
    const { body, expect = [], headers = {}, path = "", query = {}, upload = false } = call;
    const url = new URL(`${upload ? UPLOAD : API}${path}`);
    url.search = new URLSearchParams({ ...query, supportsAllDrives: "true" }).toString();
    const build = async (): Promise<StoreRequest> => {
      const authorization = `Bearer ${await this.#accessToken()}`;
      const built = { headers: { ...headers, authorization }, method, url: url.href };
      return body === undefined ? built : { ...built, body };
    };
    const options = { busy: isBusy, delayMs: DELAY_MS };
    const used = this.#token;
    let response = await sendRequest(this.#store, build, options);
    if (response.status === 401) {
      // The token ended early, or was withdrawn. One new one is tried.
      await response.body?.cancel();
      this.#forget(used);
      response = await sendRequest(this.#store, build, options);
    }
    if (response.ok || expect.includes(response.status)) {
      return response;
    }
    throw await this.#failure(response);
  }

  /** The access token, shared by every request until it is about to end. */
  async #accessToken(): Promise<string> {
    this.#token ??= this.#exchange();
    const asked = this.#token;
    try {
      const { ends, value } = await asked;
      if (ends > Date.now()) {
        return value;
      }
    } catch (error) {
      this.#forget(asked);
      throw error;
    }
    this.#forget(asked);
    return await this.#accessToken();
  }

  /** Drop a token, unless another request already asked for the next one. */
  #forget(token: Promise<Token> | null): void {
    if (this.#token === token) {
      this.#token = null;
    }
  }

  async #exchange(): Promise<Token> {
    const response = await sendRequest(this.#store, async () => {
      const form = new URLSearchParams({
        assertion: await this.#assertion(),
        grant_type: JWT_GRANT,
      });
      const type = "application/x-www-form-urlencoded";
      return {
        body: new Blob([form.toString()], { type }),
        headers: { "content-type": type },
        method: "POST",
        url: TOKEN_ENDPOINT,
      };
    });
    const answer = await jsonOf(response);
    const fields = isJsonObject(answer) ? answer : {};
    if (!response.ok || !isString(fields.access_token)) {
      const said = [fields.error, fields.error_description].filter((part) => isString(part));
      const detail = said.length === 0 ? `HTTP ${response.status}` : said.join(": ");
      throw this.#error("denied", `Google refused the service account's key (${detail})`);
    }
    // However short a token lasts, the request that asked for it can use it.
    const lasts = Math.max(Number(fields.expires_in) * 1000 - MARGIN_MS || 0, 1000);
    return { ends: Date.now() + lasts, value: fields.access_token };
  }

  async #assertion(): Promise<string> {
    try {
      return await signAssertion(this.#account, new Date());
    } catch {
      // What failed is a private key, so the reason is not repeated.
      throw this.#error("config", "the private key in the service account's key file is damaged");
    }
  }

  async #read<T>(response: Response): Promise<T> {
    const answer = await jsonOf(response);
    if (!isJsonObject(answer)) {
      throw this.#error("unavailable", "Google Drive's answer was not JSON");
    }
    /* SAFETY: a 2xx from the API holds the fields the request named, in the shapes its reference
       gives; the caller names the type that goes with the fields it asked for. */
    return answer as T;
  }

  #error(code: StoreErrorCode, problem: string): StoreError {
    return new StoreError(code, `Store "${this.#store}": ${problem}.`);
  }

  /** A refusal as the author should read it. */
  async #failure(response: Response): Promise<StoreError> {
    const { status } = response;
    const { message, reason } = await refusalOf(response);
    const detail = reason === "" ? message : `${reason}: ${message}`;
    if (reason === "accessNotConfigured") {
      return this.#error(
        "config",
        `the Google Drive API is off in the service account's Google Cloud project. Turn it on ` +
          `there, and try again in a few minutes`,
      );
    }
    if (TOO_OFTEN.has(reason)) {
      return this.#error("unavailable", `Google Drive is limiting requests (${detail})`);
    }
    if (status === 401 || status === 403) {
      return this.#error(
        "denied",
        `Google Drive does not allow ${this.#account.email} to do this (${detail})`,
      );
    }
    if (status === 404) {
      return this.#error("not-found", "Google Drive has no such file");
    }
    if (status === 409) {
      return this.#error("exists", "Google Drive already has this file");
    }
    return this.#error("unavailable", `Google Drive answered ${detail}`);
  }
}
