import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDevServer } from "../src/server.ts";

/** Specs/server.md §3.5: each activated project is served from an origin of its own. */
describe("a project origin per activated project", () => {
  let dir: string;
  let studio: string;
  let server: Awaited<ReturnType<typeof createDevServer>>;
  let base: string;

  const activate = async (root: string) => {
    const res = await fetch(`${base}/__studio/activate`, {
      body: JSON.stringify({ root }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    /* SAFETY: trust boundary. The body is this server's own activate answer. */
    return (await res.json()) as { canvasUrl: string | null; ok: boolean; root: string };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "jx-origins-"));
    studio = join(dir, "studio");
    mkdirSync(studio);
    writeFileSync(join(studio, "canvas.html"), "<!doctype html><title>canvas</title>");
    for (const name of ["a", "b"]) {
      mkdirSync(join(dir, name, "public"), { recursive: true });
      writeFileSync(join(dir, name, "project.json"), JSON.stringify({ name }));
      writeFileSync(join(dir, name, "public", `only-${name}.txt`), `from ${name}`);
    }
    server = await createDevServer({
      builds: [],
      port: 0,
      root: dir,
      studioDir: studio,
      watch: false,
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    await server.stop(true);
    rmSync(dir, { force: true, recursive: true });
  });

  test("two projects activated in turn keep their own origin, each answering only its own files", async () => {
    const a = await activate("a");
    const b = await activate("b");
    expect(a.canvasUrl).not.toBeNull();
    expect(b.canvasUrl).not.toBeNull();
    const aUrl = new URL(a.canvasUrl!);
    const bUrl = new URL(b.canvasUrl!);
    expect(aUrl.origin).not.toBe(bUrl.origin);
    expect(aUrl.origin).not.toBe(base);
    expect(aUrl.pathname).toBe("/__studio__/canvas.html");
    expect(aUrl.searchParams.get("rpcToken")).not.toBe(bUrl.searchParams.get("rpcToken"));

    // B is the active project now; A's origin still answers A's files and 404s B's.
    const read = async (origin: string, name: string) => {
      const res = await fetch(`${origin}/${name}`);
      return { body: res.status === 200 ? await res.text() : null, status: res.status };
    };
    expect(await read(aUrl.origin, "only-a.txt")).toEqual({ body: "from a", status: 200 });
    expect(await read(aUrl.origin, "only-b.txt")).toEqual({ body: null, status: 404 });
    expect(await read(bUrl.origin, "only-b.txt")).toEqual({ body: "from b", status: 200 });
    expect(await read(bUrl.origin, "only-a.txt")).toEqual({ body: null, status: 404 });
  });

  test("the origin serves the canvas document", async () => {
    const { canvasUrl } = await activate("a");
    const res = await fetch(canvasUrl!);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>canvas</title>");
  });

  test("re-activating a project reuses its origin", async () => {
    const first = await activate("a");
    const second = await activate("a");
    expect(second.canvasUrl).toBe(first.canvasUrl);
  });
});

describe("no Studio directory", () => {
  test("activation answers no canvasUrl, and the project's files still come from the server", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jx-origins-bare-"));
    mkdirSync(join(dir, "a", "public"), { recursive: true });
    writeFileSync(join(dir, "a", "public", "x.txt"), "x");
    const server = await createDevServer({ builds: [], port: 0, root: dir, watch: false });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const res = await fetch(`${base}/__studio/activate`, {
        body: JSON.stringify({ root: "a" }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
      const answer = await res.json();
      expect(answer.canvasUrl).toBeNull();
      const served = await fetch(`${base}/x.txt`);
      expect(await served.text()).toBe("x");
    } finally {
      await server.stop(true);
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
