/** The per-file cache over the font parser — `src/files/font-meta.ts`. */
import { installMockPlatform } from "./harness";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { getPlatform } from "../src/platform";
import { invalidateFontInfo, loadFontInfo, peekFontInfo } from "../src/files/font-meta";
import { sfntFont } from "./_font-fixture";

const PATH = "public/fonts/a.ttf";
let reads = 0;

beforeEach(() => {
  reads = 0;
  invalidateFontInfo();
});

afterEach(() => {
  invalidateFontInfo();
});

function serve(): void {
  installMockPlatform({
    readFileBytes: async () => {
      reads += 1;
      return sfntFont();
    },
  });
}

describe("loadFontInfo", () => {
  test("reads a file once, however many ask", async () => {
    serve();
    expect(peekFontInfo(PATH)).toBeUndefined();
    const [a, b] = await Promise.all([loadFontInfo(PATH), loadFontInfo(PATH)]);
    expect(a?.title).toBe("Test Sans");
    expect(b).toBe(a);
    expect(await loadFontInfo(PATH)).toBe(a);
    expect(peekFontInfo(PATH)).toBe(a);
    expect(reads).toBe(1);
  });

  test("an answer that arrives after an invalidation is not kept", async () => {
    serve();
    const pending = loadFontInfo(PATH);
    invalidateFontInfo();
    await pending;
    expect(peekFontInfo(PATH)).toBeUndefined();
  });

  test("a host with no byte read is asked over the preview URL", async () => {
    installMockPlatform();
    delete getPlatform().readFileBytes;
    const fetched = spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(sfntFont()));
    const info = await loadFontInfo(PATH);
    expect(info?.title).toBe("Test Sans");
    fetched.mockResolvedValueOnce(new Response("gone", { status: 404 }));
    expect(await loadFontInfo("public/fonts/b.ttf")).toBeNull();
    expect(peekFontInfo("public/fonts/b.ttf")).toBeNull();
    fetched.mockRestore();
  });
});
