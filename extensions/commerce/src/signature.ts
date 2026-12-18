/**
 * Signature — what a commerce provider needs to check a notification it is sent (extensions.md
 * §13.3): an HMAC checked by WebCrypto's `verify`, which compares in constant time, and the two
 * encodings providers send a signature in. Fetch and WebCrypto only, so a provider runs on
 * Workers.
 *
 * @docs framework/site/commerce
 */

import { isJsonObject } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";

/** A byte-order mark, which some providers put before their JSON. */
const BOM = 0xfe_ff;

/** The hashes providers sign notifications with. */
export type HmacHash = "SHA-256" | "SHA-512";

/**
 * Bytes from hexadecimal, in either case; null for text that is not whole bytes of hex.
 *
 * @param {string} hex
 * @returns {Uint8Array<ArrayBuffer> | null}
 */
export function bytesFromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^(?:[0-9a-f]{2})+$/iu.test(hex)) {
    return null;
  }
  return Uint8Array.from(hex.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
}

/**
 * Bytes from base64; null for text that is not base64.
 *
 * @param {string} text
 * @returns {Uint8Array<ArrayBuffer> | null}
 */
export function bytesFromBase64(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(text) || text.length % 4 !== 0) {
    return null;
  }
  return Uint8Array.from(atob(text), (char) => char.codePointAt(0) ?? 0);
}

/**
 * Whether one of the signatures is the HMAC of the message under the key, the key being its text as
 * UTF-8. The platform compares, in constant time.
 *
 * @param {HmacHash} hash
 * @param {string} key
 * @param {string} message
 * @param {(Uint8Array<ArrayBuffer> | null)[]} signatures
 * @returns {Promise<boolean>}
 */
export async function hmacSigned(
  hash: HmacHash,
  key: string,
  message: string,
  signatures: (Uint8Array<ArrayBuffer> | null)[],
): Promise<boolean> {
  const encoder = new TextEncoder();
  const imported = await crypto.subtle.importKey(
    "raw",
    encoder.encode(key),
    { hash, name: "HMAC" },
    false,
    ["verify"],
  );
  const data = encoder.encode(message);
  for (const signature of signatures) {
    if (signature !== null && (await crypto.subtle.verify("HMAC", imported, signature, data))) {
      return true;
    }
  }
  return false;
}

/**
 * A provider's JSON answer as an object: `{}` when it is not one. Strips a leading byte-order mark,
 * which some providers send.
 *
 * @param {Response} res
 * @returns {Promise<JsonObject>}
 */
export async function answerOf(res: Response): Promise<JsonObject> {
  const sent = await res.text();
  const text = sent.codePointAt(0) === BOM ? sent.slice(1) : sent;
  try {
    const parsed: unknown = JSON.parse(text);
    return isJsonObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
