import { afterAll, expect, test } from "bun:test";
import { StoreError, bodyOf, sendRequest } from "../src/kit.ts";

let answers: (() => Response | Promise<Response>)[] = [];
let asked = 0;
const server = Bun.serve({
  fetch: () => {
    asked += 1;
    return answers.shift()?.() ?? new Response("done");
  },
  port: 0,
});
afterAll(async () => {
  await server.stop(true);
});

const url = `http://localhost:${server.port}/x`;
const send = (options = {}, target = url) =>
  sendRequest("media", () => ({ headers: {}, method: "GET", url: target }), {
    delayMs: 1,
    ...options,
  });
const plan = (...next: (() => Response | Promise<Response>)[]) => {
  answers = next;
  asked = 0;
};
const status =
  (code: number, headers: Record<string, string> = {}) =>
  () =>
    new Response(null, { headers, status: code });
const refusal = async (action: Promise<Response>) => {
  try {
    await action;
  } catch (error) {
    return error instanceof StoreError ? error : null;
  }
  return null;
};

test("a busy or failing service is asked three times, then its answer is given", async () => {
  plan(status(503), status(429, { "retry-after": "0.001" }));
  const done = await send();
  expect(await done.text()).toBe("done");
  expect(asked).toBe(3);
  plan(status(500), status(500), status(500));
  const failed = await send();
  expect(failed.status).toBe(500);
  expect(asked).toBe(3);
});

test("a service that says it is busy in its own way is asked again", async () => {
  const busy = (response: Response) => Promise.resolve(response.status === 403);
  plan(status(403), status(403));
  const done = await send({ busy });
  expect(await done.text()).toBe("done");
  plan(status(404));
  const refused = await send({ busy });
  expect(refused.status).toBe(404);
});

test("a refusal, and a request that must not repeat, are asked once", async () => {
  plan(status(403));
  const refused = await send();
  expect(refused.status).toBe(403);
  plan(status(503));
  const single = await send({ retry: false });
  expect(single.status).toBe(503);
  expect(asked).toBe(1);
});

test("a redirect is not followed, and says where the service answers", async () => {
  plan(status(301, { location: "https://elsewhere.example/x?token=1" }));
  const error = await refusal(send());
  expect(error?.code).toBe("config");
  expect(error?.message).toContain("to https://elsewhere.example,");
  expect(asked).toBe(1);
  plan(status(301));
  const bare = await refusal(send());
  expect(bare?.message).toContain("answers with a redirect, and");
});

test("a redirect the caller reads is its answer", async () => {
  const redirect = ({ pathname }: URL) => pathname === "/x/";
  plan(status(301, { location: "/x/" }), status(301, { location: "/y/" }));
  const folder = await send({ redirect });
  expect(folder.status).toBe(301);
  const elsewhere = await refusal(send({ redirect }));
  expect(elsewhere?.code).toBe("config");
});

test("a service with no room left is not asked again", async () => {
  plan(status(507));
  const full = await send();
  expect(full.status).toBe(507);
  expect(asked).toBe(1);
});

test("a service that cannot be reached is named", async () => {
  const error = await refusal(send({}, "http://localhost:1/x"));
  expect(error?.code).toBe("unavailable");
  expect(error?.message).toContain('Store "media": localhost:1 could not be reached');
});

test("a service that does not answer in time is not waited for", async () => {
  plan(() => new Promise(() => {}));
  const error = await refusal(send({ answerMs: 20, retry: false }));
  expect(error?.message).toContain("no answer in 0.02 seconds");
});

test("a request with a body has a time limit only when it is given one", async () => {
  const body = new Blob(["x"]);
  const slow = () => new Promise<Response>(() => {});
  plan(slow);
  const asking = sendRequest("media", () => ({ body, headers: {}, method: "POST", url }), {
    answerMs: 20,
    retry: false,
  });
  const error = await refusal(asking);
  expect(error?.message).toContain("no answer in 0.02 seconds");
});

test("an upload is sent whole, and an answer with no body is no bytes", async () => {
  plan(status(204));
  const body = new Blob(["x"]);
  const response = await sendRequest("media", () => ({ body, headers: {}, method: "PUT", url }));
  expect(await new Response(bodyOf(response)).text()).toBe("");
});
