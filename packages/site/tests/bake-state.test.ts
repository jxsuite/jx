/**
 * Baking a composed page's build-time class entries on the host's side.
 *
 * The contract is the build's: which entries have a build-time value, in which order they resolve,
 * and what each one sees. A host that disagreed with the compiler about any of the three would
 * preview a different page from the one it publishes.
 */
import { describe, expect, test } from "bun:test";
import { isJsonObject } from "@jxsuite/schema/guards";
import { bakeComposedState, bakesAtCompose } from "../src/bake-state.ts";
import type { EntryContext, EntryResolver } from "../src/bake-state.ts";
import type { ComposedPage } from "../src/compose.ts";
import type { JxDocument, JxPrototypeDef } from "@jxsuite/schema/types";

function page(state?: JxDocument["state"], locale?: string): ComposedPage {
  return {
    dir: "ltr",
    doc: state === undefined ? { tagName: "main" } : { state, tagName: "main" },
    head: [],
    lang: locale ?? "en",
    ...(locale !== undefined && { locale }),
    route: {
      _pathParams: { slug: "hello" },
      sourcePath: "pages/stories/[slug].json",
      urlPattern: "/stories/hello",
    },
  };
}

describe("bakesAtCompose", () => {
  test("an external class at compiler timing, or with none, has a build-time value", () => {
    expect(bakesAtCompose({ $prototype: "ContentEntry", timing: "compiler" })).toBe(true);
    expect(bakesAtCompose({ $prototype: "ContentCollection" })).toBe(true);
  });

  test("a client- or server-timed class is the runtime's or the server's, not the composer's", () => {
    expect(bakesAtCompose({ $prototype: "ContentEntry", timing: "client" })).toBe(false);
    expect(bakesAtCompose({ $prototype: "ContentEntry", timing: "server" })).toBe(false);
  });

  test("a built-in is never a class to construct, whatever its timing", () => {
    expect(bakesAtCompose({ $prototype: "Request", timing: "compiler", url: "/x" })).toBe(false);
    expect(bakesAtCompose({ $prototype: "Set" })).toBe(false);
  });

  test("plain values and functions are not entries to bake", () => {
    expect(bakesAtCompose("text")).toBe(false);
    expect(bakesAtCompose({ default: 1 })).toBe(false);
    expect(bakesAtCompose({ $prototype: "Function", body: "return 1" })).toBe(false);
  });
});

describe("bakeComposedState", () => {
  test("each entry is replaced by its value, and the route reaches the class as a build gives it", async () => {
    const seen: EntryContext[] = [];
    const composed = page(
      { ui: { $prototype: "ContentEntry", id: "site", timing: "compiler" } },
      "es",
    );
    const failures = await bakeComposedState(composed, (_entry, context) => {
      seen.push(context);
      return Promise.resolve({ value: { data: { brand: "Marca" } } });
    });
    expect(failures).toEqual([]);
    expect(composed.doc.state?.["ui"]).toEqual({ data: { brand: "Marca" } });
    expect(seen[0]?.route).toEqual({
      _pathParams: { slug: "hello" },
      locale: "es",
      sourcePath: "pages/stories/[slug].json",
      urlPattern: "/stories/hello",
    });
  });

  test("a route in a project with no i18n carries no locale", async () => {
    const seen: EntryContext[] = [];
    await bakeComposedState(page({ a: { $prototype: "ContentEntry" } }), (_entry, context) => {
      seen.push(context);
      return Promise.resolve({ value: 1 });
    });
    expect(seen[0]?.route).not.toHaveProperty("locale");
  });

  test("entries resolve in declaration order, each seeing the ones baked before it", async () => {
    const composed = page({
      entry: { $prototype: "ContentEntry", timing: "compiler" },
      related: { $prototype: "ContentCollection", timing: "compiler" },
    });
    const order: string[] = [];
    const resolve: EntryResolver = (entry, context) => {
      order.push(entry.$prototype);
      if (entry.$prototype === "ContentCollection") {
        // The related query reads the entry resolved one line above it.
        const earlier = context.state["entry"];
        return Promise.resolve({
          value: [`not ${isJsonObject(earlier) ? String(earlier["id"]) : "?"}`],
        });
      }
      return Promise.resolve({ value: { id: "hello" } });
    };
    await bakeComposedState(composed, resolve);
    expect(order).toEqual(["ContentEntry", "ContentCollection"]);
    expect(composed.doc.state?.["related"]).toEqual(["not hello"]);
  });

  test("an entry the host declines is left as written, for the runtime", async () => {
    const entry: JxPrototypeDef = { $prototype: "Local", $src: "./local.class.json" };
    const composed = page({ local: entry });
    const failures = await bakeComposedState(composed, () => Promise.resolve(null));
    expect(failures).toEqual([]);
    expect(composed.doc.state?.["local"]).toEqual(entry);
  });

  test("a resolved null is a value, not a decline", async () => {
    const composed = page({ missing: { $prototype: "ContentEntry", id: "gone" } });
    const resolveToNull: EntryResolver = () => Promise.resolve({ value: null });
    await bakeComposedState(composed, resolveToNull);
    expect(composed.doc.state?.["missing"]).toBeNull();
  });

  test("every failure is named, and the entries after one still resolve", async () => {
    const composed = page({
      a: { $prototype: "ContentEntry" },
      b: { $prototype: "Broken" },
      c: { $prototype: "AlsoBroken" },
      d: { $prototype: "ContentCollection" },
    });
    const failures = await bakeComposedState(composed, (entry) =>
      entry.$prototype.includes("Broken")
        ? Promise.reject(new Error(`${entry.$prototype} cannot run here`))
        : Promise.resolve({ value: "ok" }),
    );
    expect(failures).toEqual([
      'State entry "b" ($prototype "Broken"): Broken cannot run here',
      'State entry "c" ($prototype "AlsoBroken"): AlsoBroken cannot run here',
    ]);
    expect(composed.doc.state?.["d"]).toBe("ok");
  });

  test("other state is untouched, and the resolver is never asked about it", async () => {
    const composed = page({
      count: 1,
      fetchIt: { $prototype: "Request", url: "/api" },
      later: { $prototype: "ContentEntry", timing: "client" },
    });
    let calls = 0;
    await bakeComposedState(composed, () => {
      calls += 1;
      return Promise.resolve({ value: "x" });
    });
    expect(calls).toBe(0);
    expect(composed.doc.state?.["count"]).toBe(1);
  });

  test("a page with no state has nothing to bake", async () => {
    const composed = page();
    expect(await bakeComposedState(composed, () => Promise.resolve({ value: "x" }))).toEqual([]);
  });
});
