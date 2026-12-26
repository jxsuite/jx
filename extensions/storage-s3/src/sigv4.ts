/** AWS Signature Version 4 for S3 requests, over WebCrypto (specs/storage.md §10.1). */

export interface Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface SigningInput {
  method: string;
  /** The address as it will be sent, already encoded by {@link encodeKey} and {@link encodeQuery}. */
  url: URL;
  /** Every header the signature covers besides `host`. */
  headers: Record<string, string>;
  /** Hex SHA-256 of the body, or `UNSIGNED-PAYLOAD`. */
  payloadHash: string;
  region: string;
  credentials: Credentials;
  date: Date;
}

const encoder = new TextEncoder();

/** Percent-encode as RFC 3986 does, which is stricter than `encodeURIComponent`. */
export function encodeStrict(value: string): string {
  return encodeURIComponent(value).replaceAll(
    /[!'()*]/g,
    (char) => `%${char.codePointAt(0)?.toString(16).toUpperCase()}`,
  );
}

/** An object key as a URL path, its slashes kept. */
export function encodeKey(key: string): string {
  return key
    .split("/")
    .map((segment) => encodeStrict(segment))
    .join("/");
}

/** A query string in the canonical order and encoding, so what is sent is what is signed. */
export function encodeQuery(query: Record<string, string>): string {
  return Object.entries(query)
    .map(([name, value]) => `${encodeStrict(name)}=${encodeStrict(value)}`)
    .toSorted()
    .join("&");
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hmac(key: BufferSource, message: string): Promise<ArrayBuffer> {
  const algorithm = { hash: "SHA-256", name: "HMAC" };
  const imported = await crypto.subtle.importKey("raw", key, algorithm, false, ["sign"]);
  return await crypto.subtle.sign("HMAC", imported, encoder.encode(message));
}

/**
 * The headers to send: those given, with the date, the payload hash and the authorization.
 *
 * @param {SigningInput} input
 * @returns {Promise<Record<string, string>>}
 */
export async function signRequest(input: SigningInput): Promise<Record<string, string>> {
  const { credentials, date, method, payloadHash, region, url } = input;
  const time = date.toISOString().replaceAll(/[-:]|\.\d{3}/g, "");
  const day = time.slice(0, 8);
  const headers = {
    ...input.headers,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": time,
  };
  const signed = Object.entries({ ...headers, host: url.host })
    .map(([name, value]) => [name.toLowerCase(), value.trim().replaceAll(/\s+/g, " ")] as const)
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
  const names = signed.map(([name]) => name).join(";");
  const canonical = [
    method,
    url.pathname,
    url.search.slice(1),
    ...signed.map(([name, value]) => `${name}:${value}`),
    "",
    names,
    payloadHash,
  ].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(canonical));
  let key: BufferSource = encoder.encode(`AWS4${credentials.secretAccessKey}`);
  for (const part of [day, region, "s3", "aws4_request"]) {
    key = await hmac(key, part);
  }
  const signature = hex(await hmac(key, `AWS4-HMAC-SHA256\n${time}\n${scope}\n${hex(digest)}`));
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope},` +
    `SignedHeaders=${names},Signature=${signature}`;
  return { ...headers, authorization };
}
