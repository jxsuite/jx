import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { StoreError, testStore } from "../src/kit.ts";
import { MemoryBackend } from "./memory-provider.ts";

let backend: MemoryBackend;
let visible = true;
beforeEach(() => {
  backend = new MemoryBackend();
  visible = true;
});
const site = Bun.serve({
  fetch: (request) => {
    const path = decodeURIComponent(new URL(request.url).pathname.slice(1));
    const file = visible ? backend.files.get(path) : undefined;
    return file ? new Response(file.body) : new Response(null, { status: 403 });
  },
  port: 0,
});
afterAll(async () => {
  await site.stop(true);
});

const publicUrl = `http://localhost:${site.port}`;
const run = (definition = {}) =>
  testStore({ open: () => backend }, { $name: "media", provider: "memory", ...definition }, {});

describe("the connection test", () => {
  test("adds a hidden file, reads it as a visitor, and removes it", async () => {
    expect(await run({ publicUrl })).toEqual({
      detail: `Files can be read and added. Visitors can read them at ${publicUrl}.`,
      ok: true,
    });
    const written = backend.calls.find((call) => call.startsWith("write"));
    expect(written).toStartWith("write _jx/connection-test-");
    expect(backend.files.size).toBe(0);
  });

  test("fails when visitors are refused, and still removes the file", async () => {
    visible = false;
    const { error, ok } = await run({ publicUrl });
    expect(ok).toBe(false);
    expect(error).toContain(`cannot read them at ${publicUrl} (HTTP 403)`);
    expect(error).toContain('set "delivery" to "site"');
    expect(backend.files.size).toBe(0);
  });

  test("a public address nothing answers at is the reason given", async () => {
    const { error } = await run({ publicUrl: "http://localhost:1" });
    expect(error).toContain("cannot read them at http://localhost:1 (");
  });

  test("a store the site copies from needs no public address", async () => {
    expect(await run({ delivery: "site" })).toEqual({
      detail: "Files can be read and added.",
      ok: true,
    });
  });

  test("a read-only connection passes, trying a file that is there", async () => {
    const files = new MemoryBackend();
    await files.write("a b.txt", new Blob(["x"]), {});
    backend = new MemoryBackend({ readOnly: true });
    expect(await run({ publicUrl })).toMatchObject({
      detail: expect.stringContaining(`There was no file to try at ${publicUrl}.`),
      ok: true,
    });
    backend.files.set("a b.txt", files.files.get("a b.txt")!);
    expect(await run({ publicUrl })).toMatchObject({
      detail: expect.stringContaining("not added: this connection is read-only. Visitors can"),
      ok: true,
    });
  });

  test("credentials that may not write pass with the service's reason", async () => {
    backend.write = () => Promise.reject(new StoreError("denied", "AccessDenied"));
    expect(await run({ delivery: "site" })).toEqual({
      detail: "Files can be read but not added: AccessDenied",
      ok: true,
    });
  });

  test("a file it may not remove is named", async () => {
    backend.remove = () => Promise.reject(new StoreError("denied", "no deletes"));
    const { detail } = await run({ delivery: "site" });
    expect(detail).toMatch(
      /The test file _jx\/connection-test-\S+ could not be removed: no deletes/,
    );
  });

  test.each([
    ["a definition that is incomplete", {}, 'needs "publicUrl"'],
    ["a service that is down", { delivery: "site" }, "the service is down"],
  ])("%s fails with the reason", async (_name, definition, reason) => {
    backend.down = true;
    const result = await run(definition);
    expect(result).toEqual({ error: expect.stringContaining(reason), ok: false });
  });

  test("a write that fails outright is a failure", async () => {
    backend.write = () => Promise.reject(new StoreError("unavailable", "timed out"));
    expect(await run({ delivery: "site" })).toEqual({ error: "timed out", ok: false });
  });
});
