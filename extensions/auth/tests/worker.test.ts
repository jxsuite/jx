/**
 * Worker.test.ts — the /_jx/auth mount contract (plan Part 4b): `Auth.mount` publishes ctx.auth,
 * Better Auth answers its routes through the returned handler, instances memoize per env identity,
 * and — the milestone matrix — the connector's real data mount, sharing the same ctx, turns its
 * fail-closed denials into session-driven grants (authenticated insert, owner-scoped update with
 * setColumns/whereOwner). Also covers the section-owner deploySchema capability the push seam
 * composes.
 */

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { Sqlite } from "@jxsuite/connector";
import { Data } from "@jxsuite/connector/worker";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import {
  Auth,
  createAuthMountState,
  getAuthForEnv,
  handleAuthRequest,
} from "../src/Auth.class.jxn";
import type { JxServerContext, TableDef } from "@jxsuite/connector/types";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import type { AuthMountOptions } from "../src/Auth.class.jxn";

const TMP = resolve(import.meta.dir, "__test-auth-worker__");

const tables = {
  comments: {
    connection: "main",
    ownerField: "author_id",
    permissions: { insert: "authenticated", read: "public", update: "owner" },
    schema: {
      properties: { author_id: { type: "string" }, message: { type: "string" } },
      required: ["message"],
      type: "object",
    },
  },
} satisfies Record<string, TableDef>;

const sections = {
  auth: {},
  connections: { main: { provider: "sqlite" } },
  data: tables,
};

const connectors = { sqlite: Sqlite };

const options: AuthMountOptions = {
  autoSync: true,
  basePath: "/_jx/auth",
  connectors,
  sections,
};

const env = { BETTER_AUTH_SECRET: "worker-test-secret-0123456789", JX_PROJECT_ROOT: TMP };

/** One shared ctx + both mounts, exactly like the generated worker / dev server. */
function mountBoth() {
  const ctx: JxServerContext = {};
  const authHandler = Auth.mount(options, ctx);
  const dataHandler = Data.mount(
    { autoSync: true, basePath: "/_jx/data", connectors, sections },
    ctx,
  );
  return {
    auth: (req: Request) => authHandler(req, env),
    ctx,
    data: (req: Request) => dataHandler(req, env),
  };
}

/**
 * A distinct client IP per request.
 *
 * Auth routes are rate-limited per IP and path, and every request in this file otherwise arrives
 * from the same one — so a suite that signs up two dozen users in a few milliseconds looks exactly
 * like credential stuffing and starts collecting 429s. Real callers are separate people on separate
 * addresses; the header says so. (`x-forwarded-for` is Better Auth's default IP source, and it
 * trusts a single-value header.)
 */
let clientIp = 0;
function nextClientIp(): string {
  clientIp += 1;
  // TEST-NET-3, reserved for documentation and examples (RFC 5737).
  return `203.0.113.${clientIp % 254}`;
}

function jsonRequest(method: string, url: string, body: JsonObject, cookie = ""): Request {
  const headers = new Headers({
    "Content-Type": "application/json",
    "x-forwarded-for": nextClientIp(),
  });
  if (cookie) {
    headers.set("cookie", cookie);
  }
  return new Request(url, { body: JSON.stringify(body), headers, method });
}

/** The string at `keys` inside a parsed JSON response body; a missing one fails the test. */
function stringAt(body: JsonValue, ...keys: string[]): string {
  let current: JsonValue | undefined = body;
  for (const key of keys) {
    current = isJsonObject(current) ? current[key] : undefined;
  }
  if (!isString(current)) {
    throw new Error(`Response body has no string at ${keys.join(".")}`);
  }
  return current;
}

async function signUp(auth: (req: Request) => Promise<Response>, email: string): Promise<string> {
  const response = await auth(
    jsonRequest("POST", "http://localhost:3000/_jx/auth/sign-up/email", {
      email,
      name: "Worker",
      password: "hunter2hunter2",
    }),
  );
  expect(response.status).toBe(200);
  return (response.headers.get("set-cookie") ?? "").split(";")[0]!;
}

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  mkdirSync(TMP, { recursive: true });
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("Auth.mount", () => {
  test("publishes ctx.auth and serves the Better Auth routes", async () => {
    const { ctx, auth } = mountBoth();
    expect(ctx.auth?.getSession).toBeTypeOf("function");
    expect(ctx.auth?.authorize).toBeTypeOf("function");

    const cookie = await signUp(auth, "mount@example.com");
    const session = await ctx.auth!.getSession(
      new Request("http://localhost:3000/x", { headers: { cookie } }),
      env,
    );
    expect(session).not.toBeNull();
    expect(session?.userId).toBeTypeOf("string");

    expect(await ctx.auth!.getSession(new Request("http://localhost:3000/x"), env)).toBeNull();
  });

  test("authorize delegates to the pure evaluator", async () => {
    const { ctx } = mountBoth();
    const decision = await ctx.auth!.authorize(
      {
        action: "insert",
        ownerField: "author_id",
        rule: "owner",
        session: { userId: "u9" },
        table: "comments",
      },
      env,
    );
    expect(decision).toEqual({ allow: true, setColumns: { author_id: "u9" } });
  });

  test("getSession fails closed (null + warning) when auth cannot be constructed", async () => {
    const ctx: JxServerContext = {};
    Auth.mount(options, ctx);
    const badEnv = { JX_PROJECT_ROOT: TMP };
    expect(await ctx.auth!.getSession(new Request("http://localhost:3000/x"), badEnv)).toBeNull();
  });

  test("handleAuthRequest surfaces construction errors as 500", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    const response = await handleAuthRequest(
      new Request("http://localhost:3000/_jx/auth/get-session"),
      { JX_PROJECT_ROOT: TMP },
      options,
    );
    expect(response.status).toBe(500);
    /* The missing secret's name is in the log for the owner, and not in the answer. */
    const body: JsonValue = await response.json();
    expect(stringAt(body, "error")).toBe("Authentication is unavailable");
    expect(String(logged.mock.calls[0])).toContain("BETTER_AUTH_SECRET");
    logged.mockRestore();
  });

  test("signing out asks the browser to drop what it cached, and nothing else does", async () => {
    /* The cookie's expiry ends the session; the pages seen while signed in are still one Back
       press away in the HTTP and back/forward caches until this header empties them. */
    const { auth } = mountBoth();
    const cookie = await signUp(auth, "leaving@example.com");
    const session = await auth(
      new Request("http://localhost:3000/_jx/auth/get-session", { headers: { cookie } }),
    );
    expect(session.headers.get("Clear-Site-Data")).toBeNull();

    const out = await auth(
      jsonRequest("POST", "http://localhost:3000/_jx/auth/sign-out", {}, cookie),
    );
    expect(out.status).toBe(200);
    expect(out.headers.get("Clear-Site-Data")).toBe('"cache"');
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  test("memoizes the Better Auth instance per env identity", async () => {
    const state = createAuthMountState();
    const first = getAuthForEnv(state, options, env);
    const second = getAuthForEnv(state, options, env);
    expect(second).toBe(first);
    const third = getAuthForEnv(state, options, { ...env });
    expect(third).not.toBe(first);
    await Promise.all([first, third]);
  });
});

describe("data mount integration (shared ctx)", () => {
  test("authenticated insert: 401 anonymous, 201 with the session cookie + owner column", async () => {
    const { auth, data } = mountBoth();

    const anonymous = await data(
      jsonRequest("POST", "http://localhost:3000/_jx/data/comments", { message: "nope" }),
    );
    expect(anonymous.status).toBe(401);

    const cookie = await signUp(auth, "author@example.com");
    const created = await data(
      jsonRequest(
        "POST",
        "http://localhost:3000/_jx/data/comments",
        { author_id: "forged-id", message: "mine" },
        cookie,
      ),
    );
    expect(created.status).toBe(201);
    const row: JsonValue = await created.json();
    expect(stringAt(row, "message")).toBe("mine");
    // The declared ownerField is authoritative: stamped from the session, forged ids overwritten.
    expect(stringAt(row, "author_id")).not.toBe("forged-id");
  });

  test("owner update: the owner edits their row; strangers and anonymous are denied", async () => {
    const { auth, data } = mountBoth();
    const ownerCookie = await signUp(auth, "owner@example.com");
    const strangerCookie = await signUp(auth, "stranger@example.com");

    const sessionResponse = await auth(
      new Request("http://localhost:3000/_jx/auth/get-session", {
        headers: { cookie: ownerCookie },
      }),
    );
    const ownerSession: JsonValue = await sessionResponse.json();

    const created = await data(
      jsonRequest(
        "POST",
        "http://localhost:3000/_jx/data/comments",
        { author_id: stringAt(ownerSession, "user", "id"), message: "owner row" },
        ownerCookie,
      ),
    );
    expect(created.status).toBe(201);
    const row: JsonValue = await created.json();
    const rowId = stringAt(row, "id");

    const edited = await data(
      jsonRequest(
        "PATCH",
        `http://localhost:3000/_jx/data/comments/${rowId}`,
        { message: "edited by owner" },
        ownerCookie,
      ),
    );
    expect(edited.status).toBe(200);

    // A different signed-in user is scoped out by whereOwner (row invisible → 404).
    const stranger = await data(
      jsonRequest(
        "PATCH",
        `http://localhost:3000/_jx/data/comments/${rowId}`,
        { message: "hijack" },
        strangerCookie,
      ),
    );
    expect(stranger.status).toBe(404);

    const anonymous = await data(
      jsonRequest("PATCH", `http://localhost:3000/_jx/data/comments/${rowId}`, {
        message: "anon",
      }),
    );
    expect(anonymous.status).toBe(401);

    // Public read still needs no session.
    const listed = await data(new Request("http://localhost:3000/_jx/data/comments"));
    expect(listed.status).toBe(200);
  });
});

describe("Auth.deploySchema (push seam)", () => {
  const pushDir = `${TMP}/push`;
  const projectConfig = {
    auth: {},
    connections: { main: { file: "./push.sqlite", provider: "sqlite" } },
  };
  const pushEnv = { JX_PROJECT_ROOT: pushDir };

  test("dry-run plans kind-auth steps without applying; a real push applies", async () => {
    mkdirSync(pushDir, { recursive: true });
    const dry = await Auth.deploySchema({}, projectConfig, { dryRun: true, env: pushEnv });
    expect(dry.applied).toBe(false);
    expect(dry.connection).toBe("main");
    expect(dry.steps.length).toBeGreaterThan(0);
    expect(new Set(dry.steps.map((step) => step.kind))).toEqual(new Set(["auth"]));

    const applied = await Auth.deploySchema({}, projectConfig, { env: pushEnv });
    expect(applied.applied).toBe(true);

    // Additive: pushing again is a clean no-op.
    const again = await Auth.deploySchema({}, projectConfig, { env: pushEnv });
    expect(again.steps).toEqual([]);
    expect(again.applied).toBe(false);
  });

  test("a push filtered to another connection contributes nothing", async () => {
    const skipped = await Auth.deploySchema({}, projectConfig, {
      connection: "other",
      dryRun: true,
      env: pushEnv,
    });
    expect(skipped).toEqual({ applied: false, connection: "main", steps: [], warnings: [] });
  });

  test("a push filtered to another connection never opens the auth database", async () => {
    // `main` is a D1 binding with no credentials: opening it would fail as unreachable.
    const config = {
      auth: {},
      connections: { main: { binding: "DB", provider: "d1" }, other: { provider: "sqlite" } },
    };
    const skipped = await Auth.deploySchema({}, config, {
      connection: "other",
      dryRun: true,
      env: {},
    });
    expect(skipped).toEqual({ applied: false, connection: "main", steps: [], warnings: [] });
  });
});

describe("Auth.env", () => {
  test("names the signing secret and each provider's credentials (extensions.md §13.2)", () => {
    expect(
      Auth.env({ providers: { github: {}, "my-idp": { clientSecretEnv: "IDP_KEY" } } }),
    ).toEqual([
      { description: "Signs session cookies", name: "BETTER_AUTH_SECRET", secret: true },
      { description: "github OAuth client id", name: "GITHUB_CLIENT_ID", secret: false },
      { description: "github OAuth client secret", name: "GITHUB_CLIENT_SECRET", secret: true },
      { description: "my-idp OAuth client id", name: "MY_IDP_CLIENT_ID", secret: false },
      { description: "my-idp OAuth client secret", name: "IDP_KEY", secret: true },
    ]);
  });

  test("a section with its own secret name, or none at all", () => {
    expect(Auth.env({ secretEnv: "SIGNING" })).toEqual([
      { description: "Signs session cookies", name: "SIGNING", secret: true },
    ]);
    expect(Auth.env(null)).toEqual([
      { description: "Signs session cookies", name: "BETTER_AUTH_SECRET", secret: true },
    ]);
  });
});

describe("Auth.projectData", () => {
  test("exposes the section value (copy) as _project.auth", () => {
    const section = { redirects: { afterSignIn: "/app" } };
    const data = Auth.projectData(section);
    expect(data).toEqual(section);
    expect(data).not.toBe(section);
    expect(Auth.projectData(null)).toEqual({});
  });
});
