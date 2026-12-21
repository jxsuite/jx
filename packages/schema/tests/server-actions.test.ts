import { describe, expect, test } from "bun:test";
import { publishAction, serverActions } from "../src/server-actions.ts";

describe("server actions", () => {
  test("a published action runs from another mount's view of the context", async () => {
    const ctx = {};
    const ran: unknown[] = [];
    publishAction(ctx, "project.json#/state/confirm", async (args, env) => {
      ran.push(args, env.KEY);
    });
    const actions = serverActions(ctx);
    expect(Object.keys(actions)).toEqual(["project.json#/state/confirm"]);
    await actions["project.json#/state/confirm"]?.({ orderId: "O1" }, { KEY: "k" });
    expect(ran).toEqual([{ orderId: "O1" }, "k"]);
  });

  test("a context starts with none, and a later publish replaces an earlier one", async () => {
    const ctx = {};
    expect(serverActions(ctx)).toEqual({});
    const ran: string[] = [];
    publishAction(ctx, "k", async () => {
      ran.push("first");
    });
    publishAction(ctx, "k", async () => {
      ran.push("second");
    });
    await serverActions(ctx).k?.({}, {});
    expect(ran).toEqual(["second"]);
  });
});
