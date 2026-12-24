/**
 * Remote-secrets.test.ts — a deployment's secrets, listed by name and set through the Cloudflare
 * API, and the routes Studio reaches them by (extensions.md §13.2).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { listRemoteSecrets, remoteTarget, setRemoteSecrets } from "../src/remote-secrets";
import { environmentOf, handleEnvironmentApi, remoteSecretsOf } from "../src/environment-api";
import { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
import { isString } from "@jxsuite/schema/guards";
import type { JsonValue, ProjectConfig } from "@jxsuite/schema/types";
import type { RemoteSecretsResponse } from "@jxsuite/protocol";

const ROOT = resolve(import.meta.dir, "_remote_secrets_fixture");
const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";

interface Call {
  url: string;
  method: string;
  body: JsonValue;
  auth: string | null;
}

/** A Cloudflare that answers each call with the next reply, and records what it was asked. */
interface Reply {
  status?: number;
  body: JsonValue | string;
}

function fakeCloudflare(replies: Reply[]) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
    const headers = new Headers(init.headers);
    calls.push({
      auth: headers.get("Authorization"),
      body: isString(init.body) ? JSON.parse(init.body) : null,
      method: init.method ?? "GET",
      url,
    });
    const reply: Reply = replies.shift() ?? { body: { result: null, success: true } };
    const text = isString(reply.body) ? reply.body : JSON.stringify(reply.body);
    return new Response(text, { status: reply.status ?? 200 });
  };
  return { calls, fetchImpl };
}

const ok = (result: JsonValue) => ({ body: { result, success: true } });

/** The names an answer carries. */
async function namesOf(answer: Promise<RemoteSecretsResponse>): Promise<string[]> {
  const { names } = await answer;
  return names;
}

/** The status a route answered, or null when it was not the route's to answer. */
async function statusOf(answer: Promise<Response | null>): Promise<number | null> {
  const res = await answer;
  return res?.status ?? null;
}

beforeAll(() => {
  rmSync(ROOT, { force: true, recursive: true });
  mkdirSync(ROOT, { recursive: true });
});

afterAll(() => {
  rmSync(ROOT, { force: true, recursive: true });
});

function writeProject(config: ProjectConfig, wrangler?: string): void {
  writeFileSync(resolve(ROOT, "project.json"), JSON.stringify(config));
  rmSync(resolve(ROOT, "wrangler.jsonc"), { force: true, recursive: true });
  if (wrangler !== undefined) {
    writeFileSync(resolve(ROOT, "wrangler.jsonc"), wrangler);
  }
}

describe("remoteTarget", () => {
  test("a Worker is named by wrangler.jsonc, a Pages project by build.deploy", () => {
    writeProject({}, '{\n\t// mine\n\t"name": "site-worker"\n}');
    expect(remoteTarget(ROOT, { build: { adapter: "cloudflare-workers" } }, ACCOUNT_ID)).toEqual({
      accountId: ACCOUNT_ID,
      kind: "workers",
      name: "site-worker",
    });
    const pages: ProjectConfig = {
      build: {
        adapter: "cloudflare-pages",
        deploy: { accountId: ACCOUNT_ID, projectName: "site", provider: "cloudflare-pages" },
      },
    };
    expect(remoteTarget(ROOT, pages, "")).toEqual({
      accountId: ACCOUNT_ID,
      kind: "pages",
      name: "site",
    });
    // A Pages project with no deploy settings falls back to wrangler's name.
    expect(remoteTarget(ROOT, { build: { adapter: "cloudflare-pages" } }, ACCOUNT_ID).name).toBe(
      "site-worker",
    );
  });

  test("refuses what names no deployment", () => {
    writeProject({});
    const workers: ProjectConfig = { build: { adapter: "cloudflare-workers" } };
    expect(() => remoteTarget(ROOT, workers, "nope")).toThrow("Choose a Cloudflare account");
    expect(() => remoteTarget(ROOT, workers, ACCOUNT_ID)).toThrow("names no Worker");
    expect(() =>
      remoteTarget(ROOT, { build: { adapter: "cloudflare-pages" } }, ACCOUNT_ID),
    ).toThrow("Connect a Cloudflare Pages project");
    expect(() => remoteTarget(ROOT, { build: { adapter: "node" } }, ACCOUNT_ID)).toThrow(
      "not built for Cloudflare",
    );
    writeProject({}, "{ not jsonc");
    expect(() => remoteTarget(ROOT, workers, ACCOUNT_ID)).toThrow("names no Worker");
    writeProject({}, '{"main": "x.js"}');
    expect(() => remoteTarget(ROOT, workers, ACCOUNT_ID)).toThrow("names no Worker");
  });
});

describe("Workers secrets", () => {
  const target = { accountId: ACCOUNT_ID, kind: "workers" as const, name: "w" };
  const base = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/w/secrets`;

  test("lists names only, sorted, with the token as a bearer", async () => {
    const cf = fakeCloudflare([ok([{ name: "B", type: "secret_text" }, { name: "A" }, "junk"])]);
    expect(await listRemoteSecrets(target, "tok", cf.fetchImpl)).toEqual({
      names: ["A", "B"],
      target: { kind: "workers", name: "w" },
    });
    expect(cf.calls).toEqual([{ auth: "Bearer tok", body: null, method: "GET", url: base }]);
  });

  test("puts each value, deletes each removal, then lists", async () => {
    const cf = fakeCloudflare([ok(null), ok(null), ok([{ name: "A" }])]);
    const result = await setRemoteSecrets(
      target,
      { remove: ["OLD"], set: { A: "v" } },
      "t",
      cf.fetchImpl,
    );
    expect(result.names).toEqual(["A"]);
    expect(cf.calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ["PUT", base, { name: "A", text: "v", type: "secret_text" }],
      ["DELETE", `${base}/OLD`, null],
      ["GET", base, null],
    ]);
  });

  test("a bad name is refused before anything is sent", async () => {
    const cf = fakeCloudflare([]);
    await expect(
      setRemoteSecrets(target, { set: { "a/b": "v" } }, "t", cf.fetchImpl),
    ).rejects.toThrow("is not a name a secret may have");
    expect(cf.calls).toEqual([]);
    const odd = { ...target, name: "../x" };
    await expect(listRemoteSecrets(odd, "t", cf.fetchImpl)).rejects.toThrow(
      "is not a Cloudflare name",
    );
  });

  test("Cloudflare's errors, or a failure that is not JSON, are reported", async () => {
    const refused = fakeCloudflare([
      { body: { errors: [{ message: "Bad token" }, "x"], success: false }, status: 403 },
    ]);
    await expect(listRemoteSecrets(target, "t", refused.fetchImpl)).rejects.toThrow(
      "Cloudflare API: Bad token",
    );
    const broken = fakeCloudflare([{ body: "<html>", status: 502 }]);
    await expect(listRemoteSecrets(target, "t", broken.fetchImpl)).rejects.toThrow(
      "Cloudflare API: HTTP 502",
    );
    const empty = fakeCloudflare([ok(null)]);
    expect(await namesOf(listRemoteSecrets(target, "t", empty.fetchImpl))).toEqual([]);
  });
});

describe("Pages secrets", () => {
  const target = { accountId: ACCOUNT_ID, kind: "pages" as const, name: "p" };
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/pages/projects/p`;
  const project = {
    deployment_configs: {
      production: {
        env_vars: { PLAIN: { type: "plain_text", value: "x" }, S: { type: "secret_text" } },
      },
    },
  };

  test("lists the production secrets, never plain values", async () => {
    const cf = fakeCloudflare([ok(project)]);
    expect(await namesOf(listRemoteSecrets(target, "t", cf.fetchImpl))).toEqual(["S"]);
    const bare = fakeCloudflare([ok({})]);
    expect(await namesOf(listRemoteSecrets(target, "t", bare.fetchImpl))).toEqual([]);
  });

  test("sets and removes in one PATCH, and an empty patch sends none", async () => {
    const cf = fakeCloudflare([ok(null), ok(project)]);
    await setRemoteSecrets(target, { remove: ["GONE"], set: { S: "v" } }, "t", cf.fetchImpl);
    expect(cf.calls[0]).toEqual({
      auth: "Bearer t",
      body: {
        deployment_configs: {
          production: { env_vars: { GONE: null, S: { type: "secret_text", value: "v" } } },
        },
      },
      method: "PATCH",
      url,
    });
    const quiet = fakeCloudflare([ok(project)]);
    await setRemoteSecrets(target, {}, "t", quiet.fetchImpl);
    expect(quiet.calls.map((call) => call.method)).toEqual(["GET"]);
  });
});

describe("environmentOf and remoteSecretsOf", () => {
  test("answer a host without HTTP, and refuse an empty token", async () => {
    writeProject(
      { build: { adapter: "cloudflare-workers" }, env: { A: { value: "1" } } },
      '{"name": "w"}',
    );
    const options = {
      fetchImpl: fakeCloudflare([ok([{ name: "K" }])]).fetchImpl,
      registry: async () => new ExtensionRegistry([]),
    };
    const { vars } = await environmentOf(ROOT, options);
    expect(vars.map((v) => v.name)).toEqual(["A"]);
    const auth = { accountId: ACCOUNT_ID, token: "t" };
    expect(await namesOf(remoteSecretsOf(ROOT, auth, null, options))).toEqual(["K"]);
    await expect(remoteSecretsOf(ROOT, { ...auth, token: "" }, null, options)).rejects.toThrow(
      "Connect Cloudflare first",
    );
  });
});

describe("handleEnvironmentApi", () => {
  const registry = async () => new ExtensionRegistry([]);

  function call(path: string, init: RequestInit = {}, cf = fakeCloudflare([])) {
    const url = new URL(`http://localhost${path}`);
    return handleEnvironmentApi(new Request(url, init), url, ROOT, null, {
      fetchImpl: cf.fetchImpl,
      registry,
    });
  }

  test("another path is not its to answer", async () => {
    expect(await call("/__studio/other")).toBeNull();
  });

  test("lists the project's variables", async () => {
    writeProject({ env: { A: { value: "1" } } });
    const res = await call("/__studio/environment");
    expect(await res?.json()).toEqual({
      vars: [{ name: "A", neededBy: ["project"], secret: false, value: "1" }],
    });
    expect(await statusOf(call("/__studio/environment", { method: "POST" }))).toBe(405);
  });

  test("a folder outside the root, without a project, or with a broken one is refused", async () => {
    expect(await statusOf(call("/__studio/environment?dir=/elsewhere"))).toBe(400);
    expect(await statusOf(call("/__studio/environment?dir=nope"))).toBe(400);
    writeFileSync(resolve(ROOT, "project.json"), "{ broken");
    expect(await statusOf(call("/__studio/environment"))).toBe(400);
  });

  test("the secrets route needs a token and a deployment, and lists and sets names", async () => {
    writeProject({ build: { adapter: "cloudflare-workers" } }, '{"name": "w"}');
    const headers = { "X-CF-Account": ACCOUNT_ID, "X-CF-Token": "t" };
    expect(await statusOf(call("/__studio/cf/secrets"))).toBe(401);
    expect(await statusOf(call("/__studio/cf/secrets", { headers: { "X-CF-Token": "t" } }))).toBe(
      400,
    );
    expect(await statusOf(call("/__studio/cf/secrets", { headers, method: "POST" }))).toBe(405);

    const listed = await call(
      "/__studio/cf/secrets",
      { headers },
      fakeCloudflare([ok([{ name: "K" }])]),
    );
    expect(await listed?.json()).toEqual({ names: ["K"], target: { kind: "workers", name: "w" } });

    const cf = fakeCloudflare([ok(null), ok([{ name: "K" }])]);
    const body = JSON.stringify({ remove: [1], set: { K: "v", N: 2 } });
    const set = await call("/__studio/cf/secrets", { body, headers, method: "PUT" }, cf);
    expect(set?.status).toBe(200);
    expect(cf.calls.map((c) => c.method)).toEqual(["PUT", "GET"]);

    const junk = await call(
      "/__studio/cf/secrets",
      { body: "x", headers, method: "PUT" },
      fakeCloudflare([ok([])]),
    );
    expect(junk?.status).toBe(200);
  });

  test("Cloudflare refusing is an upstream failure, a bad name a bad request", async () => {
    writeProject({ build: { adapter: "cloudflare-workers" } }, '{"name": "w"}');
    const headers = { "X-CF-Account": ACCOUNT_ID, "X-CF-Token": "t" };
    const refused = fakeCloudflare([{ body: { errors: [], success: false }, status: 403 }]);
    expect(await statusOf(call("/__studio/cf/secrets", { headers }, refused))).toBe(502);
    const body = JSON.stringify({ set: { "a b": "v" } });
    expect(await statusOf(call("/__studio/cf/secrets", { body, headers, method: "PUT" }))).toBe(
      400,
    );
  });
});
