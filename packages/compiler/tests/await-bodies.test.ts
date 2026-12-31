/**
 * A function body may `await` (`spec.md` §5.3): every function the compiler makes of one that does
 * is `async`, so what it emits parses, and one that does not await stays as it was.
 */
import { describe, expect, test } from "bun:test";
import { compileElement } from "../src/compiler";
import { buildInitialScope } from "../src/shared";
import { compileClassJson } from "../src/targets/compile-class";
import { compileClient } from "../src/targets/compile-client";
import type { JxDocument } from "@jxsuite/schema/types";

const body = (text: string, parameters?: string[]) => ({
  $prototype: "Function" as const,
  body: text,
  ...(parameters && { parameters }),
});

/** Parse a module, which throws on an `await` outside an `async` function. */
const parse = (code: string) => new Bun.Transpiler({ loader: "js" }).transformSync(code);

const AWAITS = "await state.save();";
const DECLARED = "await state.save(event);";

const BUTTONS = [
  { tagName: "button", onclick: body(AWAITS) },
  { tagName: "button", onclick: body(DECLARED, ["state", "event"]) },
  { tagName: "button", onclick: { $ref: "#/state/submit" } },
];

const STATE = {
  count: 0,
  loaded: body("const r = await fetch('/x'); return r.status;"),
  submit: body(AWAITS),
  declared: body(DECLARED, ["state", "event"]),
  rows: [1],
};

describe("a body that awaits", () => {
  test("compiles to a component module that parses", async () => {
    const result = await compileElement({ tagName: "x-save", state: STATE, children: BUTTONS });
    const [file] = result.files;
    expect(() => parse(file!.content)).not.toThrow();
    expect(file!.content).toContain("async (");
  });

  test("compiles to page modules that parse, inside a repeater too", () => {
    const doc: JxDocument = {
      state: STATE,
      children: [
        ...BUTTONS,
        {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: {
            tagName: "li",
            children: [
              { tagName: "button", onclick: body(AWAITS) },
              { tagName: "button", onclick: body(DECLARED, ["state", "event"]) },
            ],
          },
        },
      ],
    };
    const { files } = compileClient(doc, { title: "T" });
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(() => parse(file.content)).not.toThrow();
    }
  });

  test("is not run at build time, where a computed has no value yet", () => {
    const scope = buildInitialScope({
      later: body("return await Promise.resolve(1);"),
      save: body(AWAITS),
    });
    expect(scope.later).toBeNull();
    expect(scope.save).toBeInstanceOf(Function);
  });

  test("leaves a body that does not await as it was", async () => {
    const result = await compileElement({
      tagName: "x-plain",
      state: { bump: body("state.note = 'await';") },
    });
    expect(result.files[0]!.content).not.toContain("async (");
  });
});

describe("a class method that awaits without a space", () => {
  test.each(["return await(this.load());", "return await(super.load());"])("%s", (text) => {
    const source = compileClassJson({
      $prototype: "Class",
      title: "Loader",
      extends: { $ref: "./Base.class.json" },
      $defs: {
        methods: {
          go: { role: "method", identifier: "go", body: text },
        },
      },
    });
    expect(source).toContain("async go()");
    expect(() => parse(source)).not.toThrow();
  });
});
