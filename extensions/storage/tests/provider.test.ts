import { describe, expect, test } from "bun:test";
import { requireSecret, requireSetting, storeAddress } from "../src/provider.ts";

const connection = (extra: Record<string, string> = {}) => ({
  $name: "media",
  provider: "test",
  ...extra,
});

describe("requireSetting and requireSecret", () => {
  test("name the store and the key that is missing", () => {
    expect(() => requireSetting(connection(), "bucket")).toThrow('Store "media" needs "bucket".');
    expect(() => requireSetting(connection({ bucket: "" }), "bucket")).toThrow("bucket");
    expect(requireSetting(connection({ bucket: "b" }), "bucket")).toBe("b");
  });

  test("read a secret by the variable's name, and name the variable when it is unset", () => {
    const def = connection({ keyEnv: "MEDIA_KEY" });
    expect(requireSecret(def, "keyEnv", { MEDIA_KEY: "s3cret" })).toBe("s3cret");
    for (const env of [{}, { MEDIA_KEY: "" }]) {
      expect(() => requireSecret(def, "keyEnv", env)).toThrow('reads MEDIA_KEY ("keyEnv")');
    }
  });
});

describe("storeAddress", () => {
  test("accepts https, and http on this machine, without a trailing slash", () => {
    const read = (url: string) => storeAddress(connection({ url }), "url");
    expect(read("https://media.example.com/site/")).toBe("https://media.example.com/site");
    expect(read("http://localhost:9000")).toBe("http://localhost:9000");
    expect(read("http://127.0.0.1:9000/")).toBe("http://127.0.0.1:9000");
    expect(read("http://[::1]:9000")).toBe("http://[::1]:9000");
  });

  test.each([
    ["not a url", "is not a URL"],
    ["http://media.example.com", "must use https"],
    ["http://localhost.example.com", "must use https"],
    ["ftp://localhost", "must use https"],
    ["https://media.example.com/?a=1", "has a query"],
    ["https://media.example.com/#top", "has a query or a fragment"],
  ])("refuses %s", (url, reason) => {
    expect(() => storeAddress(connection({ url }), "url")).toThrow(reason);
  });

  test("refuses credentials in the address without repeating them", () => {
    let message = "";
    try {
      storeAddress(connection({ url: "https://me:hunter2@dav.example.com" }), "url");
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("holds a user name or password");
    expect(message).not.toContain("hunter2");
  });
});
