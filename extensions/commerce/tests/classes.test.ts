import { describe, expect, mock, test } from "bun:test";
import type { JsonObject } from "@jxsuite/schema/types";
import { CHECKOUT_PATH, Checkout } from "../src/Checkout.class.jxn";
import { CommerceConnection } from "../src/CommerceConnection.class.jxn";

const entry = { connection: { $ref: "#/state/shop" }, items: [{ product: "${args.product}" }] };
const context = { key: "buy", root: "/site", route: { sourcePath: "/site/pages/shop.json" } };

/** The parts of an element the lowered handler reads. */
interface Clicked {
  dataset?: Record<string, string>;
  dispatchEvent?: (event: CustomEvent) => void;
  form?: null;
  tagName?: string;
}

/** The parts of an event the lowered handler reads. */
interface Fired {
  currentTarget?: Clicked;
  target?: Clicked;
  preventDefault?: () => void;
}

/** Run a lowered handler's body against stand-ins for the page's globals. */
function lowered() {
  const def = Checkout.lower(entry, context);
  // SAFETY: the body is the handler source this module generated, run here as the page would.
  return new Function("event", String(def.body)) as (event: Fired) => Promise<JsonObject>;
}

describe("Checkout.lower", () => {
  test("compiles into a click handler naming the entry and the checkout route", () => {
    const def = Checkout.lower(entry, context);
    expect(def).toMatchObject({ $prototype: "Function", parameters: ["event"], timing: "client" });
    const body = String(def.body);
    expect(body).toContain(JSON.stringify(CHECKOUT_PATH));
    expect(body).toContain('"pages/shop.json#/state/buy"');
  });

  test("refuses a checkout the mount would refuse, and a context with no key", () => {
    expect(() => Checkout.lower({ items: [] }, context)).toThrow("connection must point at");
    expect(() => Checkout.lower(entry)).toThrow("did not say which document");
  });

  test("the handler posts the element's fields and follows a redirect", async () => {
    const assign = mock((_url: string) => {});
    const sent: unknown[] = [];
    const fetched = mock(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ kind: "redirect", url: "https://pay.example/s/1" });
    });
    Object.assign(globalThis, { fetch: fetched, location: { assign } });
    const target = { dataset: { product: "coop" }, tagName: "BUTTON" };
    await lowered()({ currentTarget: target, preventDefault: () => {} });
    expect(fetched.mock.calls[0]?.[0]).toBe(CHECKOUT_PATH);
    expect(sent).toEqual([{ args: { product: "coop" }, entry: "pages/shop.json#/state/buy" }]);
    expect(assign.mock.calls[0]?.[0]).toBe("https://pay.example/s/1");
  });

  test("the handler posts the form a form-post provider asks for", async () => {
    const appended: { name: string; type: string; value: string }[] = [];
    const submit = mock(() => {});
    const made = (tag: string) =>
      tag === "form"
        ? {
            action: "",
            appendChild: (input: { name: string; type: string; value: string }) =>
              appended.push(input),
            method: "",
            submit,
          }
        : { name: "", type: "", value: "" };
    Object.assign(globalThis, {
      document: { body: { appendChild: () => {} }, createElement: made },
      fetch: async () =>
        Response.json({
          action: "https://pay.example/form",
          fields: { token: "t1" },
          kind: "form-post",
        }),
    });
    await lowered()({ target: { tagName: "FORM" } });
    expect(appended).toEqual([{ name: "token", type: "hidden", value: "t1" }]);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  test("the handler announces a refusal on the element", async () => {
    const dispatched: CustomEvent[] = [];
    Object.assign(globalThis, {
      fetch: async () => new Response("down", { status: 503 }),
    });
    const target = {
      dispatchEvent: (event: CustomEvent) => {
        dispatched.push(event);
      },
      form: null,
      tagName: "BUTTON",
    };
    expect(await lowered()({ target })).toMatchObject({ ok: false, status: 503 });
    expect(dispatched[0]?.type).toBe("jx-checkout-failed");
    expect(await lowered()({})).toMatchObject({ status: 503 });
  });

  test("in Studio's canvas the value opens nothing and says why", () => {
    const target = new EventTarget();
    const failed: unknown[] = [];
    target.addEventListener("jx-checkout-failed", (event) => {
      failed.push(event instanceof CustomEvent ? event.detail : null);
    });
    target.addEventListener("click", (event) => new Checkout(entry).value(event));
    target.dispatchEvent(new Event("click", { cancelable: true }));
    expect(failed).toEqual([
      { error: "Checkout runs on a built or served page", ok: false, status: 0 },
    ]);
    new Checkout(entry).value();
  });
});

describe("CommerceConnection.lower", () => {
  test("compiles away to an empty value, refusing a connection the mount could not use", () => {
    expect(CommerceConnection.lower({ credentials: {}, provider: "stripe" })).toEqual({
      default: null,
    });
    expect(() => CommerceConnection.lower({})).toThrow("provider must name");
    expect(new CommerceConnection({}).value).toBeNull();
  });
});
