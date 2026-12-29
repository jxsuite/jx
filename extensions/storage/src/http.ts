/** How a provider talks to its service: one place for retries, redirects and what a failure says. */

import { errorMessage } from "@jxsuite/schema/parse";
import { StoreError } from "@jxsuite/schema/asset-store";

const ATTEMPTS = 3;
const FIRST_DELAY_MS = 300;
/** The longest wait a service may ask for; past it, the author is better told. */
const MAX_DELAY_MS = 10_000;
/** How long a request that uploads nothing may take to be answered. */
const ANSWER_MS = 30_000;

export interface StoreRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: Blob;
}

export interface SendOptions {
  /** `false` for a request that must not be made twice, such as a write that refuses a used name. */
  retry?: boolean;
  /** The wait before the second attempt; each later one is four times longer. */
  delayMs?: number;
  /** How long to wait for an answer. Without it, a request with a body may take as long as it does. */
  answerMs?: number;
  /**
   * Whether an answer means the service is busy, for one that says so with a status of its own.
   * Read a clone of the body: the caller is given the last answer.
   */
  busy?: (response: Response) => Promise<boolean>;
  /**
   * Whether a redirect is an answer the caller reads, such as a server naming a folder's own
   * address. It is never followed.
   */
  redirect?: (target: URL) => boolean;
}

/** Wait. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Whether the service is busy or failing, rather than refusing: 501 and 507 do not pass by waiting. */
function isTransient(status: number): boolean {
  return status === 429 || (status >= 500 && status !== 501 && status !== 507);
}

/**
 * Send a request, again when the service is busy or cannot be reached, and answer whatever it says.
 * The caller judges the status.
 *
 * A redirect is refused rather than followed: the request carries credentials, and they are for the
 * address the project names (specs/storage.md §11).
 *
 * @param {string} store - The store's name, for messages
 * @param {() => StoreRequest | Promise<StoreRequest>} build - Makes the request. Called for every
 *   attempt, because a signature holds the time
 * @param {SendOptions} [options]
 * @returns {Promise<Response>}
 */
export async function sendRequest(
  store: string,
  build: () => StoreRequest | Promise<StoreRequest>,
  options: SendOptions = {},
): Promise<Response> {
  const { answerMs, busy, delayMs = FIRST_DELAY_MS, redirect, retry = true } = options;
  for (let attempt = 1; ; attempt += 1) {
    const last = !retry || attempt === ATTEMPTS;
    const request = await build();
    let wait = delayMs * 4 ** (attempt - 1);
    try {
      const response = await answer(request, answerMs);
      if (response.status >= 300 && response.status < 400 && response.status !== 304) {
        const location = response.headers.get("location");
        const target = location === null ? null : URL.parse(location, request.url);
        if (target && redirect?.(target)) {
          return response;
        }
        throw redirected(store, request.url, target);
      }
      if (last || !(isTransient(response.status) || (await busy?.(response)))) {
        return response;
      }
      const asked = Number(response.headers.get("retry-after"));
      wait = Math.min(Number.isFinite(asked) && asked > 0 ? asked * 1000 : wait, MAX_DELAY_MS);
      await response.body?.cancel();
    } catch (error) {
      if (error instanceof StoreError) {
        throw error;
      }
      if (last) {
        throw new StoreError(
          "unavailable",
          `Store "${store}": ${new URL(request.url).host} could not be reached (${errorMessage(error)}).`,
          { cause: error },
        );
      }
    }
    await pause(wait);
  }
}

/** One attempt. The time limit is on being answered, not on the download that follows. */
async function answer({ url, ...init }: StoreRequest, answerMs?: number): Promise<Response> {
  const abort = new AbortController();
  const limit = answerMs ?? (init.body ? undefined : ANSWER_MS);
  const timer =
    limit === undefined
      ? undefined
      : setTimeout(() => {
          abort.abort(new Error(`no answer in ${limit / 1000} seconds`));
        }, limit);
  try {
    return await fetch(url, { ...init, redirect: "manual", signal: abort.signal });
  } finally {
    clearTimeout(timer);
  }
}

function redirected(store: string, from: string, target: URL | null): StoreError {
  return new StoreError(
    "config",
    `Store "${store}": ${new URL(from).host} answers with a redirect` +
      `${target ? ` to ${target.origin}` : ""}, and credentials are not sent on. ` +
      `Set the address the service answers at itself.`,
  );
}

/** A response's body, which an empty file may answer without. */
export function bodyOf(response: Response): ReadableStream<Uint8Array> {
  return response.body ?? new Blob([]).stream();
}
