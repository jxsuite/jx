/**
 * Tests for @jxsuite/ai streaming-client — OpenAI, Anthropic, and Proxy clients.
 *
 * Each client's streamChat is an async generator that fetches an SSE endpoint and yields normalized
 * StreamEvents. We drive each by mocking globalThis.fetch to resolve a Response whose body is a
 * plain SSE string (the client reads response.body.getReader()).
 *
 * @module @jxsuite/ai/tests
 */

import { describe, it, expect, afterEach } from "bun:test";
import {
  AI_PROVIDER_HEADER,
  AI_SESSION_HEADER,
  createOpenAIStreamingClient,
  createAnthropicStreamingClient,
  createProxyStreamingClient,
  negotiateWire,
  STREAM_EVENT_TYPES,
  usageEventFromOpenAI,
  WIRE_EVENT_TYPES,
  WIRE_HEADER,
} from "../src/streaming-client.js";
import type {
  ProxyStreamingClientOptions,
  StreamEvent,
  WireEvent,
} from "../src/streaming-client.js";
import type { JsonObject } from "../src/core-types.ts";
import { problemDetails } from "@jxsuite/protocol/problems";
import { problemTypeForStatus } from "../src/gateway/problem.ts";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Builds an SSE body string from already-serialized frame payloads (each becomes `data: <p>`). */
function sseBody(frames: string[]): string {
  return frames.map((frame) => `data: ${frame}\n\n`).join("");
}

/** A Response whose body streams a string, exposing a real getReader(). */
function streamingResponse(body: string, init?: ResponseInit): Response {
  return new Response(body, init);
}

/** One request a client sent: where, with what init, and that init's headers and JSON body. */
interface SentRequest {
  url: string;
  init: RequestInit;
  headers: Record<string, string>;
  body: JsonObject;
}

/** What {@link mockFetch} recorded: every request, in the order the clients sent them. */
interface FetchRecord {
  calls: SentRequest[];
}

/** Installs a fetch mock and records each request's url, init, headers and parsed body. */
function mockFetch(
  impl: (url: string, init: RequestInit) => Promise<Response> | Response,
): FetchRecord {
  const calls: SentRequest[] = [];
  const answer = (input: string | URL | Request, init?: RequestInit) => {
    if (init === undefined) {
      throw new Error("every streaming client calls fetch with an init");
    }
    const url = String(input);
    /* SAFETY: both clients that fetch (OpenAI and proxy, streaming-client.ts) pass `headers` as a
       plain object of strings and `body` as JSON.stringify of a request object. */
    const headers = init.headers as Record<string, string>;
    // SAFETY: as above, the body is always the JSON text of an object.
    const body = JSON.parse(String(init.body)) as JsonObject;
    calls.push({ url, init, headers, body });
    return Promise.resolve(impl(url, init));
  };
  globalThis.fetch = Object.assign(answer, { preconnect: realFetch.preconnect });
  return { calls };
}

/** A 200 response whose reader rejects every read with `error`, and whose cancel succeeds. */
function failingReadResponse(error: Error): Response {
  const reader = {
    read: (): Promise<ReadableStreamReadResult<Uint8Array>> => Promise.reject(error),
    cancel: () => Promise.resolve(),
  };
  const response = { body: { getReader: () => reader }, ok: true, status: 200 };
  /* SAFETY: a streaming client reads only `ok` and `body.getReader()` of a 2xx response, and only
     `read()` and `cancel()` of the reader, which are the members built above. A real stream that
     errored would reject the client's `void reader.cancel()` with nobody to handle it. */
  return response as Response;
}

/** A non-ok response whose body fails while it is read, so `text()` rejects. */
function unreadableResponse(status: number, statusText: string): Response {
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(new Error("read fail"));
    },
  });
  return new Response(body, { status, statusText });
}

/** Drains a client's stream into an array of the union every client is contracted to yield. */
async function collect<Frame extends WireEvent = StreamEvent>(
  gen: AsyncIterable<Frame>,
): Promise<Frame[]> {
  const events: Frame[] = [];
  for await (const event of gen) {
    events.push(event);
  }
  return events;
}

function abortError(message: string): Error {
  return Object.assign(new Error(message), { name: "AbortError" });
}

// ─── OpenAI client ──────────────────────────────────────────────────────────

describe("createOpenAIStreamingClient", () => {
  it("yields text deltas and a stop done event, and posts the expected request", async () => {
    const { calls } = mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({ choices: [{ delta: { content: "Hello" } }] }),
          JSON.stringify({ choices: [{ delta: { content: " world" } }] }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
        ]),
        { status: 200 },
      ),
    );

    const client = createOpenAIStreamingClient({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test",
      temperature: 0,
    });
    const events = await collect(
      client.streamChat(
        [{ role: "user", content: "hi" }],
        [],
        "be nice",
        new AbortController().signal,
      ),
    );

    expect(events).toEqual([
      { type: "delta", content: "Hello" },
      { type: "delta", content: " world" },
      { type: "done", stopReason: "stop" },
    ]);

    const call = calls[0]!;
    expect(call.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(call.init.method).toBe("POST");
    expect(call.headers.Authorization).toBe("Bearer sk-test");
    expect(call.body.temperature).toBe(0);
    expect(call.body.messages).toEqual([
      { role: "system", content: "be nice" },
      { role: "user", content: "hi" },
    ]);
    expect(call.body.tools).toBeUndefined();
  });

  it("omits temperature when undefined and forwards tools with tool_choice", async () => {
    const { calls } = mockFetch(() => streamingResponse(sseBody(["[DONE]"]), { status: 200 }));

    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    await collect(
      client.streamChat([], [{ type: "function" }], "sys", new AbortController().signal),
    );

    const sent = calls[0]!.body;
    expect(sent.temperature).toBeUndefined();
    expect(sent.model).toBe("gpt-4o");
    expect(sent.tools).toEqual([{ type: "function" }]);
    expect(sent.tool_choice).toBe("auto");
    expect(sent.parallel_tool_calls).toBe(true);
  });

  it("emits [DONE] as a stop done event", async () => {
    mockFetch(() => streamingResponse(sseBody(["[DONE]"]), { status: 200 }));
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([{ type: "done", stopReason: "stop" }]);
  });

  it("yields a reasoning event for a thinking model's reasoning_content", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({ choices: [{ delta: { reasoning_content: "Weighing it up" } }] }),
          JSON.stringify({ choices: [{ delta: { content: "Hi", reasoning_content: "…done" } }] }),
          JSON.stringify({ choices: [{ delta: { reasoning_content: "" } }] }),
          "[DONE]",
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "reasoning", content: "Weighing it up" },
      { type: "delta", content: "Hi" },
      { type: "reasoning", content: "…done" },
      { type: "done", stopReason: "stop" },
    ]);
  });

  it("accepts `reasoning` as the field name too", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({ choices: [{ delta: { reasoning: "OpenRouter spells it this way" } }] }),
          "[DONE]",
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "reasoning", content: "OpenRouter spells it this way" },
      { type: "done", stopReason: "stop" },
    ]);
  });

  it("emits pending tool_call_end before done on [DONE]", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "doThing" } }] },
              },
            ],
          }),
          "[DONE]",
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "tool_call_start", id: "call_1", name: "doThing" },
      { type: "tool_call_end", id: "call_1" },
      { type: "done", stopReason: "stop" },
    ]);
  });

  it("streams a tool call across fragments and ends on finish_reason tool_calls", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_a",
                      function: { name: "addElement", arguments: '{"tag"' },
                    },
                  ],
                },
              },
            ],
          }),
          JSON.stringify({
            choices: [
              { delta: { tool_calls: [{ index: 0, function: { arguments: ':"button"}' } }] } },
            ],
          }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "tool_call_start", id: "call_a", name: "addElement" },
      { type: "tool_call_delta", id: "call_a", args: '{"tag"' },
      { type: "tool_call_delta", id: "call_a", args: ':"button"}' },
      { type: "tool_call_end", id: "call_a" },
      { type: "done", stopReason: "tool_calls" },
    ]);
  });

  it("handles a tool call with no initial arguments and a missing name", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({
            choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: {} }] } }],
          }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "tool_call_start", id: "c1", name: "" },
      { type: "tool_call_end", id: "c1" },
      { type: "done", stopReason: "stop" },
    ]);
  });

  it("ignores an argument fragment that arrives before any tool_call_start", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({
            choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "orphan" } }] } }],
          }),
          "[DONE]",
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([{ type: "done", stopReason: "stop" }]);
  });

  it("maps finish_reason length to a length done event", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({ choices: [{ delta: { content: "x" } }] }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] }),
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "delta", content: "x" },
      { type: "done", stopReason: "length" },
    ]);
  });

  it("emits pending tool_call_end on finish_reason stop", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({
            choices: [{ delta: { tool_calls: [{ index: 0, id: "t9", function: { name: "n" } }] } }],
          }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "tool_call_start", id: "t9", name: "n" },
      { type: "tool_call_end", id: "t9" },
      { type: "done", stopReason: "stop" },
    ]);
  });

  it("skips unparseable data lines and lines without a data prefix", async () => {
    mockFetch(() =>
      streamingResponse(
        [
          "data: not-json\n\n",
          ": a comment line\n\n",
          "\n",
          `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`,
          "data: [DONE]\n\n",
        ].join(""),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "delta", content: "ok" },
      { type: "done", stopReason: "stop" },
    ]);
  });

  it("skips chunks with no choices and chunks whose choice has no delta", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({}),
          JSON.stringify({ choices: [] }),
          JSON.stringify({ choices: [{ finish_reason: null }] }),
          JSON.stringify({ choices: [{ delta: { content: "z" } }] }),
          "[DONE]",
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "delta", content: "z" },
      { type: "done", stopReason: "stop" },
    ]);
  });

  it("ends the stream truncated when the body closes with no finish_reason and no [DONE]", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({
            choices: [
              { delta: { tool_calls: [{ index: 0, id: "open", function: { name: "n" } }] } },
            ],
          }),
          JSON.stringify({ choices: [{ delta: { content: "tail" } }] }),
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "tool_call_start", id: "open", name: "n" },
      { type: "delta", content: "tail" },
      { type: "tool_call_end", id: "open" },
      { type: "done", stopReason: "stop", truncated: true },
    ]);
  });

  it("yields an error event for a non-ok response using the body text", async () => {
    mockFetch(() => streamingResponse("rate limited", { status: 429 }));
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "rate limited",
        code: "429",
        problem: problemDetails(problemTypeForStatus(429), "rate limited"),
      },
    ]);
  });

  it("falls back to statusText when a non-ok response has an empty body", async () => {
    mockFetch(() => new Response("", { status: 503, statusText: "Service Unavailable" }));
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "error",
      message: "Service Unavailable",
      code: "503",
    });
  });

  it("yields a network error event when fetch rejects with a non-abort error", async () => {
    mockFetch(() => Promise.reject(new Error("boom")));
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "Network error: boom",
        problem: problemDetails("upstreamFailure", "Network error: boom"),
      },
    ]);
  });

  it("yields a cancelled done event when fetch rejects with an AbortError", async () => {
    mockFetch(() => Promise.reject(abortError("aborted")));
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([{ type: "done", stopReason: "cancelled" }]);
  });

  it("yields an error event when the response has no body", async () => {
    mockFetch(() => new Response(null, { status: 200 }));
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "No response body from upstream",
        problem: problemDetails("upstreamFailure", "No response body from upstream"),
      },
    ]);
  });

  it("yields an error event when reading the non-ok body text throws", async () => {
    mockFetch(() => unreadableResponse(500, "Server Error"));
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "Server Error",
        code: "500",
        problem: problemDetails(problemTypeForStatus(500), "Server Error"),
      },
    ]);
  });

  it("yields a stream error event when reading the body throws mid-stream", async () => {
    mockFetch(() => failingReadResponse(new Error("reader exploded")));
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "Stream error: reader exploded",
        problem: problemDetails("upstreamFailure", "Stream error: reader exploded"),
      },
    ]);
  });

  it("yields a cancelled done event when reading the body throws an AbortError mid-stream", async () => {
    mockFetch(() => failingReadResponse(abortError("mid-stream abort")));
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([{ type: "done", stopReason: "cancelled" }]);
  });

  /* `include_usage` puts the count in a chunk of its own AFTER the finish chunk. Returning on the
     finish dropped it on every request, so the client never saw a real token count. */
  it("reads past the finish chunk and yields the usage count before done", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, id: "c1", function: { name: "f", arguments: "{}" } }],
                },
              },
            ],
          }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
          JSON.stringify({
            choices: [],
            usage: {
              prompt_tokens: 1200,
              completion_tokens: 40,
              prompt_tokens_details: { cached_tokens: 1024 },
              completion_tokens_details: { reasoning_tokens: 12 },
            },
          }),
          "[DONE]",
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "tool_call_start", id: "c1", name: "f" },
      { type: "tool_call_delta", id: "c1", args: "{}" },
      { type: "tool_call_end", id: "c1" },
      {
        type: "usage",
        inputTokens: 1200,
        outputTokens: 40,
        cachedInputTokens: 1024,
        reasoningTokens: 12,
      },
      { type: "done", stopReason: "tool_calls" },
    ]);
  });

  it("takes a count carried beside the finish, and omits the details it was not given", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({
            choices: [{ delta: { content: "hi" }, finish_reason: "length" }],
            usage: { prompt_tokens: 9 },
          }),
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "delta", content: "hi" },
      { type: "usage", inputTokens: 9, outputTokens: 0 },
      { type: "done", stopReason: "length" },
    ]);
  });

  it("sends no usage frame when the provider reports none, and ignores unknown finishes", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({
            choices: [{ delta: { content: "a" }, finish_reason: "content_filter" }],
          }),
          JSON.stringify({ choices: [{ finish_reason: "stop" }], usage: null }),
          "[DONE]",
        ]),
        { status: 200 },
      ),
    );
    const client = createOpenAIStreamingClient({ baseUrl: "https://x", apiKey: "k" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "delta", content: "a" },
      { type: "done", stopReason: "stop" },
    ]);
  });
});

describe("createOpenAIStreamingClient: prompt-cache hints", () => {
  const DONE = sseBody(["[DONE]"]);

  /** The headers and parsed body of the one request a client with `sessionAffinity` sends. */
  async function sent(baseUrl: string, sessionAffinity?: string) {
    const { calls } = mockFetch(() => streamingResponse(DONE, { status: 200 }));
    const client = createOpenAIStreamingClient({ apiKey: "k", baseUrl, sessionAffinity });
    await collect(client.streamChat([], [], "", new AbortController().signal));
    const { body, headers } = calls[0]!;
    return { body, headers };
  }

  it("puts the affinity in prompt_cache_key for OpenAI, after the fixed headers", async () => {
    const { body, headers } = await sent("https://api.openai.com/v1", "aff-1");
    expect(body.prompt_cache_key).toBe("aff-1");
    expect(headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer k" });
  });

  it("puts the affinity in x-session-affinity for Workers AI, and leaves the body alone", async () => {
    const { body, headers } = await sent(
      "https://api.cloudflare.com/client/v4/accounts/acc/ai/v1",
      "aff-2",
    );
    expect(headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer k",
      "x-session-affinity": "aff-2",
    });
    expect("prompt_cache_key" in body).toBe(false);
  });

  it("sends neither to any other host, nor without an affinity", async () => {
    for (const [baseUrl, affinity] of [
      ["https://openrouter.ai/api/v1", "aff-3"],
      ["https://api.openai.com/v1", undefined],
    ] as const) {
      const { body, headers } = await sent(baseUrl, affinity);
      expect(Object.keys(headers).toSorted()).toEqual(["Authorization", "Content-Type"]);
      expect("prompt_cache_key" in body).toBe(false);
    }
  });
});

describe("usageEventFromOpenAI", () => {
  it("returns null when there is no prompt count to report", () => {
    expect(usageEventFromOpenAI(null)).toBeNull();
    expect(usageEventFromOpenAI()).toBeNull();
    expect(usageEventFromOpenAI({ completion_tokens: 3 })).toBeNull();
  });

  it("keeps detail figures only when they are numbers", () => {
    expect(
      usageEventFromOpenAI({
        prompt_tokens: 5,
        completion_tokens: 2,
        prompt_tokens_details: null,
        completion_tokens_details: {},
      }),
    ).toEqual({ type: "usage", inputTokens: 5, outputTokens: 2 });
  });
});

// ─── Anthropic client ───────────────────────────────────────────────────────

describe("createAnthropicStreamingClient", () => {
  /* A signpost: Claude is reached directly through `@jxsuite/ai/providers` (specs/ai.md §2.6).
     Its one frame carries a problem like every other error frame (§2). */
  it("answers one error frame that says where the direct path is, and reaches nothing", async () => {
    const record = mockFetch(() => new Response(""));
    const client = createAnthropicStreamingClient({
      baseUrl: "https://api.anthropic.com",
      apiKey: "k",
    });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    const message =
      "This client does not reach Anthropic directly. Use createAnthropicProvider from " +
      "@jxsuite/ai/providers, or send through a backend whose chat route serves the anthropic family.";
    expect(events).toEqual([
      {
        type: "error",
        message,
        code: "NOT_IMPLEMENTED",
        problem: problemDetails("capabilityUnavailable", message),
      },
    ]);
    expect(client.streamTurn).toBeUndefined();
    expect(record.calls).toHaveLength(0);
  });
});

// ─── Proxy client ───────────────────────────────────────────────────────────

describe("createProxyStreamingClient", () => {
  it("forwards already-normalized delta and done events and stops at done", async () => {
    const { calls } = mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({ type: "delta", content: "a" }),
          JSON.stringify({ type: "delta", content: "b" }),
          JSON.stringify({ type: "done", stopReason: "stop" }),
          JSON.stringify({ type: "delta", content: "after-done-ignored" }),
        ]),
        { status: 200 },
      ),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(
      client.streamChat([{ role: "user", content: "hi" }], [], "sys", new AbortController().signal),
    );
    expect(events).toEqual([
      { type: "delta", content: "a" },
      { type: "delta", content: "b" },
      { type: "done", stopReason: "stop" },
    ]);

    const call = calls[0]!;
    expect(call.url).toBe("https://proxy/chat");
    expect(call.body.model).toBe("gpt-4o");
    expect(call.body.systemPrompt).toBe("sys");
    expect(call.headers["X-Api-Key"]).toBeUndefined();
    expect(call.headers["X-Api-Base-URL"]).toBeUndefined();
  });

  /* A platform may resolve the URL over IPC (desktop). A function is called inside the first
     stream, after the caller has handed over its turn's signal, so a Stop during that wait ends the
     stream before anything is sent. */
  it("resolves a lazy chatUrl once, inside the first stream, and reuses it", async () => {
    const { calls } = mockFetch(() =>
      streamingResponse(sseBody([JSON.stringify({ type: "done", stopReason: "stop" })]), {
        status: 200,
      }),
    );
    let asked = 0;
    const client = createProxyStreamingClient({
      chatUrl: () => {
        asked += 1;
        return Promise.resolve("https://proxy/lazy");
      },
    });
    expect(asked).toBe(0);
    await collect(client.streamChat([], [], "", new AbortController().signal));
    await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(asked).toBe(1);
    expect(calls.map((call) => call.url)).toEqual(["https://proxy/lazy", "https://proxy/lazy"]);
  });

  it("a stream stopped while the URL resolves ends cancelled and sends nothing", async () => {
    const { calls } = mockFetch(() => streamingResponse(sseBody([]), { status: 200 }));
    const controller = new AbortController();
    const client = createProxyStreamingClient({
      chatUrl: () => {
        controller.abort();
        return "https://proxy/chat";
      },
    });
    const events = await collect(client.streamChat([], [], "", controller.signal));
    expect(events).toEqual([{ type: "done", stopReason: "cancelled" }]);
    expect(calls).toEqual([]);
  });

  it("a chatUrl that rejects after the stream was stopped ends it cancelled", async () => {
    mockFetch(() => streamingResponse(sseBody([]), { status: 200 }));
    const controller = new AbortController();
    const client = createProxyStreamingClient({
      chatUrl: () => {
        controller.abort();
        return Promise.reject(new Error("no platform"));
      },
    });
    const events = await collect(client.streamChat([], [], "", controller.signal));
    expect(events).toEqual([{ type: "done", stopReason: "cancelled" }]);
  });

  it("a chatUrl that rejects rejects the stream", async () => {
    mockFetch(() => streamingResponse(sseBody([]), { status: 200 }));
    const client = createProxyStreamingClient({
      chatUrl: () => Promise.reject(new Error("no platform")),
    });
    const stream = collect(client.streamChat([], [], "", new AbortController().signal));
    const outcome = await stream.then(
      () => "resolved",
      (error: Error) => error.message,
    );
    expect(outcome).toBe("no platform");
  });

  it("forwards tool-call lifecycle events", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({ type: "tool_call_start", id: "t1", name: "doThing" }),
          JSON.stringify({ type: "tool_call_delta", id: "t1", args: "{}" }),
          JSON.stringify({ type: "tool_call_end", id: "t1" }),
          JSON.stringify({ type: "done", stopReason: "tool_calls" }),
        ]),
        { status: 200 },
      ),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "tool_call_start", id: "t1", name: "doThing" },
      { type: "tool_call_delta", id: "t1", args: "{}" },
      { type: "tool_call_end", id: "t1" },
      { type: "done", stopReason: "tool_calls" },
    ]);
  });

  it("sends X-Api-Key and X-Api-Base-URL headers when configured", async () => {
    const { calls } = mockFetch(() =>
      streamingResponse(sseBody([JSON.stringify({ type: "done", stopReason: "stop" })]), {
        status: 200,
      }),
    );
    const client = createProxyStreamingClient({
      chatUrl: "https://proxy/chat",
      model: "gpt-5",
      apiKey: "secret",
      baseUrl: "https://local/v1",
    });
    await collect(client.streamChat([], [], "", new AbortController().signal));
    const { body, headers } = calls[0]!;
    expect(headers["X-Api-Key"]).toBe("secret");
    expect(headers["X-Api-Base-URL"]).toBe("https://local/v1");
    expect(body.model).toBe("gpt-5");
    expect(headers["X-Api-Provider"]).toBeUndefined();
  });

  /* A backend that predates the header forwards every key to an OpenAI-compatible endpoint, so the
     default family says nothing and the request stays the one such a backend has always read. */
  it.each<[ProxyStreamingClientOptions["provider"], string | undefined]>([
    ["anthropic", "anthropic"],
    ["openai-compat", undefined],
    [undefined, undefined],
  ])("sends X-Api-Provider for provider %p as %p", async (provider, expected) => {
    const { calls } = mockFetch(() =>
      streamingResponse(sseBody([JSON.stringify({ type: "done", stopReason: "stop" })]), {
        status: 200,
      }),
    );
    const client = createProxyStreamingClient({
      apiKey: "sk-ant",
      chatUrl: "https://proxy/chat",
      provider,
    });
    await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(calls[0]!.headers[AI_PROVIDER_HEADER]).toBe(expected);
  });

  /* The raw id goes to the client's own backend, which hashes it before any provider sees it, so the
     proxy client sends it as a header and never as a body member a backend might forward as-is. */
  it("sends X-Jx-Ai-Session only when a sessionId is set", async () => {
    const { calls } = mockFetch(() =>
      streamingResponse(sseBody([JSON.stringify({ type: "done", stopReason: "stop" })]), {
        status: 200,
      }),
    );
    const withSession = createProxyStreamingClient({
      chatUrl: "https://proxy/chat",
      sessionId: "s_1_abc",
    });
    await collect(withSession.streamChat([], [], "", new AbortController().signal));
    const without = createProxyStreamingClient({ chatUrl: "https://proxy/chat", sessionId: "" });
    await collect(without.streamChat([], [], "", new AbortController().signal));

    const [first, second] = calls;
    expect(first!.headers[AI_SESSION_HEADER]).toBe("s_1_abc");
    expect(Object.keys(first!.body).toSorted()).toEqual([
      "messages",
      "model",
      "systemPrompt",
      "tools",
    ]);
    expect(AI_SESSION_HEADER in second!.headers).toBe(false);
  });

  it("stops and forwards an upstream error event", async () => {
    mockFetch(() =>
      streamingResponse(
        sseBody([
          JSON.stringify({ type: "error", message: "upstream failed", code: "500" }),
          JSON.stringify({ type: "delta", content: "never" }),
        ]),
        { status: 200 },
      ),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([{ type: "error", message: "upstream failed", code: "500" }]);
  });

  it("skips unparseable lines and lines without a data prefix", async () => {
    mockFetch(() =>
      streamingResponse(
        [
          "data: {bad json\n\n",
          "event: ping\n\n",
          `data: ${JSON.stringify({ type: "delta", content: "good" })}\n\n`,
          `data: ${JSON.stringify({ type: "done", stopReason: "stop" })}\n\n`,
        ].join(""),
        { status: 200 },
      ),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "delta", content: "good" },
      { type: "done", stopReason: "stop" },
    ]);
  });

  it("ends without a done event when the body simply closes", async () => {
    mockFetch(() =>
      streamingResponse(sseBody([JSON.stringify({ type: "delta", content: "lonely" })]), {
        status: 200,
      }),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([{ type: "delta", content: "lonely" }]);
  });

  it("extracts a clean message from a flat { error } JSON body on non-ok", async () => {
    mockFetch(() =>
      streamingResponse(JSON.stringify({ error: "quota exceeded" }), { status: 402 }),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "quota exceeded",
        code: "402",
        problem: problemDetails(problemTypeForStatus(402), "quota exceeded"),
      },
    ]);
  });

  it("extracts message from a nested { error: { message } } JSON body on non-ok", async () => {
    mockFetch(() =>
      streamingResponse(JSON.stringify({ error: { message: "bad request detail" } }), {
        status: 400,
      }),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "bad request detail",
        code: "400",
        problem: problemDetails(problemTypeForStatus(400), "bad request detail"),
      },
    ]);
  });

  it("prefers a non-ok body's machine code over the HTTP status", async () => {
    /* `code` was `String(response.status)` unconditionally, so a proxy answering 401
       `{ code: "cf_reconnect_required" }` reached the client as `"401"` — indistinguishable from a
       bad BYOK key, and the one reading that would have put a Reconnect button on screen was
       thrown away at the only place it ever arrived. */
    mockFetch(() =>
      streamingResponse(
        JSON.stringify({ error: "Reconnect Cloudflare.", code: "cf_reconnect_required" }),
        { status: 401 },
      ),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "Reconnect Cloudflare.",
        code: "cf_reconnect_required",
        problem: problemDetails("unauthorized", "Reconnect Cloudflare."),
      },
    ]);
  });

  it("carries a refusal that is already a problem document as the frame's problem", async () => {
    const problem = {
      ...problemDetails("wireUnsupported", "This backend speaks wire 1."),
      supported: [1],
    };
    mockFetch(() => streamingResponse(JSON.stringify(problem), { status: 400 }));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "error", message: "This backend speaks wire 1.", code: "400", problem },
    ]);
  });

  it("extracts a message from an array-shaped { errors: [...] } body (Cloudflare's own shape)", async () => {
    mockFetch(() =>
      streamingResponse(
        JSON.stringify({
          errors: [{ code: 7000, message: "No route for that URI" }],
          messages: [],
          result: null,
          success: false,
        }),
        { status: 404 },
      ),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "No route for that URI",
        code: "404",
        problem: problemDetails(problemTypeForStatus(404), "No route for that URI"),
      },
    ]);
  });

  it("shows a truthy non-string error message as text", async () => {
    mockFetch(() =>
      streamingResponse(
        JSON.stringify({ error: { message: 42 }, errors: [{ message: "from errors" }] }),
        { status: 500 },
      ),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "42",
        code: "500",
        problem: problemDetails(problemTypeForStatus(500), "42"),
      },
    ]);
  });

  it("shows a truthy non-string errors entry message as text", async () => {
    mockFetch(() =>
      streamingResponse(JSON.stringify({ errors: [{ message: true }] }), { status: 500 }),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "true",
        code: "500",
        problem: problemDetails(problemTypeForStatus(500), "true"),
      },
    ]);
  });

  it("falls back to the status when the body's code is absent or empty", async () => {
    // An empty string is not a code — it must not shadow the status a reader can still act on.
    mockFetch(() =>
      streamingResponse(JSON.stringify({ error: "no reason given", code: "" }), { status: 403 }),
    );
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "no reason given",
        code: "403",
        problem: problemDetails(problemTypeForStatus(403), "no reason given"),
      },
    ]);
  });

  it("uses the raw body when a non-ok body is not JSON", async () => {
    mockFetch(() => streamingResponse("plain text failure", { status: 500 }));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "plain text failure",
        code: "500",
        problem: problemDetails(problemTypeForStatus(500), "plain text failure"),
      },
    ]);
  });

  it("uses the raw body when JSON error has no usable message field", async () => {
    mockFetch(() => streamingResponse(JSON.stringify({ error: { type: "x" } }), { status: 500 }));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events[0]).toMatchObject({
      type: "error",
      message: JSON.stringify({ error: { type: "x" } }),
      code: "500",
    });
  });

  it("falls back to statusText on a non-ok empty body", async () => {
    mockFetch(() => new Response("", { status: 502, statusText: "Bad Gateway" }));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "Bad Gateway",
        code: "502",
        problem: problemDetails(problemTypeForStatus(502), "Bad Gateway"),
      },
    ]);
  });

  it("yields an error event when reading the non-ok body text throws", async () => {
    mockFetch(() => unreadableResponse(504, "Gateway Timeout"));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "Gateway Timeout",
        code: "504",
        problem: problemDetails(problemTypeForStatus(504), "Gateway Timeout"),
      },
    ]);
  });

  it("yields a network error event when fetch rejects with a non-abort error", async () => {
    mockFetch(() => Promise.reject(new Error("dns fail")));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "Network error: dns fail",
        problem: problemDetails("upstreamFailure", "Network error: dns fail"),
      },
    ]);
  });

  it("yields a cancelled done event when fetch rejects with an AbortError", async () => {
    mockFetch(() => Promise.reject(abortError("aborted")));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([{ type: "done", stopReason: "cancelled" }]);
  });

  it("yields an error event when the response has no body", async () => {
    mockFetch(() => new Response(null, { status: 200 }));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "No response body",
        problem: problemDetails("upstreamFailure", "No response body"),
      },
    ]);
  });

  it("yields a stream error event when reading the body throws mid-stream", async () => {
    mockFetch(() => failingReadResponse(new Error("proxy reader exploded")));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "Stream error: proxy reader exploded",
        problem: problemDetails("upstreamFailure", "Stream error: proxy reader exploded"),
      },
    ]);
  });

  it("yields a cancelled done event when reading the body throws an AbortError mid-stream", async () => {
    mockFetch(() => failingReadResponse(abortError("proxy abort")));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat" });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([{ type: "done", stopReason: "cancelled" }]);
  });
});

// ─── Wire version 2 (specs/ai.md §2.7) ───────────────────────────────────────

describe("negotiateWire", () => {
  it.each<[string, { wire?: readonly number[] } | null, 1 | 2]>([
    ["no probe at all", null, 1],
    ["a probe that predates the member", {}, 1],
    ["a probe that lists version 1 alone", { wire: [1] }, 1],
    ["a probe that lists version 2", { wire: [1, 2] }, 2],
    ["a probe that lists only versions this client does not speak", { wire: [3] }, 1],
  ])("%s speaks version %d", (_label, probe, wire) => {
    expect(negotiateWire(probe)).toBe(wire);
  });
});

describe("createProxyStreamingClient on wire version 2", () => {
  const REQUEST = {
    messages: [
      { blocks: [{ text: "Hi", type: "text" as const }], role: "user" as const },
      { blocks: [], role: "assistant" as const },
    ],
    system: [{ text: "Be " }, { text: "brief." }],
    tools: [{ description: "d", inputSchema: { type: "object" as const }, name: "probe" }],
  };
  const V2_FRAMES = sseBody([
    JSON.stringify({ family: "openai-compat", model: "m", type: "stream_start", wire: 2 }),
    JSON.stringify({ type: "delta", content: "Hello" }),
    JSON.stringify({ type: "done", stopReason: "stop" }),
  ]);

  it("a version 1 client offers no streamTurn", () => {
    expect(
      createProxyStreamingClient({ chatUrl: "https://proxy/chat" }).streamTurn,
    ).toBeUndefined();
    expect(
      createProxyStreamingClient({ chatUrl: "https://proxy/chat", wire: 1 }).streamTurn,
    ).toBeUndefined();
  });

  it("sends the neutral conversation with the wire header, and relays every frame", async () => {
    const record = mockFetch(() => streamingResponse(V2_FRAMES, { status: 200 }));
    const client = createProxyStreamingClient({
      chatUrl: "https://proxy/chat",
      model: "m",
      wire: 2,
    });
    const events = await collect(client.streamTurn!(REQUEST, new AbortController().signal));
    expect(events).toEqual([
      { family: "openai-compat", model: "m", type: "stream_start", wire: 2 },
      { type: "delta", content: "Hello" },
      { type: "done", stopReason: "stop" },
    ]);
    expect(record.calls).toHaveLength(1);
    expect(record.calls[0]!.headers[WIRE_HEADER]).toBe("2");
    expect(record.calls[0]!.body).toEqual({ model: "m", wire: 2, ...REQUEST });
  });

  it("falls back to version 1 once, for good, when the backend refuses version 2", async () => {
    const refusal = problemDetails("wireUnsupported", "This backend accepts chat wire version 1.", {
      supported: [1],
    });
    const record = mockFetch((_url, init) =>
      String(init.body).includes('"wire":2')
        ? Response.json(refusal, { status: 400 })
        : streamingResponse(
            sseBody([
              JSON.stringify({ type: "delta", content: "Hello" }),
              JSON.stringify({ type: "done", stopReason: "stop" }),
            ]),
            { status: 200 },
          ),
    );
    const client = createProxyStreamingClient({
      chatUrl: "https://proxy/chat",
      model: "m",
      wire: 2,
    });
    const first = await collect(client.streamTurn!(REQUEST, new AbortController().signal));
    // The refusal is not shown: the turn carries on, on the wire the backend does accept.
    expect(first).toEqual([
      { type: "delta", content: "Hello" },
      { type: "done", stopReason: "stop" },
    ]);
    expect(record.calls).toHaveLength(2);
    // The retry is the version 1 body of the same request: the empty assistant turn is not sent.
    expect(record.calls[1]!.headers[WIRE_HEADER]).toBeUndefined();
    expect(record.calls[1]!.body).toEqual({
      messages: [{ content: "Hi", role: "user" }],
      model: "m",
      systemPrompt: "Be brief.",
      tools: [
        {
          function: { description: "d", name: "probe", parameters: { type: "object" } },
          type: "function",
        },
      ],
    });

    // The next round does not ask again.
    await collect(client.streamTurn!(REQUEST, new AbortController().signal));
    expect(record.calls).toHaveLength(3);
    expect(record.calls[2]!.body.wire).toBeUndefined();
  });

  it("shows any other refusal of a version 2 request as the error it is", async () => {
    const record = mockFetch(() => Response.json({ error: "No key" }, { status: 401 }));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat", wire: 2 });
    const events = await collect(client.streamTurn!(REQUEST, new AbortController().signal));
    expect(events).toEqual([
      {
        type: "error",
        message: "No key",
        code: "401",
        problem: problemDetails("unauthorized", "No key"),
      },
    ]);
    expect(record.calls).toHaveLength(1);
  });

  it("a version 1 round relays only the frames version 1 has", async () => {
    mockFetch(() => streamingResponse(V2_FRAMES, { status: 200 }));
    const client = createProxyStreamingClient({ chatUrl: "https://proxy/chat", wire: 2 });
    const events = await collect(client.streamChat([], [], "", new AbortController().signal));
    expect(events).toEqual([
      { type: "delta", content: "Hello" },
      { type: "done", stopReason: "stop" },
    ]);
  });

  it("names the three frame types version 2 adds beside the eight it keeps", () => {
    expect(WIRE_EVENT_TYPES).toEqual({
      ...STREAM_EVENT_TYPES,
      REASONING_REDACTED: "reasoning_redacted",
      REASONING_SIGNATURE: "reasoning_signature",
      STREAM_START: "stream_start",
    });
  });
});

describe("createProxyStreamingClient: a stopped reply", () => {
  it("leaves no unhandled rejection behind an aborted body", async () => {
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) {
          controller.enqueue(new TextEncoder().encode(": open\n\n"));
        } else {
          controller.error(new DOMException("The connection was closed.", "AbortError"));
        }
      },
    });
    mockFetch(() => Promise.resolve(new Response(body, { status: 200 })));
    const client = createProxyStreamingClient({ chatUrl: "http://proxy.invalid/chat", model: "m" });
    const frames: StreamEvent[] = [];
    for await (const frame of client.streamChat([], [], "", new AbortController().signal)) {
      frames.push(frame);
    }
    await Bun.sleep(0);
    expect(frames.at(-1)).toEqual({ stopReason: "cancelled", type: "done" });
  });
});
