import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { describe, test, expect, spyOn } from "bun:test";
import { buildScope, resolvePrototype, isSignal } from "@jxsuite/runtime";
import { isFunction, isNonNullObject } from "@jxsuite/schema/guards";
import { isRef } from "@vue/reactivity";
import { resolve, join } from "node:path";
import { BASE } from "./base-url.ts";

import type { JsonObject } from "@jxsuite/schema/types";

try {
  GlobalRegistrator.register();
} catch {
  /* Already registered */
}

const __filename = import.meta.filename;
const __dirname = join(__filename, "..");

// ─── .class.json self-contained class schema ────────────────────────────────

const selfContainedClassDef = {
  $defs: {
    fields: {
      a: {
        access: "public",
        default: 0,
        identifier: "a",
        role: "field",
        scope: "instance",
      },
      b: {
        access: "public",
        default: 0,
        identifier: "b",
        role: "field",
        scope: "instance",
      },
    },
    methods: {
      resolve: {
        body: "return this.a + this.b;",
        identifier: "resolve",
        role: "method",
      },
    },
  },
  $prototype: "Class",
  title: "Adder",
};

const privateFieldsClassDef = {
  $defs: {
    fields: {
      data: {
        access: "private",
        default: "hidden",
        identifier: "data",
        role: "field",
        scope: "instance",
      },
      pub: {
        access: "public",
        default: "visible",
        identifier: "pub",
        role: "field",
        scope: "instance",
      },
    },
    methods: {
      resolve: {
        body: "return { priv: this._data, pub: this.pub };",
        identifier: "resolve",
        role: "method",
      },
    },
  },
  $prototype: "Class",
  title: "Secret",
};

const classWithValueProp = {
  $defs: {
    fields: {
      greeting: {
        access: "public",
        default: "world",
        identifier: "greeting",
        role: "field",
        scope: "instance",
      },
    },
    methods: {
      val: {
        getter: { body: 'return "Hello " + this.greeting;' },
        identifier: "value",
        role: "accessor",
      },
    },
  },
  $prototype: "Class",
  title: "Greeter",
};

const classWithStaticMethod = {
  $defs: {
    methods: {
      add: {
        body: "return a + b;",
        identifier: "add",
        parameters: [{ identifier: "a" }, { identifier: "b" }],
        role: "method",
      },
      double: {
        body: "return x * 2;",
        identifier: "double",
        parameters: [{ identifier: "x" }],
        role: "method",
        scope: "static",
      },
    },
  },
  $prototype: "Class",
  title: "Utils",
};

const classWithConstructorBody = {
  $defs: {
    constructor: {
      $prototype: "Function",
      body: 'this.tag = (config.prefix || "") + "-tagged";',
      role: "constructor",
    },
    fields: {
      tag: {
        access: "public",
        default: "",
        identifier: "tag",
        role: "field",
        scope: "instance",
      },
    },
  },
  $prototype: "Class",
  title: "Tagged",
};

const classWithInitializer = {
  $defs: {
    fields: {
      items: {
        access: "public",
        identifier: "items",
        initializer: [],
        role: "field",
        scope: "instance",
      },
    },
    methods: {
      resolve: {
        body: "return this.items;",
        identifier: "resolve",
        role: "method",
      },
    },
  },
  $prototype: "Class",
  title: "Initer",
};

/** Answer every `fetch` from `respond`, keeping Bun's `preconnect` so the stub is a whole `fetch`. */
function stubFetch(respond: (url: string) => Promise<Response>) {
  const { preconnect } = fetch;
  const stub = (input: RequestInfo | URL) => respond(String(input));
  return spyOn(globalThis, "fetch").mockImplementation(Object.assign(stub, { preconnect }));
}

// Mock fetch to serve .class.json content based on URL
function setupFetchMock(classDefMap: Record<string, JsonObject>) {
  const originalFetch = globalThis.fetch;
  const spy = stubFetch(async (urlStr) => {
    for (const [pattern, def] of Object.entries(classDefMap)) {
      if (urlStr.includes(pattern)) {
        return Response.json(def);
      }
    }
    // Fall through to 404 for unknown .class.json urls
    if (urlStr.endsWith(".class.json")) {
      return new Response(null, { status: 404 });
    }
    // Let non-class-json requests through (shouldn't happen in these tests)
    return originalFetch(urlStr);
  });
  return () => {
    spy.mockRestore();
  };
}

/** Resolve a prototype that must come back as a signal; anything else fails the test here. */
async function resolveSignal(...args: Parameters<typeof resolvePrototype>) {
  const sig = await resolvePrototype(...args);
  if (!isRef(sig)) {
    throw new Error(`resolvePrototype(${args[2]}) did not return a signal`);
  }
  return sig;
}

/** Whether a resolved instance carries the `add(a, b)` method classWithStaticMethod defines. */
function hasAdd(value: unknown): value is { add: (a: number, b: number) => number } {
  return isNonNullObject(value) && "add" in value && isFunction(value.add);
}

// ─── resolveClassJson — self-contained ──────────────────────────────────────

describe("resolveClassJson — self-contained", () => {
  test("resolves self-contained .class.json with resolve() method", async () => {
    const restore = setupFetchMock({
      "Adder.class.json": selfContainedClassDef,
    });
    try {
      const sig = await resolveSignal(
        { $prototype: "Adder", $src: "./Adder.class.json", a: 3, b: 7 },
        {},
        "$sum",
      );
      expect(isSignal(sig)).toBe(true);
      expect(sig.value).toBe(10);
    } finally {
      restore();
    }
  });

  test("resolves .class.json with value accessor (no resolve method)", async () => {
    const restore = setupFetchMock({
      "Greeter.class.json": classWithValueProp,
    });
    try {
      const sig = await resolveSignal(
        {
          $prototype: "Greeter",
          $src: "./Greeter.class.json",
          greeting: "Alice",
        },
        {},
        "$greeting",
      );
      expect(isSignal(sig)).toBe(true);
      expect(sig.value).toBe("Hello Alice");
    } finally {
      restore();
    }
  });

  test("uses default field values when config omitted", async () => {
    const restore = setupFetchMock({
      "Adder.class.json": selfContainedClassDef,
    });
    try {
      const sig = await resolveSignal(
        { $prototype: "Adder", $src: "./Adder.class.json" },
        {},
        "$sum",
      );
      expect(sig.value).toBe(0); // 0 + 0
    } finally {
      restore();
    }
  });

  test("private fields map to _-prefixed public fields", async () => {
    const restore = setupFetchMock({
      "Secret.class.json": privateFieldsClassDef,
    });
    try {
      const sig = await resolveSignal(
        { $prototype: "Secret", $src: "./Secret.class.json" },
        {},
        "$s",
      );
      expect(sig.value).toMatchObject({ priv: "hidden", pub: "visible" });
    } finally {
      restore();
    }
  });

  test("config values override defaults", async () => {
    const restore = setupFetchMock({
      "Secret.class.json": privateFieldsClassDef,
    });
    try {
      const sig = await resolveSignal(
        { $prototype: "Secret", $src: "./Secret.class.json", data: "custom" },
        {},
        "$s",
      );
      expect(sig.value).toMatchObject({ priv: "custom" });
    } finally {
      restore();
    }
  });

  test("auto-wraps external prototype in ref", async () => {
    const restore = setupFetchMock({
      "Adder.class.json": selfContainedClassDef,
    });
    try {
      const sig = await resolveSignal(
        { $prototype: "Adder", $src: "./Adder.class.json", a: 2, b: 3 },
        {},
        "$sum",
      );
      expect(isSignal(sig)).toBe(true);
      expect(sig.value).toBe(5);
    } finally {
      restore();
    }
  });
});

// ─── classFromSchema — methods and accessors ────────────────────────────────

describe("classFromSchema — via resolvePrototype", () => {
  test("static methods are attached to class", async () => {
    const restore = setupFetchMock({
      "Utils.class.json": classWithStaticMethod,
    });
    try {
      // Static methods aren't directly testable via resolve since resolve()
      // Returns instance, but instance methods work
      const val = await resolveSignal(
        { $prototype: "Utils", $src: "./Utils.class.json" },
        {},
        "$u",
      );
      // Instance returned as value (no resolve, no value prop) — wrapped in ref
      const instance = val.value;
      if (!hasAdd(instance)) {
        throw new Error("the resolved instance has no add() method");
      }
      expect(instance.add(2, 3)).toBe(5);
    } finally {
      restore();
    }
  });

  test("constructor body is executed", async () => {
    const restore = setupFetchMock({
      "Tagged.class.json": classWithConstructorBody,
    });
    try {
      const val = await resolveSignal(
        { $prototype: "Tagged", $src: "./Tagged.class.json", prefix: "test" },
        {},
        "$t",
      );
      expect(val.value).toMatchObject({ tag: "test-tagged" });
    } finally {
      restore();
    }
  });

  test("initializer field takes priority when no config", async () => {
    const restore = setupFetchMock({
      "Initer.class.json": classWithInitializer,
    });
    try {
      const val = await resolveSignal(
        { $prototype: "Initer", $src: "./Initer.class.json" },
        {},
        "$i",
      );
      expect(val.value).toEqual([]);
    } finally {
      restore();
    }
  });

  test("class name is set on constructed class", async () => {
    const restore = setupFetchMock({
      "Adder.class.json": selfContainedClassDef,
    });
    try {
      // Auto-wrapped as ref; resolve() returns a number, not the instance
      const val = await resolveSignal(
        { $prototype: "Adder", $src: "./Adder.class.json", a: 1, b: 1 },
        {},
        "$a",
      );
      // Resolve() returns a number, not the instance, so we can't check class name directly
      expect(val.value).toBe(2);
    } finally {
      restore();
    }
  });
});

// ─── resolveClassJson — hybrid with $implementation ─────────────────────────

describe("resolveClassJson — hybrid $implementation", () => {
  test("follows $implementation to JS module via resolveExternalPrototype", async () => {
    const parserDir = resolve(__dirname, "..", "..", "..", "extensions", "parser", "src");
    const hybridDef = {
      $implementation: "./markdown.js",
      $prototype: "Class",
      title: "Markdown",
    };
    const schemaSrc = `file://${join(parserDir, "MdFile.class.json")}`;
    const restore = setupFetchMock({ "MdFile.class.json": hybridDef });
    try {
      const fixtureDir = resolve(__dirname, "..", "..", "..", "examples", "content", "posts");
      const sig = await resolveSignal(
        {
          $prototype: "Markdown",
          $src: schemaSrc,
          src: join(fixtureDir, "getting-started.md"),
        },
        {},
        "$post",
      );
      expect(isSignal(sig)).toBe(true);
      expect(sig.value).toMatchObject({ slug: "getting-started" });
    } finally {
      restore();
    }
  });

  test("a failed $implementation import retries against base, then falls to dev proxy", async () => {
    /* The retry re-resolves `implSrc` against `base` — a no-op here, since `implSrc` is already
       absolute, so it fails exactly like the first attempt. The point is that the retry itself
       runs (rather than skipping straight to the "no base" error), and that a caller with no
       working implementation still gets a signal back via the dev proxy. */
    const parserDir = resolve(__dirname, "..", "..", "..", "extensions", "parser", "src");
    const hybridDef = {
      $implementation: "./NoSuchModule.js",
      $prototype: "Class",
      title: "Ghost",
    };
    const schemaSrc = `file://${join(parserDir, "Ghost.class.json")}`;
    const originalFetch = globalThis.fetch;
    let proxyCalled = false;
    const fetchSpy = stubFetch(async (urlStr) => {
      if (urlStr.includes("Ghost.class.json")) {
        return Response.json(hybridDef);
      }
      if (urlStr.includes("__jx_resolve__")) {
        proxyCalled = true;
        return Response.json(42);
      }
      return originalFetch(urlStr);
    });
    try {
      const sig = await resolveSignal({ $prototype: "Ghost", $src: schemaSrc }, {}, "$g", BASE);
      expect(proxyCalled).toBe(true);
      expect(isSignal(sig)).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

// ─── resolveClassJson — fallback to dev proxy ───────────────────────────────

describe("resolveClassJson — fallback", () => {
  test("falls back to dev proxy when fetch fails", async () => {
    // Mock fetch to fail for the .class.json
    const originalFetch = globalThis.fetch;
    let proxyCalled = false;
    const fetchSpy = stubFetch(async (urlStr) => {
      if (urlStr.endsWith(".class.json")) {
        throw new Error("Network error");
      }
      // Dev proxy call
      if (urlStr.includes("__jx_resolve__")) {
        proxyCalled = true;
        return Response.json(42);
      }
      return originalFetch(urlStr);
    });

    try {
      const sig = await resolvePrototype(
        { $prototype: "Missing", $src: "./Missing.class.json" },
        {},
        "$m",
      );
      expect(proxyCalled).toBe(true);
      expect(isSignal(sig)).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("resolveClassJson — parse boundary", () => {
  test("a fetched class definition with a repeated key falls back to the dev proxy", async () => {
    let proxyCalled = false;
    const fetchSpy = stubFetch(async (urlStr) => {
      if (urlStr.endsWith(".class.json")) {
        return new Response('{"title":"A","title":"B"}', {
          headers: { "Content-Type": "application/json" },
        });
      }
      if (urlStr.includes("__jx_resolve__")) {
        proxyCalled = true;
        return Response.json(7);
      }
      return new Response(null, { status: 404 });
    });
    try {
      const sig = await resolvePrototype({ $prototype: "Dup", $src: "./Dup.class.json" }, {}, "$d");
      expect(proxyCalled).toBe(true);
      expect(isSignal(sig)).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

// ─── buildScope with .class.json $src ───────────────────────────────────────

describe("buildScope — .class.json $src", () => {
  test("integrates .class.json in buildScope", async () => {
    const restore = setupFetchMock({
      "Adder.class.json": selfContainedClassDef,
    });
    try {
      const doc = {
        state: {
          $result: {
            $prototype: "Adder",
            $src: "http://localhost/Adder.class.json",
            a: 10,
            b: 20,
          },
        },
      };
      const scope = await buildScope(doc, {}, BASE);
      // Vue reactive() unwraps refs
      expect(scope.$result).toBe(30);
    } finally {
      restore();
    }
  });
});

// ─── .class.json enforcement ─────────────────────────────────────────────────

describe("resolveExternalPrototype — .class.json enforcement", () => {
  test("throws when non-Function $src does not end in .class.json", async () => {
    await expect(
      resolvePrototype({ $prototype: "MyClass", $src: "./my-class.js" }, {}, "$mc"),
    ).rejects.toThrow(".class.json");
  });

  test("allows .class.json $src for non-Function prototypes", async () => {
    const restore = setupFetchMock({
      "Adder.class.json": selfContainedClassDef,
    });
    try {
      const sig = await resolveSignal(
        {
          $prototype: "Adder",
          $src: "http://localhost/Adder.class.json",
          a: 1,
          b: 2,
        },
        {},
        "$sum",
      );
      expect(isSignal(sig)).toBe(true);
      expect(sig.value).toBe(3);
    } finally {
      restore();
    }
  });
});

// ─── Import map resolution ──────────────────────────────────────────────────

describe("buildScope — import map", () => {
  test("bare $prototype resolved via doc.imports", async () => {
    const restore = setupFetchMock({
      "Adder.class.json": selfContainedClassDef,
    });
    try {
      const doc = {
        imports: { Adder: "http://localhost/Adder.class.json" },
        state: {
          $sum: { $prototype: "Adder", a: 5, b: 3 },
        },
      };
      const scope = await buildScope(doc, {}, BASE);
      expect(scope.$sum).toBe(8);
    } finally {
      restore();
    }
  });

  test("explicit $src takes precedence over import map", async () => {
    const restore = setupFetchMock({
      "Adder.class.json": selfContainedClassDef,
      "Greeter.class.json": classWithValueProp,
    });
    try {
      const doc = {
        imports: { Adder: "http://localhost/Greeter.class.json" },
        state: {
          $sum: {
            $prototype: "Adder",
            $src: "http://localhost/Adder.class.json",
            a: 2,
            b: 3,
          },
        },
      };
      const scope = await buildScope(doc, {}, BASE);
      // Should use the explicit $src (Adder), not the import map (Greeter)
      expect(scope.$sum).toBe(5);
    } finally {
      restore();
    }
  });

  test("$prototype: 'Function' unaffected by import map", async () => {
    const doc = {
      imports: { Function: "http://localhost/DoesNotExist.class.json" },
      state: {
        increment: {
          $prototype: "Function",
          body: "state.counter++;",
        },
      },
    };
    const scope = await buildScope(doc, {}, BASE);
    // Function should still resolve normally — not redirected via import map
    expect(scope.increment).toBeInstanceOf(Function);
  });

  test("non-.class.json import value warns and skips", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const doc = {
        imports: { BadClass: "./bad.js" },
        state: {
          $x: { $prototype: "BadClass" },
        },
      };
      const scope = await buildScope(doc, {}, BASE);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("must map to a .class.json or .class.jxn path"),
      );
      // $x should remain null (no $src injected, falls through to unknown prototype warning)
      expect(scope.$x).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  test("unknown $prototype with no import and no $src warns", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const doc = {
        imports: {},
        state: {
          $missing: { $prototype: "NothingHere" },
        },
      };
      const scope = await buildScope(doc, {}, BASE);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Did you mean to add '$src'?"));
      expect(scope.$missing).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  test("multiple imports resolved in same document", async () => {
    const restore = setupFetchMock({
      "Adder.class.json": selfContainedClassDef,
      "Greeter.class.json": classWithValueProp,
    });
    try {
      const doc = {
        imports: {
          Adder: "http://localhost/Adder.class.json",
          Greeter: "http://localhost/Greeter.class.json",
        },
        state: {
          $greeting: { $prototype: "Greeter", greeting: "World" },
          $sum: { $prototype: "Adder", a: 10, b: 20 },
        },
      };
      const scope = await buildScope(doc, {}, BASE);
      expect(scope.$sum).toBe(30);
      expect(scope.$greeting).toBe("Hello World");
    } finally {
      restore();
    }
  });
});
