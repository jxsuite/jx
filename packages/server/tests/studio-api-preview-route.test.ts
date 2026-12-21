/**
 * The two routes behind `View: Open in Browser`, live edition: POST /__studio/preview, which opens
 * the origin, and /__studio/preview/overlay, which carries the unsaved bytes to it.
 *
 * `live-preview.test.ts` drives the origin itself against a real tree. This mocks it away, which is
 * what makes the judgements the ROUTES make observable: which directory is previewed, that a
 * directory which is not a site project is refused, that the requested route reaches the retarget,
 * that `reused` comes back untouched — because a caller that ignores it gives the author two tabs
 * on one project — and, for the overlay, that a browser request becomes exactly the publish or the
 * retraction Studio asked for, against the same directory the preview itself runs from.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PROJECT_ROOT_PARAM } from "@jxsuite/protocol/project-state-frames";
import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";
import type { LivePreview } from "../src/live-preview.ts";

const startCalls: string[] = [];
const navigateCalls: { route: string; root: string }[] = [];
let startResult: LivePreview = {
  errors: [],
  origin: "http://127.0.0.1:41234",
  port: 41_234,
  routes: 3,
};
let startFailure: string | null = null;
let navigateResult = false;
const overlaySets: { contents: string; path: string; root: string }[] = [];
const overlayClears: { path: string | undefined; root: string }[] = [];

void mock.module("../src/live-preview.ts", () => ({
  clearLivePreviewOverlay: (projectRoot: string, path?: string) => {
    overlayClears.push({ path, root: projectRoot });
  },
  livePreviewClients: () => 0,
  livePreviewOrigin: () => startResult.origin,
  navigateLivePreview: (projectRoot: string, route: string) => {
    navigateCalls.push({ root: projectRoot, route });
    return Promise.resolve(navigateResult);
  },
  notifyLivePreviewChange: () => {},
  setLivePreviewOverlay: (projectRoot: string, path: string, contents: string) => {
    overlaySets.push({ contents, path, root: projectRoot });
  },
  startLivePreview: (projectRoot: string) => {
    startCalls.push(projectRoot);
    return startFailure === null
      ? Promise.resolve(startResult)
      : Promise.reject(new Error(startFailure));
  },
  stopLivePreviews: () => {},
}));

const { handleStudioApi } = await import("../src/studio-api.ts");
const { createProjectEventsService } = await import("../src/project-events.ts");

const FIXTURES = resolve(import.meta.dir, "_studio_preview_route_fixtures");
/** A site project: it has a project.json, so it has routes to preview. */
const SITE = join(FIXTURES, "site");
/** A plain directory with no project.json. */
const PLAIN = join(FIXTURES, "plain");

/**
 * A JSON body for the route, or a string sent verbatim as the request body (how the malformed-JSON
 * cases reach it).
 */
type RouteBody = JsonObject | string;

async function callApi(body: RouteBody, root: string, activeProjectRoot: string | null) {
  const url = new URL("http://localhost/__studio/preview");
  const req = new Request(url, {
    body: isString(body) ? body : JSON.stringify(body),
    method: "POST",
  });
  const res = await handleStudioApi(req, url, root, activeProjectRoot);
  if (!res) {
    throw new Error("handleStudioApi returned null");
  }
  return res;
}

/** The methods the overlay route answers: write an overlay, or drop it. */
type OverlayMethod = "POST" | "DELETE";

/**
 * The overlay route, naming the project the request is for with `?root=` (`named`), or naming none
 * when `named` is `null`.
 */
async function callOverlay(
  method: OverlayMethod,
  body: RouteBody,
  root: string,
  activeProjectRoot: string | null,
  named: string | null,
) {
  const url = new URL("http://localhost/__studio/preview/overlay");
  if (named !== null) {
    url.searchParams.set(PROJECT_ROOT_PARAM, named);
  }
  const req = new Request(url, {
    body: isString(body) ? body : JSON.stringify(body),
    method,
  });
  const res = await handleStudioApi(req, url, root, activeProjectRoot);
  if (!res) {
    throw new Error("handleStudioApi returned null");
  }
  return res;
}

beforeAll(() => {
  rmSync(FIXTURES, { force: true, recursive: true });
  mkdirSync(SITE, { recursive: true });
  mkdirSync(PLAIN, { recursive: true });
  writeFileSync(join(SITE, "project.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
  writeFileSync(join(PLAIN, "readme.txt"), "not a project");
});

afterAll(() => {
  rmSync(FIXTURES, { force: true, recursive: true });
});

beforeEach(() => {
  startCalls.length = 0;
  navigateCalls.length = 0;
  startResult = { errors: [], origin: "http://127.0.0.1:41234", port: 41_234, routes: 3 };
  startFailure = null;
  navigateResult = false;
  overlaySets.length = 0;
  overlayClears.length = 0;
});

describe("which directory is previewed", () => {
  test("previews the ACTIVE project, not the server root", async () => {
    const res = await callApi({ route: "/" }, PLAIN, SITE);
    expect(res.status).toBe(200);
    expect(startCalls).toEqual([SITE]);
  });

  test("falls back to the server root when nothing is activated", async () => {
    const res = await callApi({ route: "/" }, SITE, null);
    expect(res.status).toBe(200);
    expect(startCalls).toEqual([SITE]);
  });

  test("a directory that is not a site project is refused, and nothing is started", async () => {
    const res = await callApi({ route: "/" }, PLAIN, null);
    expect(res.status).toBe(400);
    expect(startCalls).toEqual([]);
  });
});

describe("what it answers with", () => {
  test("the origin to open, the route count, and the mode", async () => {
    const res = await callApi({ route: "/" }, SITE, null);
    expect(await res.json()).toEqual({
      errors: [],
      files: 0,
      mode: "live",
      reused: false,
      routes: 3,
      url: "http://127.0.0.1:41234",
    });
  });

  test("`live`, always — this is never compiler output and must not read as it", async () => {
    const res = await callApi({ route: "/" }, SITE, null);
    const payload = await res.json();
    expect(payload.mode).toBe("live");
  });

  test("the overlay's own complaints reach the author", async () => {
    startResult = { ...startResult, errors: ["pages/huge.json is too large to preview unsaved."] };
    const res = await callApi({ route: "/" }, SITE, null);
    const payload = await res.json();
    expect(payload.errors).toEqual(["pages/huge.json is too large to preview unsaved."]);
  });

  test("a live preview writes nothing, so it counts no files", async () => {
    const res = await callApi({ route: "/" }, SITE, null);
    const payload = await res.json();
    expect(payload.files).toBe(0);
  });
});

describe("retargeting", () => {
  test("the requested route is what the open tab is pointed at", async () => {
    await callApi({ route: "/blog/hello/" }, SITE, null);
    expect(navigateCalls).toEqual([{ root: SITE, route: "/blog/hello/" }]);
  });

  test("`reused` comes back untouched, because the caller must not open a second tab", async () => {
    navigateResult = true;
    const res = await callApi({ route: "/blog/hello/" }, SITE, null);
    const payload = await res.json();
    expect(payload.reused).toBe(true);
  });

  test("with no route asked for, nothing is retargeted", async () => {
    const res = await callApi({}, SITE, null);
    const payload = await res.json();
    expect(navigateCalls).toEqual([]);
    expect(payload.reused).toBe(false);
  });
});

describe("failure", () => {
  test("a body that is not JSON is refused", async () => {
    const res = await callApi("{oops", SITE, null);
    expect(res.status).toBe(400);
    expect(startCalls).toEqual([]);
  });

  test("an origin that will not start is a named 500, not a silent nothing", async () => {
    startFailure = "port exhausted";
    const res = await callApi({ route: "/" }, SITE, null);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).toContain("port exhausted");
  });
});

describe("the unsaved bytes", () => {
  test("a POST publishes one document, and answers with no content", async () => {
    const res = await callOverlay(
      "POST",
      { contents: '{"tagName":"main"}', path: "pages/index.json" },
      SITE,
      null,
      SITE,
    );
    expect(res.status).toBe(204);
    expect(overlaySets).toEqual([
      { contents: '{"tagName":"main"}', path: "pages/index.json", root: SITE },
    ]);
  });

  /*
   * The same directory the preview itself runs from. An overlay published against the server root
   * while the origin serves the active project would be bytes nothing ever reads. The request names
   * the active project, and that is the one published against.
   */
  test("publishes against the ACTIVE project it names, not the server root", async () => {
    const res = await callOverlay(
      "POST",
      { contents: "{}", path: "pages/index.json" },
      PLAIN,
      SITE,
      SITE,
    );
    expect(res.status).toBe(204);
    expect(overlaySets.map((o) => o.root)).toEqual([SITE]);
  });

  test("a POST naming the server root while another project is active is refused", async () => {
    const res = await callOverlay(
      "POST",
      { contents: "{}", path: "pages/index.json" },
      PLAIN,
      SITE,
      PLAIN,
    );
    expect(res.status).toBe(409);
    expect(overlaySets).toEqual([]);
  });

  // An overlay that names no project has nothing to belong to, so it is not guessed at the active one.
  test("a POST naming no project is refused, and nothing is published", async () => {
    const res = await callOverlay(
      "POST",
      { contents: "{}", path: "pages/index.json" },
      SITE,
      null,
      null,
    );
    expect(res.status).toBe(409);
    expect(overlaySets).toEqual([]);
  });

  test("a DELETE naming a document retracts exactly that one", async () => {
    const res = await callOverlay("DELETE", { path: "pages/index.json" }, SITE, null, SITE);
    expect(res.status).toBe(204);
    expect(overlayClears).toEqual([{ path: "pages/index.json", root: SITE }]);
  });

  // Naming none means every one of this project's — how Studio lets go of a project it is leaving.
  test("a DELETE naming no document retracts the whole project's", async () => {
    const res = await callOverlay("DELETE", {}, SITE, null, SITE);
    expect(res.status).toBe(204);
    expect(overlayClears).toEqual([{ path: undefined, root: SITE }]);
  });

  test("a DELETE naming another project is refused, and retracts nothing", async () => {
    const res = await callOverlay("DELETE", { path: "pages/index.json" }, PLAIN, SITE, PLAIN);
    expect(res.status).toBe(409);
    expect(overlayClears).toEqual([]);
  });

  test("a DELETE naming no project is refused, and retracts nothing", async () => {
    const res = await callOverlay("DELETE", {}, SITE, null, null);
    expect(res.status).toBe(409);
    expect(overlayClears).toEqual([]);
  });
});

describe("the unsaved bytes, refused", () => {
  /*
   * Half a publish is worse than none: a path with no contents would retract nothing and publish
   * nothing, leaving the reader on stale bytes with no error anywhere.
   */
  test("a POST missing either half is refused, and nothing is published", async () => {
    const noContents = await callOverlay("POST", { path: "pages/index.json" }, SITE, null, SITE);
    const noPath = await callOverlay("POST", { contents: "{}" }, SITE, null, SITE);

    expect(noContents.status).toBe(400);
    expect(noPath.status).toBe(400);
    expect(overlaySets).toEqual([]);
  });

  test("a body that is not JSON is refused, for either method", async () => {
    const posted = await callOverlay("POST", "{oops", SITE, null, SITE);
    const deleted = await callOverlay("DELETE", "{oops", SITE, null, SITE);

    expect(posted.status).toBe(400);
    expect(deleted.status).toBe(400);
    expect(overlaySets).toEqual([]);
    expect(overlayClears).toEqual([]);
  });

  /*
   * Publishing and retracting are the whole vocabulary. Any other method falls through to the rest
   * of the API rather than being answered here, which is what keeps this route from claiming a path
   * it has no meaning for.
   */
  test("a method that is neither is not this route's to answer", async () => {
    const url = new URL("http://localhost/__studio/preview/overlay");
    const req = new Request(url, { body: JSON.stringify({}), method: "PUT" });

    expect(await handleStudioApi(req, url, SITE, null)).toBeNull();
    expect(overlaySets).toEqual([]);
    expect(overlayClears).toEqual([]);
  });

  /*
   * The project the host serves keys its overlay by document and client (`project-state.md`
   * §11.3), so the route hands it to the service rather than the path-keyed store; a client that
   * names itself owns what it sets.
   */
  test("the project the host serves keys its overlay through the service", async () => {
    const log: string[] = [];
    const projectEvents = createProjectEventsService({
      createHost: () => Promise.reject(new Error("not needed")),
      publish: (root, path, contents) => log.push(`${root} ${path}=${contents}`),
      unpublish: (root, path) => log.push(`${root} ${path}=`),
    });
    await projectEvents.activate(SITE);
    /* The request names its project with `?root=`, and `named` is that project (`null` for none). */
    const send = async (method: OverlayMethod, body: JsonObject, named: string | null) => {
      const url = new URL("http://localhost/__studio/preview/overlay");
      if (named !== null) {
        url.searchParams.set(PROJECT_ROOT_PARAM, named);
      }
      const req = new Request(url, { body: JSON.stringify(body), method });
      return (await handleStudioApi(req, url, PLAIN, SITE, { projectEvents }))!.status;
    };
    expect(await send("POST", { clientId: "tab-1", contents: "x", path: "a.json" }, SITE)).toBe(
      204,
    );
    expect(await send("POST", { clientId: "", contents: "y", path: "a.json" }, SITE)).toBe(204);
    // The unnamed client's layer goes, and tab-1's shows again; then tab-1 clears its own.
    expect(await send("DELETE", { path: "a.json" }, SITE)).toBe(204);
    expect(await send("DELETE", { clientId: "tab-1" }, SITE)).toBe(204);
    expect(log).toEqual([
      `${SITE} a.json=x`,
      `${SITE} a.json=y`,
      `${SITE} a.json=x`,
      `${SITE} a.json=`,
    ]);
    expect(overlaySets).toEqual([]);
    // A project never activated, and a request that names none, are refused: nothing is published.
    expect(await send("POST", { contents: "z", path: "c.json" }, PLAIN)).toBe(409);
    expect(await send("POST", { contents: "z", path: "c.json" }, null)).toBe(409);
    expect(await send("DELETE", { path: "a.json" }, PLAIN)).toBe(409);
    expect(log).toHaveLength(4);
    expect(overlaySets).toEqual([]);
    await projectEvents.close();
  });
});
