/** A function body may `await` (`spec.md` §5.3): the interpreter makes an `async` function of it. */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { afterEach, describe, expect, test } from "bun:test";
import { eraseBody } from "@jxsuite/erase/browser";
import { compileBody, setBodyEraser } from "../src/body-eraser.ts";
import type { JxScope } from "../src/types.ts";

/** A compiled body, called the way a state function is. */
type StateFn = (s: JxScope) => Promise<number> | string;

try {
  GlobalRegistrator.register();
} catch {
  /* Already registered */
}

afterEach(() => {
  setBodyEraser(null);
});

describe("compileBody with a body that awaits", () => {
  test("runs it, resolving to what it returns", async () => {
    // SAFETY: the body reads `state.load` and answers a promise of a number.
    const fn = compileBody(["state"], "return (await state.load()) + 1;", "'next'") as StateFn;
    expect(await fn({ load: async () => 4 })).toBe(5);
  });

  test("decides after TypeScript is erased", async () => {
    setBodyEraser(eraseBody);
    const typed = "const n: number = await state.n; return n;";
    // SAFETY: the body awaits `state.n` and answers it.
    const fn = compileBody(["state"], typed, "'n'") as StateFn;
    expect(await fn({ n: Promise.resolve(2) })).toBe(2);
  });

  test("leaves a body that does not await returning its value at once", () => {
    // SAFETY: the body answers a string.
    const fn = compileBody(["state"], 'return "await";', "'word'") as StateFn;
    expect(fn({})).toBe("await");
  });
});

describe("what is not a Function entry", () => {
  test("a constructor or an accessor stays synchronous, as a compiled class does", () => {
    expect(() => compileBody([], "await 1; return 2;", "the getter 'x'", "sync")).toThrow(
      SyntaxError,
    );
  });
});
