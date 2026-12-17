import { describe, expect, test } from "bun:test";
import {
  assertModuleScripts,
  CLIENT_SCRIPT_REF,
  findScriptAdvice,
  hasModuleScripts,
  isModuleScript,
  isRelativeScriptSrc,
  isRunnableScript,
  isScriptSpecifier,
  isTypeScriptPath,
  moduleScriptElement,
  moduleScriptIds,
  moduleScriptIndex,
  moduleScriptProblems,
  moduleScripts,
  moduleScriptSide,
  parseScriptSpecifier,
  qualifyScripts,
  SCRIPT_SPECIFIER_PREFIX,
  scriptRefSide,
  scriptSpecifier,
  SERVER_SCRIPT_REF,
  withoutModuleScripts,
  withoutServerScript,
} from "../src/document-scripts.ts";
import { parseJxn, serializeJxn } from "../src/jxn/index.ts";
import { validateDocument } from "../src/schema.ts";
import type { JxDocument, JxElement } from "../types.ts";

/** A client module script, as a document carries one. */
function client(text: string, id?: string): JxElement {
  return {
    attributes: id === undefined ? { type: "module" } : { id, type: "module" },
    tagName: "script",
    textContent: text,
  };
}

/** A server module script. */
function server(text: string): JxElement {
  return { attributes: { type: "module" }, tagName: "script", textContent: text, timing: "server" };
}

describe("isRunnableScript", () => {
  test("is true for a classic script and a module script", () => {
    for (const type of [
      undefined,
      "",
      "module",
      " Module ",
      "text/javascript",
      "TEXT/JAVASCRIPT",
    ]) {
      const attributes = type === undefined ? {} : { type };
      expect(isRunnableScript({ attributes, tagName: "script" })).toBe(true);
    }
    expect(isRunnableScript({ tagName: "script" })).toBe(true);
    expect(
      isRunnableScript({ attributes: { type: "application/ecmascript" }, tagName: "script" }),
    ).toBe(true);
  });

  test("is false for a data block and for anything that is not a script", () => {
    for (const type of ["application/ld+json", "importmap", "application/json", "text/plain"]) {
      expect(isRunnableScript({ attributes: { type }, tagName: "script" })).toBe(false);
    }
    expect(isRunnableScript({ tagName: "style" })).toBe(false);
    expect(isRunnableScript("script")).toBe(false);
    expect(isRunnableScript(null)).toBe(false);
  });
});

describe("isModuleScript", () => {
  test("is a module script with text and no src", () => {
    expect(isModuleScript(client("export {}"))).toBe(true);
    expect(isModuleScript(client(""))).toBe(true);
  });

  test("is not a classic script or an external module, and a textless one is an empty module", () => {
    expect(isModuleScript({ tagName: "script", textContent: "x()" })).toBe(false);
    expect(
      isModuleScript({
        attributes: { src: "./a.js", type: "module" },
        tagName: "script",
        textContent: "",
      }),
    ).toBe(false);
    expect(isModuleScript({ attributes: { type: "module" }, tagName: "script" })).toBe(true);
    expect(
      moduleScripts({ children: [{ attributes: { type: "module" }, tagName: "script" }] }),
    ).toEqual({
      client: "",
    });
    expect(
      isModuleScript({ attributes: { type: "module" }, tagName: "div", textContent: "" }),
    ).toBe(false);
  });

  test("moduleScriptSide reads timing", () => {
    expect(moduleScriptSide(client("a"))).toBe("client");
    expect(moduleScriptSide(server("b"))).toBe("server");
  });
});

describe("reading a document's module scripts", () => {
  const doc: JxDocument = {
    children: [{ tagName: "p" }, server("s"), client("c"), client("second")],
    tagName: "my-counter",
  };

  test("moduleScripts holds each side's text, the first module script winning", () => {
    expect(moduleScripts(doc)).toEqual({ client: "c", server: "s" });
    expect(moduleScripts({ tagName: "div" })).toEqual({});
    // SAFETY: a repeater in the children slot, which is no list of module scripts.
    expect(moduleScripts({ children: { $prototype: "Array" } as never, tagName: "div" })).toEqual(
      {},
    );
  });

  test("moduleScriptIndex is where a side's module script stands, or -1", () => {
    expect(moduleScriptIndex(doc, "client")).toBe(2);
    expect(moduleScriptIndex(doc, "server")).toBe(1);
    expect(moduleScriptIndex({ tagName: "div" }, "client")).toBe(-1);
  });

  test("hasModuleScripts", () => {
    expect(hasModuleScripts(doc)).toBe(true);
    expect(hasModuleScripts({ children: [{ tagName: "script", textContent: "x" }] })).toBe(false);
  });

  test("moduleScriptElement makes the element for a side", () => {
    expect(moduleScriptElement("client", "a")).toEqual(client("a"));
    expect(moduleScriptElement("server", "b")).toEqual(server("b"));
  });

  test("withoutModuleScripts leaves the rest of the root's children", () => {
    expect(withoutModuleScripts(doc).children).toEqual([{ tagName: "p" }]);
    const plain: JxDocument = { children: [{ tagName: "p" }], tagName: "div" };
    expect(withoutModuleScripts(plain)).toBe(plain);
  });
});

describe("moduleScriptProblems", () => {
  test("is empty for a document with one of each side at the root", () => {
    expect(moduleScriptProblems({ children: [client("a"), server("b")], tagName: "x-a" })).toEqual(
      [],
    );
  });

  test("reports a second module script for a side", () => {
    const problems = moduleScriptProblems({ children: [client("a"), client("b")], tagName: "x-a" });
    expect(problems).toEqual([
      {
        message: "A document has one client module script, and this is a second one",
        path: ["children", 1],
      },
    ]);
  });

  test("reports a module script below the root's children", () => {
    const problems = moduleScriptProblems({
      children: [{ children: [client("a")], tagName: "div" }],
      tagName: "x-a",
    });
    expect(problems.map((problem) => problem.path)).toEqual([["children", 0, "children", 0]]);
    expect(problems[0]?.message).toStartWith(
      "A module script is one of its document's own modules",
    );
  });

  test("finds a module script held as an element's member, such as a repeater's map", () => {
    expect(
      moduleScriptProblems({
        children: [
          { tagName: "ul", children: { $prototype: "Array", items: [1], map: client("x") } },
        ],
        tagName: "x-a",
      }).map((problem) => problem.path),
    ).toEqual([["children", 0, "children", "map"]]);
  });

  test("does not walk $head, state or $defs", () => {
    expect(
      // SAFETY: a script under `$defs` or `state` is never a schema or an entry, which is the point.
      moduleScriptProblems({
        $defs: { A: client("x") as never },
        $head: [client("a")],
        state: { row: client("b") as never },
        tagName: "x-a",
      }),
    ).toEqual([]);
  });

  test("assertModuleScripts throws naming the first problem and where it is", () => {
    expect(() =>
      assertModuleScripts({ children: [client("a"), client("b")] }, "pages/a.jxn"),
    ).toThrow("pages/a.jxn at /children/1: A document has one client module script");
    expect(() => assertModuleScripts({ children: [client("a")] }, "pages/a.jxn")).not.toThrow();
  });
});

describe("moduleScriptIds", () => {
  test("reads an id attribute or the id property, the first module script with one winning", () => {
    const ids = moduleScriptIds({
      children: [
        client("a", "logic"),
        { ...server("b"), id: "api" },
        client("c", "logic"),
        client("d", ""),
        { attributes: { id: "plain" }, tagName: "script", textContent: "x" },
      ],
    });
    expect([...ids]).toEqual([
      ["logic", "client"],
      ["api", "server"],
    ]);
  });

  test("scriptRefSide reads an id only when given the ids", () => {
    const api = server("b");
    api.id = "api";
    const ids = moduleScriptIds({ children: [api] });
    expect(scriptRefSide("#api", ids)).toBe("server");
    expect(scriptRefSide("#api")).toBeNull();
    expect(scriptRefSide("#other", ids)).toBeNull();
    expect(scriptRefSide("api", ids)).toBeNull();
  });
});

describe("scriptRefSide", () => {
  test("names the side an authored reference means", () => {
    expect(scriptRefSide(CLIENT_SCRIPT_REF)).toBe("client");
    expect(scriptRefSide(SERVER_SCRIPT_REF)).toBe("server");
  });

  test("is null for every other $src", () => {
    expect(scriptRefSide("./counter.ts")).toBeNull();
    expect(scriptRefSide("npm:lodash")).toBeNull();
    expect(scriptRefSide("#clients")).toBeNull();
    expect(scriptRefSide("jx-script:a.jxn#client")).toBeNull();
  });
});

describe("isTypeScriptPath", () => {
  test("is true for each TypeScript module extension, in any case", () => {
    for (const path of ["/lib/a.ts", "/lib/a.mts", "/lib/a.cts", "/LIB/A.TS"]) {
      expect(isTypeScriptPath(path)).toBe(true);
    }
  });

  test("is false for anything a browser imports as written", () => {
    for (const path of ["/lib/a.js", "/lib/a.tsx", "/lib/ts", "/lib/a.ts.json", "/lib/a.jxn"]) {
      expect(isTypeScriptPath(path)).toBe(false);
    }
  });
});

describe("withoutServerScript", () => {
  test("leaves the server module out and keeps everything else", () => {
    const doc: JxDocument = {
      children: [client("export const a = 1;"), server("export const b = 2;"), { tagName: "p" }],
      tagName: "div",
    };
    expect(withoutServerScript(doc)).toEqual({
      children: [client("export const a = 1;"), { tagName: "p" }],
      tagName: "div",
    });
    // The document given is not changed.
    expect(moduleScripts(doc).server).toBe("export const b = 2;");
  });

  test("returns a document with no server module as it is", () => {
    const clientOnly: JxDocument = { children: [client("export const a = 1;")] };
    const plain: JxDocument = { tagName: "div" };
    expect(withoutServerScript(clientOnly)).toBe(clientOnly);
    expect(withoutServerScript(plain)).toBe(plain);
  });
});

describe("scriptSpecifier", () => {
  test("names the document and the side", () => {
    expect(scriptSpecifier("components/counter.jxn", "client")).toBe(
      "jx-script:components/counter.jxn#client",
    );
    expect(scriptSpecifier("pages/index.json", "server")).toBe(
      `${SCRIPT_SPECIFIER_PREFIX}pages/index.json#server`,
    );
  });

  test("spells one document one way, whatever the platform wrote", () => {
    expect(scriptSpecifier(String.raw`components\forms\field.jxn`, "client")).toBe(
      "jx-script:components/forms/field.jxn#client",
    );
    expect(scriptSpecifier("./components/counter.jxn", "client")).toBe(
      scriptSpecifier("components/counter.jxn", "client"),
    );
  });
});

describe("parseScriptSpecifier", () => {
  test("reads back what scriptSpecifier wrote", () => {
    expect(parseScriptSpecifier(scriptSpecifier("layouts/base.jxn", "server"))).toEqual({
      path: "layouts/base.jxn",
      side: "server",
    });
    expect(parseScriptSpecifier("jx-script:a#b.jxn#client")).toEqual({
      path: "a#b.jxn",
      side: "client",
    });
  });

  test("is null for anything else", () => {
    expect(parseScriptSpecifier("./counter.ts")).toBeNull();
    expect(parseScriptSpecifier("#client")).toBeNull();
    expect(parseScriptSpecifier("jx-script:counter.jxn")).toBeNull();
    expect(parseScriptSpecifier("jx-script:#client")).toBeNull();
    expect(parseScriptSpecifier("jx-script:counter.jxn#worker")).toBeNull();
  });

  test("isScriptSpecifier reads only the prefix", () => {
    expect(isScriptSpecifier("jx-script:counter.jxn#client")).toBe(true);
    expect(isScriptSpecifier("#client")).toBe(false);
  });
});

describe("qualifyScripts", () => {
  const counter: JxDocument = {
    children: [
      client('export function bump(state) { state.count += 1 } // $src: "#client"', "logic"),
      server("export async function history() { return [] }"),
      {
        children: [
          {
            state: { nested: { $prototype: "Function", $src: "#client", $export: "bump" } },
            tagName: "span",
          },
        ],
        tagName: "div",
      },
      "text",
    ],
    state: {
      bump: { $prototype: "Function", $src: "#client" },
      count: 0,
      external: { $prototype: "Function", $src: "./counter.ts" },
      history: { $export: "history", $src: "#server", timing: "server" },
      named: { $prototype: "Function", $src: "#logic", $export: "bump" },
      unknown: { $prototype: "Function", $src: "#nothing" },
    },
    tagName: "my-counter",
  };

  test("gives every reference the document it was written in", () => {
    const qualified = qualifyScripts(counter, "components/counter.jxn");
    expect(qualified.state?.bump).toEqual({
      $prototype: "Function",
      $src: "jx-script:components/counter.jxn#client",
    });
    expect(qualified.state?.history).toEqual({
      $export: "history",
      $src: "jx-script:components/counter.jxn#server",
      timing: "server",
    });
    expect(JSON.stringify(qualified.children)).toContain(
      '"$src":"jx-script:components/counter.jxn#client"',
    );
  });

  test("names a module script by its id", () => {
    const qualified = qualifyScripts(counter, "components/counter.jxn");
    expect(qualified.state?.named).toEqual({
      $export: "bump",
      $prototype: "Function",
      $src: "jx-script:components/counter.jxn#client",
    });
    expect(qualified.state?.unknown).toBe(counter.state?.unknown);
  });

  test("leaves every other $src, and the script text, as written", () => {
    const qualified = qualifyScripts(counter, "components/counter.jxn");
    expect(qualified.state?.external).toBe(counter.state?.external);
    expect(moduleScripts(qualified)).toEqual(moduleScripts(counter));
    expect(qualified.state?.count).toBe(0);
  });

  test("does not change the document it was given", () => {
    const before = JSON.stringify(counter);
    qualifyScripts(counter, "components/counter.jxn");
    expect(JSON.stringify(counter)).toBe(before);
  });

  test("two documents with the same reference name two modules", () => {
    const page = qualifyScripts(counter, "pages/index.jxn");
    const layout = qualifyScripts(counter, "layouts/base.jxn");
    expect(page.state?.bump).not.toEqual(layout.state?.bump);
  });

  test("a document with nothing to qualify is returned as it is", () => {
    const plain: JxDocument = {
      children: [{ tagName: "p", textContent: "hi" }],
      state: { load: { $prototype: "Function", $src: "./load.ts" } },
      tagName: "div",
    };
    expect(qualifyScripts(plain, "pages/plain.json")).toBe(plain);
  });

  test("qualifying twice changes nothing", () => {
    const once = qualifyScripts(counter, "components/counter.jxn");
    expect(qualifyScripts(once, "somewhere/else.jxn")).toBe(once);
  });
});

describe("module scripts in Jx Notation", () => {
  test("a document's modules survive a round trip through .jxn", () => {
    const text = [
      "my-counter {",
      '    script type=module #"""',
      '        import { clamp } from "./math.ts"',
      "        export function bump(state: { count: number }): void {",
      "            state.count = clamp(state.count + 1, 0, 10)",
      "        }",
      '        """#',
      '    script type=module timing=server "export async function history() { return [] }"',
      "    state {",
      "        count 0",
      '        (fn)bump $src="#client"',
      "    }",
      "}",
      "",
    ].join("\n");
    const doc = parseJxn(text);
    expect(moduleScripts(doc)).toEqual({
      client: [
        'import { clamp } from "./math.ts"',
        "export function bump(state: { count: number }): void {",
        "    state.count = clamp(state.count + 1, 0, 10)",
        "}",
      ].join("\n"),
      server: "export async function history() { return [] }",
    });
    expect(parseJxn(serializeJxn(doc))).toEqual(doc);
  });
});

describe("module scripts in the document schema", () => {
  test("a document carrying both modules validates", async () => {
    const result = await validateDocument({
      children: [
        {
          attributes: { type: "module" },
          tagName: "script",
          textContent: "export function bump(state) { state.count += 1 }",
        },
        {
          attributes: { type: "module" },
          tagName: "script",
          textContent: "export async function history() { return [] }",
          timing: "server",
        },
      ],
      state: {
        bump: { $prototype: "Function", $src: "#client" },
        count: 0,
        history: { $export: "history", $src: "#server", timing: "server" },
      },
      tagName: "my-counter",
    });
    expect(result.errors).toBeNull();
    expect(result.valid).toBe(true);
  });
});

describe("isRelativeScriptSrc", () => {
  test("is true for a script file beside the document", () => {
    expect(isRelativeScriptSrc("./counter.js")).toBe(true);
    expect(isRelativeScriptSrc("../lib/format.ts")).toBe(true);
  });

  test("is false for every $src with no other spelling", () => {
    expect(isRelativeScriptSrc("npm:lodash-es")).toBe(false);
    expect(isRelativeScriptSrc("jx-ui:/behaviors/dialog.ts")).toBe(false);
    expect(isRelativeScriptSrc("/lib/x.js")).toBe(false);
    expect(isRelativeScriptSrc("https://example.com/x.js")).toBe(false);
    expect(isRelativeScriptSrc("@jxsuite/md")).toBe(false);
    expect(isRelativeScriptSrc("./lib/Weather.class.json")).toBe(false);
    expect(isRelativeScriptSrc(CLIENT_SCRIPT_REF)).toBe(false);
    expect(isRelativeScriptSrc("jx-script:a.jxn#client")).toBe(false);
  });
});

describe("findScriptAdvice", () => {
  test("advises moving a relative $src into the document's script", () => {
    const advice = findScriptAdvice({
      state: {
        bump: { $prototype: "Function", $src: "./counter.js" },
        history: { $export: "history", $src: "../server/history.ts", timing: "server" },
      },
      tagName: "my-counter",
    });
    expect(advice.map((entry) => [entry.rule, entry.path])).toEqual([
      ["relative-src", ["state", "bump"]],
      ["relative-src", ["state", "history"]],
    ]);
    expect(advice[0]?.message).toBe(
      '"bump" imports ./counter.js, which the document could carry as its own script',
    );
    expect(advice[0]?.detail).toContain('$src: "#client"');
  });

  test("says nothing about a package, a kit behaviour, a class schema or the script itself", () => {
    expect(
      findScriptAdvice({
        children: [client("export const bump = () => {}")],
        state: {
          bump: { $prototype: "Function", $src: "#client" },
          debounce: { $prototype: "Function", $src: "npm:lodash-es" },
          forecast: { $prototype: "Forecast", $src: "./lib/Forecast.class.json" },
          open: { $prototype: "Function", $src: "jx-ui:/behaviors/dialog.ts" },
        },
        tagName: "my-counter",
      }),
    ).toEqual([]);
  });

  test("finds a handler written on an element, and names it by where it is", () => {
    const advice = findScriptAdvice({
      children: [
        { onclick: { $prototype: "Function", $src: "./counter.js" }, tagName: "button" },
        { $map: [{ $prototype: "Function", $src: "./rows.js" }], tagName: "ul" },
      ],
      tagName: "my-counter",
    });
    expect(advice.map((entry) => entry.path)).toEqual([
      ["children", 0, "onclick"],
      ["children", 1, "$map", 0],
    ]);
    expect(advice[0]?.message).toStartWith('"onclick" imports');
    expect(advice[1]?.message).toStartWith("this entry imports");
  });

  test("does not read the script's own text for entries", () => {
    const doc: JxDocument = {
      children: [client('export const x = { $src: "./x.js" }')],
      tagName: "my-counter",
    };
    expect(findScriptAdvice(doc)).toEqual([]);
  });

  test("reads an entry naming its client module by id", () => {
    const doc: JxDocument = {
      children: [client("export const bump = () => {}; export const chart = () => {}", "logic")],
      state: {
        bump: { $prototype: "Function", $src: "#logic" },
        chart: { $lazy: true, $prototype: "Function", $src: "#client" },
      },
      tagName: "my-chart",
    };
    expect(findScriptAdvice(doc).map((entry) => entry.rule)).toEqual(["lazy-shares-script"]);
  });

  test("leaves a $lazy entry its own module", () => {
    expect(
      findScriptAdvice({
        state: { chart: { $lazy: true, $prototype: "Function", $src: "./chart.js" } },
        tagName: "my-chart",
      }),
    ).toEqual([]);
  });

  test("advises that $lazy defers nothing in a script another entry loads up front", () => {
    const doc: JxDocument = {
      children: [client("export const bump = () => {}; export const chart = () => {}")],
      state: {
        bump: { $prototype: "Function", $src: "#client" },
        chart: { $lazy: true, $prototype: "Function", $src: "#client" },
      },
      tagName: "my-chart",
    };
    const advice = findScriptAdvice(doc);
    expect(advice.map((entry) => [entry.rule, entry.path])).toEqual([
      ["lazy-shares-script", ["state", "chart"]],
    ]);
    expect(advice[0]?.message).toBe(
      '"chart" is $lazy, but the script it is in loads with the page',
    );
    // The same document once a host has given it its address says the same.
    expect(findScriptAdvice(qualifyScripts(doc, "components/chart.jxn"))).toEqual(advice);
  });

  test("says nothing when every entry in the script is $lazy, or the eager one is the server's", () => {
    expect(
      findScriptAdvice({
        children: [client("export const chart = () => {}"), server("export const rows = () => []")],
        state: {
          chart: { $lazy: true, $prototype: "Function", $src: "#client" },
          rows: { $src: "#server", timing: "server" },
        },
        tagName: "my-chart",
      }),
    ).toEqual([]);
  });
});
