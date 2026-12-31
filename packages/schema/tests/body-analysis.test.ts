import { describe, expect, test } from "bun:test";
import { asyncPrefix, bodyAwaits, bodyFunction, stateReads } from "../src/body-analysis.ts";
import type { JxDocumentValue } from "../types.ts";

/** The keys a value reads, sorted so the order they were found in is not asserted. */
const reads = (value: JxDocumentValue): string[] => [...stateReads(value)].toSorted();

describe("bodyAwaits", () => {
  test("a body that awaits where its own function would", () => {
    expect(bodyAwaits("await state.save()")).toBe(true);
    expect(bodyAwaits("const r = await fetch(state.url);\nreturn r.ok;")).toBe(true);
    expect(bodyAwaits("return (await (await fetch(state.url)).json()).name;")).toBe(true);
    expect(bodyAwaits("await(state.save())")).toBe(true);
    expect(bodyAwaits("await [1, 2]")).toBe(true);
    expect(bodyAwaits("for await (const x of state.rows) state.n += x;")).toBe(true);
    expect(bodyAwaits("if (state.a) { await state.b(); }")).toBe(true);
  });

  test("a body that only mentions the word", () => {
    expect(bodyAwaits('return "await the reply";')).toBe(false);
    expect(bodyAwaits("// await nothing\nreturn 1;")).toBe(false);
    expect(bodyAwaits("return state.await;")).toBe(false);
    expect(bodyAwaits("return { await: true };")).toBe(false);
    expect(bodyAwaits("const await = 1; return await;")).toBe(false);
  });

  test("an await that belongs to a function inside the body", () => {
    expect(bodyAwaits("return state.ids.map(async (id) => await state.load(id));")).toBe(false);
    expect(bodyAwaits("state.run = async function () { await state.save(); };")).toBe(false);
  });

  test("a body that does not compile either way", () => {
    expect(bodyAwaits("await (")).toBe(false);
  });
});

describe("stateReads", () => {
  test("member, optional and quoted reads in a template", () => {
    expect(reads("${state.posts.length} of ${state?.total}")).toEqual(["posts", "total"]);
    expect(reads('${state["my-posts"][0]} ${state?.["a b"]}')).toEqual(["a b", "my-posts"]);
    expect(reads("${state . spaced}")).toEqual(["spaced"]);
    expect(reads("${[...state.posts].length}")).toEqual(["posts"]);
  });

  test("a template's literal runs and an expression's strings read nothing", () => {
    expect(reads("state.posts is loading")).toEqual([]);
    expect(reads("state.posts ${state.n}")).toEqual(["n"]);
    expect(reads('${"state.posts"}')).toEqual([]);
    expect(reads("${state.a /* state.b */}")).toEqual(["a"]);
  });

  test("another object's member, and a longer name, are not the scope", () => {
    expect(reads("${item.state.posts}")).toEqual([]);
    expect(reads("${mystate.posts} ${$state.posts}")).toEqual([]);
    expect(reads("${state.postsCount}")).toEqual(["postsCount"]);
  });

  test("a body is code, and a destructured name is a read", () => {
    expect(reads({ body: "const { posts, total: n, 'my-key': k } = state;" })).toEqual([
      "my-key",
      "posts",
      "total",
    ]);
    expect(reads({ body: 'return state["my-key"] + state.other;' })).toEqual(["my-key", "other"]);
    expect(reads({ body: ["const x = state.a;", "return x;"] })).toEqual(["a"]);
  });

  test("a computed key names nothing", () => {
    expect(reads({ body: "return state[key];" })).toEqual([]);
    expect(reads("${state[state.which]}")).toEqual(["which"]);
  });

  test("pointers, in a ref or on their own", () => {
    expect(reads("#/state/posts/0/title")).toEqual(["posts"]);
    expect(reads({ items: { $ref: "#/state/a~1b~0c" } })).toEqual(["a/b~c"]);
  });

  test("every part of an entry, and prose that is not code", () => {
    expect(
      reads({
        description: "Reads state.ignored",
        getter: { body: "return state.g;" },
        url: "/api/${state.id}",
        $expression: { operator: "+", left: { $ref: "#/state/x" } },
      }),
    ).toEqual(["g", "id", "x"]);
    expect(reads(null)).toEqual([]);
    expect(reads(3)).toEqual([]);
    expect(reads("${1 + 1}")).toEqual([]);
  });
});

describe("the function made of a body", () => {
  test("is async only where the body awaits", async () => {
    expect(asyncPrefix("await x;")).toBe("async ");
    expect(asyncPrefix("return 1;")).toBe("");
    // SAFETY: the body takes one number and answers a number, at once or later.
    const later = bodyFunction(["n"], "return (await n) + 1;") as (n: number) => Promise<number>;
    // SAFETY: as above.
    const now = bodyFunction(["n"], "return n + 1;") as (n: number) => number;
    expect(await later(1)).toBe(2);
    expect(now(1)).toBe(2);
  });

  test("refuses a body that does not compile", () => {
    expect(() => bodyFunction([], "return (")).toThrow(SyntaxError);
  });
});

describe("stateReads of a structured body", () => {
  test("reads the pointers of its statements, and a scope handed on as a whole names nothing", () => {
    expect(
      reads({ body: [{ operator: "=", target: { $ref: "#/state/total" }, value: 0 }] }),
    ).toEqual(["total"]);
    expect(reads({ body: "return helper(state);" })).toEqual([]);
  });
});

describe("stateReads of code that could be misread", () => {
  test("a quote inside a regular expression hides nothing", () => {
    expect(reads({ body: "const re = /'/g; return state.posts.length;" })).toEqual(["posts"]);
    expect(reads("${state.title.replace(/'/g, '') + state.posts.length}")).toEqual([
      "posts",
      "title",
    ]);
  });

  test("a name outside ASCII is read whole", () => {
    expect(reads("${state.café} ${éstate.no}")).toEqual(["café"]);
    expect(reads({ body: "const { naïve } = state;" })).toEqual(["naïve"]);
  });

  test("a pattern with a default, a comment or an await", () => {
    expect(reads({ body: "const { x = {}, posts } = state;" })).toEqual(["posts", "x"]);
    expect(reads({ body: "const { /* a, b */ posts } = state;" })).toEqual(["posts"]);
    expect(reads({ body: "const { posts } = await state;" })).toEqual(["posts"]);
    expect(reads({ body: "const { a: { deep }, b } = state;" })).toEqual(["a", "b"]);
  });

  test("a regular expression after a keyword, and a typed pattern", () => {
    expect(reads({ body: "return /'/.test(state.q) && state.posts;" })).toEqual(["posts", "q"]);
    expect(reads({ body: "const { posts }: Scope<Row> = state;" })).toEqual(["posts"]);
  });

  test("a request's body is data, read by its expressions", () => {
    expect(reads({ $prototype: "Request", url: "/x", body: '{"q":"${state.posts}"}' })).toEqual([
      "posts",
    ]);
  });
});
