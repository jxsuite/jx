/**
 * State actions (specs/extensions.md §10): whether the backend runs them, and the one line the Data
 * panel says about what a mount answered.
 */
import { installMockPlatform, resetStudioState } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import { describeAnswer, runStateAction, stateActionAvailable } from "../src/services/state-action";

beforeEach(() => {
  resetStudioState();
});

describe("describeAnswer", () => {
  test("a refusal is said in the mount's words, or by its status", () => {
    expect(describeAnswer({ body: { error: "No such entry" }, status: 404 })).toBe("No such entry");
    expect(describeAnswer({ body: null, status: 500 })).toBe("Failed (status 500)");
    expect(describeAnswer({ body: "x", status: 0 })).toBe("Failed (status 0)");
  });

  test("a success is the mount's message, or done", () => {
    expect(describeAnswer({ body: { message: "Sent", ok: true }, status: 200 })).toBe("Sent");
    expect(describeAnswer({ body: { ok: true }, status: 200 })).toBe("Done");
  });
});

describe("runStateAction", () => {
  test("runs through the platform and says what came of it", async () => {
    const asked: string[][] = [];
    installMockPlatform({
      stateAction: async (post, entry) => {
        asked.push([post, entry]);
        return { body: { message: "Sent" }, status: 200 };
      },
    });
    expect(stateActionAvailable()).toBe(true);
    expect(await runStateAction("/_jx/email/send", "pages/a.json#/state/b")).toBe("Sent");
    expect(asked).toEqual([["/_jx/email/send", "pages/a.json#/state/b"]]);
  });

  test("a backend that cannot be reached is said, not thrown", async () => {
    installMockPlatform({
      stateAction: async () => {
        throw new Error("offline");
      },
    });
    expect(await runStateAction("/_jx/email/send", "k")).toBe("offline");
  });

  test("a backend without mounts runs nothing", async () => {
    installMockPlatform();
    expect(stateActionAvailable()).toBe(false);
    expect(await runStateAction("/_jx/email/send", "k")).toBe("This backend runs no actions");
  });

  test("before a platform is registered, there is nothing to run", async () => {
    const registered = globalThis.__jxPlatform;
    globalThis.__jxPlatform = undefined;
    try {
      expect(stateActionAvailable()).toBe(false);
    } finally {
      globalThis.__jxPlatform = registered;
    }
  });
});
