import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import {
  CLASS_CONTRACTS,
  ISLAND_CLASS_PREFIXES,
  collectSources,
  report,
  runCli,
  surfacePurityFindings,
} from "../scripts/check-surface-purity";

const KIT = ["jx-icon", "jx-menu"];

describe("surface purity", () => {
  test("a Spectrum tag in a surface document is NOT this gate's finding any more", () => {
    /* It was, and the rule is retired rather than kept as a matcher over a dead string: two gates
       cover it between them and in both directions. `check-styles.ts` bans `sp-` anywhere in the
       package with an empty allow-list, and `check-icons.ts` fails on a `"tagName": "jx-*"` the kit
       will not define — the general form of the question this rule only ever asked about one
       library. Deleting the assertion outright would leave nothing saying the coverage moved. */
    expect(
      surfacePurityFindings(
        [
          {
            path: "src/surfaces/menu.json",
            text: '{\n  "tagName": "div",\n  "children": [{ "tagName": "sp-menu" }]\n}',
          },
        ],
        KIT,
      ),
    ).toEqual([]);
  });

  test("a kit tag inside a lit template is a finding; a Studio-owned jx- element is not", () => {
    const findings = surfacePurityFindings(
      [
        {
          path: "src/panels/toolbar.ts",
          text: 'const t = html`<div><jx-icon name="plus"></jx-icon><jx-value-selector></jx-value-selector></div>`;',
        },
      ],
      KIT,
    );
    expect(findings.length).toBe(1);
    expect(findings[0]!.text).toContain("<jx-icon>");
    expect(findings[0]!.file).toBe("src/panels/toolbar.ts");
  });

  test("an adapter importing lit is a finding; any other module may", () => {
    const adapter = { path: "src/surfaces/menu.ts", text: 'import { html } from "lit-html";\n' };
    const panel = { path: "src/panels/x.ts", text: 'import { html } from "lit-html";\n' };
    expect(surfacePurityFindings([adapter], KIT).map((f) => f.text)).toEqual([
      expect.stringContaining("adapter imports lit"),
    ]);
    expect(surfacePurityFindings([panel], KIT)).toEqual([]);
  });

  test("a specimen importing a value from the shell is a finding; its adapter's types are not", () => {
    const path = "src/surfaces/menu.specimen.ts";
    const clean = [
      'import { reactive } from "../reactivity";',
      'import { defineSpecimen } from "./specimen";',
      'import type { MenuScope } from "./menu";',
      "import type {",
      "  ProjectedRow,",
      '} from "./menu";',
    ].join("\n");
    expect(surfacePurityFindings([{ path, text: clean }], KIT)).toEqual([]);

    const leaky = [
      'import { reactive } from "../reactivity";',
      "import {",
      "  shell,",
      '} from "../shell";',
      'import "../store";',
      'const late = import("./menu");',
    ].join("\n");
    const findings = surfacePurityFindings([{ path, text: leaky }], KIT);
    expect(findings.map((f) => f.line)).toEqual([2, 5, 6]);
    expect(findings.map((f) => f.text)).toEqual([
      expect.stringContaining('"../shell"'),
      expect.stringContaining('"../store"'),
      expect.stringContaining('"./menu"'),
    ]);
    // The rule is the specimen's alone: an adapter imports the shell by design.
    expect(surfacePurityFindings([{ path: "src/surfaces/menu.ts", text: leaky }], KIT)).toEqual([]);
  });

  test("files outside src, tests, and clean sources yield nothing", () => {
    expect(
      surfacePurityFindings(
        [
          { path: "tests/x.test.ts", text: "html`<jx-icon>`" },
          { path: "src/surfaces/clean.json", text: '{ "tagName": "jx-icon" }' },
          { path: "src/surfaces/clean.ts", text: 'import { mountSurface } from "../ui/surface";' },
        ],
        KIT,
      ),
    ).toEqual([]);
  });

  test("a class in a surface document is a finding, and a platform contract is not", () => {
    const bad = surfacePurityFindings([
      {
        path: "src/surfaces/x.json",
        text: '{\n  "attributes": {\n    "class": "resize-handle"\n  }\n}',
      },
    ]);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatchObject({ file: "src/surfaces/x.json", line: 3 });
    expect(bad[0]!.text).toContain("writes the class `resize-handle`");
    expect(
      surfacePurityFindings([
        {
          path: "src/surfaces/x.json",
          text: '{ "attributes": { "class": "app-region-no-drag" } }',
        },
      ]),
    ).toEqual([]);
  });

  test("a computed class in a surface document is a finding", () => {
    const templated = surfacePurityFindings([
      { path: "src/surfaces/x.json", text: '{ "attributes": { "class": "tab-${state.kind}" } }' },
    ]);
    const bound = surfacePurityFindings([
      {
        path: "src/surfaces/x.json",
        text: '{ "attributes": { "class": { "$ref": "#/state/c" } } }',
      },
    ]);
    expect(templated).toHaveLength(1);
    expect(templated[0]!.text).toContain("computes a class");
    expect(bound).toHaveLength(1);
    expect(bound[0]!.text).toContain("computes a class");
  });

  test("an adapter that writes a class onto its document is a finding, and a contract or a comment is not", () => {
    const run = (path: string, text: string) => surfacePurityFindings([{ path, text }]);
    const written = run("src/surfaces/x.ts", 'el.classList.add("is-open");');
    expect(written).toHaveLength(1);
    expect(written[0]!.text).toContain("writes the class `is-open`");
    const computed = run("src/surfaces/x.ts", "el.classList.toggle(DOCK_CLASS[id], on);");
    expect(computed).toHaveLength(1);
    expect(computed[0]!.text).toContain("computes a class");
    expect(
      run("src/surfaces/x.ts", 'el.className = name;\nel.setAttribute("class", name);'),
    ).toHaveLength(2);
    expect(run("src/surfaces/x.ts", "if (el.className == name) {}")).toEqual([]);
    expect(run("src/surfaces/x.ts", 'rootEl.classList.add("app-region-drag");')).toEqual([]);
    expect(run("src/surfaces/x.ts", '// classList.add("is-open")')).toEqual([]);
    expect(run("src/panels/x.ts", 'el.classList.add("is-open");')).toEqual([]);
  });

  test("a surface style that selects a class is a finding unless the markup is third-party or an island's", () => {
    const style = (key: string, extra = "") =>
      surfacePurityFindings([
        {
          path: "src/surfaces/x.json",
          text: `{ "style": { ${extra}"${key.replaceAll('"', String.raw`\"`)}": { "color": "red" } } }`,
        },
      ]);
    for (const key of [
      '& [part="edit-column"].is-resizing::after',
      '& [part="doc-header"] .doc-header',
    ]) {
      const found = style(key);
      expect(found, key).toHaveLength(1);
      expect(found[0]!.text).toContain("selects");
    }
    expect(style("& .tabulator .tabulator-row")).toEqual([]);
    expect(style("& .tabulator-cell.jx-grid-cell--dirty")).toEqual([]);
    expect(style("& .app-region-drag")).toEqual([]);
    expect(
      surfacePurityFindings([
        {
          path: "src/surfaces/x.json",
          text: '{ "style": { "$description": "the `.is-resizing` class", "color": "red" } }',
        },
      ]),
    ).toEqual([]);
  });

  test("the contracts and island prefixes are what the gate documents", () => {
    expect([...CLASS_CONTRACTS].toSorted()).toEqual(["app-region-drag", "app-region-no-drag"]);
    expect(ISLAND_CLASS_PREFIXES).toEqual(["jx-grid-"]);
  });

  test("the CLI returns 1 over a surface document that writes a class", () => {
    const dir = join(tmpdir(), `jx-purity-class-${process.pid}`);
    mkdirSync(join(dir, "src", "surfaces"), { recursive: true });
    writeFileSync(join(dir, "src", "surfaces", "bad.json"), '{ "attributes": { "class": "x" } }');
    const logs: string[] = [];
    const real = console.log;
    console.log = (...a: unknown[]) => logs.push(a.join(" "));
    try {
      expect(runCli(dir)).toBe(1);
    } finally {
      console.log = real;
      rmSync(dir, { force: true, recursive: true });
    }
    expect(logs.join("\n")).toContain("writes the class");
  });

  test("the package is clean today", () => {
    const root = resolve(import.meta.dir, "..");
    const sources = collectSources(root);
    expect(sources.length).toBeGreaterThan(100);
    expect(surfacePurityFindings(sources)).toEqual([]);
  });

  test("the CLI prints the report and hands back an exit code", () => {
    /* The entry point is a function returning the code rather than a `process.exit` inside
       `import.meta.main`, for the reason check-icons.ts and check-styles.ts give at theirs: one is
       runnable from a test and the other is not. This is what asserts it stayed that way. */
    const logs: string[] = [];
    const real = console.log;
    console.log = (...a: unknown[]) => logs.push(a.join(" "));
    try {
      expect(runCli(resolve(import.meta.dir, ".."))).toBe(0);
    } finally {
      console.log = real;
    }
    expect(logs.join("\n")).toContain("no kit tag in a lit template");
  });

  test("the CLI returns 1 over a tree that is not pure, and says why", () => {
    const dir = join(tmpdir(), `jx-purity-cli-${process.pid}`);
    mkdirSync(join(dir, "src", "surfaces"), { recursive: true });
    writeFileSync(join(dir, "src", "surfaces", "bad.ts"), 'import { html } from "lit-html";\n');
    const logs: string[] = [];
    const real = console.log;
    console.log = (...a: unknown[]) => logs.push(a.join(" "));
    try {
      expect(runCli(dir)).toBe(1);
    } finally {
      console.log = real;
      rmSync(dir, { force: true, recursive: true });
    }
    expect(logs.join("\n")).toContain("adapter imports lit");
  });

  test("the report names each finding by path and line, and is green with none", () => {
    const root = resolve(import.meta.dir, "..");
    const red = report(
      [
        {
          file: "src/panels/x.ts",
          line: 3,
          text: "a lit template renders the kit element <jx-icon>",
        },
      ],
      root,
    );
    expect(red.failed).toBe(true);
    expect(red.lines[0]).toContain("1 finding(s)");
    expect(red.lines[1]).toContain("src/panels/x.ts:3");
    const green = report([], root);
    expect(green.failed).toBe(false);
    expect(green.lines.join("\n")).toContain("no kit tag in a lit template");
  });
});
