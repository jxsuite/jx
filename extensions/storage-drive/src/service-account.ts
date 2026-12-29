/**
 * A Google service account: its key file, and the signed assertion that is exchanged for an access
 * token (RFC 7523 §2.1; specs/storage.md §10.2).
 */

import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";

/** Where an assertion is exchanged. Fixed, and not read from the key file, which could name any. */
export const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

/** The grant a signed assertion is presented as (RFC 7523 §2.1). */
export const JWT_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";

/** The account sees only what is shared with it, so this reaches no more than the author shared. */
const SCOPE = "https://www.googleapis.com/auth/drive";

/** The longest an assertion may last, in seconds. */
const LIFETIME = 3600;

export interface ServiceAccount {
  email: string;
  keyId: string;
  /** The PKCS #8 private key, PEM encoded. */
  privateKey: string;
}

/** The JSON of a key file, written as it is or as Base64, which survives every kind of variable. */
function keyFile(text: string): JsonValue {
  const trimmed = text.trim();
  try {
    /* SAFETY: JSON.parse answers a JSON value by construction; its shape is checked by the caller. */
    return JSON.parse(trimmed.startsWith("{") ? trimmed : atob(trimmed)) as JsonValue;
  } catch {
    return null;
  }
}

/** The account a key file is for, or null when the text is not a service account's key file. */
export function readServiceAccount(text: string): ServiceAccount | null {
  const key = keyFile(text);
  if (!isJsonObject(key)) {
    return null;
  }
  const { client_email: email, private_key: privateKey, private_key_id: keyId } = key;
  return isString(email) && isString(privateKey) && email !== "" && privateKey !== ""
    ? { email, keyId: isString(keyId) ? keyId : "", privateKey }
    : null;
}

/** Base64url without padding (RFC 7515 §2). */
function base64url(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (byte) => String.fromCodePoint(byte)).join(""))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/**
 * The assertion for an account: a JWT signed with RS256. Rejects when the private key is not one.
 *
 * @param {ServiceAccount} account
 * @param {Date} issued
 * @returns {Promise<string>}
 */
export async function signAssertion(account: ServiceAccount, issued: Date): Promise<string> {
  const utf8 = new TextEncoder();
  const iat = Math.floor(issued.getTime() / 1000);
  const kid = account.keyId === "" ? {} : { kid: account.keyId };
  const header = { alg: "RS256", ...kid, typ: "JWT" };
  const claims = {
    aud: TOKEN_ENDPOINT,
    exp: iat + LIFETIME,
    iat,
    iss: account.email,
    scope: SCOPE,
  };
  const signed = [header, claims]
    .map((part) => base64url(utf8.encode(JSON.stringify(part))))
    .join(".");
  const algorithm = { hash: "SHA-256", name: "RSASSA-PKCS1-v1_5" };
  const der = atob(account.privateKey.replaceAll(/-----[A-Z ]+-----|\s/g, ""));
  const bytes = Uint8Array.from(der, (char) => char.codePointAt(0) ?? 0);
  const key = await crypto.subtle.importKey("pkcs8", bytes, algorithm, false, ["sign"]);
  const signature = await crypto.subtle.sign(algorithm, key, utf8.encode(signed));
  return `${signed}.${base64url(new Uint8Array(signature))}`;
}
