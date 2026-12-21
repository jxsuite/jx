import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  answerOf,
  bytesFromBase64,
  bytesFromHex,
  hmacSigned,
} from "../src/CommerceConnection.class.jxn";

describe("bytesFromHex and bytesFromBase64", () => {
  test("read either case of hex, and base64", () => {
    expect([...(bytesFromHex("0aFf") ?? [])]).toEqual([10, 255]);
    expect([...(bytesFromBase64("Cv8=") ?? [])]).toEqual([10, 255]);
  });

  test("refuse what is not whole bytes of their encoding", () => {
    expect(bytesFromHex("abc")).toBeNull();
    expect(bytesFromHex("zz")).toBeNull();
    expect(bytesFromBase64("Cv8")).toBeNull();
    expect(bytesFromBase64("C*8=")).toBeNull();
  });
});

describe("hmacSigned", () => {
  test("accepts the HMAC of the message under the key, among others", async () => {
    const digest = createHmac("sha512", "key").update("message").digest("hex");
    const right = bytesFromHex(digest);
    expect(await hmacSigned("SHA-512", "key", "message", [null, bytesFromHex("00"), right])).toBe(
      true,
    );
  });

  test("refuses another key, another message, or no signature", async () => {
    const right = bytesFromHex(createHmac("sha256", "key").update("message").digest("hex"));
    expect(await hmacSigned("SHA-256", "other", "message", [right])).toBe(false);
    expect(await hmacSigned("SHA-256", "key", "massage", [right])).toBe(false);
    expect(await hmacSigned("SHA-256", "key", "message", [])).toBe(false);
  });
});

describe("answerOf", () => {
  test("reads a JSON object, past a byte-order mark", async () => {
    expect(await answerOf(new Response('\uFEFF{"token":"t"}'))).toEqual({ token: "t" });
  });

  test("reads anything else as an empty object", async () => {
    expect(await answerOf(new Response("[1]"))).toEqual({});
    expect(await answerOf(new Response("down"))).toEqual({});
  });
});
