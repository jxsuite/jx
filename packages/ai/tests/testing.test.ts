/**
 * Tests for `@jxsuite/ai/testing`: the scripted upstream, and the gateway conformance kit run
 * against the gateway this package ships (specs/ai.md §2.4).
 *
 * @module @jxsuite/ai/tests
 */

import { describe, expect, it } from "bun:test";
import { createChatHandler, modelsResponse } from "../src/gateway/index.ts";
import type { Upstream } from "../src/gateway/index.ts";
import {
  createMemoryHarnessHost,
  fakeUpstream,
  gatewayConformanceCases,
  scriptedModel,
} from "../src/testing/index.ts";
import { createToolContext } from "../src/tools.ts";
import type { ConformanceGateway, UpstreamFetch } from "../src/testing/index.ts";

const UPSTREAM: Upstream = {
  apiKey: "k",
  baseUrl: "https://upstream.test/v1",
  defaultModel: "m",
  family: "openai-compat",
  managed: false,
};

/** This package's own gateway, wired the way a host wires it. */
function referenceGateway(wire?: readonly number[]): ConformanceGateway {
  let upstream: UpstreamFetch = fetch;
  const chat = createChatHandler<{ readonly signal: AbortSignal }>({
    // Read per call: the kit installs a new upstream for each case.
    fetch: Object.assign((input: RequestInfo | URL, init?: RequestInit) => upstream(input, init), {
      preconnect: fetch.preconnect,
    }),
    resolveUpstream: () => UPSTREAM,
  });
  return {
    chat: (request) => chat(request, { signal: request.signal }),
    installUpstream(next) {
      upstream = next;
    },
    models: async () => {
      const listing = await upstream("https://upstream.test/v1/models");
      /* SAFETY: the kit's models fixture is the OpenAI listing envelope. */
      const { data } = (await listing.json()) as { data: { id: string }[] };
      return modelsResponse({ configured: true, models: data }, wire ? { wire } : {});
    },
  };
}

describe("gatewayConformanceCases", () => {
  const cases = gatewayConformanceCases({ headers: { "X-Api-Key": "k" }, wire: [1, 2] });
  for (const conformance of cases) {
    it(conformance.id, async () => {
      await conformance.run(referenceGateway());
    });
  }

  it("holds only a gateway that declares version 2 to the version 2 cases", () => {
    expect(gatewayConformanceCases().length).toBe(cases.length - 2);
  });

  it("fails a gateway that answers a version 2 request without saying which wire it served", async () => {
    const start = cases.find((conformance) => conformance.id.includes("opening with stream_start"));
    const gateway: ConformanceGateway = {
      ...referenceGateway(),
      chat: () =>
        Promise.resolve(
          new Response("data: {}\n\n", { headers: { "Content-Type": "text/event-stream" } }),
        ),
    };
    await expect(start!.run(gateway)).rejects.toThrow(
      'expected the X-Jx-AI-Wire response header to say 2; got "absent"',
    );
  });

  it("checks the wire versions the host declares", async () => {
    const [models] = gatewayConformanceCases({ wire: [1, 2] }).slice(-1);
    await models!.run(referenceGateway());
    // A gateway that advertises less than the host declared fails the case, by name.
    await expect(models!.run(referenceGateway([1]))).rejects.toThrow(
      "gateway conformance: expected wire to list [1,2]; got [1]",
    );
  });

  it("fails a gateway whose stream does not begin with a 200", async () => {
    const [first] = gatewayConformanceCases();
    const gateway: ConformanceGateway = {
      ...referenceGateway(),
      chat: () => Promise.resolve(new Response("no", { status: 500 })),
    };
    await expect(first!.run(gateway)).rejects.toThrow(
      "expected a 200 once the stream has begun; got 500",
    );
  });

  it("fails a gateway that answers a stream with the wrong media type", async () => {
    const [first] = gatewayConformanceCases();
    const gateway: ConformanceGateway = {
      ...referenceGateway(),
      chat: () => Promise.resolve(new Response("data: {}\n\n", { status: 200 })),
    };
    await expect(first!.run(gateway)).rejects.toThrow("expected a text/event-stream response");
  });
});

describe("fakeUpstream", () => {
  it("answers each call with the next fixture and records what was asked", async () => {
    const upstream = fakeUpstream([
      { body: '{"ok":true}', status: 201 },
      { sse: "data: [DONE]\n\n", status: 200 },
      { status: 204 },
    ]);
    const first = await upstream("https://a.test/one", { method: "POST" });
    expect(first.status).toBe(201);
    expect(first.headers.get("Content-Type")).toBe("application/json");
    expect(await first.text()).toBe('{"ok":true}');

    const second = await upstream(new URL("https://a.test/two"));
    expect(second.headers.get("Content-Type")).toBe("text/event-stream");
    expect(await second.text()).toBe("data: [DONE]\n\n");

    const third = await upstream(new Request("https://a.test/three"));
    expect(await third.text()).toBe("");

    expect(upstream.calls.map((call) => call.url)).toEqual([
      "https://a.test/one",
      "https://a.test/two",
      "https://a.test/three",
    ]);
    expect(upstream.calls[0]?.init).toEqual({ method: "POST" });
  });

  it("rejects a call past the last fixture, as a provider that has gone away does", async () => {
    const upstream = fakeUpstream([]);
    await expect(upstream("https://a.test/")).rejects.toThrow("no fixture left");
  });

  it("fails the read after the bytes it was told to deliver", async () => {
    const upstream = fakeUpstream([{ abortAfterBytes: 4, sse: "data: partial", status: 200 }]);
    const response = await upstream("https://a.test/");
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("data");
    await expect(reader.read()).rejects.toThrow("connection reset");
  });
});

describe("createMemoryHarnessHost", () => {
  const meta = {
    actor: { id: "a", kind: "assistant" as const, sessionId: null, turnId: "t" },
    callId: "c",
    tool: "probe",
  };

  it("applies an edit its producer accepts, and leaves the document it was given alone", async () => {
    const initial = { children: [], tagName: "ul" };
    const host = createMemoryHarnessHost(initial);
    const ref = host.documents.resolve(createToolContext({ callId: "c" }));
    expect(ref).toEqual({ id: "memory", path: null });
    const receipt = await host.documents.edit(
      { id: "memory", path: null },
      () => ({
        ok: true,
        ops: [{ key: "id", op: "set-key", path: [], value: "list" }],
        selection: { kind: "keep" },
        summary: "Set id",
      }),
      meta,
    );
    expect(receipt).toEqual({ applied: true, changed: true });
    expect(host.document()).toEqual({ children: [], id: "list", tagName: "ul" });
    expect(initial).toEqual({ children: [], tagName: "ul" });
    expect(host.documents.undoable).toBe("none");
    expect(await host.reporter.before({ id: "memory", path: null })).toBeNull();
    expect(await host.reporter.after({ id: "memory", path: null }, null, "Did it.")).toEqual({
      success: true,
      summary: "Did it.",
    });
    expect(host.checkpoints.size).toBe(0);
  });

  it("refuses an edit its producer refuses, changing nothing", async () => {
    const host = createMemoryHarnessHost({ tagName: "p" });
    const receipt = await host.documents.edit(
      { id: "memory", path: null },
      () => ({ error: "No such node.", ok: false }),
      meta,
    );
    expect(receipt).toEqual({ applied: false, message: "No such node.", reason: "refused" });
    expect(host.document()).toEqual({ tagName: "p" });
  });
});

describe("scriptedModel", () => {
  it("answers each call with the next round, then a bare done, and remembers what it was asked", async () => {
    const model = scriptedModel([[{ content: "one", type: "delta" }]]);
    const request = { messages: [], system: [], tools: [] };
    const frames = [];
    for await (const frame of model(request, new AbortController().signal)) {
      frames.push(frame);
    }
    for await (const frame of model(request, new AbortController().signal)) {
      frames.push(frame);
    }
    expect(frames).toEqual([
      { content: "one", type: "delta" },
      { stopReason: "stop", type: "done" },
    ]);
    expect(model.requests).toEqual([request, request]);
  });
});
