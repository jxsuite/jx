// oxlint-disable typescript/await-thenable -- bun test .resolves/.rejects matchers are typed `void` but return real Promises at runtime; the await is required.
/**
 * Tests for the dev-server StudioPlatform adapter (src/platforms/devserver.ts).
 *
 * The adapter is exercised directly against a fetch stub with a route table that mimics the JSON
 * shapes of the /__studio/* endpoints in packages/server/src/studio-api.ts. No installMockPlatform
 * here — the adapter IS a platform.
 */
import { clearSeededSettings, seedSettings } from "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createDevServerPlatform } from "../src/platforms/devserver";
import type { ExtensionCatalogEntry, FsEvent, StudioPlatform } from "../src/types";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import { recordCollabSockets } from "./collab-socket-recorder";

/** Minimal EventSource stub: records the latest instance and lets tests emit named events. */
class FakeEventSource {
  static last: FakeEventSource | null = null;
  closed = false;
  url: string;
  private listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
  constructor(url: string) {
    this.url = url;
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (ev: MessageEvent) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    this.listeners.set(type, set.add(fn));
  }
  removeEventListener(type: string, fn: (ev: MessageEvent) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  emit(type: string, data: string): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(new MessageEvent(type, { data }));
    }
  }
  close(): void {
    this.closed = true;
  }
}

// ─── Fetch stub with route table ─────────────────────────────────────────────

interface RecordedCall {
  body: unknown;
  method: string;
  path: string;
  rawBody: unknown;
  search: URLSearchParams;
  url: string;
}

type RouteHandler = (call: RecordedCall) => Response | Promise<Response>;

const originalFetch = globalThis.fetch;
let routes: { handler: RouteHandler; method: string | undefined; path: string }[] = [];
let calls: RecordedCall[] = [];

function json(data: JsonValue, status = 200): Response {
  return Response.json(data, { status });
}

function textRes(text: string, status = 200): Response {
  return new Response(text, { status });
}

/** Register a route by pathname (and optional method). Later registrations win. */
function route(path: string, handler: RouteHandler, method?: string): void {
  routes.unshift({ handler, method, path });
}

/** Find recorded calls to a given pathname. */
function callsTo(path: string): RecordedCall[] {
  return calls.filter((c) => c.path === path);
}

/** A call's body as the JSON object every adapter POST sends; anything else fails the test. */
function bodyOf(call: RecordedCall): JsonObject {
  if (!isJsonObject(call.body)) {
    throw new Error(`${call.method} ${call.path} sent no JSON object body`);
  }
  return call.body;
}

beforeEach(() => {
  routes = [];
  calls = [];
  const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), "http://localhost");
    const rawBody = init?.body;
    let body: unknown = rawBody;
    if (isString(rawBody)) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = rawBody;
      }
    }
    const call: RecordedCall = {
      body,
      method: init?.method ?? "GET",
      path: url.pathname,
      rawBody,
      search: url.searchParams,
      url: String(input),
    };
    calls.push(call);
    const match = routes.find(
      (r) => r.path === call.path && (!r.method || r.method === call.method),
    );
    if (!match) {
      return json({ error: `no route: ${call.method} ${call.path}` }, 500);
    }
    return await match.handler(call);
  };
  globalThis.fetch = Object.assign(answer, { preconnect: originalFetch.preconnect });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

/* SAFETY: names only the `EventSource` slot so a fake can stand in it. subscribeFileEvents uses the
   constructor as `new EventSource(url)` and then calls only addEventListener and close on the
   instance, which are the members FakeEventSource implements; each test restores the original. */
const eventSourceSlot = globalThis as { EventSource?: unknown };

// ─── Basic identity, projectRoot, activate ───────────────────────────────────

describe("devserver platform basics", () => {
  test("has id devserver and empty projectRoot by default", () => {
    const p = createDevServerPlatform();
    expect(p.id).toBe("devserver");
    expect(p.projectRoot).toBe("");
  });

  /**
   * THIS ASSERTION IS THE IDENTITY GUARANTEE.
   *
   * `assetSpace` absent means `"site"`, and `"site"` is exactly what shipped: the dev server IS the
   * published site URL space (`serveProjectFile` in `@jxsuite/server`), so `/hero.jpg` already
   * resolves and Studio must not touch it. A value here — any value — would put the canvas on a
   * resolution path this host has never needed.
   */
  test("declares NO assetSpace: the dev server already serves the site URL space", () => {
    // Read through the INTERFACE, so the assertion is about what a host may declare rather than
    // About what this factory's inferred type happens to contain.
    const p: StudioPlatform = createDevServerPlatform();
    expect(p.assetSpace).toBeUndefined();
    expect(p.documentBaseUrl).toBeUndefined();
  });

  test("setting projectRoot fires activate POST with the root", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    const p = createDevServerPlatform();
    p.projectRoot = "examples/site-demo";
    expect(p.projectRoot).toBe("examples/site-demo");
    const activations = callsTo("/__studio/activate");
    expect(activations.length).toBe(1);
    expect(activations[0]!.method).toBe("POST");
    expect(activations[0]!.body).toEqual({ root: "examples/site-demo" });
  });

  test("setting projectRoot to empty/undefined does not activate", () => {
    const p = createDevServerPlatform();
    p.projectRoot = "";
    expect(p.projectRoot).toBe("");
    // The setter is typed `string`; an untyped caller can still write undefined, and this is that write.
    Reflect.set(p, "projectRoot", undefined);
    expect(p.projectRoot).toBe("");
    expect(callsTo("/__studio/activate").length).toBe(0);
  });

  test("activate(root) posts the given root explicitly", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    const p = createDevServerPlatform();
    await p.activate("some/dir");
    expect(callsTo("/__studio/activate")[0]!.body).toEqual({ root: "some/dir" });
  });

  test("registers the origin the server answers as canvasUrl, so the canvas loads from its own project", async () => {
    const origin = "http://127.0.0.1:41000/__studio__/canvas.html?rpcToken=t";
    route("/__studio/activate", () => json({ canvasUrl: origin, ok: true }));
    const p = createDevServerPlatform();
    expect(p.canvasUrl).toBeUndefined();
    await p.activate("a/site");
    expect(p.canvasUrl).toBe(origin);
    // A server with no Studio directory answers none, and the canvas falls back to the shell's own.
    route("/__studio/activate", () => json({ canvasUrl: null, ok: true }));
    await p.activate("a/site");
    expect(p.canvasUrl).toBeUndefined();
    // A reply that is not JSON leaves it unset rather than failing the activation.
    route("/__studio/activate", () => new Response("ok"));
    await p.activate("a/site");
    expect(p.canvasUrl).toBeUndefined();
  });

  test("activate with no root posts nothing — it must not unbind another tab's project", async () => {
    const p = createDevServerPlatform();
    await p.activate();
    await p.activate("");
    expect(callsTo("/__studio/activate").length).toBe(0);
  });

  test("a tab re-claims the server binding when it regains focus", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    const p = createDevServerPlatform();
    // Counted by root: every platform an earlier case made is listening for focus too.
    const mine = () =>
      callsTo("/__studio/activate").filter((call) => bodyOf(call)["root"] === "focus/site").length;
    window.dispatchEvent(new Event("focus"));
    // No project, nothing to claim.
    expect(mine()).toBe(0);
    p.projectRoot = "focus/site";
    expect(mine()).toBe(1);
    window.dispatchEvent(new Event("focus"));
    expect(mine()).toBe(2);
    p.projectRoot = "";
  });

  test("activate throws when the server refuses the root", async () => {
    // A swallowed refusal is the dangerous case: the endpoints that take no dir fall back to the
    // Server's own root, so the session would silently act on the tree the dev server serves.
    route("/__studio/activate", () => json({ error: "root not permitted", ok: false }, 403));
    const p = createDevServerPlatform();
    await expect(p.activate("/elsewhere/site")).rejects.toThrow(
      "Could not open /elsewhere/site: root not permitted",
    );
  });

  test("activate reports the status when the refusal carries no error body", async () => {
    route("/__studio/activate", () => textRes("nope", 500));
    const p = createDevServerPlatform();
    await expect(p.activate("/elsewhere/site")).rejects.toThrow("activation failed (500)");
  });

  test("a refused activation from the projectRoot setter is reported, not thrown", async () => {
    // The setter is fire-and-forget, so its rejection has to land somewhere other than the caller.
    route("/__studio/activate", () => json({ error: "root not permitted", ok: false }, 403));
    const logged: unknown[][] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      const p = createDevServerPlatform();
      p.projectRoot = "/elsewhere/site";
      // The fetch + JSON read settle over several turns, so drain macrotasks, not just microtasks.
      for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      }
    } finally {
      console.error = originalError;
    }
    const [entry] = logged;
    const message = (entry ?? [])
      .map((a) => (a instanceof Error ? a.message : String(a)))
      .join(" ");
    expect(message).toContain("root not permitted");
  });
});

// ─── Path prefix logic (serverPath / stripRoot) ──────────────────────────────

describe("path prefix logic", () => {
  test("without a projectRoot, paths pass through unprefixed", async () => {
    route("/__studio/files", () => json([{ type: "file", name: "a.json", path: "src/a.json" }]));
    const p = createDevServerPlatform();
    const entries = await p.listDirectory("src");
    expect(callsTo("/__studio/files")[0]!.search.get("dir")).toBe("src");
    expect(entries[0]!.path).toBe("src/a.json");
  });

  test("with a projectRoot, '.' maps to the root and responses are stripped", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/files", () =>
      json([
        { type: "file", name: "index.json", path: "examples/site/index.json" },
        { type: "directory", name: "outside", path: "elsewhere/outside" },
      ]),
    );
    const p = createDevServerPlatform();
    p.projectRoot = "examples/site";
    const entries = await p.listDirectory(".");
    expect(callsTo("/__studio/files")[0]!.search.get("dir")).toBe("examples/site");
    expect(entries[0]!.path).toBe("index.json");
    // Paths outside the root are left untouched
    expect(entries[1]!.path).toBe("elsewhere/outside");
  });

  test("relative paths are prefixed and backslashes normalized", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/file", () => json({ content: "{}" }));
    const p = createDevServerPlatform();
    p.projectRoot = "examples/site";
    await p.readFile(String.raw`sub\page.json`);
    expect(callsTo("/__studio/file")[0]!.search.get("path")).toBe("examples/site/sub/page.json");
  });

  test("backslash paths normalize even without a projectRoot", async () => {
    route("/__studio/file", () => json({ content: "x" }));
    const p = createDevServerPlatform();
    await p.readFile(String.raw`dir\file.json`);
    expect(callsTo("/__studio/file")[0]!.search.get("path")).toBe("dir/file.json");
  });
});

// ─── probeRootProject ────────────────────────────────────────────────────────

describe("probeRootProject", () => {
  test("returns meta and info when both endpoints respond", async () => {
    route("/__studio/project", () => json({ name: "my-site", root: "/srv/site" }));
    route("/__studio/project-info", (c) => {
      expect(c.search.get("dir")).toBe(".");
      return json({ config: { name: "my-site" }, isSiteProject: true });
    });
    const p = createDevServerPlatform();
    const result = await p.probeRootProject();
    expect(result).toEqual({
      info: { config: { name: "my-site" }, isSiteProject: true },
      meta: { name: "my-site", root: "/srv/site" },
    });
  });

  test("falls back to defaults when endpoints respond non-ok", async () => {
    route("/__studio/project", () => json({}, 500));
    route("/__studio/project-info", () => json({}, 500));
    const p = createDevServerPlatform();
    const result = await p.probeRootProject();
    expect(result).toEqual({
      info: { isSiteProject: false },
      meta: { name: "project", root: "." },
    });
  });

  test("returns null when fetch throws", async () => {
    route("/__studio/project", () => {
      throw new Error("network down");
    });
    route("/__studio/project-info", () => json({ isSiteProject: false }));
    const p = createDevServerPlatform();
    expect(await p.probeRootProject()).toBeNull();
  });
});

// ─── createProject ───────────────────────────────────────────────────────────

describe("createProject", () => {
  const dest = { kind: "path", parent: "/home/dev/Sites" } as const;

  test("collects a path destination, and offers neither project picker", () => {
    // Typed as the interface, not the concrete literal: the point of the test is that OPTIONAL
    // Interface members are absent, which the literal's own type cannot express.
    const p: StudioPlatform = createDevServerPlatform();
    expect(p.createDestination).toBe("path");
    // A dev-server window opens its project from `?project=`, so Open Project is not offered, and
    // The New Project modal takes a typed Location rather than a Browse… button.
    expect(p.openProject).toBeUndefined();
    expect(p.pickDirectory).toBeUndefined();
  });

  test("posts the options including the destination and returns the server response", async () => {
    route("/__studio/create-project", (c) => {
      expect(c.body).toEqual({ destination: dest, directory: "fresh", name: "fresh" });
      return json({ config: { name: "fresh" }, root: "/home/dev/Sites/fresh" });
    });
    const p = createDevServerPlatform();
    const result = await p.createProject({ destination: dest, directory: "fresh", name: "fresh" });
    expect(result).toEqual({ config: { name: "fresh" }, root: "/home/dev/Sites/fresh" });
  });

  test("throws the server error message on failure", async () => {
    route("/__studio/create-project", () => json({ error: "directory exists" }, 400));
    const p = createDevServerPlatform();
    await expect(p.createProject({ destination: dest, directory: "x", name: "y" })).rejects.toThrow(
      "directory exists",
    );
  });

  test("throws a generic message when the error body has no error field", async () => {
    route("/__studio/create-project", () => json({}, 500));
    const p = createDevServerPlatform();
    await expect(p.createProject({ destination: dest, directory: "x", name: "y" })).rejects.toThrow(
      "Failed to create project",
    );
  });

  test("surfaces the server's refusal when no destination was supplied", async () => {
    route("/__studio/create-project", (c) => {
      expect(bodyOf(c)["destination"]).toBeUndefined();
      return json({ error: "A destination folder is required." }, 400);
    });
    const p = createDevServerPlatform();
    // The adapter forwards whatever the modal collected.
    // Refusing an absent destination is the server's job, and its message must reach the caller.
    type CreateOptions = Parameters<typeof p.createProject>[0];
    const collected: Omit<CreateOptions, "destination"> = { directory: "x", name: "y" };
    /* SAFETY: deliberately missing the required `destination`. createProject sends its options as
       `JSON.stringify(opts)` and reads none of their members, so the absence reaches the server
       unchanged, which is the refusal this test pins. */
    await expect(p.createProject(collected as CreateOptions)).rejects.toThrow(
      "A destination folder is required.",
    );
  });
});

// ─── File operations ─────────────────────────────────────────────────────────

describe("file operations", () => {
  test("listDirectory throws on failure", async () => {
    route("/__studio/files", () => json({ error: "bad dir" }, 400));
    const p = createDevServerPlatform();
    await expect(p.listDirectory("nope")).rejects.toThrow("Failed to list directory: nope");
  });

  test("readFile returns the content field", async () => {
    route("/__studio/file", () => json({ content: '{"tagName":"div"}' }));
    const p = createDevServerPlatform();
    expect(await p.readFile("index.json")).toBe('{"tagName":"div"}');
  });

  test("readFile throws on failure", async () => {
    route("/__studio/file", () => json({ error: "missing" }, 404));
    const p = createDevServerPlatform();
    await expect(p.readFile("missing.json")).rejects.toThrow("Failed to read file: missing.json");
  });

  test("readFile asks with optional=1, and a null body is still a rejection", async () => {
    // A missing file is an ordinary answer on the wire (no 404 in the console), never a value.
    route("/__studio/file", () => json({ content: null, path: "missing.json" }));
    const p = createDevServerPlatform();
    await expect(p.readFile("missing.json")).rejects.toThrow(
      "Failed to read file: missing.json (not found)",
    );
    expect(callsTo("/__studio/file")[0]!.search.get("optional")).toBe("1");
  });

  /* The read side of the image editor. It must NOT go through the JSON `/__studio/file` route:
     that one decodes UTF-8, which turns a JPEG into replacement characters. */
  test("readFileBytes returns the raw body from the bytes route", async () => {
    route("/__studio/file/bytes", () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])));
    const p = createDevServerPlatform();
    const bytes = new Uint8Array(await p.readFileBytes!("public/hero.jpg"));
    expect([...bytes]).toEqual([0xff, 0xd8, 0xff, 0xe0]);
  });

  test("readFileBytes prefixes the project root like every other path", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/file/bytes", () => new Response(new Uint8Array([1])));
    const p = createDevServerPlatform();
    p.projectRoot = "examples/site";
    await p.readFileBytes!("public/hero.jpg");
    expect(callsTo("/__studio/file/bytes")[0]!.search.get("path")).toBe(
      "examples/site/public/hero.jpg",
    );
  });

  test("readFileBytes throws on failure", async () => {
    route("/__studio/file/bytes", () => json({ error: "missing" }, 404));
    const p = createDevServerPlatform();
    await expect(p.readFileBytes!("nope.png")).rejects.toThrow(
      "Failed to read file bytes: nope.png",
    );
  });

  test("writeFile PUTs raw content to the prefixed path", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/file", () => json({ ok: true }), "PUT");
    const p = createDevServerPlatform();
    p.projectRoot = "site";
    await p.writeFile("page.json", '{"a":1}');
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.path).toBe("/__studio/file");
    expect(put.search.get("path")).toBe("site/page.json");
    expect(put.rawBody).toBe('{"a":1}');
  });

  test("writeFile throws on failure", async () => {
    route("/__studio/file", () => json({}, 500), "PUT");
    const p = createDevServerPlatform();
    await expect(p.writeFile("p.json", "{}")).rejects.toThrow("Failed to write file: p.json");
  });

  test("uploadFile posts binary data and returns the response", async () => {
    route("/__studio/file/upload", () => json({ path: "media/pic.png" }), "POST");
    const p = createDevServerPlatform();
    const buf = new ArrayBuffer(4);
    const result = await p.uploadFile("media/pic.png", buf);
    expect(result).toEqual({ path: "media/pic.png" });
    const call = callsTo("/__studio/file/upload")[0]!;
    expect(call.search.get("path")).toBe("media/pic.png");
    expect(call.rawBody).toBe(buf);
  });

  test("uploadFile throws on failure", async () => {
    route("/__studio/file/upload", () => json({}, 500), "POST");
    const p = createDevServerPlatform();
    await expect(p.uploadFile("media/x.png", "data")).rejects.toThrow("Upload failed: media/x.png");
  });

  test("deleteFile succeeds on ok and tolerates 404", async () => {
    route("/__studio/file", () => json({ ok: true }), "DELETE");
    const p = createDevServerPlatform();
    await p.deleteFile("a.json");
    route("/__studio/file", () => json({ error: "gone" }, 404), "DELETE");
    await p.deleteFile("already-gone.json");
    expect(calls.filter((c) => c.method === "DELETE").length).toBe(2);
  });

  test("deleteFile throws on non-404 failure", async () => {
    route("/__studio/file", () => json({}, 500), "DELETE");
    const p = createDevServerPlatform();
    await expect(p.deleteFile("locked.json")).rejects.toThrow("Failed to delete file: locked.json");
  });

  test("renameFile posts prefixed from/to paths", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/file/rename", (c) => {
      expect(c.body).toEqual({ from: "site/a.json", to: "site/b.json" });
      return json({ ok: true });
    });
    const p = createDevServerPlatform();
    p.projectRoot = "site";
    await p.renameFile("a.json", "b.json");
    expect(callsTo("/__studio/file/rename").length).toBe(1);
  });

  test("renameFile throws on failure", async () => {
    route("/__studio/file/rename", () => json({}, 500));
    const p = createDevServerPlatform();
    await expect(p.renameFile("a.json", "b.json")).rejects.toThrow(
      "Failed to rename: a.json → b.json",
    );
  });

  test("renameFile prefixes the query and passes the project-relative report through", async () => {
    /* The refactor routes answer in the ACTIVE PROJECT's space, because that is the space their
       sweep runs in — `applyRename({root: scanRoot})`. This stub replies in the shape the real
       engine emits (`find-refs.ts` reports `relative(opts.root, fp)`); it used to reply in server
       space, a shape no server has ever sent, and the adapter's strip was written to match it. */
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/file/rename", (c) => {
      // The request space does NOT move: from/to are server-root-relative, like every sibling.
      expect(c.body).toMatchObject({ from: "site/a.json", to: "site/b.json" });
      return json({
        errors: [{ error: "x", path: "bad.json" }],
        from: "a.json",
        ok: true,
        references: {
          files: [{ count: 2, path: "pages/index.json" }],
          filesChanged: 1,
          refsUpdated: 2,
        },
        to: "b.json",
      });
    });
    const p = createDevServerPlatform();
    p.projectRoot = "site";
    const report = await p.renameFile("a.json", "b.json");
    expect(report).toMatchObject({
      errors: [{ path: "bad.json" }],
      from: "a.json",
      references: { files: [{ count: 2, path: "pages/index.json" }] },
      to: "b.json",
    });
  });

  test("findReferences prefixes the query and passes the project-relative answer through", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/references", (c) => {
      // The request space does NOT move: `?path=` is server-root-relative, like every sibling.
      expect(c.search.get("path")).toBe("site/components/card.json");
      expect(c.search.get("tag")).toBe("my-card");
      return json({
        errors: [{ error: "x", path: "bad.json" }],
        files: [{ count: 2, path: "pages/index.json", refs: [] }],
        filesReferencing: 1,
        path: "components/card.json",
        refsTotal: 2,
        tagName: "my-card",
      });
    });
    const p = createDevServerPlatform();
    p.projectRoot = "site";
    const result = await p.findReferences!({
      path: "components/card.json",
      tagName: "my-card",
    });
    expect(result).toMatchObject({
      errors: [{ path: "bad.json" }],
      files: [{ count: 2, path: "pages/index.json" }],
      path: "components/card.json",
    });
  });

  test("a project-relative reply whose first segment is the project's own name survives", async () => {
    /* Why the strip had to go rather than stay as a no-op. With `_projectRoot = "components"` — a
       shape `/__studio/create-project` really returns — `stripRoot("components/card.json")` ate the
       first segment and reported a file that does not exist. */
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/references", () =>
      json({
        errors: [],
        files: [{ count: 1, path: "components/card.json", refs: [] }],
        filesReferencing: 1,
        path: "components/nav.json",
        refsTotal: 1,
        tagName: null,
      }),
    );
    const p = createDevServerPlatform();
    p.projectRoot = "components";
    const result = await p.findReferences!({ path: "components/nav.json" });
    expect(result.files[0]!.path).toBe("components/card.json");
    expect(result.path).toBe("components/nav.json");
  });

  test("findReferences omits an absent field rather than sending an empty one", async () => {
    route("/__studio/references", (c) => {
      expect(c.search.has("path")).toBe(false);
      expect(c.search.get("tag")).toBe("solo");
      return json({
        errors: [],
        files: [],
        filesReferencing: 0,
        path: null,
        refsTotal: 0,
        tagName: "solo",
      });
    });
    const p = createDevServerPlatform();
    const result = await p.findReferences!({ tagName: "solo" });
    expect(result.path).toBeNull();
  });

  test("findReferences throws on failure — the caller renders unknown, never zero", async () => {
    route("/__studio/references", () => json({}, 500));
    const p = createDevServerPlatform();
    await expect(p.findReferences!({ path: "a.json" })).rejects.toThrow(
      "Failed to find references: a.json",
    );
  });

  test("subscribeFileEvents strips and filters fs events from the SSE stream", () => {
    const original = eventSourceSlot.EventSource;
    eventSourceSlot.EventSource = FakeEventSource;
    try {
      route("/__studio/activate", () => json({ ok: true }));
      const p = createDevServerPlatform();
      p.projectRoot = "site";
      const received: FsEvent[] = [];
      const stop = p.subscribeFileEvents((events) => received.push(...events));
      const es = FakeEventSource.last;
      es?.emit(
        "fs",
        JSON.stringify({
          events: [
            { isDir: false, path: "site/pages/a.json", type: "add" },
            { isDir: false, path: "other/x.json", type: "add" },
          ],
        }),
      );
      expect(received).toEqual([{ isDir: false, path: "pages/a.json", type: "add" }]);
      stop();
      expect(es?.closed).toBe(true);
    } finally {
      eventSourceSlot.EventSource = original;
    }
  });

  test("a reconnect re-binds the server to this tab's project (a restart comes back unbound)", () => {
    const original = eventSourceSlot.EventSource;
    eventSourceSlot.EventSource = FakeEventSource;
    try {
      route("/__studio/activate", () => json({ ok: true }));
      const p = createDevServerPlatform();
      p.projectRoot = "site";
      const stop = p.subscribeFileEvents(() => {});
      const es = FakeEventSource.last;
      es?.emit("open", "");
      expect(callsTo("/__studio/activate").length).toBe(1);
      es?.emit("open", "");
      expect(callsTo("/__studio/activate").length).toBe(2);
      stop();
      p.projectRoot = "";
    } finally {
      eventSourceSlot.EventSource = original;
    }
  });

  test("subscribeConnection reports each change of the server's presence once", () => {
    const original = eventSourceSlot.EventSource;
    eventSourceSlot.EventSource = FakeEventSource;
    try {
      const p = createDevServerPlatform();
      const seen: { online: boolean; reason?: string }[] = [];
      const stop = p.subscribeConnection((state) => seen.push(state));
      const es = FakeEventSource.last;
      es?.emit("open", "");
      es?.emit("error", "");
      // A retry that fails again is the same state.
      es?.emit("error", "");
      es?.emit("open", "");
      expect(seen).toEqual([
        { online: false, reason: "Lost connection to the Jx dev server." },
        { online: true },
      ]);
      stop();
      expect(es?.closed).toBe(true);
    } finally {
      eventSourceSlot.EventSource = original;
    }
  });

  test("file events and connection state share one stream, closed by the last to let go", () => {
    const original = eventSourceSlot.EventSource;
    eventSourceSlot.EventSource = FakeEventSource;
    try {
      const p = createDevServerPlatform();
      const stopConnection = p.subscribeConnection(() => {});
      const es = FakeEventSource.last;
      const stopFiles = p.subscribeFileEvents(() => {});
      expect(FakeEventSource.last).toBe(es);
      stopConnection();
      stopConnection();
      expect(es?.closed).toBe(false);
      stopFiles();
      expect(es?.closed).toBe(true);
    } finally {
      eventSourceSlot.EventSource = original;
    }
  });

  test("a file subscriber that joins an open stream still re-binds after the next restart", () => {
    const original = eventSourceSlot.EventSource;
    eventSourceSlot.EventSource = FakeEventSource;
    try {
      route("/__studio/activate", () => json({ ok: true }));
      const p = createDevServerPlatform();
      const stopConnection = p.subscribeConnection!(() => {});
      const es = FakeEventSource.last;
      es?.emit("open", "");
      p.projectRoot = "site";
      const stop = p.subscribeFileEvents(() => {});
      const before = callsTo("/__studio/activate").length;
      es?.emit("error", "");
      es?.emit("open", "");
      expect(callsTo("/__studio/activate").length).toBe(before + 1);
      stop();
      stopConnection();
      p.projectRoot = "";
    } finally {
      eventSourceSlot.EventSource = original;
    }
  });

  test("createDirectory is a no-op that resolves without fetching", async () => {
    const p = createDevServerPlatform();
    await p.createDirectory("anything");
    expect(calls.length).toBe(0);
  });
});

// ─── Component discovery, packages, code services ────────────────────────────

describe("discoverComponents", () => {
  test("returns [] without fetching when no dir and no projectRoot", async () => {
    const p = createDevServerPlatform();
    expect(await p.discoverComponents()).toEqual([]);
    expect(calls.length).toBe(0);
  });

  test("falls back to the projectRoot when no dir is given", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/components", (c) => {
      expect(c.search.get("dir")).toBe("examples/site");
      return json([{ name: "Card", path: "components/card.class.json" }]);
    });
    const p = createDevServerPlatform();
    p.projectRoot = "examples/site";
    const comps = await p.discoverComponents();
    expect(comps).toEqual([{ name: "Card", path: "components/card.class.json" }]);
  });

  test("uses the explicit dir argument as-is and returns [] on failure", async () => {
    route("/__studio/components", (c) => {
      expect(c.search.get("dir")).toBe("other/dir");
      return json({ error: "x" }, 500);
    });
    const p = createDevServerPlatform();
    expect(await p.discoverComponents("other/dir")).toEqual([]);
  });
});

describe("packages", () => {
  test("addPackage posts the name and returns the result", async () => {
    route("/__studio/packages/add", (c) => {
      expect(c.body).toEqual({ name: "@scope/pkg" });
      return json({ added: "@scope/pkg" });
    });
    const p = createDevServerPlatform();
    expect(await p.addPackage("@scope/pkg")).toEqual({ added: "@scope/pkg" });
  });

  test("addPackage says a problem body's detail, not the JSON around it", async () => {
    route("/__studio/packages/add", () =>
      textRes(JSON.stringify({ detail: "No such package: bad", title: "Install failed" }), 502),
    );
    const p = createDevServerPlatform();
    await expect(p.addPackage("bad")).rejects.toThrow(/^No such package: bad$/);
  });

  test("addPackage keeps a JSON body that names no reason", async () => {
    route("/__studio/packages/add", () => textRes(JSON.stringify({ code: "ENOSPC" }), 500));
    const p = createDevServerPlatform();
    await expect(p.addPackage("bad")).rejects.toThrow('{"code":"ENOSPC"}');
  });

  test("addPackage throws the response text on failure", async () => {
    route("/__studio/packages/add", () => textRes("registry unreachable", 502));
    const p = createDevServerPlatform();
    await expect(p.addPackage("bad")).rejects.toThrow("registry unreachable");
  });

  test("removePackage posts the name and returns the result", async () => {
    route("/__studio/packages/remove", (c) => {
      expect(c.body).toEqual({ name: "old-pkg" });
      return json({ removed: true });
    });
    const p = createDevServerPlatform();
    expect(await p.removePackage("old-pkg")).toEqual({ removed: true });
  });

  test("removePackage throws the response text on failure", async () => {
    route("/__studio/packages/remove", () => textRes("not installed", 400));
    const p = createDevServerPlatform();
    await expect(p.removePackage("ghost")).rejects.toThrow("not installed");
  });

  test("listPackages returns the list, or [] on failure", async () => {
    route("/__studio/packages", () => json([{ name: "a", version: "1.0.0" }]));
    const p = createDevServerPlatform();
    expect(await p.listPackages()).toEqual([{ name: "a", version: "1.0.0" }]);
    route("/__studio/packages", () => json({}, 500));
    expect(await p.listPackages()).toEqual([]);
  });

  test("installDependencies posts install, returning the result or a failure log", async () => {
    route("/__studio/packages/install", () => json({ ok: true }), "POST");
    const p = createDevServerPlatform();
    expect(await p.installDependencies!()).toEqual({ ok: true });
    route("/__studio/packages/install", () => textRes("install boom", 500), "POST");
    expect(await p.installDependencies!()).toEqual({ log: "install boom", ok: false });
  });

  test("dependenciesNeedInstall reflects the needsInstall flag", async () => {
    route("/__studio/packages/needs-install", () => json({ needsInstall: true }));
    const p = createDevServerPlatform();
    expect(await p.dependenciesNeedInstall!()).toBe(true);
    route("/__studio/packages/needs-install", () => json({}, 500));
    expect(await p.dependenciesNeedInstall!()).toBe(false);
  });

  test("packageVersions returns the list, or [] on failure", async () => {
    route("/__studio/packages/versions", () =>
      json([{ current: "^1.0.0", latest: "2.0.0", name: "a" }]),
    );
    const p = createDevServerPlatform();
    expect(await p.packageVersions!()).toEqual([{ current: "^1.0.0", latest: "2.0.0", name: "a" }]);
    route("/__studio/packages/versions", () => json({}, 500));
    expect(await p.packageVersions!()).toEqual([]);
  });

  test("setPackageVersions posts the updates, returning the result or a failure log", async () => {
    const updates = [{ dev: false, name: "a", version: "^2.0.0" }];
    route(
      "/__studio/packages/set-versions",
      (c) => {
        expect(c.body).toEqual({ updates });
        return json({ ok: true });
      },
      "POST",
    );
    const p = createDevServerPlatform();
    expect(await p.setPackageVersions!(updates)).toEqual({ ok: true });
    route("/__studio/packages/set-versions", () => textRes("conflict", 500), "POST");
    expect(await p.setPackageVersions!(updates)).toEqual({ log: "conflict", ok: false });
  });
});

describe("codeService", () => {
  test("posts the payload to the action endpoint and returns the result", async () => {
    route("/__studio/code/lint", (c) => {
      expect(c.body).toEqual({ source: "x" });
      return json({ diagnostics: [] });
    });
    const p = createDevServerPlatform();
    expect(await p.codeService("lint", { source: "x" })).toEqual({ diagnostics: [] });
  });

  test("returns null on non-ok responses and on network errors", async () => {
    route("/__studio/code/format", () => json({}, 500));
    const p = createDevServerPlatform();
    expect(await p.codeService("format", {})).toBeNull();
    route("/__studio/code/boom", () => {
      throw new Error("offline");
    });
    expect(await p.codeService("boom", {})).toBeNull();
  });
});

// ─── Site context, locate, search, formats, plugin schema ────────────────────

describe("resolveSiteContext", () => {
  test("returns the server payload on success", async () => {
    route("/__studio/resolve-site", (c) => {
      expect(c.search.get("path")).toBe("/abs/site/pages/p.json");
      return json({ projectConfig: { name: "S" }, sitePath: "/abs/site" });
    });
    const p = createDevServerPlatform();
    expect(await p.resolveSiteContext("/abs/site/pages/p.json")).toEqual({
      projectConfig: { name: "S" },
      sitePath: "/abs/site",
    });
  });

  test("returns { sitePath: null } on failure", async () => {
    route("/__studio/resolve-site", () => json({}, 500));
    const p = createDevServerPlatform();
    expect(await p.resolveSiteContext("/nowhere")).toEqual({ sitePath: null });
  });

  test("a folder holding both project files is said, not taken for no project", async () => {
    route("/__studio/resolve-site", () =>
      json({ detail: "/abs/site holds both project.jxn and project.json", status: 409 }, 409),
    );
    const p = createDevServerPlatform();
    await expect(p.resolveSiteContext("/abs/site")).rejects.toThrow(
      "both project.jxn and project.json",
    );
  });

  test("a conflict with no detail still says what it is", async () => {
    route("/__studio/resolve-site", () => json({}, 409));
    const p = createDevServerPlatform();
    await expect(p.resolveSiteContext("/abs/site")).rejects.toThrow("two project files");
  });
});

describe("locateFile", () => {
  test("returns the located path", async () => {
    route("/__studio/locate", (c) => {
      expect(c.body).toEqual({ name: "header.json" });
      return json({ path: "components/header.json" });
    });
    const p = createDevServerPlatform();
    expect(await p.locateFile("header.json")).toBe("components/header.json");
  });

  test("returns null when the body has no path, on non-ok, and on throw", async () => {
    route("/__studio/locate", () => json({}));
    const p = createDevServerPlatform();
    expect(await p.locateFile("a")).toBeNull();
    route("/__studio/locate", () => json({}, 404));
    expect(await p.locateFile("b")).toBeNull();
    route("/__studio/locate", () => {
      throw new Error("offline");
    });
    expect(await p.locateFile("c")).toBeNull();
  });
});

describe("searchFiles", () => {
  test("builds a glob from the query plus normalized extensions", async () => {
    route("/__studio/files", () => json([{ type: "file", name: "foo.md", path: "docs/foo.md" }]));
    const p = createDevServerPlatform();
    const results = await p.searchFiles("foo", [".md", "csv"]);
    const call = callsTo("/__studio/files")[0]!;
    expect(call.search.get("glob")).toBe("**/*foo*.{json,md,csv}");
    expect(call.search.get("dir")).toBe(".");
    expect(results).toEqual([{ type: "file", name: "foo.md", path: "docs/foo.md" }]);
  });

  test("strips the project root from result paths", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/files", () =>
      json([{ type: "file", name: "page.json", path: "site/pages/page.json" }]),
    );
    const p = createDevServerPlatform();
    p.projectRoot = "site";
    const results = await p.searchFiles("page");
    expect(callsTo("/__studio/files")[0]!.search.get("dir")).toBe("site");
    expect(results[0]!.path).toBe("pages/page.json");
  });

  test("returns [] on failure", async () => {
    route("/__studio/files", () => json({}, 500));
    const p = createDevServerPlatform();
    expect(await p.searchFiles("anything")).toEqual([]);
  });
});

describe("formats", () => {
  test("listFormats returns body.formats and defaults to []", async () => {
    route("/__studio/formats", (c) => {
      expect(c.search.get("dir")).toBe(".");
      return json({ formats: [{ extensions: [".md"], name: "markdown" }] });
    });
    const p = createDevServerPlatform();
    expect(await p.listFormats()).toEqual([{ extensions: [".md"], name: "markdown" }]);
    route("/__studio/formats", () => json({}));
    expect(await p.listFormats()).toEqual([]);
    route("/__studio/formats", () => json({}, 500));
    expect(await p.listFormats()).toEqual([]);
  });

  test("listExtensions returns body.extensions and defaults to []", async () => {
    const payload = [
      {
        contributions: [
          {
            className: "Content",
            entrySchema: { type: "object" },
            project: { key: "content" },
            studio: { settings: { layout: "map" } },
          },
        ],
        name: "@jxsuite/parser",
        specifier: "@jxsuite/parser",
        title: "Content & Markdown",
      },
    ];
    route("/__studio/formats", (c) => {
      expect(c.search.get("dir")).toBe(".");
      return json({ extensions: payload, formats: [] });
    });
    const p = createDevServerPlatform();
    expect(await p.listExtensions()).toEqual(payload);
    route("/__studio/formats", () => json({ formats: [] }));
    expect(await p.listExtensions()).toEqual([]);
    route("/__studio/formats", () => json({}, 500));
    expect(await p.listExtensions()).toEqual([]);
  });

  test("listExtensionCatalog reads its own route and degrades to []", async () => {
    const catalog = [
      {
        installed: false,
        name: "@jxsuite/feed",
        sections: [{ key: "feed", title: "Feeds" }],
        source: "first-party",
        title: "Feeds",
      },
    ] satisfies ExtensionCatalogEntry[];
    route("/__studio/catalog", (c) => {
      expect(c.search.get("dir")).toBe(".");
      return json(catalog);
    });
    const p = createDevServerPlatform();
    expect(await p.listExtensionCatalog()).toEqual(catalog);
    // A backend without the route costs the OFFER, not the section.
    route("/__studio/catalog", () => json({}, 404));
    expect(await p.listExtensionCatalog()).toEqual([]);
  });

  test("fetchProjectSchemas returns the bundled pair and degrades to {}", async () => {
    route("/__studio/project-schemas", (c) => {
      expect(c.search.get("dir")).toBe(".");
      return json({ document: { $ref: "https://jxsuite.com/schema/v1" }, project: { allOf: [] } });
    });
    const p = createDevServerPlatform();
    expect(await p.fetchProjectSchemas()).toEqual({
      document: { $ref: "https://jxsuite.com/schema/v1" },
      project: { allOf: [] },
    });
    route("/__studio/project-schemas", () => json({ error: "boom" }, 500));
    expect(await p.fetchProjectSchemas()).toEqual({});
  });

  test("formatAction posts the payload plus dir and returns result", async () => {
    route("/__studio/format", (c) => {
      expect(c.body).toEqual({ action: "parse", dir: ".", format: "markdown", source: "# hi" });
      return json({ result: { tagName: "h1" } });
    });
    const p = createDevServerPlatform();
    const result = await p.formatAction({ action: "parse", format: "markdown", source: "# hi" });
    expect(result).toEqual({ tagName: "h1" });
  });

  test("formatAction throws the server error or a generic fallback", async () => {
    route("/__studio/format", () => json({ error: "unknown format" }, 400));
    const p = createDevServerPlatform();
    await expect(p.formatAction({ action: "parse", format: "nope" })).rejects.toThrow(
      "unknown format",
    );
    route("/__studio/format", () => json({}, 500));
    await expect(p.formatAction({ action: "parse", format: "nope" })).rejects.toThrow(
      "Format action failed",
    );
  });
});

describe("resolvePaths", () => {
  test("resolvePaths posts paths, page and dir to /__studio/paths", async () => {
    route("/__studio/paths", (c) => {
      expect(c.body).toEqual({ dir: ".", page: "pages/p/[id].json", paths: { table: "t" } });
      return json({ entries: [{ id: "a" }] });
    });
    const p = createDevServerPlatform();
    const result = await p.resolvePaths({ page: "pages/p/[id].json", paths: { table: "t" } });
    expect(result).toEqual({ entries: [{ id: "a" }] });
  });

  test("resolvePaths throws the problem detail or a fallback", async () => {
    route("/__studio/paths", () => json({ error: "no table" }, 500));
    const p = createDevServerPlatform();
    await expect(p.resolvePaths({ paths: { table: "t" } })).rejects.toThrow("no table");
    route("/__studio/paths", () => json({}, 500));
    await expect(p.resolvePaths({ paths: { table: "t" } })).rejects.toThrow(
      "Route parameters could not be resolved",
    );
  });
});

describe("fetchPluginSchema", () => {
  test("passes src/prototype/base params and unwraps schema", async () => {
    route("/__studio/plugin-schema", (c) => {
      expect(c.search.get("src")).toBe("./plugin.js");
      expect(c.search.get("prototype")).toBe("Request");
      expect(c.search.get("base")).toBe("site");
      return json({ schema: { type: "object" } });
    });
    const p = createDevServerPlatform();
    expect(await p.fetchPluginSchema("./plugin.js", "Request", "site")).toEqual({
      type: "object",
    });
  });

  test("omits optional params and returns null on failure", async () => {
    route("/__studio/plugin-schema", (c) => {
      expect(c.search.has("prototype")).toBe(false);
      expect(c.search.has("base")).toBe(false);
      return json({}, 404);
    });
    const p = createDevServerPlatform();
    expect(await p.fetchPluginSchema("./missing.js")).toBeNull();
  });
});

// ─── Class resolution (dev-proxy) ────────────────────────────────────────────

describe("resolveClass", () => {
  test("POSTs the config to /__jx_resolve__ and returns the parsed result", async () => {
    route(
      "/__jx_resolve__",
      (c) => {
        expect(c.body).toEqual({
          $prototype: "ContentCollection",
          $src: "@jxsuite/parser/ContentCollection.class.json",
          contentType: "product",
        });
        return json([{ data: { sku: "a" }, id: "A" }]);
      },
      "POST",
    );
    const p = createDevServerPlatform();
    expect(
      await p.resolveClass!({
        $prototype: "ContentCollection",
        $src: "@jxsuite/parser/ContentCollection.class.json",
        contentType: "product",
      }),
    ).toEqual([{ data: { sku: "a" }, id: "A" }]);
  });

  test("throws on a non-OK response", async () => {
    route("/__jx_resolve__", () => textRes("boom", 500), "POST");
    const p = createDevServerPlatform();
    await expect(p.resolveClass!({ $src: "x" })).rejects.toThrow("Class resolution failed: 500");
  });
});

// ─── Git operations ──────────────────────────────────────────────────────────

describe("git read operations", () => {
  test("gitStatus returns the parsed status and throws text on failure", async () => {
    const status = { ahead: 0, behind: 0, branch: "main", files: [] };
    route("/__studio/git/status", () => json(status));
    const p = createDevServerPlatform();
    expect(await p.gitStatus()).toEqual(status);
    route("/__studio/git/status", () => textRes("not a git repo", 500));
    await expect(p.gitStatus()).rejects.toThrow("not a git repo");
  });

  test("gitBranches returns branches and throws text on failure", async () => {
    route("/__studio/git/branches", () => json({ branches: ["main", "dev"], current: "main" }));
    const p = createDevServerPlatform();
    expect(await p.gitBranches()).toEqual({ branches: ["main", "dev"], current: "main" });
    route("/__studio/git/branches", () => textRes("boom", 500));
    await expect(p.gitBranches()).rejects.toThrow("boom");
  });

  test("gitLog forwards the limit query and throws text on failure", async () => {
    route("/__studio/git/log", (c) => {
      expect(c.search.get("limit")).toBe("5");
      return json([{ hash: "abc", message: "init" }]);
    });
    const p = createDevServerPlatform();
    expect(await p.gitLog(5)).toEqual([{ hash: "abc", message: "init" }]);
    route("/__studio/git/log", (c) => {
      expect(c.search.has("limit")).toBe(false);
      return textRes("git error", 500);
    });
    await expect(p.gitLog()).rejects.toThrow("git error");
  });

  test("gitDiff passes the path (or empty) and throws text on failure", async () => {
    route("/__studio/git/diff", (c) => {
      expect(c.search.get("path")).toBe("a.json");
      return json({ diff: "+x" });
    });
    const p = createDevServerPlatform();
    expect(await p.gitDiff("a.json")).toEqual({ diff: "+x" });
    route("/__studio/git/diff", (c) => {
      expect(c.search.get("path")).toBe("");
      return textRes("fail", 500);
    });
    await expect(p.gitDiff()).rejects.toThrow("fail");
  });

  test("gitShow unwraps content, supports ref, throws text on failure", async () => {
    route("/__studio/git/show", (c) => {
      expect(c.search.get("path")).toBe("a.json");
      expect(c.search.get("ref")).toBe("HEAD~1");
      return json({ content: "old content" });
    });
    const p = createDevServerPlatform();
    expect(await p.gitShow({ path: "a.json", ref: "HEAD~1" })).toBe("old content");
    route("/__studio/git/show", (c) => {
      expect(c.search.has("ref")).toBe(false);
      return textRes("unknown ref", 400);
    });
    await expect(p.gitShow({ path: "a.json" })).rejects.toThrow("unknown ref");
  });
});

describe("git routes name their project", () => {
  /* The server's active project is whichever one was activated last, so a git call that named
     none ran in another session's project (studio.md §22.8). */
  test("with a projectRoot, every git call carries it as dir beside its own query", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/git/init", () => json({ ok: true }), "POST");
    route("/__studio/git/status", () => json({ files: [] }));
    route("/__studio/git/log", () => json([]));
    route("/__studio/git/show", () => json({ content: "" }));
    const p = createDevServerPlatform();
    p.projectRoot = "examples/site";
    await p.gitInit();
    await p.gitStatus();
    await p.gitLog(3);
    await p.gitShow({ path: "a.json" });
    for (const path of ["/__studio/git/init", "/__studio/git/status", "/__studio/git/log"]) {
      expect(callsTo(path)[0]!.search.get("dir")).toBe("examples/site");
    }
    expect(callsTo("/__studio/git/log")[0]!.search.get("limit")).toBe("3");
    expect(callsTo("/__studio/git/show")[0]!.search.get("path")).toBe("a.json");
    expect(callsTo("/__studio/git/show")[0]!.search.get("dir")).toBe("examples/site");
  });

  test("with no project open, nothing is named", async () => {
    route("/__studio/git/status", () => json({ files: [] }));
    const p = createDevServerPlatform();
    await p.gitStatus();
    expect(callsTo("/__studio/git/status")[0]!.search.has("dir")).toBe(false);
  });
});

describe("git write operations", () => {
  const postCases: [
    string,
    string,
    // Each verb answers with the route's parsed JSON body (`res.json()`).
    (p: ReturnType<typeof createDevServerPlatform>) => Promise<JsonValue>,
    JsonObject,
  ][] = [
    ["gitStage", "/__studio/git/stage", (p) => p.gitStage(["a.json"]), { files: ["a.json"] }],
    ["gitUnstage", "/__studio/git/unstage", (p) => p.gitUnstage(["b.json"]), { files: ["b.json"] }],
    ["gitCommit", "/__studio/git/commit", (p) => p.gitCommit("msg"), { message: "msg" }],
    [
      "gitPush",
      "/__studio/git/push",
      (p) => p.gitPush({ setUpstream: true }),
      { setUpstream: true },
    ],
    ["gitCheckout", "/__studio/git/checkout", (p) => p.gitCheckout("dev"), { branch: "dev" }],
    [
      "gitCreateBranch",
      "/__studio/git/create-branch",
      (p) => p.gitCreateBranch("feat"),
      { name: "feat" },
    ],
    ["gitDiscard", "/__studio/git/discard", (p) => p.gitDiscard(["c.json"]), { files: ["c.json"] }],
    [
      "gitClone",
      "/__studio/git/clone",
      (p) => p.gitClone("https://example.com/r.git"),
      { url: "https://example.com/r.git" },
    ],
  ];

  for (const [name, path, invoke, expectedBody] of postCases) {
    test(`${name} posts the expected body and returns json`, async () => {
      route(path, (c) => {
        expect(c.method).toBe("POST");
        expect(c.body).toEqual(expectedBody);
        return json({ ok: true });
      });
      const p = createDevServerPlatform();
      expect(await invoke(p)).toEqual({ ok: true });
    });

    test(`${name} throws body.error on failure`, async () => {
      route(path, () => json({ error: `${name} failed` }, 500));
      const p = createDevServerPlatform();
      await expect(invoke(p)).rejects.toThrow(`${name} failed`);
    });
  }

  test("gitPush defaults to an empty options body", async () => {
    route("/__studio/git/push", (c) => {
      expect(c.body).toEqual({});
      return json({ ok: true });
    });
    const p = createDevServerPlatform();
    expect(await p.gitPush()).toEqual({ ok: true });
  });

  test("gitPull and gitFetch post and surface errors", async () => {
    route("/__studio/git/pull", () => json({ pulled: true }), "POST");
    route("/__studio/git/fetch", () => json({ fetched: true }), "POST");
    const p = createDevServerPlatform();
    expect(await p.gitPull()).toEqual({ pulled: true });
    expect(await p.gitFetch()).toEqual({ fetched: true });
    route("/__studio/git/pull", () => json({ error: "merge conflict" }, 409), "POST");
    route("/__studio/git/fetch", () => json({ error: "no remote" }, 400), "POST");
    await expect(p.gitPull()).rejects.toThrow("merge conflict");
    await expect(p.gitFetch()).rejects.toThrow("no remote");
  });

  test("gitInit posts and surfaces errors", async () => {
    route("/__studio/git/init", () => json({ ok: true }), "POST");
    const p = createDevServerPlatform();
    expect(await p.gitInit()).toBeUndefined();
    route("/__studio/git/init", () => json({ error: "already a repo" }, 400), "POST");
    await expect(p.gitInit()).rejects.toThrow("already a repo");
  });

  test("gitAddRemote posts name and url, surfaces errors", async () => {
    route("/__studio/git/add-remote", (c) => {
      expect(c.body).toEqual({ name: "origin", url: "git@example.com:r.git" });
      return json({ ok: true });
    });
    const p = createDevServerPlatform();
    expect(await p.gitAddRemote("origin", "git@example.com:r.git")).toBeUndefined();
    route("/__studio/git/add-remote", () => json({ error: "remote exists" }, 400));
    await expect(p.gitAddRemote("origin", "x")).rejects.toThrow("remote exists");
  });
});

// ─── Live site preview ───────────────────────────────────────────────────────

describe("live site preview", () => {
  test("previewSite posts the route and returns the report untouched", async () => {
    /* `reused` is the answer the caller acts on — it is what stops a second tab on one project —
       so it has to survive the adapter rather than being normalised away. */
    route("/__studio/preview", (c) => {
      expect(c.body).toEqual({ route: "/blog/hello/" });
      return json({
        errors: [],
        files: 0,
        mode: "live",
        reused: true,
        routes: 4,
        url: "http://127.0.0.1:51000",
      });
    });
    const p = createDevServerPlatform();
    expect(await p.previewSite!({ route: "/blog/hello/" })).toEqual({
      errors: [],
      files: 0,
      mode: "live",
      reused: true,
      routes: 4,
      url: "http://127.0.0.1:51000",
    });
  });

  test("a preview that fails surfaces the reason", async () => {
    route("/__studio/preview", () => json({ error: "Not a site project" }, 400));
    const p = createDevServerPlatform();
    await expect(p.previewSite!({ route: "/" })).rejects.toThrow("Not a site project");
  });

  test("setPreviewOverlay posts the path and the bytes a save would write", async () => {
    const seen: unknown[] = [];
    route("/__studio/preview/overlay", (c) => {
      seen.push([c.method, c.body]);
      return new Response(null, { status: 204 });
    });
    const p = createDevServerPlatform();
    await p.setPreviewOverlay!("pages/index.json", '{"tagName":"main"}');
    expect(seen).toEqual([["POST", { contents: '{"tagName":"main"}', path: "pages/index.json" }]]);
  });

  test("clearPreviewOverlay names one document, or the whole project when it names none", async () => {
    const seen: unknown[] = [];
    route(
      "/__studio/preview/overlay",
      (c) => {
        seen.push([c.method, c.body]);
        return new Response(null, { status: 204 });
      },
      "DELETE",
    );
    const p = createDevServerPlatform();
    await p.clearPreviewOverlay!("pages/index.json");
    await p.clearPreviewOverlay!();
    expect(seen).toEqual([
      ["DELETE", { path: "pages/index.json" }],
      ["DELETE", {}],
    ]);
  });

  // The server refuses an overlay that names no project, or one other than the active project
  // (`project-state.md` §11.3), so the adapter names its own on both the publish and the retract.
  test("the overlay publish and retract name the project this tab has open", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    const seen: { method: string; root: string | null }[] = [];
    route("/__studio/preview/overlay", (c) => {
      seen.push({ method: c.method, root: c.search.get("root") });
      return new Response(null, { status: 204 });
    });
    const p = createDevServerPlatform();
    p.projectRoot = "/abs/site";
    await p.setPreviewOverlay!("pages/index.json", "{}");
    await p.clearPreviewOverlay!("pages/index.json");
    expect(seen).toEqual([
      { method: "POST", root: "/abs/site" },
      { method: "DELETE", root: "/abs/site" },
    ]);
  });

  /* An overlay published while the activation is still in flight waits for it. The server must
     have bound the project before the overlay reaches it, so the overlay names the activated root
     and is never refused for naming none (specs/server.md §3.4). */
  test("an overlay published before activation reaches the server after it, naming the project", async () => {
    let finishActivation: () => void = () => {};
    const activation = new Promise<void>((resolve) => {
      finishActivation = resolve;
    });
    let activated = false;
    route("/__studio/activate", async () => {
      await activation;
      activated = true;
      return json({ ok: true });
    });
    const reached: { activated: boolean; root: string | null }[] = [];
    route("/__studio/preview/overlay", (c) => {
      reached.push({ activated, root: c.search.get("root") });
      return new Response(null, { status: 204 });
    });
    const p = createDevServerPlatform();
    p.projectRoot = "/abs/site";
    const published = p.setPreviewOverlay!("pages/index.json", "{}");
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(reached).toEqual([]);
    finishActivation();
    await published;
    expect(reached).toEqual([{ activated: true, root: "/abs/site" }]);
  });

  /* A refused overlay is reported through the console, not thrown. The save that publishes it must
     not fail because the preview aid was turned away. */
  test("an overlay the server refuses is logged, not thrown", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/preview/overlay", () =>
      json({ detail: "/abs/other is not the active project, which alone has overlays." }, 409),
    );
    const logged: string[] = [];
    const realError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
    try {
      const p = createDevServerPlatform();
      p.projectRoot = "/abs/site";
      await p.setPreviewOverlay!("pages/index.json", "{}");
      await p.clearPreviewOverlay!("pages/index.json");
    } finally {
      console.error = realError;
    }
    expect(logged).toEqual([
      "The preview overlay for pages/index.json was refused: /abs/other is not the active project, which alone has overlays.",
      "The preview overlay for pages/index.json was refused: /abs/other is not the active project, which alone has overlays.",
    ]);
  });
});

// ─── AI assistant ────────────────────────────────────────────────────────────

describe("AI assistant", () => {
  test("aiChatUrl points at the proxy chat endpoint synchronously", () => {
    const p = createDevServerPlatform();
    expect(p.aiChatUrl()).toBe("/__studio/ai/chat");
    expect(calls.length).toBe(0);
  });
});

describe("listProjects", () => {
  test("maps /__studio/sites entries to catalogue entries", async () => {
    route("/__studio/sites", () =>
      json([
        { config: { name: "Named Site" }, path: "sites/named" },
        { config: {}, path: "sites/anon" },
      ]),
    );
    const p = createDevServerPlatform();
    expect(await p.listProjects()).toEqual([
      { name: "Named Site", root: "sites/named", description: "sites/named" },
      { name: "anon", root: "sites/anon", description: "sites/anon" },
    ]);
  });

  test("returns [] when the sites endpoint fails", async () => {
    route("/__studio/sites", () => json({ error: "nope" }, 500));
    const p = createDevServerPlatform();
    expect(await p.listProjects()).toEqual([]);
  });
});

describe("cloudflare publish surface", () => {
  test("cfApi forwards through the proxy with the stored token and unwraps result", async () => {
    seedSettings({ "jx.cf.token": "cf_tok" });
    route("/__studio/cf/proxy", () =>
      json({ success: true, result: [{ id: "acct", name: "Acme" }] }, 200),
    );
    const p = createDevServerPlatform();
    const accounts = await p.cfApi("/accounts");
    expect(accounts).toEqual([{ id: "acct", name: "Acme" }]);
    const call = callsTo("/__studio/cf/proxy")[0]!;
    expect(bodyOf(call)["path"]).toBe("/accounts");
    clearSeededSettings();
  });

  test("cfApi throws without a token and surfaces Cloudflare errors", async () => {
    clearSeededSettings();
    const p = createDevServerPlatform();
    await expect(p.cfApi("/accounts")).rejects.toThrow(/No Cloudflare API token/);

    seedSettings({ "jx.cf.token": "cf_tok" });
    route("/__studio/cf/proxy", () =>
      json({ success: false, errors: [{ message: "denied" }] }, 403),
    );
    await expect(p.cfApi("/accounts")).rejects.toThrow(/denied/);
    clearSeededSettings();
  });

  test("cfConnection is null without a token, verified with one", async () => {
    clearSeededSettings();
    const p = createDevServerPlatform();
    expect(await p.cfConnection()).toBeNull();

    seedSettings({ "jx.cf.token": "cf_tok" });
    route("/__studio/cf/proxy", () =>
      json({ success: true, result: [{ id: "acct1", name: "Acme" }] }, 200),
    );
    expect(await p.cfConnection()).toEqual({
      connected: true,
      accountId: "acct1",
      accountName: "Acme",
    });
    expect(localStorage.getItem("jx.cf.accountId")).toBe("acct1");

    route("/__studio/cf/proxy", () => json({ success: false, errors: [] }, 401));
    expect(await p.cfConnection()).toEqual({ connected: false });
    clearSeededSettings();
  });
});

describe("collab capability", () => {
  test("a server without the endpoint has no collaboration, probing once", async () => {
    route("/__studio/collab", () => json({ error: "not found" }, 404));
    const platform = createDevServerPlatform();
    // Asked twice on purpose: the second answer must come from the remembered probe.
    const answers = [
      await platform.collab("pages/index.md"),
      await platform.collab("pages/index.md"),
    ];
    expect(answers).toEqual([null, null]);
    expect(callsTo("/__studio/collab")).toHaveLength(1);
  });

  test("a probe the server could not answer rejects and is asked again", async () => {
    const platform = createDevServerPlatform();
    route("/__studio/collab", () => json({ error: "boom" }, 500));
    await expect(platform.collab("pages/index.md")).rejects.toThrow("HTTP 500");
    await Promise.resolve();
    route("/__studio/collab", () => {
      throw new Error("network down");
    });
    await expect(platform.collab("pages/index.md")).rejects.toThrow(
      "Could not reach the dev server",
    );
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    route("/__studio/collab", () => json({ collab: true, version: 1 }));
    const seen = await recordCollabSockets(() => platform);
    expect(seen).toHaveLength(1);
    expect(callsTo("/__studio/collab")).toHaveLength(3);
  });

  test("a server with collaboration switched off is unavailable, not refused", async () => {
    route("/__studio/collab", () => json({ collab: false }));
    const warnings: unknown[] = [];
    const realWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args[0]);
    };
    try {
      expect(await createDevServerPlatform().collab("pages/index.md")).toBeNull();
    } finally {
      console.warn = realWarn;
    }
    expect(warnings).toEqual([]);
  });

  test("a probe answering 200 with something other than JSON connects offering nothing", async () => {
    route("/__studio/collab", () => textRes("<html>spa fallback</html>"));
    const seen = await recordCollabSockets(() => createDevServerPlatform());
    expect(seen).toEqual([{ url: `ws://${location.host}/__studio/collab` }]);
  });

  test("a capable server opens the multiplexed socket at /__studio/collab", async () => {
    route("/__studio/collab", () => json({ collab: true, version: 1 }));
    const seen = await recordCollabSockets(() => createDevServerPlatform());
    // A server advertising no `protocols` predates negotiation, so nothing is offered to it.
    expect(seen).toEqual([{ url: `ws://${location.host}/__studio/collab` }]);
  });

  test("offers the subprotocol a server advertises", async () => {
    route("/__studio/collab", () =>
      json({ collab: true, protocols: ["jx.collab.v1"], version: 1 }),
    );
    const seen = await recordCollabSockets(() => createDevServerPlatform());
    expect(seen).toEqual([
      { protocols: ["jx.collab.v1"], url: `ws://${location.host}/__studio/collab` },
    ]);
  });

  test("refuses to open a socket to a server speaking an envelope this build cannot parse", async () => {
    /*
     * The connection is never attempted: a peer whose frames we would mis-parse must not join a
     * room, and detecting that on the probe means the author gets a reason instead of a browser's
     * opaque handshake failure.
     */
    route("/__studio/collab", () =>
      json({ collab: true, protocols: ["jx.collab.v9"], version: 9 }),
    );
    const platform = createDevServerPlatform();
    await expect(platform.collab("pages/index.md")).rejects.toThrow("jx.collab.v9");
  });
});

// ─── Data surface + secrets ──────────────────────────────────────────────────

describe("data surface + secrets", () => {
  test("dataConnections GETs the connections route scoped to the project dir", async () => {
    route("/__studio/data/connections", () => json({ connections: [] }));
    route("/__studio/activate", () => json({ ok: true }));
    const p = createDevServerPlatform();
    p.projectRoot = "examples/site-demo";
    expect(await p.dataConnections()).toEqual({ connections: [] });
    const [call] = callsTo("/__studio/data/connections");
    expect(call!.search.get("dir")).toBe("examples/site-demo");
  });

  test("listMediaStore asks for one page of a folder, and says why it could not", async () => {
    route("/__studio/storage/list", () => json({ cursor: "3", entries: [] }));
    route("/__studio/activate", () => json({ ok: true }));
    const p = createDevServerPlatform();
    p.projectRoot = "examples/site-demo";
    const page = await p.listMediaStore({ cursor: "2", dir: "a b", store: "media" });
    expect(page).toEqual({ cursor: "3", entries: [] });
    await p.listMediaStore({ dir: "", store: "media" });
    const [second, first] = callsTo("/__studio/storage/list").map(({ search }) => search);
    expect(Object.fromEntries(second!)).toEqual({
      cursor: "2",
      dir: "examples/site-demo",
      folder: "a b",
      store: "media",
    });
    expect(first!.has("cursor")).toBe(false);

    route("/__studio/storage/list", () => json({ detail: "The key was refused." }, 502));
    await expect(p.listMediaStore({ dir: "", store: "media" })).rejects.toThrow("refused");
    route("/__studio/storage/list", () => json({}, 502));
    await expect(p.listMediaStore({ dir: "", store: "media" })).rejects.toThrow('store "media"');
  });

  test("a store's optimized sizes are looked after over their own routes", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/storage/optimize", () => json({ running: false }));
    route("/__studio/storage/prune", () => json({ paths: ["_jx/a"] }));
    const { mediaStoreUpkeep: upkeep } = createDevServerPlatform();
    expect(await upkeep.optimize("media")).toMatchObject({ running: false });
    expect(await upkeep.progress("media")).toMatchObject({ running: false });
    expect(callsTo("/__studio/storage/optimize").map(({ search }) => search.get("store"))).toEqual([
      null,
      "media",
    ]);
    expect(await upkeep.prune({ dryRun: true, store: "media" })).toEqual({ paths: ["_jx/a"] });
  });

  test("a store's files are read and changed over their own routes", async () => {
    route("/__studio/activate", () => json({ ok: true }));
    route("/__studio/storage/info", () => json({ delivery: "store" }));
    route("/__studio/storage/move", () => json({ ok: true }));
    const entry = { path: "a b.jpg", revision: "2" };
    let answer = () => new Response("bytes");
    route("/__studio/storage/file", () => answer());
    const p = createDevServerPlatform();
    p.projectRoot = "examples/site-demo";
    const { describe: info, move, read, remove, write } = p.mediaStoreFiles;
    const at = { path: "a b.jpg", store: "media" };
    expect(await info("media")).toMatchObject({ delivery: "store" });
    expect(await move({ from: "a.jpg", store: "media", to: "b.jpg" })).toMatchObject({ ok: true });
    expect(new TextDecoder().decode(await read(at))).toBe("bytes");
    answer = () => json({ ok: true });
    await remove(at);
    answer = () => json(entry);
    const data = new Blob(["x"]);
    expect(await write(at, data)).toMatchObject(entry);
    expect(await write({ ...at, ifAbsent: true }, data)).toMatchObject(entry);
    const files = callsTo("/__studio/storage/file");
    expect(files.map(({ search }) => search.get("new")).filter(Boolean)).toEqual(["1"]);
    for (const { search } of files) {
      expect(search.get("path")).toBe("a b.jpg");
      expect(search.get("dir")).toBe("examples/site-demo");
    }

    // A name in use is an answer when a new file was asked for, and a failure otherwise.
    answer = () => json({ detail: "The name is taken." }, 409);
    expect(await write({ ...at, ifAbsent: true }, data)).toBeNull();
    await expect(write(at, data)).rejects.toThrow("The name is taken.");
    answer = () => json({}, 502);
    await expect(read(at)).rejects.toThrow();
  });

  test("dataConnections surfaces backend errors", async () => {
    route("/__studio/data/connections", () => json({ error: "boom" }, 500));
    const p = createDevServerPlatform();
    await expect(p.dataConnections()).rejects.toThrow("boom");
  });

  test("dataConnectionTest POSTs the connection name", async () => {
    route("/__studio/data/connections/test", () => json({ ok: true }));
    const p = createDevServerPlatform();
    expect(await p.dataConnectionTest("main")).toEqual({ ok: true });
    const [call] = callsTo("/__studio/data/connections/test");
    expect(call!.method).toBe("POST");
    expect(call!.body).toEqual({ connection: "main" });
    await p.dataConnectionTest("media", "storage");
    const [, named] = callsTo("/__studio/data/connections/test");
    expect(named!.body).toEqual({ connection: "media", section: "storage" });
  });

  test("stateAction posts a test of the entry to the mount, and hands back what it answered", async () => {
    route("/_jx/email/send", () => json({ message: "Sent", ok: true }, 202));
    const p = createDevServerPlatform();
    expect(await p.stateAction("/_jx/email/send", "pages/index.json#/state/lead")).toEqual({
      body: { message: "Sent", ok: true },
      status: 202,
    });
    const [call] = callsTo("/_jx/email/send");
    expect(call!.method).toBe("POST");
    expect(call!.body).toEqual({ entry: "pages/index.json#/state/lead", test: true });
  });

  test("stateAction reads an answer that is not JSON as null", async () => {
    route("/_jx/email/send", () => new Response("gone", { status: 404 }));
    const p = createDevServerPlatform();
    expect(await p.stateAction("/_jx/email/send", "x")).toEqual({ body: null, status: 404 });
  });

  test("dataPush passes connection/dryRun and throws on failure", async () => {
    route("/__studio/data/push", () => json({ applied: false, plan: [] }));
    const p = createDevServerPlatform();
    expect(await p.dataPush({ connection: "main", dryRun: true })).toEqual({
      applied: false,
      plan: [],
    });
    expect(callsTo("/__studio/data/push")[0]!.body).toEqual({ connection: "main", dryRun: true });

    route("/__studio/data/push", () => json({ error: "no such connection" }, 404));
    await expect(p.dataPush()).rejects.toThrow("no such connection");
  });

  test("dataRows maps the query into params", async () => {
    route("/__studio/data/rows", () => json({ columns: [], rows: [], total: 0 }), "GET");
    const p = createDevServerPlatform();
    await p.dataRows({
      connection: "main",
      dir: "desc",
      limit: 50,
      offset: 100,
      orderBy: "title",
      table: "posts",
    });
    const [call] = callsTo("/__studio/data/rows");
    expect(call!.search.get("table")).toBe("posts");
    expect(call!.search.get("connection")).toBe("main");
    expect(call!.search.get("limit")).toBe("50");
    expect(call!.search.get("offset")).toBe("100");
    expect(call!.search.get("orderBy")).toBe("title");
    expect(call!.search.get("orderDir")).toBe("desc");
    // `dir` stays the project root: a sort must not replace it.
    expect(call!.search.getAll("dir")).not.toContain("desc");
    expect(call!.search.get("dir")).not.toBeNull();
  });

  test("dataRows throws the backend error", async () => {
    route("/__studio/data/rows", () => json({ error: "Unknown table" }, 404), "GET");
    const p = createDevServerPlatform();
    await expect(p.dataRows({ table: "ghost" })).rejects.toThrow("Unknown table");
  });

  test("row mutations use POST/PUT/DELETE on the shared path", async () => {
    route("/__studio/data/rows", () => json({ row: { id: "n" } }, 201), "POST");
    route("/__studio/data/rows", () => json({ row: { id: "n", title: "t" } }), "PUT");
    route("/__studio/data/rows", () => json({ ok: true }), "DELETE");
    const p = createDevServerPlatform();

    const inserted = await p.dataInsertRow({ table: "posts", values: { title: "t" } });
    expect(inserted.row.id).toBe("n");
    const updated = await p.dataUpdateRow({ pk: "n", set: { title: "t" }, table: "posts" });
    expect(updated.row.title).toBe("t");
    const deleted = await p.dataDeleteRow({ connection: "main", pk: "n", table: "posts" });
    expect(deleted).toEqual({ ok: true });

    const del = calls.find((c) => c.method === "DELETE" && c.path === "/__studio/data/rows");
    expect(del!.search.get("pk")).toBe("n");
    expect(del!.search.get("table")).toBe("posts");
    expect(del!.search.get("connection")).toBe("main");
  });

  test("row mutation errors surface", async () => {
    route("/__studio/data/rows", () => json({ error: "Validation failed" }, 400), "POST");
    route("/__studio/data/rows", () => json({ error: "Not found" }, 404), "PUT");
    route("/__studio/data/rows", () => json({ error: "Not found" }, 404), "DELETE");
    const p = createDevServerPlatform();
    await expect(p.dataInsertRow({ table: "posts", values: {} })).rejects.toThrow(
      "Validation failed",
    );
    await expect(p.dataUpdateRow({ pk: 1, set: {}, table: "posts" })).rejects.toThrow("Not found");
    await expect(p.dataDeleteRow({ pk: 1, table: "posts" })).rejects.toThrow("Not found");
  });

  test("listSecrets returns names only and setSecrets PUTs the request", async () => {
    route("/__studio/secrets", () => json({ names: ["MAIN_URL"] }), "GET");
    route("/__studio/secrets", () => json({ names: ["MAIN_URL"], ok: true }), "PUT");
    const p = createDevServerPlatform();
    expect(await p.listSecrets()).toEqual(["MAIN_URL"]);
    expect(await p.setSecrets({ remove: ["OLD"], set: { MAIN_URL: "v" } })).toEqual({
      names: ["MAIN_URL"],
      ok: true,
    });
    const put = calls.find((c) => c.method === "PUT" && c.path === "/__studio/secrets");
    expect(put!.body).toEqual({ remove: ["OLD"], set: { MAIN_URL: "v" } });
  });

  test("importSite streams the NDJSON endpoint, and hands the ready line straight on", async () => {
    /* The adapter's whole job here is passing the four callbacks through to `streamImport`. It is
       worth a test because `onReady` is what lets a caller OPEN the project while the crawl runs,
       and a signature that quietly drops it would look identical to a backend that never sends the
       line — the project would simply open minutes later, as it used to. */
    route(
      "/__studio/import-site",
      () =>
        new Response(
          '{"type":"ready","root":"cloned"}\n' +
            '{"type":"progress","phase":"seed","message":"Created it"}\n' +
            '{"type":"done","root":"cloned","config":{"name":"Cloned"}}\n',
          { headers: { "Content-Type": "application/x-ndjson" }, status: 200 },
        ),
      "POST",
    );
    const p = createDevServerPlatform();
    const ready: string[] = [];
    const phases: string[] = [];
    const result = await p.importSite!(
      {
        aiComponents: true,
        depth: 1,
        directory: "cloned",
        maxPages: 20,
        name: "Cloned",
        url: "https://clone.example/",
      },
      (evt) => phases.push(evt.phase),
      undefined,
      ({ root }) => ready.push(root),
    );

    expect(ready).toEqual(["cloned"]);
    expect(phases).toEqual(["seed"]);
    expect(result.root).toBe("cloned");
    expect(callsTo("/__studio/import-site")).toHaveLength(1);
  });

  test("environment and remote secrets reach their routes with the CF connection", async () => {
    route("/__studio/environment", () => json({ vars: [] }), "GET");
    route(
      "/__studio/cf/secrets",
      () => json({ names: ["K"], target: { kind: "workers", name: "w" } }),
      "GET",
    );
    route(
      "/__studio/cf/secrets",
      () => json({ names: ["K"], target: { kind: "workers", name: "w" } }),
      "PUT",
    );
    const p = createDevServerPlatform();
    const auth = { accountId: "a", token: "t" };
    expect(await p.environment()).toEqual({ vars: [] });
    const listed = await p.remoteSecrets(auth);
    const set = await p.setRemoteSecrets(auth, { set: { K: "v" } });
    expect([listed.names, set.names]).toEqual([["K"], ["K"]]);
    const put = calls.find((c) => c.method === "PUT" && c.path === "/__studio/cf/secrets");
    expect(put!.body).toEqual({ set: { K: "v" } });
  });

  test("environment and remote-secrets errors surface", async () => {
    route("/__studio/environment", () => json({ detail: "no project" }, 400), "GET");
    route("/__studio/cf/secrets", () => json({ detail: "connect" }, 401), "GET");
    const p = createDevServerPlatform();
    await expect(p.environment()).rejects.toThrow();
    await expect(p.remoteSecrets({ accountId: "", token: "" })).rejects.toThrow();
  });

  test("secrets errors surface", async () => {
    route("/__studio/secrets", () => json({ error: "denied" }, 400), "GET");
    route("/__studio/secrets", () => json({ error: "bad name" }, 400), "PUT");
    const p = createDevServerPlatform();
    await expect(p.listSecrets()).rejects.toThrow("denied");
    await expect(p.setSecrets({ set: { X: "1" } })).rejects.toThrow("bad name");
  });
});

describe("subscribeConnection without EventSource", () => {
  test("reports nothing and unsubscribes quietly", () => {
    const original = eventSourceSlot.EventSource;
    eventSourceSlot.EventSource = undefined;
    const heard: boolean[] = [];
    const stop = createDevServerPlatform().subscribeConnection!(({ online }) => heard.push(online));
    stop();
    eventSourceSlot.EventSource = original;

    expect(stop).toBeDefined();
    expect(heard).toEqual([]);
  });
});
