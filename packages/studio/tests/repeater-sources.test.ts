/**
 * Class-backed state resolved before a canvas render (canvas/repeater-sources.ts): the collections
 * a repeater reads in Edit and Design, and the extension classes a bare `$prototype` names.
 */
import { installMockPlatform } from "./harness";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  bakeRepeaterSources,
  extensionClassKeys,
  invalidateRepeaterSources,
  refBoundKeys,
  repeaterSourceKeys,
} from "../src/canvas/repeater-sources";
import type { JsonObject, JsonValue, JxMutableNode } from "@jxsuite/schema/types";

const SHOWS = {
  $prototype: "ContentCollection",
  $src: "@x/ContentCollection.class.json",
  contentType: "shows",
};

const PAGE: JxMutableNode = {
  children: [
    { $prototype: "Array", items: { $ref: "#/state/shows" }, map: { tagName: "li" } },
    {
      cases: {
        a: { $prototype: "Array", items: { $ref: "#/state/live" }, map: { tagName: "li" } },
      },
      $switch: "a",
      tagName: "div",
    },
    { $prototype: "Array", items: { $ref: "#/state/literal" }, map: { tagName: "li" } },
    { $prototype: "Array", items: { $ref: "$map/item/x" }, map: { tagName: "li" } },
  ],
  state: {
    literal: [1, 2],
    live: {
      $prototype: "ContentCollection",
      $src: "@x/C.class.json",
      filter: [{ field: "lang", value: "${state.q}" }],
    },
    nav: { $prototype: "ContentEntry", id: "nav" },
    shows: SHOWS,
  },
  tagName: "main",
};

/** The bodies the backend was asked to resolve, newest last. */
let asked: JsonObject[] = [];

beforeEach(() => {
  invalidateRepeaterSources();
  asked = [];
  installMockPlatform({
    resolveClass: (body: JsonObject): Promise<JsonValue> => {
      asked.push(body);
      return body.contentType === "broken"
        ? Promise.reject(new Error("no such collection"))
        : Promise.resolve([{ id: "first" }]);
    },
  });
});

describe("repeaterSourceKeys", () => {
  test("names the static class entries a repeater reads, anywhere in the tree", () => {
    // `live` holds a template (re-resolved by the runtime), `literal` is data, `$map/…` is a row.
    expect(repeaterSourceKeys(PAGE)).toEqual(["shows"]);
  });

  test("names the collections computed children read, as a whole child or a string member", () => {
    /* A converted site writes most of its lists as an expression that answers nodes (spec.md
       §8.4). Left to the runtime, each drew nothing on the first render and its nodes on a second,
       once the collection had come back. */
    const page: JxMutableNode = {
      children: [
        { children: "${state.shows.map((show) => ({ tagName: 'li' }))}", tagName: "ul" },
        {
          children: [
            "Latest: ",
            '${state["essays"].slice(0, 3).map((essay) => essay.title)}',
            { children: ["${state?.people.length} people"], tagName: "em" },
            "${item.state.hidden} ${mystate.other} plain state.authors text",
          ],
          tagName: "p",
        },
        { tagName: "p", textContent: "${state.unlisted.length}" },
        // A spread is a read like any other: the converted site copies a list before sorting it.
        { children: ["${[...state.spread].sort().map((entry) => entry.title)}"], tagName: "ol" },
      ],
      state: {
        authors: SHOWS,
        essays: SHOWS,
        hidden: SHOWS,
        live: {
          $prototype: "ContentCollection",
          $src: "@x/C.class.json",
          q: "${state.q}",
        },
        other: SHOWS,
        people: SHOWS,
        shows: SHOWS,
        spread: SHOWS,
        unlisted: SHOWS,
      },
      tagName: "main",
    };
    // `authors` is prose outside any expression; `hidden` and `other` belong to other objects;
    // `unlisted` is read by a text binding, which draws no list.
    expect(repeaterSourceKeys(page).toSorted()).toEqual(["essays", "people", "shows", "spread"]);
  });
});

describe("extensionClassKeys", () => {
  test("names a bare $prototype an enabled extension declares", () => {
    expect(extensionClassKeys(PAGE, { ContentEntry: "/ext/ContentEntry.class.json" })).toEqual([
      "nav",
    ]);
    expect(extensionClassKeys(PAGE, {})).toEqual([]);
  });
});

describe("bakeRepeaterSources", () => {
  test("replaces each entry with what the backend resolved, as a rebuild", async () => {
    const baked = await bakeRepeaterSources(PAGE, ["shows"], "http://x/pages/a.json");
    expect(baked.renderDoc.state?.shows).toEqual([{ id: "first" }]);
    expect(PAGE.state?.shows).toBe(SHOWS);
    expect(asked.at(-1)).toMatchObject({ $base: "http://x/pages/a.json", contentType: "shows" });
  });

  test("fills a bare extension class's $src from the registry", async () => {
    const classes = { ContentEntry: "/ext/ContentEntry.class.json" };
    const baked = await bakeRepeaterSources(PAGE, ["nav"], undefined, classes);
    expect(baked.renderDoc.state?.nav).toEqual([{ id: "first" }]);
    expect(asked.at(-1)).toMatchObject({ $src: "/ext/ContentEntry.class.json", id: "nav" });
  });

  test("asks once per configuration until the content changes", async () => {
    await bakeRepeaterSources(PAGE, ["shows"]);
    await bakeRepeaterSources(PAGE, ["shows"]);
    expect(asked).toHaveLength(1);
    invalidateRepeaterSources();
    await bakeRepeaterSources(PAGE, ["shows"]);
    expect(asked).toHaveLength(2);
  });

  test("an entry the backend cannot resolve is left as written, and asked again next time", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => null);
    const doc: JxMutableNode = {
      state: { shows: { ...SHOWS, contentType: "broken" } },
      tagName: "main",
    };
    const baked = await bakeRepeaterSources(doc, ["shows"]);
    expect(baked.renderDoc.state?.shows).toEqual(doc.state?.shows);
    await bakeRepeaterSources(doc, ["shows"]);
    expect(asked).toHaveLength(2);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test("a backend that does not answer holds the render for a bounded time, and no later render", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => null);
    let answer: (value: JsonValue) => void = () => {};
    installMockPlatform({
      resolveClass: (body: JsonObject): Promise<JsonValue> => {
        asked.push(body);
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    });
    // The first render waits its time out, and draws the entry as written.
    const first = await bakeRepeaterSources(PAGE, ["shows"], undefined, {}, 5);
    expect(first.renderDoc.state?.shows).toBe(SHOWS);
    expect(String(warn.mock.calls.at(-1)?.[1])).toContain("no answer from the backend");
    // The next one does not wait at all, though its own bound is far off, and asks nothing again.
    const second = await bakeRepeaterSources(PAGE, ["shows"], undefined, {}, 60_000);
    expect(second.renderDoc.state?.shows).toBe(SHOWS);
    expect(asked).toHaveLength(1);
    // Once the backend has answered, the render after it has the rows.
    answer([{ id: "late" }]);
    await Promise.resolve();
    await Promise.resolve();
    const third = await bakeRepeaterSources(PAGE, ["shows"], undefined, {}, 60_000);
    expect(third.renderDoc.state?.shows).toEqual([{ id: "late" }]);
    expect(asked).toHaveLength(1);
    warn.mockRestore();
  });

  test("nothing to resolve, or no way to, hands the document back", async () => {
    const empty = await bakeRepeaterSources(PAGE, []);
    expect(empty.renderDoc).toBe(PAGE);
    const stateless = await bakeRepeaterSources({ tagName: "p" }, ["shows"]);
    expect(stateless.renderDoc).toEqual({ tagName: "p" });
    // A key whose entry is not a static class entry is skipped.
    const skipped = await bakeRepeaterSources(PAGE, ["literal"]);
    expect(skipped.renderDoc.state?.literal).toEqual([1, 2]);
    installMockPlatform({});
    const unresolvable = await bakeRepeaterSources(PAGE, ["shows"]);
    expect(unresolvable.renderDoc).toBe(PAGE);
  });
});

describe("bakeRepeaterSources: what it left as written", () => {
  test("names the keys it left as written: refused, not answered in time, or no resolver", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => null);
    const doc: JxMutableNode = {
      state: {
        // The default mock refuses `contentType: "broken"` and answers the rest.
        broken: { ...SHOWS, contentType: "broken" },
        literal: [1, 2],
        shows: SHOWS,
      },
      tagName: "main",
    };
    const refused = await bakeRepeaterSources(doc, ["shows", "broken", "literal"]);
    expect(refused.unresolved).toEqual(["broken"]);
    expect(refused.renderDoc.state?.shows).toEqual([{ id: "first" }]);
    expect(refused.renderDoc.state?.broken).toBe(doc.state?.broken);

    // An answer that does not come in time is unresolved for that render and the next.
    installMockPlatform({ resolveClass: () => new Promise<JsonValue>(() => {}) });
    invalidateRepeaterSources();
    const late = await bakeRepeaterSources(doc, ["shows"], undefined, {}, 5);
    expect(late.unresolved).toEqual(["shows"]);
    const still = await bakeRepeaterSources(doc, ["shows"], undefined, {}, 60_000);
    expect(still.unresolved).toEqual(["shows"]);

    // No resolver at all: every static class entry asked for, and nothing else.
    installMockPlatform({});
    const none = await bakeRepeaterSources(doc, ["shows", "broken", "literal"]);
    expect(none.unresolved).toEqual(["shows", "broken"]);
    expect(none.renderDoc).toBe(doc);
    const bare = await bakeRepeaterSources({ tagName: "p" }, ["shows"]);
    expect(bare.unresolved).toEqual([]);
    warn.mockRestore();
  });
});

describe("a query that reads the page", () => {
  const doc: JxMutableNode = {
    state: {
      entry: { data: { style: "workshop" }, id: "mini" },
      prices: {
        ...SHOWS,
        filter: [{ field: "model", op: "==", value: { $ref: "#/$params/slug" } }],
      },
      related: {
        ...SHOWS,
        contentType: "models",
        filter: [
          { field: "style", op: "==", value: { $ref: "#/state/entry/data/style" } },
          { field: "id", op: "!=", value: { $ref: "#/$params/other" } },
          { field: "size", op: "==", value: { $ref: "#/state/entry/data/missing" } },
        ],
      },
      shows: SHOWS,
    },
    tagName: "main",
  };

  test("is named, whether it reads the route or another entry", () => {
    expect(refBoundKeys(doc)).toEqual(["prices", "related"]);
  });

  test("is asked with its references followed, after what it reads", async () => {
    await bakeRepeaterSources(doc, ["related", "prices"], undefined, {}, undefined, {
      slug: "mini",
    });
    expect(asked.map((body) => body.filter)).toEqual([
      [{ field: "model", op: "==", value: "mini" }],
      [
        { field: "style", op: "==", value: "workshop" },
        // A parameter nobody chose is left as written; a pointer that finds nothing is null.
        { field: "id", op: "!=", value: { $ref: "#/$params/other" } },
        { field: "size", op: "==", value: null },
      ],
    ]);
  });
});
