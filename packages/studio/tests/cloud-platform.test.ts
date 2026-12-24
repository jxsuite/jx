import { CLOUD_SESSION_BASE } from "./harness";
import type { RecordedFetch } from "./harness";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import {
  createCloudPlatform,
  editUrl,
  normalizeProjectDir,
  parseEditPath,
  parseRootKey,
  projectRootKey,
  revisionSpec,
  sessionBase,
} from "../src/platforms/cloud";
import { recordCollabSockets } from "./collab-socket-recorder";
import type { DirEntry } from "../src/types";

const PROJECT = { owner: "octocat", repo: "my-site", branch: "main" };

const realFetch = globalThis.fetch;
/* Captured before any test stubs window.setTimeout — `until` must keep running on the real clock
   even inside a test that has replaced the platform's one. */
const realSetTimeout = globalThis.setTimeout;

afterEach(() => {
  globalThis.fetch = realFetch;
});

/**
 * Wait for something cfConnect does asynchronously.
 *
 * CfConnect reads a BASELINE connection before it opens the popup, so neither the popup, the
 * message listener nor the poll timer exists synchronously any more — a test that dispatches its
 * relay in the same turn dispatches it into nothing.
 */
async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (done()) {
      return;
    }
    await new Promise((resolve) => {
      realSetTimeout(resolve, 0);
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A fetch stub as the tests write it: the platform addresses every request by a string URL. */
type FetchHandler = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Answer every `fetch` from `handler`, keeping Bun's `preconnect` so the stub is a whole `fetch`.
 * The platform only ever passes a string URL, which `String` hands through unchanged.
 */
function stubFetch(handler: FetchHandler): void {
  globalThis.fetch = Object.assign(
    (resource: RequestInfo | URL, init?: RequestInit) => handler(String(resource), init),
    { preconnect: realFetch.preconnect },
  );
}

/** The JSON document a stubbed call sent as its body. Every platform write sends a string body. */
function sentJson(init: RequestInit | undefined): JsonValue {
  const body = init?.body;
  if (!isString(body)) {
    throw new Error("expected the request to carry a JSON string body");
  }
  return JSON.parse(body);
}

/** The `paths` a batch read asked for: the POST /files/read body is `{ paths: string[] }`. */
function requestedPaths(init: RequestInit | undefined): string[] {
  const body = sentJson(init);
  const paths = isJsonObject(body) ? body["paths"] : undefined;
  if (!Array.isArray(paths) || !paths.every((path) => isString(path))) {
    throw new Error("expected a batch read naming its paths");
  }
  return paths;
}

/** The reason a settled read was rejected with, as text; a read that resolved fails the test. */
function rejectionOf(outcome: PromiseSettledResult<string> | undefined): string {
  if (outcome?.status !== "rejected") {
    throw new Error("expected the read to reject");
  }
  return String(outcome.reason);
}

/**
 * Route fetches by URL substring; unmatched calls get an empty 200.
 *
 * Except the batch read. `/file` and `/files` are both substrings of `/files/read`, so a test that
 * stubs single reads or listings would otherwise answer the batch POST with the wrong route's body.
 * The batch route matches only a needle that names it, and is otherwise a 404 — an older platform,
 * which is the backend every test written before the route existed was describing.
 */
function mockFetch(
  routes: Record<string, { status?: number; body: unknown }> = {},
): RecordedFetch[] {
  const calls: RecordedFetch[] = [];
  stubFetch((url, init) => {
    calls.push({ url, init });
    const batch = url.includes("/files/read");
    for (const [needle, response] of Object.entries(routes)) {
      if (url.includes(needle) && (!batch || needle.includes("/files/read"))) {
        return Promise.resolve(Response.json(response.body, { status: response.status ?? 200 }));
      }
    }
    if (batch) {
      return Promise.resolve(Response.json({ error: "Not found" }, { status: 404 }));
    }
    return Promise.resolve(Response.json({}));
  });
  return calls;
}

describe("URL helpers", () => {
  test("sessionBase encodes each segment", () => {
    expect(sessionBase({ owner: "o", repo: "r", branch: "feat/x" })).toBe(
      "/api/v1/p/o/r/feat%2Fx/studio",
    );
  });

  test("editUrl and parseEditPath round-trip", () => {
    const url = editUrl(PROJECT);
    expect(url).toBe("/edit/octocat/my-site@main");
    expect(parseEditPath(url)).toEqual(PROJECT);
  });

  test("parseEditPath handles branch names with slashes and rejects non-edit paths", () => {
    expect(parseEditPath("/edit/o/r@feat/nested")).toEqual({
      owner: "o",
      repo: "r",
      branch: "feat/nested",
    });
    expect(parseEditPath("/")).toBeNull();
    expect(parseEditPath("/edit/only-owner")).toBeNull();
  });

  test("parseEditPath accepts the asset router's %40 normalization of @", () => {
    expect(parseEditPath("/edit/octocat/my-site%40main")).toEqual(PROJECT);
  });
});

describe("project binding", () => {
  test("openProject returns the pre-bound project from project-info", async () => {
    mockFetch({
      "/project-info": {
        body: {
          root: "octocat/my-site",
          name: "my-site",
          defaultBranch: "main",
          permission: "write",
          projectConfig: { name: "My Site" },
        },
      },
    });
    const platform = createCloudPlatform(PROJECT);
    const opened = await platform.openProject!();
    expect(opened?.config.name).toBe("My Site");
    expect(opened?.handle.root).toBe("octocat/my-site@main");
  });

  test("open-project picking routes through the studio repo picker in both modes", () => {
    expect(createCloudPlatform(PROJECT).openProjectPicker).toBe("repo-list");
    expect(createCloudPlatform(null).openProjectPicker).toBe("repo-list");
  });

  test("probeRootProject reports a non-jx repo as not a site project", async () => {
    mockFetch({
      "/project-info": {
        body: {
          root: "octocat/my-site",
          name: "my-site",
          defaultBranch: "main",
          permission: "read",
          projectConfig: null,
        },
      },
    });
    const platform = createCloudPlatform(PROJECT);
    const probe = await platform.probeRootProject();
    expect(probe?.info.isSiteProject).toBe(false);
    expect(probe?.meta.name).toBe("my-site");
  });

  /* The Recent list is written from `probeRootProject`'s meta.root and re-opened by parsing it back
     as a root key, so a branchless root here was a Recent row that did nothing when clicked while
     the catalogue's row for the same project — built by `projectRootKey` — opened it. */
  test("the bound project's root is the catalogue root key, branch included", async () => {
    mockFetch({
      "/project-info": {
        body: {
          root: "octocat/my-site",
          name: "my-site",
          defaultBranch: "main",
          permission: "write",
          projectConfig: { name: "My Site" },
        },
      },
    });
    const platform = createCloudPlatform(PROJECT);
    expect(platform.projectRoot).toBe(projectRootKey(PROJECT));
    const probe = await platform.probeRootProject();
    expect(probe?.meta.root).toBe(projectRootKey(PROJECT));
    expect(parseRootKey(platform.projectRoot)).toEqual(PROJECT);
  });
});

describe("file operations", () => {
  test("readFile unwraps content and readFile errors surface the server message", async () => {
    mockFetch({
      "path=pages%2Findex.md": { body: { content: "# Hi" } },
      "path=missing.md": { status: 404, body: { error: "No such file: missing.md" } },
    });
    const platform = createCloudPlatform(PROJECT);
    expect(await platform.readFile("pages/index.md")).toBe("# Hi");
    await expect(platform.readFile("missing.md")).rejects.toThrow("No such file: missing.md");
  });

  /* Bytes, not the JSON envelope `readFile` answers. `mockFetch` only speaks JSON, so this one
     stands up its own stub: the point of the test is that the body arrives undecoded. */
  test("readFileBytes returns the raw body from the session's bytes route", async () => {
    const calls: string[] = [];
    stubFetch((url: string) => {
      calls.push(url);
      return Promise.resolve(new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47])));
    });
    const platform = createCloudPlatform(PROJECT);
    const bytes = new Uint8Array(await platform.readFileBytes!("public/logo.png"));
    expect([...bytes]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(calls[0]).toBe(`${CLOUD_SESSION_BASE}/file/bytes?path=public%2Flogo.png`);
  });

  test("readFileBytes surfaces the server message on failure", async () => {
    mockFetch({ "/file/bytes": { status: 404, body: { error: "No such file: gone.png" } } });
    const platform = createCloudPlatform(PROJECT);
    await expect(platform.readFileBytes!("gone.png")).rejects.toThrow("No such file: gone.png");
  });

  test("writeFile PUTs a JSON body against the session base", async () => {
    const calls = mockFetch({ "/file": { body: { ok: true } } });
    const platform = createCloudPlatform(PROJECT);
    await platform.writeFile("pages/a.md", "hello");
    expect(calls[0]?.url).toBe(`${CLOUD_SESSION_BASE}/file`);
    expect(calls[0]?.init?.method).toBe("PUT");
    expect(sentJson(calls[0]?.init)).toEqual({
      path: "pages/a.md",
      content: "hello",
    });
  });

  test("createDirectory sends nothing: a git tree holds no empty directory", async () => {
    const calls = mockFetch();
    await createCloudPlatform(PROJECT).createDirectory("pages/sub");
    expect(calls).toEqual([]);
  });

  test("uploadFile answers the path the gateway reports, not the one it asked for", async () => {
    mockFetch({
      "path=public%2Fhero.png": { body: { path: "public/hero-1.png", size: 3 } },
      "path=public%2Flogo.png": { body: { ok: true } },
    });
    const platform = createCloudPlatform(PROJECT);
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    expect(await platform.uploadFile("public/hero.png", bytes)).toEqual({
      path: "public/hero-1.png",
      size: 3,
    });
    expect(await platform.uploadFile("public/logo.png", bytes)).toEqual({
      path: "public/logo.png",
    });
  });

  test("deleteFile tolerates 404", async () => {
    mockFetch({ "/file?path=": { status: 404, body: { error: "gone" } } });
    const platform = createCloudPlatform(PROJECT);
    await platform.deleteFile("gone.md");
  });
});

// ─── Read coalescing (specs/desktop.md §10.1) ─────────────────────────────────

describe("read coalescing", () => {
  /** The batch POST's parsed body, or null for a call that sent none (a single GET). */
  const batchBody = (call: RecordedFetch | undefined): JsonValue => {
    const body = call?.init?.body;
    return isString(body) ? JSON.parse(body) : null;
  };

  test("reads issued together go out as ONE batch POST naming every path", async () => {
    const calls = mockFetch({
      "/files/read": {
        body: {
          files: [
            ["a.md", { content: "A" }],
            ["b.md", { content: "B" }],
            ["c.md", { content: "C" }],
          ],
          omitted: [],
        },
      },
    });
    const p = createCloudPlatform(PROJECT);
    expect(await Promise.all([p.readFile("a.md"), p.readFile("b.md"), p.readFile("c.md")])).toEqual(
      ["A", "B", "C"],
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${CLOUD_SESSION_BASE}/files/read`);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(batchBody(calls[0])).toEqual({ paths: ["a.md", "b.md", "c.md"] });
  });

  test("a per-path error in the batch fails that read alone, with the backend's message", async () => {
    mockFetch({
      "/files/read": {
        body: {
          files: [
            ["a.md", { content: "A" }],
            [
              "logo.png",
              { error: { code: "binary", message: "Binary file: logo.png", status: 415 } },
            ],
          ],
          omitted: [],
        },
      },
    });
    const p = createCloudPlatform(PROJECT);
    const [a, logo] = await Promise.allSettled([p.readFile("a.md"), p.readFile("logo.png")]);
    expect(a).toEqual({ status: "fulfilled", value: "A" });
    expect(rejectionOf(logo)).toContain("Binary file: logo.png");
  });

  test("a platform without the batch route (404) falls back to one GET per path, for good", async () => {
    const calls = mockFetch({
      "path=a.md": { body: { content: "A" } },
      "path=b.md": { body: { content: "B" } },
      "path=c.md": { body: { content: "C" } },
    });
    const p = createCloudPlatform(PROJECT);
    expect(await Promise.all([p.readFile("a.md"), p.readFile("b.md")])).toEqual(["A", "B"]);
    expect(calls.map((c) => c.url)).toEqual([
      `${CLOUD_SESSION_BASE}/files/read`,
      `${CLOUD_SESSION_BASE}/file?path=a.md`,
      `${CLOUD_SESSION_BASE}/file?path=b.md`,
    ]);
    // Asked once: the next window goes straight to single reads.
    expect(await Promise.all([p.readFile("c.md"), p.readFile("a.md")])).toEqual(["C", "A"]);
    expect(calls.filter((c) => c.url.endsWith("/files/read"))).toHaveLength(1);
  });

  test("a 405 is the same verdict as a 404", async () => {
    const calls = mockFetch({
      "/files/read": { status: 405, body: { error: "Method not allowed" } },
      "path=a.md": { body: { content: "A" } },
      "path=b.md": { body: { content: "B" } },
    });
    const p = createCloudPlatform(PROJECT);
    await Promise.all([p.readFile("a.md"), p.readFile("b.md")]);
    await Promise.all([p.readFile("a.md"), p.readFile("b.md")]);
    expect(calls.filter((c) => c.url.endsWith("/files/read"))).toHaveLength(1);
  });

  /* An older platform refuses every non-allowlisted POST from a read-only collaborator at the
     gateway, before any route lookup — so for a viewer, "no such route" arrives as a 403 read_only.
     The route is a declared read, so that refusal can only mean the backend predates it. */
  test("a 403 read_only is an older platform refusing a viewer — the same verdict as a 404", async () => {
    const calls = mockFetch({
      "/files/read": {
        status: 403,
        body: { error: "Write access required", code: "read_only" },
      },
      "path=a.md": { body: { content: "A" } },
      "path=b.md": { body: { content: "B" } },
    });
    const p = createCloudPlatform(PROJECT);
    expect(await Promise.all([p.readFile("a.md"), p.readFile("b.md")])).toEqual(["A", "B"]);
    await Promise.all([p.readFile("a.md"), p.readFile("b.md")]);
    expect(calls.filter((c) => c.url.endsWith("/files/read"))).toHaveLength(1);
  });

  test("a read-only refusal as a problem document is recognised by its type slug", async () => {
    const calls = mockFetch({
      "/files/read": {
        status: 403,
        body: {
          detail: "Write access required",
          status: 403,
          title: "Forbidden",
          type: "https://jxsuite.com/problems/read-only",
        },
      },
      "path=a.md": { body: { content: "A" } },
      "path=b.md": { body: { content: "B" } },
    });
    const p = createCloudPlatform(PROJECT);
    await Promise.all([p.readFile("a.md"), p.readFile("b.md")]);
    await Promise.all([p.readFile("a.md"), p.readFile("b.md")]);
    expect(calls.filter((c) => c.url.endsWith("/files/read"))).toHaveLength(1);
  });

  test("any other 403 is not that verdict: the batch is re-served singly and batching stays on", async () => {
    for (const body of [{ error: "Grant expired", code: "forbidden" }, "not json"]) {
      const calls: string[] = [];
      stubFetch((url: string) => {
        calls.push(url);
        if (url.endsWith("/files/read")) {
          return Promise.resolve(
            isString(body)
              ? new Response(body, { status: 403 })
              : Response.json(body, { status: 403 }),
          );
        }
        return Promise.resolve(Response.json({ content: url.slice(-4) }));
      });
      const p = createCloudPlatform(PROJECT);
      expect(await Promise.all([p.readFile("a.md"), p.readFile("b.md")])).toEqual(["a.md", "b.md"]);
      await Promise.all([p.readFile("a.md"), p.readFile("b.md")]);
      expect(calls.filter((url) => url.endsWith("/files/read"))).toHaveLength(2);
    }
  });

  test("a 200 whose JSON body is null, or has no files array, is treated as absent — never a hang", async () => {
    for (const body of [null, 42, { omitted: [] }]) {
      const calls = mockFetch({
        "/files/read": { body },
        "path=a.md": { body: { content: "A" } },
        "path=b.md": { body: { content: "B" } },
      });
      const p = createCloudPlatform(PROJECT);
      expect(await Promise.all([p.readFile("a.md"), p.readFile("b.md")])).toEqual(["A", "B"]);
      await Promise.all([p.readFile("a.md"), p.readFile("b.md")]);
      expect(calls.filter((c) => c.url.endsWith("/files/read"))).toHaveLength(1);
    }
  });

  test("any other batch failure re-serves that batch singly and keeps batching on", async () => {
    const calls = mockFetch({
      "/files/read": { status: 503, body: { error: "busy" } },
      "path=a.md": { body: { content: "A" } },
      "path=b.md": { body: { content: "B" } },
    });
    const p = createCloudPlatform(PROJECT);
    expect(await Promise.all([p.readFile("a.md"), p.readFile("b.md")])).toEqual(["A", "B"]);
    await Promise.all([p.readFile("a.md"), p.readFile("b.md")]);
    // Both windows asked for a batch: a 503 is a bad moment, not a missing route.
    expect(calls.filter((c) => c.url.endsWith("/files/read"))).toHaveLength(2);
  });

  test("a 200 that is not JSON is not the route answering — treated as absent", async () => {
    const calls: string[] = [];
    stubFetch((url: string) => {
      calls.push(url);
      if (url.endsWith("/files/read")) {
        return Promise.resolve(new Response("<!doctype html>", { status: 200 }));
      }
      return Promise.resolve(Response.json({ content: url.slice(-4) }));
    });
    const p = createCloudPlatform(PROJECT);
    expect(await Promise.all([p.readFile("a.md"), p.readFile("b.md")])).toEqual(["a.md", "b.md"]);
    await Promise.all([p.readFile("a.md"), p.readFile("b.md")]);
    expect(calls.filter((url) => url.endsWith("/files/read"))).toHaveLength(1);
  });

  test("omitted paths are asked for again until every read is answered", async () => {
    const calls: RecordedFetch[] = [];
    stubFetch((url: string, init?: RequestInit) => {
      calls.push({ init, url });
      if (!url.endsWith("/files/read")) {
        return Promise.resolve(Response.json({ content: `<${url.slice(-1)}>` }));
      }
      const paths = requestedPaths(init);
      // A tight budget: one path per answer, the rest omitted.
      const [first, ...rest] = paths;
      return Promise.resolve(
        Response.json({ files: [[first, { content: `<${first}>` }]], omitted: rest }),
      );
    });
    const p = createCloudPlatform(PROJECT);
    expect(await Promise.all(["a", "b", "c"].map(async (path) => p.readFile(path)))).toEqual([
      "<a>",
      "<b>",
      "<c>",
    ]);
    expect(calls.slice(0, 2).map((c) => batchBody(c))).toEqual([
      { paths: ["a", "b", "c"] },
      { paths: ["b", "c"] },
    ]);
    // ...and the last one, alone, as a plain read: a window of one is never a batch.
    expect(calls).toHaveLength(3);
    expect(calls[2]?.url).toBe(`${CLOUD_SESSION_BASE}/file?path=c`);
  });

  test("a network failure of the batch rejects the reads it carried", async () => {
    stubFetch(() => Promise.reject(new TypeError("Failed to fetch")));
    const p = createCloudPlatform(PROJECT);
    const outcomes = await Promise.allSettled([p.readFile("a.md"), p.readFile("b.md")]);
    expect(outcomes.map((o) => rejectionOf(o))).toEqual([
      "TypeError: Failed to fetch",
      "TypeError: Failed to fetch",
    ]);
  });

  test("package members asking at once share one manifest read, and nothing is kept after", async () => {
    const calls = mockFetch({
      "/file?path=package.json": {
        body: { content: JSON.stringify({ dependencies: { a: "1" } }) },
      },
    });
    const p = createCloudPlatform(PROJECT);
    const [first, second] = await Promise.all([p.listPackages(), p.listPackages()]);
    expect(first).toEqual([{ name: "a", version: "1" }]);
    expect(second).toEqual(first);
    expect(calls.filter((c) => c.url.includes("package.json"))).toHaveLength(1);
    // Settled means forgotten: the next ask is a new read, which may follow a write.
    await p.listPackages();
    expect(calls.filter((c) => c.url.includes("package.json"))).toHaveLength(2);
  });

  test("a manifest read still in flight is joined by a caller from a LATER tick", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: RecordedFetch[] = [];
    stubFetch(async (url: string, init?: RequestInit) => {
      calls.push({ init, url });
      await gate;
      return Response.json({ content: JSON.stringify({ dependencies: { a: "1" } }) });
    });
    const p = createCloudPlatform(PROJECT);
    const first = p.listPackages();
    await new Promise((resolve) => {
      realSetTimeout(resolve, 0);
    });
    // Too late to share the batcher's window, in time to share the request.
    const second = p.listPackages();
    release();
    const answers = await Promise.all([first, second]);
    expect(calls.filter((c) => c.url.includes("path=package.json"))).toHaveLength(1);
    expect(answers).toEqual([[{ name: "a", version: "1" }], [{ name: "a", version: "1" }]]);
  });

  /* `probe.idle()` counts a platform call until its promise settles. A coalesced read is still one
     `readFile` call per caller, so Studio is not idle while the batch carrying them is open — and is
     the moment every one of them has its answer. */
  test("probe.idle() waits for every coalesced read to settle", async () => {
    const { getPlatform, platformInFlight, registerPlatform } = await import("../src/platform");
    const { probeIdle, defaultIdleSources } = await import("../src/services/idle");
    const previous = globalThis.__jxPlatform;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stubFetch(async (_url: string, init?: RequestInit) => {
      await gate;
      const paths = requestedPaths(init);
      return Response.json({ files: paths.map((p) => [p, { content: p }]), omitted: [] });
    });
    try {
      registerPlatform(createCloudPlatform(PROJECT));
      const platform = getPlatform();
      const order: string[] = [];
      const reads = ["a", "b", "c"].map(async (path) =>
        platform.readFile(path).then((text) => {
          order.push(`read:${text}`);
        }),
      );
      expect(platformInFlight()).toEqual(["readFile", "readFile", "readFile"]);
      const idle = probeIdle({
        raf: (callback) => {
          realSetTimeout(callback, 0);
        },
        sources: defaultIdleSources().filter((source) => source.name === "platform"),
      }).then(() => {
        order.push("idle");
      });
      await until(() => order.length === 0 && platformInFlight().length === 3, "the open batch");
      for (let i = 0; i < 5; i += 1) {
        await new Promise((resolve) => {
          realSetTimeout(resolve, 0);
        });
      }
      expect(order).toEqual([]);
      release();
      await Promise.all([...reads, idle]);
      expect(order).toEqual(["read:a", "read:b", "read:c", "idle"]);
      expect(platformInFlight()).toEqual([]);
    } finally {
      globalThis.__jxPlatform = previous;
    }
  });
});

describe("package operations", () => {
  const manifest = (deps: Record<string, string>, devDeps: Record<string, string> = {}) => ({
    "/file?path=package.json": {
      body: { content: JSON.stringify({ dependencies: deps, devDependencies: devDeps }) },
    },
  });

  /** The JSON body a recorded call sent. */
  const sentBody = (call: RecordedFetch | undefined): JsonValue => sentJson(call?.init);

  test("listPackages parses dependencies and devDependencies", async () => {
    mockFetch(manifest({ hono: "^4" }, { wrangler: "^4" }));
    const platform = createCloudPlatform(PROJECT);
    expect(await platform.listPackages()).toEqual([
      { name: "hono", version: "^4" },
      { name: "wrangler", version: "^4", dev: true },
    ]);
  });

  /* The session's package service writes package.json and package-lock.json together; the adapter
     never edits the manifest itself, which is what used to leave a committed lockfile stale. */
  test("add and remove go to the session's service, never to the manifest", async () => {
    const calls = mockFetch({ "/packages/": { body: { ok: true } } });
    const platform = createCloudPlatform(PROJECT);
    await platform.addPackage("@jxsuite/compiler@0.34.0");
    await platform.removePackage("hono");
    const posts = calls.filter((call) => call.init?.method === "POST");
    expect(posts.map((call) => call.url)).toEqual([
      `${CLOUD_SESSION_BASE}/packages/add`,
      `${CLOUD_SESSION_BASE}/packages/remove`,
    ]);
    expect(posts.map((call) => sentBody(call))).toEqual([
      { name: "@jxsuite/compiler@0.34.0" },
      { name: "hono" },
    ]);
    expect(calls.some((call) => call.init?.method === "PUT")).toBe(false);
  });

  test("a refused add or remove throws the service's own message", async () => {
    mockFetch({ "/packages/": { body: { error: "The registry answered 404" }, status: 500 } });
    const platform = createCloudPlatform(PROJECT);
    await expect(platform.addPackage("nope")).rejects.toThrow("The registry answered 404");
    await expect(platform.removePackage("nope")).rejects.toThrow("The registry answered 404");
  });

  test("setPackageVersions answers the service's result, and a refusal as a failed one", async () => {
    const calls = mockFetch({ "/packages/set-versions": { body: { log: "done", ok: true } } });
    const platform = createCloudPlatform(PROJECT);
    const updates = [{ dev: true, name: "hono", version: "^4.5.0" }];
    expect(await platform.setPackageVersions?.(updates)).toEqual({ log: "done", ok: true });
    expect(sentBody(calls.at(-1))).toEqual({ updates });
    mockFetch({ "/packages/set-versions": { body: { error: "ERESOLVE" }, status: 500 } });
    expect(await platform.setPackageVersions?.(updates)).toEqual({ log: "ERESOLVE", ok: false });
  });

  test("packageVersions answers the registry's rows, and none when the route fails", async () => {
    const rows = [{ current: "^4", latest: "4.6.0", name: "hono" }];
    mockFetch({ "/packages/versions": { body: rows } });
    const platform = createCloudPlatform(PROJECT);
    expect(await platform.packageVersions?.()).toEqual(rows);
    mockFetch({ "/packages/versions": { body: { error: "down" }, status: 502 } });
    expect(await platform.packageVersions?.()).toEqual([]);
  });

  test("warmPackages posts to the warm route and returns without waiting", async () => {
    const calls = mockFetch({ "/packages/warm": { body: { ok: true }, status: 202 } });
    const platform = createCloudPlatform(PROJECT);
    expect(platform.warmPackages?.()).toBeUndefined();
    await Bun.sleep(0);
    expect(calls[0]?.url).toBe(`${CLOUD_SESSION_BASE}/packages/warm`);
    expect(calls[0]?.init?.method).toBe("POST");
  });

  test("a failed warm-up is swallowed", async () => {
    let attempted = false;
    stubFetch(() => {
      attempted = true;
      return Promise.reject(new TypeError("offline"));
    });
    const platform = createCloudPlatform(PROJECT);
    platform.warmPackages?.();
    await Bun.sleep(0);
    expect(attempted).toBe(true);
  });

  test("a cloud session installs nothing, so it offers no install", () => {
    const platform = createCloudPlatform(PROJECT);
    expect(platform.installDependencies).toBeUndefined();
    expect(platform.dependenciesNeedInstall).toBeUndefined();
  });
});

describe("git surface", () => {
  test("gitCommit posts the message and surfaces conflict errors", async () => {
    mockFetch({
      "/git/commit": {
        status: 409,
        body: { error: "Remote branch moved; fetch and retry", code: "remote_moved" },
      },
    });
    const platform = createCloudPlatform(PROJECT);
    await expect(platform.gitCommit("msg")).rejects.toThrow("Remote branch moved");
  });

  test("gitDiff unwraps the patch text", async () => {
    mockFetch({ "/git/diff": { body: { diff: "--- a/x\n+++ b/x\n" } } });
    const platform = createCloudPlatform(PROJECT);
    expect(await platform.gitDiff()).toBe("--- a/x\n+++ b/x\n");
  });

  /* The chat route is not under the session base, so the bound project rides in the query — the
     one way the platform learns which project a call is for, and so whether access rules keyed on
     the repository apply. The hub has no project to name. */
  test("aiChatUrl points at the platform Workers AI proxy, naming the bound project", () => {
    expect(createCloudPlatform(PROJECT).aiChatUrl()).toBe(
      "/api/v1/ai/chat?project=octocat%2Fmy-site",
    );
    expect(createCloudPlatform(null).aiChatUrl()).toBe("/api/v1/ai/chat");
  });
});

describe("root keys", () => {
  test("projectRootKey/parseRootKey round-trip, including branch slashes", () => {
    const project = { owner: "octocat", repo: "site", branch: "feat/x" };
    expect(parseRootKey(projectRootKey(project))).toEqual(project);
  });

  test("parseRootKey rejects malformed keys", () => {
    expect(parseRootKey("no-branch")).toBeNull();
    expect(parseRootKey("owner-only@main")).toBeNull();
    expect(parseRootKey("a/b/c@main")).toBeNull();
  });
});

describe("project folders", () => {
  const FOLDER = { owner: "Avunu", repo: "docs", branch: "main", dir: "Sites/avunu.net" };

  test("a folder rides after the branch as git's own <rev>:<path>", () => {
    expect(revisionSpec(FOLDER)).toBe("main:Sites/avunu.net");
    expect(revisionSpec(PROJECT)).toBe("main");
    expect(projectRootKey(FOLDER)).toBe("Avunu/docs@main:Sites/avunu.net");
    expect(parseRootKey("Avunu/docs@main:Sites/avunu.net")).toEqual(FOLDER);
  });

  test("the first colon ends the branch, however many slashes either half holds", () => {
    const nested = { owner: "o", repo: "r", branch: "release/1.2", dir: "apps/web/site" };
    expect(parseRootKey(projectRootKey(nested))).toEqual(nested);
    expect(parseEditPath(editUrl(nested))).toEqual(nested);
  });

  test("the editor URL keeps the folder readable and the branch one component", () => {
    expect(editUrl(FOLDER)).toBe("/edit/Avunu/docs@main:Sites/avunu.net");
    expect(editUrl({ ...FOLDER, branch: "feat/x", dir: "a b/c" })).toBe(
      "/edit/Avunu/docs@feat%2Fx:a%20b/c",
    );
    expect(parseEditPath("/edit/Avunu/docs@feat%2Fx:a%20b/c")).toEqual({
      ...FOLDER,
      branch: "feat/x",
      dir: "a b/c",
    });
  });

  test("the session base carries branch and folder as ONE segment", () => {
    expect(sessionBase(FOLDER)).toBe("/api/v1/p/Avunu/docs/main%3ASites%2Favunu.net/studio");
  });

  test("a folder is canonical, so one place is one project", () => {
    expect(normalizeProjectDir("/Sites//avunu.net/")).toBe("Sites/avunu.net");
    expect(normalizeProjectDir(String.raw` sites\blog `)).toBe("sites/blog");
    expect(normalizeProjectDir("")).toBe("");
    expect(normalizeProjectDir("/")).toBe("");
    expect(normalizeProjectDir("../x")).toBeNull();
    expect(normalizeProjectDir("a/./b")).toBeNull();
    // A spelled-out root is the repository itself, so it adds no folder to the key.
    expect(parseRootKey("o/r@main:/")).toEqual({ owner: "o", repo: "r", branch: "main" });
    expect(parseRootKey("o/r@main:/Sites/x/")).toEqual({
      owner: "o",
      repo: "r",
      branch: "main",
      dir: "Sites/x",
    });
  });

  test("a folder that climbs out of the repository is not a project anywhere", () => {
    expect(parseRootKey("o/r@main:../x")).toBeNull();
    expect(parseEditPath("/edit/o/r@main:a/../../x")).toBeNull();
    expect(parseRootKey("o/r@:x")).toBeNull();
  });

  test("a folder session talks to its own gateway base and serves raw files under it", async () => {
    const calls = mockFetch({
      "/project-info": {
        body: {
          root: "Avunu/docs",
          name: "avunu.net",
          defaultBranch: "main",
          permission: "write",
          projectConfig: { name: "Avunu" },
        },
      },
    });
    const p = createCloudPlatform(FOLDER);
    expect(p.projectRoot).toBe("Avunu/docs@main:Sites/avunu.net");
    expect(p.documentBaseUrl).toBe("/api/v1/p/Avunu/docs/main%3ASites%2Favunu.net/studio/raw/");
    const opened = await p.openProject!();
    expect(opened?.handle).toEqual({
      root: "Avunu/docs@main:Sites/avunu.net",
      name: "Avunu",
      projectConfig: { name: "Avunu" },
    });
    expect(calls[0]?.url).toBe("/api/v1/p/Avunu/docs/main%3ASites%2Favunu.net/studio/project-info");
  });

  test("switching branch keeps the folder", async () => {
    const assigned: string[] = [];
    const original = globalThis.location;
    Object.defineProperty(globalThis, "location", {
      configurable: true,
      value: { ...original, assign: (url: string) => assigned.push(url) },
    });
    try {
      await createCloudPlatform(FOLDER).gitCheckout("next");
    } finally {
      Object.defineProperty(globalThis, "location", { configurable: true, value: original });
    }
    expect(assigned).toEqual(["/edit/Avunu/docs@next:Sites/avunu.net"]);
  });
});

describe("project catalogue", () => {
  test("listProjects maps platform projects to catalogue root keys", async () => {
    mockFetch({
      "/api/v1/projects": {
        body: [
          {
            fullName: "octocat/site",
            owner: "octocat",
            name: "site",
            defaultBranch: "main",
            permission: "admin",
          },
        ],
      },
    });
    const p = createCloudPlatform(null);
    expect(await p.listProjects?.()).toEqual([
      { name: "octocat/site", root: "octocat/site@main", description: "main · admin" },
    ]);
  });

  test("listProjects and listStarters return [] on error responses", async () => {
    mockFetch({
      "/api/v1/projects": { status: 500, body: { error: "boom" } },
      "/api/v1/starters": { status: 500, body: { error: "boom" } },
    });
    const p = createCloudPlatform(null);
    expect(await p.listProjects?.()).toEqual([]);
    expect(await p.listStarters?.()).toEqual([]);
  });

  test("listStarters passes the platform starter meta through", async () => {
    const starter = {
      id: "blank",
      name: "Blank",
      industry: "General",
      tagline: "t",
      description: "d",
      features: [],
      accent: "#3b82f6",
      thumbnail: "",
    };
    mockFetch({ "/api/v1/starters": { body: [starter] } });
    const p = createCloudPlatform(null);
    expect(await p.listStarters?.()).toEqual([starter]);
  });

  test("the platform collects a repository destination, not a folder", () => {
    expect(createCloudPlatform(null).createDestination).toBe("repo");
    expect(createCloudPlatform(PROJECT).createDestination).toBe("repo");
  });

  test("createProject posts the chosen repository plus the starter selection", async () => {
    const calls = mockFetch({
      "/api/v1/projects": {
        body: { owner: "octocat", name: "my-site", defaultBranch: "main" },
      },
    });
    const p = createCloudPlatform(null);
    const created = await p.createProject({
      name: "My Site",
      description: "hello",
      directory: "my-site",
      destination: { kind: "repo", owner: "octocat", repo: "my-site", private: true },
      starter: "portfolio",
    });
    expect(created.root).toBe("octocat/my-site@main");
    expect(created.config.name).toBe("My Site");
    const post = calls.find((c) => c.init?.method === "POST");
    expect(JSON.parse(String(post?.init?.body))).toEqual({
      name: "My Site",
      description: "hello",
      starter: "portfolio",
      owner: "octocat",
      repo: "my-site",
      private: true,
    });
  });

  test("createProject keys the created project off the SERVER's repo, not the request", async () => {
    // The API may slugify the requested name and pick its own default branch.
    mockFetch({
      "/api/v1/projects": {
        body: { owner: "acme-org", name: "my-site", defaultBranch: "trunk" },
      },
    });
    const p = createCloudPlatform(null);
    const created = await p.createProject({
      name: "My Site",
      directory: "my-site",
      destination: { kind: "repo", owner: "acme-org", repo: "My Site!", private: false },
    });
    expect(created.root).toBe("acme-org/my-site@trunk");
  });

  test("createProject refuses a destination that names no repository", async () => {
    const calls = mockFetch({
      "/api/v1/projects": {
        body: { owner: "octocat", name: "my-site", defaultBranch: "main" },
      },
    });
    const p = createCloudPlatform(null);
    // A folder destination belongs to a "path" platform; cloud writes to a repository.
    await expect(
      p.createProject({
        name: "My Site",
        directory: "my-site",
        destination: { kind: "path", parent: "/home/dev/Sites" },
      }),
    ).rejects.toThrow("A destination repository is required.");
    await expect(
      p.createProject({
        name: "My Site",
        directory: "my-site",
        destination: { kind: "repo", owner: "", repo: "my-site", private: false },
      }),
    ).rejects.toThrow("A destination repository is required.");
    await expect(
      p.createProject({
        name: "My Site",
        directory: "my-site",
        destination: { kind: "repo", owner: "octocat", repo: "", private: false },
      }),
    ).rejects.toThrow("A destination repository is required.");
    // Nothing was created server-side.
    expect(calls).toHaveLength(0);
  });

  test("createProject surfaces the server's error message", async () => {
    mockFetch({
      "/api/v1/projects": {
        status: 403,
        body: { error: "GitHub blocked repository creation", code: "needs_installation_access" },
      },
    });
    const p = createCloudPlatform(null);
    await expect(
      p.createProject({
        name: "X",
        directory: "x",
        destination: { kind: "repo", owner: "octocat", repo: "x", private: false },
      }),
    ).rejects.toThrow(/GitHub blocked repository creation/);
  });
});

describe("project-less mode (/studio)", () => {
  test("open/probe/activate resolve empty without touching the network", async () => {
    const calls = mockFetch();
    const p = createCloudPlatform(null);
    await p.activate();
    expect(await p.openProject!()).toBeNull();
    expect(await p.probeRootProject()).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test("session-bound methods reject with a clear error", async () => {
    mockFetch();
    const p = createCloudPlatform(null);
    await expect(p.readFile("project.json")).rejects.toThrow(/No project is open/);
    await expect(p.gitStatus()).rejects.toThrow(/No project is open/);
  });

  test("setWindowProject reports deduped so callers stop after navigation", async () => {
    mockFetch();
    const p = createCloudPlatform(null);
    expect(await p.setWindowProject?.("octocat/site@main")).toEqual({
      deduped: true,
      config: null,
    });
  });

  /* Recent rows written by studios that shipped before the root key carried a branch are still in
     people's browsers. They name a project but not a branch, so the catalogue answers with the one
     that project's Projects row opens. */
  test("setWindowProject resolves a branchless recent through the catalogue", async () => {
    const calls = mockFetch({
      "/api/v1/projects": {
        body: [
          {
            fullName: "octocat/site",
            owner: "octocat",
            name: "site",
            defaultBranch: "trunk",
            permission: "admin",
          },
        ],
      },
    });
    const realAssign = location.assign;
    const assigned: string[] = [];
    location.assign = (url: string | URL) => {
      assigned.push(String(url));
    };
    try {
      const p = createCloudPlatform(null);
      expect(await p.setWindowProject?.("octocat/site")).toEqual({ deduped: true, config: null });
      expect(calls.some((c) => c.url.includes("/api/v1/projects"))).toBe(true);
      expect(assigned).toEqual([editUrl({ owner: "octocat", repo: "site", branch: "trunk" })]);
    } finally {
      location.assign = realAssign;
    }
  });

  test("setWindowProject fails on a key that names nothing openable", async () => {
    mockFetch({ "/api/v1/projects": { body: [] } });
    const p = createCloudPlatform(null);
    await expect(p.setWindowProject?.("octocat/gone")).rejects.toThrow(/No project to open/);
    await expect(p.setWindowProject?.("not a root key")).rejects.toThrow(/No project to open/);
  });
});

/**
 * What the canvas origin answers for a site URL — the declaration the whole media fix turns on.
 *
 * Studio.jxsuite.com is a multi-tenant SPA origin: `/hero.jpg` misses Workers Static Assets and the
 * single-page-app fallback answers index.html at HTTP 200, so the `<img>` gets HTML, renders
 * broken, and logs nothing. `"repo"` is how the adapter says so.
 */
describe("assetSpace", () => {
  test("a bound session serves project paths under /raw", () => {
    const p = createCloudPlatform(PROJECT);
    expect(p.assetSpace).toBe("repo");
    expect(p.documentBaseUrl).toBe(`${CLOUD_SESSION_BASE}/raw/`);
  });

  /* Both or neither. Until a project is bound there is no /raw to address, and a declaration that
     said "your site URLs are wrong" without saying what is right would leave the hub resolving
     every reference to a base that does not exist. */
  test("the project-less hub declares NEITHER", () => {
    const p = createCloudPlatform(null);
    expect(p.assetSpace).toBeUndefined();
    expect(p.documentBaseUrl).toBeUndefined();
  });
});

/** The window cfConnect opens. Its flow reads `closed` and calls `close()`, and nothing else. */
function popupStub(): Window {
  const popup: Pick<Window, "close" | "closed"> = { close: mock(() => {}), closed: false };
  /* SAFETY: cfConnect's flow touches its popup only through `popup.closed` (the poll's canceled
     Check and cleanup's guard) and `popup.close()` (cleanup); both are supplied here. */
  return popup as Window;
}

describe("identity & cloudflare surface", () => {
  test("getUser maps the platform identity and nulls on 401", async () => {
    mockFetch({
      "/api/v1/me": {
        body: { user: { login: "octocat", name: "Octo Cat", avatar_url: "https://a/i.png" } },
      },
    });
    const p = createCloudPlatform(null);
    expect(await p.getUser?.()).toEqual({
      login: "octocat",
      name: "Octo Cat",
      avatarUrl: "https://a/i.png",
    });

    mockFetch({ "/api/v1/me": { status: 401, body: { error: "nope" } } });
    expect(await p.getUser?.()).toBeNull();
  });

  test("createPullRequest posts against the bound session", async () => {
    const calls = mockFetch({
      "/git/pr": { body: { url: "https://github.com/o/r/pull/7", number: 7 } },
    });
    const p = createCloudPlatform(PROJECT);
    const pr = await p.createPullRequest?.({ title: "Propose changes" });
    expect(pr).toEqual({ url: "https://github.com/o/r/pull/7", number: 7 });
    expect(calls[0]?.url).toBe(`${CLOUD_SESSION_BASE}/git/pr`);
  });

  test("listRepos maps the installation-repo browse list", async () => {
    mockFetch({
      "/api/v1/repos": {
        body: [
          {
            repoId: 9,
            owner: "acme",
            name: "site",
            fullName: "acme/site",
            private: true,
            defaultBranch: "main",
            permission: "write",
            isJxProject: false,
            pushedAt: "2026-07-01T00:00:00Z",
          },
        ],
      },
    });
    const p = createCloudPlatform(null);
    expect(await p.listRepos?.()).toEqual([
      {
        owner: "acme",
        name: "site",
        fullName: "acme/site",
        private: true,
        defaultBranch: "main",
        permission: "write",
        isJxProject: false,
      },
    ]);

    mockFetch({ "/api/v1/repos": { status: 401, body: { error: "sign in again" } } });
    await expect(p.listRepos?.()).rejects.toThrow(/sign in again/);
  });

  test("importProject resolves the catalogue root key; failures carry the backend message", async () => {
    const calls = mockFetch({
      "/api/v1/projects/import": {
        body: { repoId: 9, root: "acme/site", owner: "acme", name: "site", defaultBranch: "main" },
      },
    });
    const p = createCloudPlatform(null);
    expect(await p.importProject?.({ owner: "acme", name: "site" })).toEqual({
      root: "acme/site@main",
    });
    expect(calls[0]?.url).toBe("/api/v1/projects/import");

    mockFetch({
      "/api/v1/projects/import": {
        status: 422,
        body: { error: "acme/plain has no readable project.json", code: "not_jx_project" },
      },
    });
    await expect(p.importProject?.({ owner: "acme", name: "plain" })).rejects.toThrow(
      /no readable project.json/,
    );
  });

  test("importProject sends a canonical folder and keys the project on it", async () => {
    const calls = mockFetch({
      "/api/v1/projects/import": {
        body: {
          repoId: 9,
          root: "acme/site:apps/web",
          owner: "acme",
          name: "site",
          defaultBranch: "main",
          dir: "apps/web",
        },
      },
    });
    const p = createCloudPlatform(null);
    expect(await p.importProject?.({ owner: "acme", name: "site", dir: "/apps/web/" })).toEqual({
      root: "acme/site@main:apps/web",
    });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      owner: "acme",
      name: "site",
      dir: "apps/web",
    });
    // The root is no folder at all, on the wire as in the key.
    await p.importProject?.({ owner: "acme", name: "site", dir: "/" });
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ owner: "acme", name: "site" });
    // A folder that climbs out is refused before anything is asked.
    await expect(
      p.importProject?.({ owner: "acme", name: "site", dir: "../other" }),
    ).rejects.toThrow(/inside the repository/);
    expect(calls).toHaveLength(2);
  });

  test("listRepoProjects reads the scan and keeps only folders it can open", async () => {
    const calls = mockFetch({
      "/api/v1/repos/acme/my%20site/projects": {
        body: {
          branch: "trunk",
          locations: [
            { dir: "", name: "Root" },
            { dir: "/sites/blog/", name: "Blog" },
            { dir: "../escape" },
            { dir: "sites/shop" },
          ],
          truncated: true,
        },
      },
    });
    const p = createCloudPlatform(null);
    expect(await p.listRepoProjects?.({ owner: "acme", name: "my site" })).toEqual({
      branch: "trunk",
      locations: [
        { dir: "", name: "Root" },
        { dir: "sites/blog", name: "Blog" },
        { dir: "sites/shop" },
      ],
      truncated: true,
    });
    expect(calls[0]?.url).toBe("/api/v1/repos/acme/my%20site/projects");

    mockFetch({ "/projects": { status: 403, body: { error: "Resource not accessible" } } });
    await expect(p.listRepoProjects?.({ owner: "acme", name: "x" })).rejects.toThrow(
      /Resource not accessible/,
    );
  });

  test("getAccountStatus surfaces installations + install URL, null on failure", async () => {
    mockFetch({
      "/api/v1/me": {
        body: {
          user: { login: "octocat" },
          installations: [{ id: 1, account: "octocat" }],
          appInstallUrl: "https://github.com/apps/jx-suite/installations/new",
        },
      },
    });
    const p = createCloudPlatform(null);
    expect(await p.getAccountStatus?.()).toEqual({
      installations: [{ id: 1, account: "octocat" }],
      appInstallUrl: "https://github.com/apps/jx-suite/installations/new",
    });

    mockFetch({ "/api/v1/me": { status: 401, body: { error: "nope" } } });
    expect(await p.getAccountStatus?.()).toBeNull();
  });

  test("getAccountStatus carries each installation's manage URL through", async () => {
    mockFetch({
      "/api/v1/me": {
        body: {
          user: { login: "octocat" },
          installations: [
            {
              id: 1,
              account: "octocat",
              manageUrl: "https://github.com/settings/installations/1",
            },
            { id: 2, account: "acme" },
          ],
          appInstallUrl: "https://github.com/apps/jx-suite/installations/new",
        },
      },
    });
    expect(await createCloudPlatform(null).getAccountStatus?.()).toEqual({
      installations: [
        { id: 1, account: "octocat", manageUrl: "https://github.com/settings/installations/1" },
        { id: 2, account: "acme" },
      ],
      appInstallUrl: "https://github.com/apps/jx-suite/installations/new",
    });
  });

  test("createProject preserves the structured needs_installation_access failure", async () => {
    mockFetch({
      "/api/v1/projects": {
        status: 403,
        body: {
          error: "GitHub blocked repository creation for this app installation.",
          code: "needs_installation_access",
          installUrl: "https://github.com/apps/jx-suite/installations/new",
        },
      },
    });
    const p = createCloudPlatform(null);
    const [outcome] = await Promise.allSettled([
      p.createProject({
        directory: "site",
        name: "Site",
        destination: { kind: "repo", owner: "acme", repo: "site", private: false },
      }),
    ]);
    if (outcome.status !== "rejected" || !(outcome.reason instanceof Error)) {
      throw new Error("expected createProject to reject with an Error");
    }
    const failure = outcome.reason;
    expect(failure.message).toContain("blocked repository creation");
    expect(failure).toMatchObject({
      code: "needs_installation_access",
      installUrl: "https://github.com/apps/jx-suite/installations/new",
    });
  });

  test("cfConnection maps the brokered connection and nulls when absent", async () => {
    mockFetch({
      "/api/v1/cf/connection": {
        body: { connected: true, accountId: "acct", accountName: "Acme" },
      },
    });
    const p = createCloudPlatform(null);
    expect(await p.cfConnection?.()).toEqual({
      connected: true,
      accountId: "acct",
      accountName: "Acme",
    });

    mockFetch({ "/api/v1/cf/connection": { body: { connected: false } } });
    expect(await p.cfConnection?.()).toBeNull();

    mockFetch({ "/api/v1/cf/connection": { status: 500, body: {} } });
    expect(await p.cfConnection?.()).toBeNull();
  });

  test("cfConnection surfaces a lapsed grant instead of flattening it into a healthy row", async () => {
    mockFetch({
      "/api/v1/cf/connection": {
        body: {
          code: "cf_reconnect_required",
          connected: true,
          expiresAt: 1_700_000_000,
          hasRefreshToken: false,
          needsAccount: false,
          needsReconnect: true,
          reason: "refresh_failed",
        },
      },
    });
    const p = createCloudPlatform(null);
    // Dropping needsReconnect here is what let cfConnect's poll close the popup over a dead row.
    expect(await p.cfConnection?.()).toEqual({
      code: "cf_reconnect_required",
      connected: true,
      expiresAt: 1_700_000_000,
      hasRefreshToken: false,
      needsReconnect: true,
      reason: "refresh_failed",
    });
  });

  test("cfConnection carries needsAccount through for a connection with no account chosen", async () => {
    mockFetch({
      "/api/v1/cf/connection": {
        body: { code: "cf_account_required", connected: true, needsAccount: true },
      },
    });
    const p = createCloudPlatform(null);
    expect(await p.cfConnection?.()).toEqual({
      code: "cf_account_required",
      connected: true,
      needsAccount: true,
    });
  });

  test("cfAccounts lists the grant's accounts and surfaces the broker's unusable payload", async () => {
    const calls = mockFetch({
      "/api/v1/cf/accounts": { body: [{ id: "a1", name: "Acme" }] },
    });
    const p = createCloudPlatform(null);
    expect(await p.cfAccounts?.()).toEqual([{ id: "a1", name: "Acme" }]);
    expect(calls[0]?.url).toBe("/api/v1/cf/accounts");
    expect(calls[0]?.init?.credentials).toBe("include");

    mockFetch({
      "/api/v1/cf/accounts": {
        status: 401,
        body: {
          code: "cf_reconnect_required",
          error: "Your Cloudflare connection has expired — reconnect to continue",
        },
      },
    });
    await expect(p.cfAccounts?.()).rejects.toThrow(/has expired/);
  });

  test("cfSelectAccount posts the chosen account and surfaces a refusal", async () => {
    const calls = mockFetch({ "/api/v1/cf/select-account": { body: { ok: true } } });
    const p = createCloudPlatform(null);
    await p.cfSelectAccount?.({ id: "a1", name: "Acme" });
    expect(calls[0]?.url).toBe("/api/v1/cf/select-account");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      accountId: "a1",
      accountName: "Acme",
    });

    mockFetch({
      "/api/v1/cf/select-account": {
        status: 401,
        body: { code: "cf_not_connected", error: "Cloudflare not connected" },
      },
    });
    await expect(p.cfSelectAccount?.({ id: "a1" })).rejects.toThrow(/not connected/);
  });

  test("cfDisconnect deletes the brokered connection and surfaces a failure", async () => {
    const calls = mockFetch({ "/api/v1/cf/connection": { body: { ok: true } } });
    const p = createCloudPlatform(null);
    await p.cfDisconnect?.();
    expect(calls[0]?.url).toBe("/api/v1/cf/connection");
    expect(calls[0]?.init?.method).toBe("DELETE");
    expect(calls[0]?.init?.credentials).toBe("include");

    mockFetch({ "/api/v1/cf/connection": { status: 500, body: { error: "D1 unavailable" } } });
    await expect(p.cfDisconnect?.()).rejects.toThrow(/D1 unavailable/);
  });

  test("cfApi unwraps the envelope and surfaces joined error messages", async () => {
    const calls = mockFetch({
      "/api/v1/cf/proxy/accounts": { body: { success: true, result: [{ id: "a1" }] } },
    });
    const p = createCloudPlatform(null);
    expect(await p.cfApi?.("/accounts")).toEqual([{ id: "a1" }]);
    expect(calls[0]?.url).toBe("/api/v1/cf/proxy/accounts");

    mockFetch({
      "/api/v1/cf/proxy": {
        status: 403,
        body: { success: false, errors: [{ message: "denied" }, { message: "scope" }] },
      },
    });
    await expect(p.cfApi?.("/accounts")).rejects.toThrow(/denied; scope/);
  });

  test("cfConnect falls back to a full-page redirect when the popup is blocked", async () => {
    mockFetch({});
    const realOpen = window.open;
    const realAssign = location.assign;
    const assigned: string[] = [];
    location.assign = (url: string | URL) => {
      assigned.push(String(url));
    };
    window.open = mock(() => null);
    try {
      const p = createCloudPlatform(null);
      // Not null and not a failure: the page itself is navigating, so the caller renders nothing.
      expect(await p.cfConnect?.()).toEqual({ status: "redirect" });
      expect(assigned).toEqual(["/api/v1/cf/connect"]);
    } finally {
      window.open = realOpen;
      location.assign = realAssign;
    }
  });

  test("cfConnect resolves on the home shell's jx-cf success relay", async () => {
    mockFetch({
      "/api/v1/cf/connection": { body: { connected: true, accountId: "acct" } },
    });
    const realOpen = window.open;
    const popup = popupStub();
    const open = mock(() => popup);
    window.open = open;
    try {
      const p = createCloudPlatform(null);
      const pending = p.cfConnect?.();
      await until(() => open.mock.calls.length > 0, "the connect popup");
      // Foreign-source noise is ignored; the jx-cf relay settles the promise.
      window.dispatchEvent(
        new MessageEvent("message", { data: { source: "other" }, origin: location.origin }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { source: "jx-cf", status: "connected", reason: null },
          origin: location.origin,
        }),
      );
      expect(await pending).toEqual({
        connection: { connected: true, accountId: "acct" },
        status: "connected",
      });
    } finally {
      window.open = realOpen;
    }
  });

  test("cfConnect rejects with the relayed OAuth error reason", async () => {
    mockFetch({});
    const realOpen = window.open;
    const popup = popupStub();
    const open = mock(() => popup);
    window.open = open;
    try {
      const p = createCloudPlatform(null);
      const pending = p.cfConnect?.();
      await until(() => open.mock.calls.length > 0, "the connect popup");
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            source: "jx-cf",
            status: "error",
            reason: "The OAuth 2.0 Client is not allowed to request scope 'offline_access'.",
          },
          origin: location.origin,
        }),
      );
      await expect(pending).rejects.toThrow(/offline_access/);
    } finally {
      window.open = realOpen;
    }
  });
});

describe("bound session surface", () => {
  test("activate posts to the session; misc file ops round-trip", async () => {
    const calls = mockFetch({
      "/file/upload": { body: { ok: true, path: "a.png", size: 3 } },
      "/file/rename": { body: { ok: true, from: "a.md", to: "b.md" } },
    });
    const p = createCloudPlatform(PROJECT);
    await p.activate();
    expect(calls[0]?.url).toBe(`${CLOUD_SESSION_BASE}/activate`);

    await p.uploadFile("a.png", new Uint8Array([1, 2, 3]).buffer);
    expect(calls.some((c) => c.url.includes("/file/upload?path=a.png"))).toBe(true);

    const renamed = await p.renameFile("a.md", "b.md");
    expect(renamed.ok).toBe(true);

    await p.createDirectory("pages/sub");
    await p.deleteFile("gone.md"); // Default mock 200 → resolves.
  });

  test("findReferences is computed server-side — cloud never degrades to unknown", async () => {
    const calls = mockFetch({
      "/references": {
        body: {
          errors: [],
          files: [{ count: 2, path: "pages/index.json", refs: [] }],
          filesReferencing: 1,
          path: "components/card.json",
          refsTotal: 2,
          tagName: "my-card",
        },
      },
    });
    const p = createCloudPlatform(PROJECT);
    const result = await p.findReferences!({ path: "components/card.json", tagName: "my-card" });
    expect(result.refsTotal).toBe(2);
    const call = calls.find((c) => c.url.includes("/references"))!;
    expect(call.url).toContain("path=components%2Fcard.json");
    expect(call.url).toContain("tag=my-card");
  });

  test("findReferences surfaces a failure rather than answering zero", async () => {
    mockFetch({ "/references": { status: 500, body: { error: "walker exploded" } } });
    const p = createCloudPlatform(PROJECT);
    await expect(p.findReferences!({ tagName: "my-card" })).rejects.toThrow(/walker exploded/);
  });

  /* Each read is awaited before the fetch stub changes. Issued in the same tick, the two would be
     one coalesced read of "x" and both would see whichever stub was installed when it flushed. */
  test("error bodies surface their message; non-JSON errors fall back", async () => {
    mockFetch({ "/file?path=x": { status: 500, body: { error: "disk full" } } });
    const p = createCloudPlatform(PROJECT);
    const [diskFull] = await Promise.allSettled([p.readFile("x")]);
    expect(rejectionOf(diskFull)).toMatch(/disk full/);

    stubFetch(() => Promise.resolve(new Response("plain text", { status: 500 })));
    const [plainText] = await Promise.allSettled([p.readFile("x")]);
    expect(rejectionOf(plainText)).toMatch(/Failed to read file/);
  });

  test("locate, search, and resolveSiteContext map their wire shapes", async () => {
    mockFetch({
      "/locate": { body: { path: "pages/index.md" } },
      "/search": { body: [{ name: "index.md", path: "pages/index.md", type: "file" }] },
      "/project-info": {
        body: {
          root: "octocat/my-site",
          name: "my-site",
          defaultBranch: "main",
          permission: "admin",
          projectConfig: { name: "My Site" },
        },
      },
    });
    const p = createCloudPlatform(PROJECT);
    expect(await p.locateFile("index.md")).toBe("pages/index.md");
    expect(await p.searchFiles("index", [".md"])).toHaveLength(1);
    const ctx = await p.resolveSiteContext("pages/index.md");
    expect(ctx.sitePath).toBe("octocat/my-site@main");
    expect(ctx.fileRelPath).toBe("pages/index.md");
  });

  test("resolveSiteContext/locate/search degrade on failing routes", async () => {
    mockFetch({
      "/project-info": { status: 500, body: { error: "boom" } },
      "/locate": { status: 500, body: { error: "boom" } },
      "/search": { status: 500, body: { error: "boom" } },
    });
    const p = createCloudPlatform(PROJECT);
    expect(await p.resolveSiteContext("x")).toEqual({ sitePath: null });
    expect(await p.locateFile("nope")).toBeNull();
    expect(await p.searchFiles("nope")).toEqual([]);
  });
});

describe("session events (WebSocket)", () => {
  /** What the adapter reads off a socket event: a message's text `data`, and nothing for the rest. */
  interface SocketEvent {
    data?: string;
  }
  type SocketListener = (ev: SocketEvent) => void;
  const instances: MockWebSocket[] = [];

  class MockWebSocket {
    url: string;
    listeners = new Map<string, SocketListener[]>();
    closed = false;
    constructor(url: string) {
      this.url = url;
      instances.push(this);
    }
    addEventListener(type: string, handler: SocketListener) {
      const listeners = this.listeners.get(type) ?? [];
      listeners.push(handler);
      this.listeners.set(type, listeners);
    }
    emit(type: string, ev: SocketEvent) {
      for (const handler of this.listeners.get(type) ?? []) {
        handler(ev);
      }
    }
    close() {
      this.closed = true;
    }
  }

  /** The `index`th socket the adapter opened. */
  function socketAt(index: number): MockWebSocket {
    const socket = instances[index];
    if (!socket) {
      throw new Error(`the adapter opened no socket #${index}`);
    }
    return socket;
  }

  test("dispatches fs batches, hands a git notice on as an empty batch, ignores junk", () => {
    const realWs = globalThis.WebSocket;
    Object.assign(globalThis, { WebSocket: MockWebSocket });
    instances.length = 0;
    try {
      const p = createCloudPlatform(PROJECT);
      const batches: unknown[] = [];
      const unsubscribe = p.subscribeFileEvents?.((events) => batches.push(events));
      const socket = socketAt(0);
      expect(socket.url).toContain(`${CLOUD_SESSION_BASE}/events`);

      socket.emit("open", {});
      socket.emit("message", {
        data: JSON.stringify({ kind: "fs", events: [{ type: "add", path: "a.md", isDir: false }] }),
      });
      socket.emit("message", { data: JSON.stringify({ kind: "git", event: "committed" }) });
      socket.emit("message", { data: "{not json" });
      expect(batches).toEqual([[{ isDir: false, path: "a.md", type: "add" }], []]);

      unsubscribe?.();
      expect(socket.closed).toBe(true);
    } finally {
      Object.assign(globalThis, { WebSocket: realWs });
    }
  });

  /*
   * The stream is deltas, and the DO replays none of them to a socket that comes back. The adapter
   * reports no gap: the project state subscription replays what was missed (`project-state.md`
   * §3.3). What it still owes is coming back.
   */
  test("a dropped socket comes back through the reconnect scheduler", () => {
    const realWs = globalThis.WebSocket;
    Object.assign(globalThis, { WebSocket: MockWebSocket });
    instances.length = 0;
    try {
      const p = createCloudPlatform(PROJECT);
      const batches: unknown[] = [];
      const unsubscribe = p.subscribeFileEvents?.((events) => batches.push(events));
      const first = socketAt(0);
      first.emit("open", {});
      first.emit("close", {});
      expect(instances).toHaveLength(1);
      /* The retry goes through the shared scheduler, which a wake signal cuts short — the same
         path a laptop rejoining a network takes, and the only way to reach the second socket here
         without waiting out a real backoff. */
      window.dispatchEvent(new Event("online"));
      expect(instances).toHaveLength(2);
      const second = socketAt(1);
      second.emit("open", {});
      second.emit("message", {
        data: JSON.stringify({ kind: "fs", events: [{ type: "add", path: "b.md", isDir: false }] }),
      });
      expect(batches).toHaveLength(1);

      unsubscribe?.();
      expect(second.closed).toBe(true);
      // Unsubscribed: the scheduler's listeners are gone, so a wake opens nothing new.
      second.emit("close", {});
      window.dispatchEvent(new Event("online"));
      expect(instances).toHaveLength(2);
    } finally {
      Object.assign(globalThis, { WebSocket: realWs });
    }
  });

  /*
   * A commit lands with no per-file event. A session that does not serve the project state
   * subscription has no `gitChanged` to say so, so the adapter hands every git notice on as an
   * empty batch: Studio reads git status again and changes nothing else.
   */
  test("a git notice is an empty batch, so git status follows another session's commit", () => {
    const realWs = globalThis.WebSocket;
    Object.assign(globalThis, { WebSocket: MockWebSocket });
    instances.length = 0;
    try {
      const p = createCloudPlatform(PROJECT);
      const batches: unknown[] = [];
      const unsubscribe = p.subscribeFileEvents?.((events) => batches.push(events));
      const socket = socketAt(0);
      socket.emit("open", {});
      socket.emit("message", {
        data: JSON.stringify({ event: "committed", kind: "git", sha: "abc123" }),
      });
      socket.emit("message", { data: JSON.stringify({ event: "status-changed", kind: "git" }) });
      expect(batches).toEqual([[], []]);
      unsubscribe?.();
    } finally {
      Object.assign(globalThis, { WebSocket: realWs });
    }
  });

  test("opens no socket without a project (hub: empty base would be a bare /events)", () => {
    const realWs = globalThis.WebSocket;
    Object.assign(globalThis, { WebSocket: MockWebSocket });
    instances.length = 0;
    try {
      const p = createCloudPlatform(null);
      const unsubscribe = p.subscribeFileEvents?.(() => {});
      expect(instances).toHaveLength(0);
      unsubscribe?.();
    } finally {
      Object.assign(globalThis, { WebSocket: realWs });
    }
  });
});

describe("formats (session backend registry)", () => {
  test("listFormats and listExtensions read the session formats route", async () => {
    const calls = mockFetch({
      "/formats": {
        body: {
          formats: [{ name: "Markdown", extensions: [".md"] }],
          extensions: [
            {
              specifier: "@jxsuite/parser",
              name: "@jxsuite/parser",
              contributions: [],
              classes: [{ name: "Markdown", path: "/deps/parser/src/Markdown.class.json" }],
            },
          ],
        },
      },
    });
    const p = createCloudPlatform(PROJECT);
    expect(await p.listFormats?.()).toEqual([{ name: "Markdown", extensions: [".md"] }]);
    const extensions = await p.listExtensions?.();
    expect(extensions?.[0]?.classes?.[0]?.name).toBe("Markdown");
    expect(calls.every((c) => c.url === `${CLOUD_SESSION_BASE}/formats`)).toBe(true);
  });

  test("both registry reads degrade to empty lists on backends without the route", async () => {
    mockFetch({ "/formats": { status: 404, body: { error: "no such route" } } });
    const p = createCloudPlatform(PROJECT);
    expect(await p.listFormats?.()).toEqual([]);
    expect(await p.listExtensions?.()).toEqual([]);
    // Project-less mode has no session to ask.
    const projectless = createCloudPlatform(null);
    expect(await projectless.listFormats?.()).toEqual([]);
    expect(await projectless.listExtensions?.()).toEqual([]);
  });

  /*
   * The catalogue is a CAPABILITY rather than a constant precisely because of this backend: a
   * Worker ships a fixed set of extension packages (specs/extensions.md §5.5), decided by the
   * platform build rather than by this repository's extensions/ tree. So cloud asks its gateway,
   * and never serves the shipped first-party list.
   */
  test("listExtensionCatalog asks the gateway and answers installed from the manifest", async () => {
    const calls = mockFetch({
      "/catalog": {
        body: [
          { name: "@jxsuite/parser", sections: [{ key: "content" }], source: "first-party" },
          { name: "@jxsuite/feed", sections: [{ key: "feed" }], source: "first-party" },
        ],
      },
      "/file?path=package.json": {
        body: { content: JSON.stringify({ dependencies: { "@jxsuite/parser": "^1.7.0" } }) },
      },
    });
    const p = createCloudPlatform(PROJECT);
    const catalog = await p.listExtensionCatalog?.();

    // What the Worker bundles is not what the project gets: Pages CI builds from the project's
    // Own install, so no entry claims to need none (specs/extensions.md §3).
    expect(catalog?.every((e) => !("bundled" in e))).toBe(true);
    // `installed` degrades to DECLARED, the only fact this adapter has.
    expect(catalog?.find((e) => e.name === "@jxsuite/parser")?.installed).toBe(true);
    expect(catalog?.find((e) => e.name === "@jxsuite/feed")?.installed).toBe(false);
    expect(calls.some((c) => c.url === `${CLOUD_SESSION_BASE}/catalog`)).toBe(true);
  });

  test("the catalogue degrades to nothing rather than to the shipped list", async () => {
    /*
     * The whole contract. A session whose gateway predates the route must offer NOTHING: offering
     * five extensions three of which the Worker cannot load would put a toggle in front of the
     * reader that silently does not work.
     */
    mockFetch({ "/catalog": { status: 404, body: { error: "no such route" } } });
    expect(await createCloudPlatform(PROJECT).listExtensionCatalog?.()).toEqual([]);
    expect(await createCloudPlatform(null).listExtensionCatalog?.()).toEqual([]);
  });

  /* The cloud composes the entry documents server-side from bundled artifacts (it has no
     node_modules and no filesystem), so the studio just registers what it is handed. Before this
     member existed the cloud always fell back to the core schemas, and extension sections got no
     editor validation at all. */
  test("fetchProjectSchemas reads the session's pre-bundled entry documents", async () => {
    const project = { $comment: "generated", allOf: [{ $ref: "#/$defs/project-core-v2" }] };
    const document = { $comment: "generated", allOf: [{ $ref: "#/$defs/v1" }] };
    const calls = mockFetch({ "/project-schemas": { body: { document, project } } });
    const p = createCloudPlatform(PROJECT);
    expect(await p.fetchProjectSchemas?.()).toEqual({ document, project });
    expect(calls.every((c) => c.url === `${CLOUD_SESSION_BASE}/project-schemas`)).toBe(true);
  });

  test("fetchProjectSchemas degrades to the core-schema fallback, never throwing", async () => {
    mockFetch({ "/project-schemas": { status: 404, body: { error: "no such route" } } });
    expect(await createCloudPlatform(PROJECT).fetchProjectSchemas?.()).toEqual({});
    // Project-less mode has no session to ask.
    expect(await createCloudPlatform(null).fetchProjectSchemas?.()).toEqual({});
  });

  test("formatAction posts to the session format route and unwraps result", async () => {
    const calls = mockFetch({
      "/format": { body: { result: { children: [{ tagName: "h1", textContent: "Hello" }] } } },
    });
    const p = createCloudPlatform(PROJECT);
    const doc = await p.formatAction?.({
      action: "parse",
      format: "Markdown",
      source: "# Hello",
    });
    expect(doc).toEqual({ children: [{ tagName: "h1", textContent: "Hello" }] });
    expect(calls[0]?.url).toBe(`${CLOUD_SESSION_BASE}/format`);
    expect(calls[0]?.init?.method).toBe("POST");
  });

  test("formatAction surfaces backend errors and the missing-route fallback", async () => {
    mockFetch({ "/format": { status: 400, body: { error: 'Unsupported action "discover"' } } });
    const p = createCloudPlatform(PROJECT);
    await expect(p.formatAction?.({ action: "discover", format: "Markdown" })).rejects.toThrow(
      /Unsupported action/,
    );

    stubFetch(() => Promise.resolve(new Response("not found", { status: 404 })));
    await expect(
      p.formatAction?.({ action: "parse", format: "Markdown", source: "" }),
    ).rejects.toThrow(/cannot run format actions yet/);
  });
});

/* The session describes and resolves the classes its Worker bundles. Before these members the
   adapter answered `null` without asking and omitted `resolveClass`, so a `ContentCollection` a
   repeater read drew as `null` and its Data panel entry read "Loading schema…" for good. */
describe("class resolution", () => {
  const COLLECTION: JsonObject = {
    $prototype: "ContentCollection",
    $src: "@jxsuite/parser/ContentCollection.class.json",
    contentType: "project",
    limit: 6,
    sort: [{ field: "date", order: "desc" }],
    $base: "https://studio.example/api/v1/p/octocat/my-site/main/studio/raw/pages/index.json",
  };

  test("resolveClass posts the entry to the session's /resolve and answers its value", async () => {
    const entries = [{ id: "kitchen", data: { title: "Kitchen" } }];
    const calls = mockFetch({ "/resolve": { body: entries } });
    const p = createCloudPlatform(PROJECT);
    expect(await p.resolveClass?.(COLLECTION)).toEqual(entries);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${CLOUD_SESSION_BASE}/resolve`);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.credentials).toBe("include");
    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBe("application/json");
    expect(sentJson(calls[0]?.init)).toEqual(COLLECTION);
  });

  test("resolveClass throws with the status, and the backend's sentence when it sends one", async () => {
    // A platform that predates the route: the bake catches this and leaves the entry as written.
    stubFetch(() => Promise.resolve(new Response("", { status: 405 })));
    const p = createCloudPlatform(PROJECT);
    const missing = await p.resolveClass?.(COLLECTION).catch((error: Error) => error);
    expect(missing).toBeInstanceOf(Error);
    expect(missing).toMatchObject({ message: "Class resolution failed: 405", status: 405 });

    mockFetch({ "/resolve": { status: 404, body: { error: "No bundled class at that $src" } } });
    const refused = await p.resolveClass?.(COLLECTION).catch((error: Error) => error);
    expect(refused).toMatchObject({ message: "No bundled class at that $src", status: 404 });
  });

  test("resolveClass needs a session", async () => {
    const failed = await createCloudPlatform(null)
      .resolveClass?.(COLLECTION)
      .catch((error: Error) => error);
    expect(failed).toBeInstanceOf(Error);
    expect(String(failed)).toContain("No project is open");
  });

  test("resolvePaths posts the request to the session's /paths and answers its entries", async () => {
    const entries = [{ _meta: { mtime: "2026-01-01T00:00:00.000Z" }, sku: "a-1" }, { sku: "b-2" }];
    const calls = mockFetch({ "/paths": { body: { entries } } });
    const p = createCloudPlatform(PROJECT);
    const request = {
      locale: "fr",
      page: "pages/products/[sku].json",
      paths: { param: "sku", table: "products" },
    };
    expect(await p.resolvePaths?.(request)).toEqual({ entries });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${CLOUD_SESSION_BASE}/paths`);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.credentials).toBe("include");
    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBe("application/json");
    expect(sentJson(calls[0]?.init)).toEqual(request);
  });

  test("resolvePaths throws with the status, and the backend's sentence when it sends one", async () => {
    // A platform that predates the route: the picker catches this and offers no values.
    stubFetch(() => Promise.resolve(new Response("", { status: 404 })));
    const p = createCloudPlatform(PROJECT);
    const request = { paths: { table: "products" } };
    const missing = await p.resolvePaths?.(request).catch((error: Error) => error);
    expect(missing).toMatchObject({
      message: "Route parameters could not be resolved: 404",
      status: 404,
    });

    mockFetch({ "/paths": { status: 500, body: { error: "no such table: products" } } });
    const failed = await p.resolvePaths?.(request).catch((error: Error) => error);
    expect(failed).toMatchObject({ message: "no such table: products", status: 500 });
  });

  test("resolvePaths needs a session", async () => {
    const failed = await createCloudPlatform(null)
      .resolvePaths?.({ paths: { table: "products" } })
      .catch((error: Error) => error);
    expect(String(failed)).toContain("No project is open");
  });

  test("fetchPluginSchema asks the session's /plugin-schema and unwraps { schema }", async () => {
    const schema = { properties: { contentType: { type: "string" } }, type: "object" };
    const calls = mockFetch({ "/plugin-schema": { body: { schema } } });
    const p = createCloudPlatform(PROJECT);
    const base = "https://studio.example/pages/index.json";
    expect(
      await p.fetchPluginSchema(
        "@jxsuite/parser/ContentCollection.class.json",
        "ContentCollection",
        base,
      ),
    ).toEqual(schema);
    const url = new URL(calls[0]?.url ?? "", "https://studio.example");
    expect(url.pathname).toBe(`${CLOUD_SESSION_BASE}/plugin-schema`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      base,
      prototype: "ContentCollection",
      src: "@jxsuite/parser/ContentCollection.class.json",
    });
    expect(calls[0]?.init?.method).toBeUndefined();
    expect(calls[0]?.init?.credentials).toBe("include");

    // Prototype and base ride only when known.
    await p.fetchPluginSchema("./w.js");
    expect(calls[1]?.url).toBe(`${CLOUD_SESSION_BASE}/plugin-schema?src=.%2Fw.js`);
  });

  test("fetchPluginSchema answers null only when the answer is definitive", async () => {
    const p = createCloudPlatform(PROJECT);
    mockFetch({ "/plugin-schema": { body: { error: "not resolvable", schema: null } } });
    expect(await p.fetchPluginSchema("x")).toBeNull();
    // A platform that predates the route, through its own 404 or the assets layer's 405.
    mockFetch({ "/plugin-schema": { status: 404, body: { error: "Not found" } } });
    expect(await p.fetchPluginSchema("x")).toBeNull();
    stubFetch(() => Promise.resolve(new Response("", { status: 405 })));
    expect(await p.fetchPluginSchema("x")).toBeNull();
    // A 200 that is not this route answering.
    mockFetch({ "/plugin-schema": { body: ["not", "an", "envelope"] } });
    expect(await p.fetchPluginSchema("x")).toBeNull();
    // Project-less mode has no session to ask.
    expect(await createCloudPlatform(null).fetchPluginSchema("x")).toBeNull();
  });

  test("fetchPluginSchema throws a transient failure, so it is not cached as 'no form'", async () => {
    const p = createCloudPlatform(PROJECT);
    // A Durable Object still starting.
    mockFetch({ "/plugin-schema": { status: 503, body: { error: "Session starting" } } });
    expect(await p.fetchPluginSchema("x").catch((error: Error) => error)).toMatchObject({
      message: "Session starting",
      status: 503,
    });
    // An expired session.
    stubFetch(() => Promise.resolve(new Response("", { status: 401 })));
    expect(await p.fetchPluginSchema("x").catch((error: Error) => error)).toMatchObject({
      message: "Class schema lookup failed: 401",
      status: 401,
    });
    // A dropped connection.
    stubFetch(() => Promise.reject(new TypeError("network down")));
    expect(await p.fetchPluginSchema("x").catch((error: Error) => error)).toBeInstanceOf(TypeError);
  });

  test("a resolving session still runs no server function", () => {
    expect(createCloudPlatform(PROJECT).serverFunctions).toBe(false);
  });
});

describe("static-posture members", () => {
  test("code services stay inert — those DO need project JS", async () => {
    mockFetch({});
    const p = createCloudPlatform(PROJECT);
    expect(await p.codeService("lint", {})).toBeNull();
    expect(p.aiChatUrl()).toBe("/api/v1/ai/chat?project=octocat%2Fmy-site");
  });

  test("package reads tolerate unreadable manifests", async () => {
    mockFetch({ "/file?path=package.json": { status: 404, body: { error: "gone" } } });
    const p = createCloudPlatform(PROJECT);
    expect(await p.listPackages()).toEqual([]);
  });
});

describe("git surface (full sweep)", () => {
  test("read endpoints map their wire shapes", async () => {
    mockFetch({
      "/git/status": {
        body: { isRepo: true, branch: "main", files: [], ahead: 0, behind: 0, remotes: ["origin"] },
      },
      "/git/branches": { body: { current: "main", branches: ["main", "dev"] } },
      "/git/log": { body: [{ hash: "abc", message: "m", author: "a", date: "d" }] },
      "/git/diff": { body: { diff: "--- a/x" } },
      "/git/show": { body: { content: "old text" } },
    });
    const p = createCloudPlatform(PROJECT);
    const status = await p.gitStatus();
    expect(status.branch).toBe("main");
    const branches = await p.gitBranches();
    expect(branches.branches).toContain("dev");
    expect(await p.gitLog(5)).toHaveLength(1);
    expect(await p.gitLog()).toHaveLength(1);
    expect(await p.gitDiff("x")).toBe("--- a/x");
    expect(await p.gitShow({ path: "x", ref: "HEAD~1" })).toBe("old text");
    expect(await p.gitShow({ path: "x" })).toBe("old text");
  });

  /* Send for review must never commit to the repository's default branch here, because a commit on
     this host lands on GitHub as it is made, so the branch listing says which branch that is. */
  test("the branch listing carries the repository's default branch, asked once", async () => {
    const calls = mockFetch({
      "/git/branches": { body: { current: "pricing", branches: ["main", "pricing"] } },
      "/project-info": {
        body: { defaultBranch: "main", name: "my-site", permission: "write", projectConfig: null },
      },
    });
    const p = createCloudPlatform(PROJECT);
    expect(await p.gitBranches()).toEqual({
      branches: ["main", "pricing"],
      current: "pricing",
      defaultBranch: "main",
    });
    await p.gitBranches();
    expect(calls.filter((call) => call.url.includes("/project-info"))).toHaveLength(1);
  });

  test("a default branch the route names itself wins, and a failed ask is asked again", async () => {
    mockFetch({
      "/git/branches": { body: { current: "a", branches: ["a"], defaultBranch: "trunk" } },
    });
    const named = await createCloudPlatform(PROJECT).gitBranches();
    expect(named.defaultBranch).toBe("trunk");
    const calls = mockFetch({
      "/git/branches": { body: { current: "a", branches: ["a"] } },
      "/project-info": { status: 500, body: { error: "down" } },
    });
    const p = createCloudPlatform(PROJECT);
    const answers = [await p.gitBranches(), await p.gitBranches()];
    expect(answers.map((answer) => answer.defaultBranch)).toEqual([undefined, undefined]);
    expect(calls.filter((call) => call.url.includes("/project-info"))).toHaveLength(2);
  });

  test("write endpoints post and surface failures", async () => {
    const calls = mockFetch({ "/git/pull": { status: 409, body: { error: "pull_conflict" } } });
    const p = createCloudPlatform(PROJECT);
    await p.gitStage(["a.md"]);
    await p.gitUnstage(["a.md"]);
    await p.gitPush();
    await p.gitFetch();
    await p.gitDiscard(["a.md"]);
    await p.gitCreateBranch("feat/x");
    await p.gitInit();
    await p.gitAddRemote("origin", "https://github.com/o/r");
    await expect(p.gitPull()).rejects.toThrow(/pull_conflict/);
    expect(calls.filter((c) => c.init?.method === "POST").length).toBeGreaterThanOrEqual(7);
  });

  test("commit-branch posts the branch and summary and answers what moved", async () => {
    const answer = { branch: "studio/fix", kept: [], moved: ["a.md"], sha: "c1" };
    const calls = mockFetch({ "/git/commit-branch": { body: { ...answer, ok: true } } });
    const p = createCloudPlatform(PROJECT);
    expect(await p.gitCommitBranch?.({ branch: "studio/fix", message: "Fix" })).toMatchObject(
      answer,
    );
    const posted = calls.find((call) => call.url.endsWith("/git/commit-branch"));
    expect(posted?.init?.method).toBe("POST");
    expect(JSON.parse(String(posted?.init?.body))).toEqual({
      branch: "studio/fix",
      message: "Fix",
    });
  });

  test("a refused commit carries its code and the files the remote shares with it", async () => {
    mockFetch({
      "/git/commit": {
        body: {
          code: "pull_conflict",
          conflicts: ["a.md", 7, "b.md"],
          error: "Local changes conflict with remote updates",
        },
        status: 409,
      },
    });
    const refused = await createCloudPlatform(PROJECT)
      .gitCommit("Ship")
      .then(
        () => null,
        (error: Error) => error,
      );
    expect(refused).toMatchObject({
      code: "pull_conflict",
      conflicts: ["a.md", "b.md"],
      message: "Local changes conflict with remote updates",
    });
  });

  test("a branch name already taken is refused with its code", async () => {
    mockFetch({
      "/git/commit-branch": {
        body: { code: "branch_exists", error: "A branch named main already exists" },
        status: 409,
      },
    });
    const commitBranch = createCloudPlatform(PROJECT).gitCommitBranch;
    expect(commitBranch).toBeDefined();
    const taken = await commitBranch?.({ branch: "main", message: "Ship" }).then(
      () => null,
      (error: Error) => error,
    );
    expect(taken).toMatchObject({ code: "branch_exists" });
  });

  test("checkout navigates bound sessions and no-ops without a project", async () => {
    mockFetch({});
    await createCloudPlatform(null).gitCheckout("dev"); // Guard path.
    await createCloudPlatform(PROJECT).gitCheckout("dev"); // Covers the happy-dom location.assign path.
  });
});

describe("navigation members under a DOM", () => {
  test("openProjectInNewWindow opens the editor URL", async () => {
    mockFetch({});
    const realOpen = window.open;
    const openMock = mock(() => null);
    window.open = openMock;
    try {
      const p = createCloudPlatform(null);
      await p.openProjectInNewWindow?.("octocat/site@main");
      expect(openMock).toHaveBeenCalled();
      // Unresolvable: it must fail rather than answer, because the caller reports "Opened in
      // Another window" for any call that returns.
      await expect(p.openProjectInNewWindow?.("malformed")).rejects.toThrow(/No project to open/);
      expect(openMock).toHaveBeenCalledTimes(1);
    } finally {
      window.open = realOpen;
    }
  });

  test("getUser omits absent optional fields", async () => {
    mockFetch({
      "/api/v1/me": { body: { user: { login: "octo", name: null, avatar_url: null } } },
    });
    const p = createCloudPlatform(null);
    expect(await p.getUser?.()).toEqual({ login: "octo" });
  });
});

describe("collab capability", () => {
  test("project-less sessions have no co-editing", async () => {
    expect(await createCloudPlatform(null).collab!("pages/index.md")).toBeNull();
  });

  test("opens ONE multiplexed socket at the gateway's /collab path", async () => {
    mockFetch();
    // Two opens share the connection.
    const seen = await recordCollabSockets(() => createCloudPlatform(PROJECT), 2);
    expect(seen).toEqual([{ url: `ws://${location.host}${CLOUD_SESSION_BASE}/collab` }]);
  });

  test("a gateway that does not answer the probe still gets a socket, offering nothing", async () => {
    /*
     * The gateway ships separately from this bundle, so an unanswered probe means "older gateway",
     * not "no collaboration". Treating it as a refusal would take working co-editing away from
     * every session pointed at one — and offering nothing is also the only handshake-safe answer
     * to a server that would echo nothing (RFC 6455 §4.1).
     */
    mockFetch({ "/collab": { body: { error: "Not Found" }, status: 404 } });
    const seen = await recordCollabSockets(() => createCloudPlatform(PROJECT));
    expect(seen).toEqual([{ url: `ws://${location.host}${CLOUD_SESSION_BASE}/collab` }]);
  });

  test("offers the subprotocol the gateway advertises", async () => {
    mockFetch({ "/collab": { body: { collab: true, protocols: ["jx.collab.v1"], version: 1 } } });
    const seen = await recordCollabSockets(() => createCloudPlatform(PROJECT));
    expect(seen).toEqual([
      { protocols: ["jx.collab.v1"], url: `ws://${location.host}${CLOUD_SESSION_BASE}/collab` },
    ]);
  });

  test("rejects for a gateway speaking an envelope this build cannot parse", async () => {
    mockFetch({ "/collab": { body: { collab: true, protocols: ["jx.collab.v9"], version: 9 } } });
    await expect(createCloudPlatform(PROJECT).collab!("pages/a.md")).rejects.toThrow(
      "jx.collab.v9",
    );
  });

  test("a gateway with collaboration switched off is unavailable", async () => {
    mockFetch({ "/collab": { body: { collab: false } } });
    expect(await createCloudPlatform(PROJECT).collab!("pages/a.md")).toBeNull();
  });
});

/**
 * Component discovery, by reading rather than executing.
 *
 * This returned `[]` under a blanket "no execution of project JS" posture, and the canvas paid for
 * it: `canvas-live-render` injects the `$elements` a document's tags need only when the registry is
 * non-empty, so nothing was ever registered, no component was ever fetched, and every instance
 * rendered as an unregistered custom element — blank space where the component should be.
 */
describe("discoverComponents", () => {
  /** A session whose tree is `dirs` and whose files answer with `files`. */
  function session(dirs: Record<string, DirEntry[]>, files: JsonObject) {
    stubFetch((url: string, init?: RequestInit) => {
      // The batch read the walk's reads coalesce into: per-path outcomes, a 404 for a missing one.
      if (url.endsWith("/files/read")) {
        const paths = requestedPaths(init);
        return Promise.resolve(
          Response.json({
            files: paths.map((path) =>
              path in files
                ? [path, { content: JSON.stringify(files[path]) }]
                : [path, { error: { message: "gone", status: 404 } }],
            ),
            omitted: [],
          }),
        );
      }
      const listed = /\/files\?dir=([^&]*)/u.exec(url);
      if (listed) {
        return Promise.resolve(Response.json(dirs[decodeURIComponent(listed[1] ?? "")] ?? []));
      }
      const read = /\/file\?path=([^&]*)/u.exec(url);
      if (read) {
        const path = decodeURIComponent(read[1] ?? "");
        return path in files
          ? Promise.resolve(Response.json({ content: JSON.stringify(files[path]) }))
          : Promise.resolve(Response.json({ error: "gone" }, { status: 404 }));
      }
      return Promise.resolve(Response.json({}));
    });
  }

  /** One request the walk sent, with its body when it carried one. */
  interface SentCall {
    url: string;
    body?: string;
  }

  const dir = (name: string, path: string): DirEntry => ({ name, path, type: "directory" });
  const file = (name: string, path: string): DirEntry => ({ name, path, type: "file" });

  test("a .jxn component is found through the same walk", async () => {
    session(
      {
        "": [dir("components", "components")],
        components: [file("x-note.jxn", "components/x-note.jxn")],
      },
      // The stub answers each file JSON-quoted, and a quoted name is still a KDL node's name.
      { "components/x-note.jxn": "x-note" },
    );
    const found = await createCloudPlatform(PROJECT).discoverComponents();
    expect(found.map((component) => component.tagName)).toEqual(["x-note"]);
  });

  test("finds a component nested in the tree, and reports its props", async () => {
    session(
      {
        "": [dir("components", "components"), file("package.json", "package.json")],
        components: [file("card.json", "components/card.json")],
      },
      {
        "components/card.json": { state: { title: "Hi" }, tagName: "my-card" },
        "package.json": { name: "site" },
      },
    );
    const found = await createCloudPlatform(PROJECT).discoverComponents();
    expect(found).toEqual([
      {
        $id: null,
        hasElements: false,
        path: "components/card.json",
        props: [{ default: "Hi", name: "title", type: "string" }],
        tagName: "my-card",
      },
    ]);
  });

  test("a JSON file that is not a component is not reported", async () => {
    // Most of what a whole-tree scan reads is pages and data. The hyphen test is what separates
    // Them, and it lives in the shared extractor rather than here.
    session(
      { "": [file("index.json", "pages/index.json")] },
      { "pages/index.json": { children: [], tagName: "main" } },
    );
    expect(await createCloudPlatform(PROJECT).discoverComponents()).toEqual([]);
  });

  /* Discovery is the read storm coalescing exists for: up to four hundred files, all issued in one
     tick. They go out as ONE batch request, not one GET each. */
  test("every file the walk finds is read in one batch request", async () => {
    session(
      {
        "": [file("a.json", "a.json"), file("b.json", "b.json"), file("c.json", "c.json")],
      },
      { "a.json": { tagName: "a-a" }, "b.json": { tagName: "b-b" }, "c.json": { tagName: "c-c" } },
    );
    const inner = globalThis.fetch;
    const calls: SentCall[] = [];
    stubFetch((url: string, init?: RequestInit) => {
      const call: SentCall = { url };
      const body = init?.body;
      if (isString(body)) {
        call.body = body;
      }
      calls.push(call);
      return inner(url, init);
    });
    const found = await createCloudPlatform(PROJECT).discoverComponents();
    expect(found.map((c) => c.tagName)).toEqual(["a-a", "b-b", "c-c"]);
    const reads = calls.filter((c) => c.url.includes("/file?") || c.url.endsWith("/files/read"));
    expect(reads).toEqual([
      {
        body: JSON.stringify({ paths: ["a.json", "b.json", "c.json"] }),
        url: `${CLOUD_SESSION_BASE}/files/read`,
      },
    ]);
  });

  test("the walk reads the tree through files and the batch read, never the components route", async () => {
    session(
      {
        "": [dir("components", "components")],
        components: [file("card.json", "components/card.json")],
      },
      { "components/card.json": { tagName: "my-card" } },
    );
    const urls: string[] = [];
    const inner = globalThis.fetch;
    stubFetch((url: string, init?: RequestInit) => {
      urls.push(url);
      return inner(url, init);
    });
    await createCloudPlatform(PROJECT).discoverComponents();
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(
        url.startsWith(`${CLOUD_SESSION_BASE}/files?dir=`) ||
          url.startsWith(`${CLOUD_SESSION_BASE}/file?path=`) ||
          url === `${CLOUD_SESSION_BASE}/files/read`,
      ).toBe(true);
    }
  });

  test("unreadable or non-JSON files are skipped, not fatal", async () => {
    // A scan reads whatever it finds; one bad file must not lose every other component.
    session(
      {
        "": [file("broken.json", "broken.json"), file("ok.json", "ok.json")],
      },
      { "ok.json": { tagName: "a-b" } },
    );
    const found = await createCloudPlatform(PROJECT).discoverComponents();
    expect(found.map((c) => c.tagName)).toEqual(["a-b"]);
  });

  test("node_modules and build output are never walked", async () => {
    /* Not a nicety: a session tree with node_modules in it would turn opening a project into
       thousands of HTTP reads against a remote Durable Object. */
    const calls: string[] = [];
    session(
      {
        "": [dir("node_modules", "node_modules"), dir("dist", "dist"), dir("src", "src")],
        dist: [file("a.json", "dist/a.json")],
        node_modules: [file("b.json", "node_modules/b.json")],
        src: [],
      },
      {},
    );
    const inner = globalThis.fetch;
    stubFetch((url: string, init?: RequestInit) => {
      calls.push(url);
      return inner(url, init);
    });

    await createCloudPlatform(PROJECT).discoverComponents();
    expect(calls.some((u) => u.includes("node_modules"))).toBe(false);
    expect(calls.some((u) => u.includes("dist"))).toBe(false);
  });

  test("a dot-directory is skipped too", async () => {
    const calls: string[] = [];
    session({ "": [dir(".git", ".git"), dir(".claude", ".claude")] }, {});
    const inner = globalThis.fetch;
    stubFetch((url: string, init?: RequestInit) => {
      calls.push(url);
      return inner(url, init);
    });
    await createCloudPlatform(PROJECT).discoverComponents();
    expect(calls.some((u) => u.includes(".git") || u.includes(".claude"))).toBe(false);
  });

  test("a directory that fails to list does not abort the walk", async () => {
    session({ "": [dir("components", "components")] }, {});
    const inner = globalThis.fetch;
    stubFetch((url: string, init?: RequestInit) => {
      if (url.includes("dir=components")) {
        return Promise.resolve(Response.json({ error: "gone" }, { status: 500 }));
      }
      return inner(url, init);
    });
    expect(await createCloudPlatform(PROJECT).discoverComponents()).toEqual([]);
  });
});

// ─── buildSite: the cloud's live preview ─────────────────────────────────────

describe("the cloud adapter's buildSite", () => {
  test("posts to the session's /build and returns what the backend reported", async () => {
    const reply = {
      errors: [],
      files: 42,
      mode: "live" as const,
      routes: 7,
      url: "https://a7f3c9e2b81d4x.jxly.dev",
    };
    const calls = mockFetch({ "/build": { body: reply } });
    const result = await createCloudPlatform(PROJECT).buildSite!();
    expect(result).toEqual(reply);
    const call = calls.find((c) => c.url.includes("/build"))!;
    expect(call.url).toBe(`${CLOUD_SESSION_BASE}/build`);
    expect(call.init?.method).toBe("POST");
    expect(call.init?.credentials).toBe("include");
  });

  test("declares itself as a live preview, not as build output", async () => {
    /* The backend runs no project JS and has no bundler, no sharp and no disk. What it serves is
       the working tree rendered as a site, and Open in Browser must say so. */
    mockFetch({
      "/build": {
        body: { errors: [], files: 1, mode: "live", routes: 1, url: "https://x.jxly.dev" },
      },
    });
    const result = await createCloudPlatform(PROJECT).buildSite!();
    expect(result.mode).toBe("live");
  });

  test("a backend failure surfaces its own sentence", async () => {
    mockFetch({ "/build": { body: { detail: "This preview link has expired." }, status: 410 } });
    await expect(createCloudPlatform(PROJECT).buildSite!()).rejects.toThrow("expired");
  });

  test("with no project open there is nothing to preview", async () => {
    await expect(createCloudPlatform(null).buildSite!()).rejects.toThrow("No project is open");
  });
});

describe("importSite", () => {
  /** An NDJSON body, since `streamImport` reads a stream rather than a JSON document. */
  function ndjson(lines: string[]): RecordedFetch[] {
    const calls: RecordedFetch[] = [];
    stubFetch((url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(
        new Response(lines.map((line) => `${line}\n`).join(""), {
          headers: { "Content-Type": "application/x-ndjson" },
          status: 200,
        }),
      );
    });
    return calls;
  }

  test("posts to the platform route with no project open, and adopts on done", async () => {
    /* Importing is how a cloud project comes into existence, so the ONE mode it has to work in is
       the project-less hub — where a session-scoped path has no base to be scoped to. The route is
       deliberately not under /p/<owner>/<repo>/<branch>/studio for exactly that reason.

       And this backend sends no `ready` line: adopting mid-run would navigate the page to the
       editor and abort the request still writing the import. A caller that waited for `ready`
       would hang forever, so the adoption has to come off `done`. */
    const calls = ndjson([
      '{"type":"progress","phase":"crawl","message":"Reading the site"}',
      '{"type":"done","root":"acme/site@main","config":{"name":"Site"}}',
    ]);
    const phases: string[] = [];
    const ready: string[] = [];
    const result = await createCloudPlatform(null).importSite!(
      {
        aiComponents: false,
        depth: 0,
        directory: "acme/site",
        maxPages: 1,
        name: "Site",
        url: "https://clone.example/",
      },
      (evt) => phases.push(evt.phase),
      undefined,
      ({ root }) => ready.push(root),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("/api/v1/import/site");
    expect(calls[0]!.init?.method).toBe("POST");
    expect(phases).toEqual(["crawl"]);
    expect(ready).toEqual([]);
    expect(result.root).toBe("acme/site@main");
  });

  test("a bring-your-own-key run forwards its key and base URL", async () => {
    /* The hosted backend brokers Workers AI, but a user who has typed their own key is entitled to
       spend it here too — and the only way the backend learns that is these two headers, which the
       shared client already sets. A cloud-shaped option would have been a second way to say it. */
    const calls = ndjson(['{"type":"done","root":"acme/site@main","config":{"name":"Site"}}']);
    await createCloudPlatform(null).importSite!(
      {
        aiComponents: true,
        apiKey: "sk-test",
        baseUrl: "https://llm.example/v1",
        depth: 0,
        directory: "acme/site",
        maxPages: 1,
        name: "Site",
        url: "https://clone.example/",
      },
      () => {},
    );

    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("X-Api-Key")).toBe("sk-test");
    expect(headers.get("X-Api-Base-URL")).toBe("https://llm.example/v1");
  });
});
