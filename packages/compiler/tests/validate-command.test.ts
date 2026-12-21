/**
 * Validate-command.test.ts — `jx validate` whole-project walk
 *
 * Builds a fixture project (parser extension enabled), generates its bundled entry documents, and
 * drives validateProjectTree end-to-end: valid tree, invalid document, invalid class file, issue
 * formatting, and the self-containment gate on the committed entry documents — every ref form that
 * resolves for some consumer but not all of them (relative path, absolute URI, `$anchor`, pointer
 * to nothing) is rejected, while `$ref`-shaped strings in instance-data keywords are left alone.
 * Also pins the strict `$paths` source union the generated document schema now carries.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import { emitProjectSchema } from "@jxsuite/schema/project-schemas";
import type { ScriptSide } from "@jxsuite/schema/document-scripts";
import type { JsonObject, JsonValue, JxDocument, JxElement } from "@jxsuite/schema/types";
import { writeProjectSchemas } from "../src/site/schema-command";
import {
  formatProjectTreeIssues,
  formatProjectTreeLint,
  validateProjectTree,
} from "../src/site/validate-command";

/** One of a document's own modules (spec.md §23.2): a module script, the server's with timing. */
function moduleScript(text: string, side: ScriptSide = "client"): JxElement {
  const element: JxElement = {
    attributes: { type: "module" },
    tagName: "script",
    textContent: text,
  };
  if (side === "server") {
    element.timing = "server";
  }
  return element;
}

const TMP = resolve(import.meta.dir, "__test-validate-command__");

/** Writes `content` verbatim when it is a string (raw, possibly malformed text), as JSON otherwise. */
function writeFile(relPath: string, content: JsonValue | JxDocument) {
  const abs = resolve(TMP, relPath);
  mkdirSync(resolve(abs, ".."), { recursive: true });
  writeFileSync(abs, isString(content) ? content : JSON.stringify(content, null, 2), "utf8");
}

/** The committed `project.schema.json`, parsed; the generated entry document is always an object. */
function readEntrySchema(text: string): JsonObject {
  const schema: JsonValue = JSON.parse(text);
  if (!isJsonObject(schema)) {
    throw new TypeError("project.schema.json is not a JSON object");
  }
  return schema;
}

beforeAll(async () => {
  rmSync(TMP, { force: true, recursive: true });
  writeFile("project.json", {
    extensions: ["@jxsuite/parser"],
    name: "Validate Command Fixture",
  });
  writeFile("components/good-card.json", {
    children: [{ tagName: "p", textContent: "hello" }],
    state: { label: "hi" },
    tagName: "good-card",
  });
  writeFile("pages/index.json", {
    children: [{ tagName: "h1", textContent: "Home" }],
    tagName: "main",
  });
  // Nested page directory: the document walk must recurse into subdirectories.
  writeFile("pages/blog/post.json", {
    children: [{ tagName: "h2", textContent: "Post" }],
    tagName: "article",
  });
  writeFile("classes/Good.class.json", {
    $prototype: "Class",
    title: "Good",
  });
  await writeProjectSchemas(TMP);
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("validateProjectTree", () => {
  it("passes a fully valid project tree", async () => {
    const result = await validateProjectTree(TMP);
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
    // Project.json + 2 entry docs + 2 documents + 1 class + parser's project/document fragments.
    expect(result.checked).toBeGreaterThanOrEqual(7);
  });

  it("lints well-formed documents for overlay and accessibility defects, fatal only with strict", async () => {
    writeFile("pages/unnamed.json", {
      children: [{ tagName: "button" }, { attributes: { src: "/a.png" }, tagName: "img" }],
      tagName: "main",
    });
    try {
      const result = await validateProjectTree(TMP);
      // Advisory by default: the tree is well-formed, and the findings ride beside that verdict.
      expect(result.valid).toBe(true);
      expect(result.lint.map((finding) => [finding.file, finding.rule, finding.severity])).toEqual([
        ["pages/unnamed.json", "interactive-unnamed", "error"],
        ["pages/unnamed.json", "img-alt-missing", "error"],
      ]);
      expect(formatProjectTreeLint(result)[0]).toBe(
        "pages/unnamed.json: error: the <button> has no accessible name. [accessibility/interactive-unnamed, WCAG 4.1.2]",
      );
      const strict = await validateProjectTree(TMP, { strict: true });
      expect(strict.valid).toBe(false);
      expect(strict.issues).toEqual([]);
    } finally {
      rmSync(resolve(TMP, "pages/unnamed.json"), { force: true });
    }
  });

  it("a chosen tag whose discriminant a handler writes is an expression warning, and the tree stays valid under strict", async () => {
    writeFile("pages/link.json", {
      children: [
        {
          tagName: {
            $expression: {
              initial: "div",
              operator: "?:",
              target: { $ref: "#/state/href" },
              value: "a",
            },
          },
        },
      ],
      state: {
        go: { $expression: { operator: "=", target: { $ref: "#/state/href" }, value: "/x" } },
        href: "",
      },
      tagName: "main",
    });
    try {
      const strict = await validateProjectTree(TMP, { strict: true });
      expect(strict.valid).toBe(true);
      expect(formatProjectTreeLint(strict)).toEqual([
        expect.stringMatching(
          /^pages\/link\.json: warn: .*`#\/state\/href`.* \[expression\/tag-discriminant-written\]$/,
        ),
      ]);
    } finally {
      rmSync(resolve(TMP, "pages/link.json"), { force: true });
    }
  });

  it("files dialog and invoker-command defects under the dialog source", async () => {
    /* The three lints share one finding shape, and `source` is the only field that says which one
       spoke — it is what the CLI line cites and what a reader greps for. A dialog defect filed
       under `popover` would be a true finding with a false citation, so the whole finding is
       pinned, not just the rule. The dialog is named so accessibility stays silent, and the button
       names a target that is not there, which is the dialog module's own `command-target-missing`. */
    writeFile("pages/dialog-page.json", {
      children: [
        {
          attributes: { command: "show-modal", commandfor: "nope" },
          tagName: "button",
          textContent: "Open settings",
        },
        {
          attributes: { "aria-label": "Settings" },
          children: [{ tagName: "p", textContent: "Body" }],
          id: "settings",
          tagName: "dialog",
        },
      ],
      tagName: "div",
    });
    try {
      const result = await validateProjectTree(TMP);
      expect(result.valid).toBe(true);
      const onPage = result.lint.filter((f) => f.file === "pages/dialog-page.json");
      expect(onPage.map((f) => [f.source, f.rule, f.severity, f.path])).toEqual([
        ["dialog", "command-target-missing", "error", ["children", 0]],
        ["dialog", "dialog-no-invoker", "warn", ["children", 1]],
      ]);
      expect(onPage[0]!.message).toBe('commandfor="nope" names nothing in this document.');
      // No WCAG criterion on a dialog finding, so the citation is the bare source/rule pair.
      expect(formatProjectTreeLint(result)).toContain(
        'pages/dialog-page.json: error: commandfor="nope" names nothing in this document. [dialog/command-target-missing]',
      );
    } finally {
      rmSync(resolve(TMP, "pages/dialog-page.json"), { force: true });
    }
  });

  it("advises on a relative $src, and no option makes advice fail the tree (spec.md §23.2)", async () => {
    /* The document is right as it stands, so this is `info` and stays out of the verdict even
       under `strict`, which fails a tree on a lint ERROR. A package and the document's own script
       have no other spelling, and neither is mentioned. */
    writeFile("components/tally-card.json", {
      children: [
        moduleScript("export const reset = () => {}"),
        { tagName: "p", textContent: "tally" },
      ],
      state: {
        bump: { $prototype: "Function", $src: "./tally.js" },
        debounce: { $prototype: "Function", $src: "npm:lodash-es" },
        reset: { $prototype: "Function", $src: "#client" },
      },
      tagName: "tally-card",
    });
    try {
      const result = await validateProjectTree(TMP, { strict: true });
      expect(result.valid).toBe(true);
      expect(result.lint.map((f) => [f.file, f.source, f.rule, f.severity, f.path])).toEqual([
        ["components/tally-card.json", "module", "relative-src", "info", ["state", "bump"]],
      ]);
      expect(formatProjectTreeLint(result)).toEqual([
        'components/tally-card.json: info: "bump" imports ./tally.js, which the document could carry as its own script [module/relative-src]',
      ]);
    } finally {
      rmSync(resolve(TMP, "components/tally-card.json"), { force: true });
    }
  });

  it("reports a second module script, and one below the root, as errors (spec.md §23.2)", async () => {
    writeFile("components/twice-card.json", {
      children: [
        moduleScript("export const a = 1;"),
        moduleScript("export const b = 2;"),
        { children: [moduleScript("export const c = 3;")], tagName: "div" },
      ],
      tagName: "twice-card",
    });
    try {
      const result = await validateProjectTree(TMP, { strict: true });
      const found = result.lint.filter((f) => f.file === "components/twice-card.json");
      expect(found.map((f) => [f.source, f.rule, f.severity, f.path])).toEqual([
        ["module", "module-script", "error", ["children", 1]],
        ["module", "module-script", "error", ["children", 2, "children", 0]],
      ]);
      expect(found[0]!.message).toBe(
        "A document has one client module script, and this is a second one",
      );
      expect(formatProjectTreeLint(result).join("\n")).toContain("[module/module-script]");
    } finally {
      rmSync(resolve(TMP, "components/twice-card.json"), { force: true });
    }
  });

  it("a clean tree carries no lint, and a document with a schema error is not linted", async () => {
    const result = await validateProjectTree(TMP, { strict: true });
    expect(result.lint).toEqual([]);
    expect(result.valid).toBe(true);
    writeFile("components/broken.json", { children: [{ tagName: "button" }], tagName: 42 });
    try {
      const broken = await validateProjectTree(TMP);
      expect(broken.lint).toEqual([]);
      expect(broken.valid).toBe(false);
    } finally {
      rmSync(resolve(TMP, "components/broken.json"), { force: true });
    }
  });

  it("reports invalid documents and classes with file-scoped issues", async () => {
    writeFile("components/broken.json", { tagName: 42 });
    writeFile("classes/Bad.class.json", { $prototype: "Class" });
    try {
      const result = await validateProjectTree(TMP);
      expect(result.valid).toBe(false);
      const files = result.issues.map((issue) => issue.file);
      expect(files).toContain("components/broken.json");
      expect(files).toContain("classes/Bad.class.json");
      const lines = formatProjectTreeIssues(result);
      const text = lines.join("\n");
      expect(text).toContain("components/broken.json:");
      expect(text).toContain("required property 'title'");
    } finally {
      rmSync(resolve(TMP, "components/broken.json"), { force: true });
      rmSync(resolve(TMP, "classes/Bad.class.json"), { force: true });
    }
  });

  it("checks a class file in Jx Notation against the class schema (spec.md §22.7)", async () => {
    writeFile(
      "components/Good.class.jxn",
      'class Good\nscript type=module "export class Good {}"\n',
    );
    writeFile("classes/Wrong.class.jxn", "class Wrong\nformat 1\n");
    writeFile("classes/Unread.class.jxn", "class Unread Twice\n");
    try {
      const result = await validateProjectTree(TMP);
      const files = result.issues.map((issue) => issue.file);
      // Under components/ it is still a class, never a document.
      expect(files).not.toContain("components/Good.class.jxn");
      expect(files).toContain("classes/Wrong.class.jxn");
      const unread = result.issues.find((issue) => issue.file === "classes/Unread.class.jxn");
      expect(JSON.stringify(unread?.errors)).toContain("one value");
    } finally {
      rmSync(resolve(TMP, "components/Good.class.jxn"), { force: true });
      rmSync(resolve(TMP, "classes/Wrong.class.jxn"), { force: true });
      rmSync(resolve(TMP, "classes/Unread.class.jxn"), { force: true });
    }
  });

  it("a file that does not parse is an issue naming it, and the walk goes on", async () => {
    /* The scope is read before the document walk, and a definition that is not JSON must not abort
       it. Each file that fails to read is reported against its own name, and the files after it are
       still checked, so a run that finds one bad file does not hide the others. */
    writeFile("classes/Broken.class.json", "[");
    writeFile("pages/broken.json", "document_walk_reached");
    writeFile("pages/after.json", "also { broken");
    try {
      const result = await validateProjectTree(TMP);
      expect(result.valid).toBe(false);
      const files = result.issues.map((issue) => issue.file);
      expect(files).toContain("classes/Broken.class.json");
      expect(files).toContain("pages/broken.json");
      expect(files).toContain("pages/after.json");
      const page = result.issues.find((issue) => issue.file === "pages/broken.json");
      expect(JSON.stringify(page?.errors)).toContain("document_walk_reached");
    } finally {
      rmSync(resolve(TMP, "classes/Broken.class.json"), { force: true });
      rmSync(resolve(TMP, "pages/broken.json"), { force: true });
      rmSync(resolve(TMP, "pages/after.json"), { force: true });
    }
  });

  it("a repeated key is an issue naming the file and the key", async () => {
    writeFile("pages/repeat.json", '{"tagName":"div","state":{"a":1},"state":{"b":2}}');
    try {
      const result = await validateProjectTree(TMP);
      const issue = result.issues.find((entry) => entry.file === "pages/repeat.json");
      expect(JSON.stringify(issue?.errors)).toContain(String.raw`duplicate key \"state\"`);
    } finally {
      rmSync(resolve(TMP, "pages/repeat.json"), { force: true });
    }
  });

  it("an overflowing literal in a class definition is an issue", async () => {
    writeFile("classes/Big.class.json", '{"tagName":"x-big","n":1e400}');
    try {
      const result = await validateProjectTree(TMP);
      const issue = result.issues.find((entry) => entry.file === "classes/Big.class.json");
      expect(JSON.stringify(issue?.errors)).toContain("outside the range of a double");
    } finally {
      rmSync(resolve(TMP, "classes/Big.class.json"), { force: true });
    }
  });

  it("reports an invalid project.json as a file-scoped issue", async () => {
    writeFile("project.json", {
      extensions: ["@jxsuite/parser"],
      name: 42,
    });
    try {
      const result = await validateProjectTree(TMP);
      expect(result.valid).toBe(false);
      const issue = result.issues.find((entry) => entry.file === "project.json");
      expect(issue).toBeDefined();
      expect(JSON.stringify(issue!.errors)).toContain("string");
    } finally {
      writeFile("project.json", {
        extensions: ["@jxsuite/parser"],
        name: "Validate Command Fixture",
      });
    }
  });

  it("reports a relationship pointer into a section that is not referenceable", async () => {
    const withOwner = (ref: string) =>
      writeFile("project.json", {
        content: {
          posts: {
            schema: { properties: { owner: { $ref: ref } } },
            source: "./content/posts/",
          },
        },
        extensions: ["@jxsuite/parser"],
        name: "Validate Command Fixture",
      });
    try {
      withOwner("#/connections/main");
      const result = await validateProjectTree(TMP);
      expect(result.valid).toBe(false);
      const issue = result.issues.find((entry) => entry.file === "project.json");
      const text = JSON.stringify(issue?.errors);
      expect(text).toContain("/content/posts/schema/properties/owner/$ref");
      expect(text).toContain('"keyword":"pattern"');

      withOwner("#/content/posts");
      const valid = await validateProjectTree(TMP);
      expect(valid.valid).toBe(true);
    } finally {
      writeFile("project.json", {
        extensions: ["@jxsuite/parser"],
        name: "Validate Command Fixture",
      });
    }
  });

  it("reports extension schema fragments that fail to compile", async () => {
    writeFile("bad-ext/jx-extension.json", {
      name: "bad-ext",
      schemas: { project: "./bad.fragment.schema.json" },
    });
    // An unresolvable $ref makes Ajv's standalone compile throw for this fragment.
    writeFile("bad-ext/bad.fragment.schema.json", {
      $ref: "https://jx.invalid/missing.schema.json",
    });
    writeFile("project.json", {
      extensions: ["@jxsuite/parser", "./bad-ext"],
      name: "Validate Command Fixture",
    });
    try {
      const result = await validateProjectTree(TMP);
      expect(result.valid).toBe(false);
      const issue = result.issues.find((entry) => entry.file === "./bad-ext (project fragment)");
      expect(issue).toBeDefined();
      expect(JSON.stringify(issue!.errors)).toContain("missing.schema.json");
    } finally {
      rmSync(resolve(TMP, "bad-ext"), { force: true, recursive: true });
      writeFile("project.json", {
        extensions: ["@jxsuite/parser"],
        name: "Validate Command Fixture",
      });
    }
  });

  it("flags residual relative refs in a stale unbundled entry document", async () => {
    // Simulate a pre-bundling committed entry document (relative node_modules refs).
    const unbundled = emitProjectSchema({
      corePath: "./node_modules/@jxsuite/schema/schemas/project.core.schema.json",
      fragments: ["./node_modules/@jxsuite/parser/schemas/project.fragment.schema.json"],
    });
    writeFile("project.schema.json", unbundled);
    try {
      const result = await validateProjectTree(TMP);
      expect(result.valid).toBe(false);
      const issue = result.issues.find((entry) => entry.file === "project.schema.json");
      expect(issue).toBeDefined();
      expect(JSON.stringify(issue!.errors)).toContain("regenerate with `jx schema`");
    } finally {
      await writeProjectSchemas(TMP);
    }
  });

  /* Each of these ref forms resolves for someone but not for everyone, which is exactly the class of
     bug that let a dangling paths-union ref and unresolvable editor pointers sit in committed files
     unnoticed. The check runs before the ajv walks so it reports them instead of a MissingRefError. */
  const OFFENDING_REFS: [string, string][] = [
    ["#/$defs/NoSuchEmbed", "points at no node in this document"],
    ["#/$defs/project-core-v2/properties/name/type/deeper", "points at no node in this document"],
    ["#anchored", "is an $anchor reference"],
    ["https://jxsuite.com/schema/project/core/v2", "is an absolute URI"],
    ["./node_modules/@jxsuite/schema/schema.json", "is a relative path"],
  ];
  for (const [ref, reason] of OFFENDING_REFS) {
    it(`flags a committed $ref that ${reason} — "${ref}"`, async () => {
      const pristine = readFileSync(resolve(TMP, "project.schema.json"), "utf8");
      const schema = readEntrySchema(pristine);
      const { allOf } = schema;
      if (!Array.isArray(allOf)) {
        throw new TypeError("the entry document has no allOf array");
      }
      allOf.push({ $ref: ref });
      writeFile("project.schema.json", schema);
      try {
        const result = await validateProjectTree(TMP);
        expect(result.valid).toBe(false);
        const issue = result.issues.find((entry) => entry.file === "project.schema.json");
        expect(issue).toBeDefined();
        expect(JSON.stringify(issue!.errors)).toContain(reason);
      } finally {
        writeFileSync(resolve(TMP, "project.schema.json"), pristine, "utf8");
      }
    });
  }

  /* `$paths` used to be declared `type: "object"`, which accepted literally any object — a typo or
     a source shape whose extension is not enabled passed validation and then expanded to zero pages
     at build time with only a console warning. The generated entry document now unions the core
     source shapes with each enabled extension's. */
  const PATHS_CASES: [string, JsonValue, boolean][] = [
    ["parser contentType source", { contentType: "posts", field: "id", param: "slug" }, true],
    ["core explicit values", { param: "lang", values: ["en", "fr"] }, true],
    ["core data-file $ref", { $ref: "./data/products.json", field: "sku", param: "id" }, true],
    ["legacy parameter array", [{ slug: "hello" }], true],
    ["core paged list", { pageSize: 10, paginate: { $ref: "#/state/posts" } }, true],
    [
      "core paged list per value of another source",
      {
        each: { contentType: "tags", param: "tag" },
        pageSize: 10,
        paginate: { $ref: "#/state/posts" },
      },
      true,
    ],
    ["paged list with pageSize 0", { pageSize: 0, paginate: { $ref: "#/state/posts" } }, false],
    ["paged list over a data file", { pageSize: 10, paginate: { $ref: "./data/p.json" } }, false],
    [
      "stray key beside paginate",
      { bogus: 1, pageSize: 10, paginate: { $ref: "#/state/posts" } },
      false,
    ],
    ["misspelled discriminator", { contentTyp: "posts", param: "slug" }, false],
    ["empty object", {}, false],
    ["stray key beside values", { bogus: 1, values: ["a"] }, false],
    ["source for a disabled extension", { param: "id", table: "products" }, false],
    ["not an object at all", "posts", false],
  ];
  for (const [label, $paths, expected] of PATHS_CASES) {
    it(`${expected ? "accepts" : "rejects"} a $paths ${label}`, async () => {
      writeFile("pages/[slug].json", { $paths, children: [], tagName: "article" });
      try {
        const result = await validateProjectTree(TMP);
        const issue = result.issues.find((entry) => entry.file === "pages/[slug].json");
        expect(issue === undefined).toBe(expected);
      } finally {
        rmSync(resolve(TMP, "pages/[slug].json"), { force: true });
      }
    });
  }

  it("ignores $ref-shaped strings inside instance-data keywords", async () => {
    // Jx document examples legitimately contain refs like "#/state/cart" — not schema refs.
    const pristine = readFileSync(resolve(TMP, "project.schema.json"), "utf8");
    const schema = readEntrySchema(pristine);
    const { $defs } = schema;
    if (!isJsonObject($defs)) {
      throw new TypeError("the entry document has no $defs object");
    }
    $defs.Probe = {
      default: { $ref: "#/state/fallback" },
      enum: [{ $ref: "#/state/one" }],
      examples: [{ $ref: "#/state/cart" }],
    };
    writeFile("project.schema.json", schema);
    try {
      const result = await validateProjectTree(TMP);
      expect(result.issues.find((entry) => entry.file === "project.schema.json")).toBeUndefined();
    } finally {
      writeFileSync(resolve(TMP, "project.schema.json"), pristine, "utf8");
    }
  });

  it("judges a custom element as what its own definition renders", async () => {
    /* A component IS a popover when its definition declares one, and it FORWARDS invocation when
       it observes the four invoker attributes. Neither fact is visible in the page that uses it,
       so without the project's definitions in scope the CLI reported `command-target-mismatch` and
       `invoker-not-button` on correct markup — and Studio, which passes the same scope, called the
       same page clean. A CLI that disagrees with the editor about a page is worse than either. */
    writeFile("components/x-panel.class.json", {
      $id: "XPanel",
      attributes: { popover: "auto" },
      children: [],
      style: { ":popover-open": { display: "flex" }, flexDirection: "column" },
      tagName: "x-panel",
    });
    writeFile("components/x-trigger.class.json", {
      $id: "XTrigger",
      children: [{ attributes: { part: "control" }, tagName: "button" }],
      observedAttributes: ["popovertarget", "popovertargetaction", "command", "commandfor"],
      tagName: "x-trigger",
    });
    writeFile("pages/overlay-page.json", {
      children: [
        { attributes: { commandfor: "p1", command: "toggle-popover" }, tagName: "x-trigger" },
        { attributes: { popovertarget: "p1" }, tagName: "x-trigger" },
        { attributes: { id: "p1" }, tagName: "x-panel" },
      ],
      tagName: "div",
    });
    try {
      const result = await validateProjectTree(TMP);
      const onPage = result.lint.filter((f) => f.file === "pages/overlay-page.json");
      expect(onPage.map((f) => f.rule)).toEqual([]);
    } finally {
      rmSync(resolve(TMP, "pages/overlay-page.json"), { force: true });
      rmSync(resolve(TMP, "components/x-panel.class.json"), { force: true });
      rmSync(resolve(TMP, "components/x-trigger.class.json"), { force: true });
    }
  });

  it("an invoker and its popover typed in different normalization forms are one id", async () => {
    writeFile(
      "pages/forms-page.json",
      `{"tagName":"div","children":[{"tagName":"button","attributes":{"popovertarget":"e\\u0301tat"}},{"tagName":"div","attributes":{"popover":"auto","id":"\\u00e9tat"}}]}`,
    );
    try {
      const result = await validateProjectTree(TMP);
      const onPage = result.lint.filter((f) => f.file === "pages/forms-page.json");
      expect(onPage.map((f) => f.rule).filter((rule) => rule.includes("target"))).toEqual([]);
    } finally {
      rmSync(resolve(TMP, "pages/forms-page.json"), { force: true });
    }
  });

  it("still refuses an invoker attribute on a tag that forwards nothing", async () => {
    writeFile("components/x-plain.class.json", {
      $id: "XPlain",
      children: [{ attributes: { part: "box" }, tagName: "div" }],
      tagName: "x-plain",
    });
    writeFile("pages/bad-invoker.json", {
      children: [
        { attributes: { popovertarget: "p2" }, tagName: "x-plain" },
        { attributes: { popover: "auto" }, id: "p2", tagName: "div" },
      ],
      tagName: "div",
    });
    try {
      const result = await validateProjectTree(TMP);
      const onPage = result.lint.filter((f) => f.file === "pages/bad-invoker.json");
      expect(onPage.map((f) => f.rule)).toContain("invoker-not-button");
    } finally {
      rmSync(resolve(TMP, "pages/bad-invoker.json"), { force: true });
      rmSync(resolve(TMP, "components/x-plain.class.json"), { force: true });
    }
  });
});

describe("validateProjectTree: type references", () => {
  const ROOT = resolve(import.meta.dir, "__test-validate-typerefs__");
  const baseProject = {
    $defs: {
      Address: { properties: { zip: { type: "string" } }, type: "object" },
      Count: { type: "integer" },
      List: { items: { $ref: "#/$defs/Address" }, type: "array" },
    },
    extensions: ["@jxsuite/parser"],
    name: "Type References Fixture",
  };

  function put(relPath: string, content: JsonValue) {
    const abs = resolve(ROOT, relPath);
    mkdirSync(resolve(abs, ".."), { recursive: true });
    writeFileSync(abs, JSON.stringify(content, null, 2), "utf8");
  }

  beforeAll(async () => {
    rmSync(ROOT, { force: true, recursive: true });
    put("project.json", baseProject);
    put("pages/index.json", {
      $defs: { Count: { type: "number" } },
      children: [],
      state: {
        address: { default: {}, type: { $ref: "#/$defs/Address" } },
        count: { default: 0, type: { $ref: "#/$defs/Count" } },
        zip: { default: "", type: { $ref: "#/$defs/Address/properties/zip" } },
      },
      tagName: "main",
    });
    put("components/x-card.json", {
      children: [],
      state: { address: { default: {}, type: { $ref: "#/$defs/Address" } } },
      tagName: "x-card",
    });
    await writeProjectSchemas(ROOT);
  });

  afterAll(() => {
    rmSync(ROOT, { force: true, recursive: true });
  });

  it("a reference resolves in the document's $defs, then the project's, in pages and components alike", async () => {
    const result = await validateProjectTree(ROOT);
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("a reference neither defines is an issue at its instance path", async () => {
    put("pages/broken.json", {
      children: [],
      state: {
        tags: {
          default: [],
          type: { items: { $ref: "#/$defs/Tag" }, type: "array" },
        },
      },
      tagName: "main",
    });
    try {
      const result = await validateProjectTree(ROOT);
      expect(result.valid).toBe(false);
      const issue = result.issues.find((entry) => entry.file === "pages/broken.json");
      expect(issue?.errors).toEqual([
        {
          instancePath: "/state/tags/type/items/$ref",
          message:
            "type reference \"#/$defs/Tag\" names no definition in this document's $defs or in project.json's $defs",
        },
      ]);
      expect(formatProjectTreeIssues(result).join("\n")).toContain(
        '  - /state/tags/type/items/$ref: type reference "#/$defs/Tag"',
      );
    } finally {
      rmSync(resolve(ROOT, "pages/broken.json"), { force: true });
    }
  });

  it("a document's definition shadows the project's whole definition", async () => {
    put("pages/shadow.json", {
      $defs: { Address: { type: "string" } },
      children: [],
      state: { zip: { default: "", type: { $ref: "#/$defs/Address/properties/zip" } } },
      tagName: "main",
    });
    try {
      const result = await validateProjectTree(ROOT);
      expect(result.issues.map((issue) => issue.file)).toEqual(["pages/shadow.json"]);
    } finally {
      rmSync(resolve(ROOT, "pages/shadow.json"), { force: true });
    }
  });

  it("project.json's own definitions resolve against the project alone", async () => {
    put("project.json", {
      ...baseProject,
      $defs: { ...baseProject.$defs, List: { items: { $ref: "#/$defs/Nope" }, type: "array" } },
    });
    try {
      const result = await validateProjectTree(ROOT);
      expect(result.valid).toBe(false);
      expect(result.issues.map((issue) => issue.file)).toEqual(["project.json"]);
      const text = formatProjectTreeIssues(result).join("\n");
      expect(text).toContain('  - /$defs/List/items/$ref: type reference "#/$defs/Nope"');
      expect(text.match(/project\.json:/g)).toHaveLength(1);
    } finally {
      put("project.json", baseProject);
    }
  });

  it("an invalid project.json that also has a dangling reference is printed once", async () => {
    put("project.json", {
      ...baseProject,
      $defs: { Bad: { $ref: "#/$defs/Nope" } },
      name: 42,
    });
    try {
      const result = await validateProjectTree(ROOT);
      const issues = result.issues.filter((issue) => issue.file === "project.json");
      expect(issues).toHaveLength(1);
      expect(JSON.stringify(issues[0]?.errors)).toContain("type reference");
    } finally {
      put("project.json", baseProject);
    }
  });

  it("a project.json the loader refuses does not stop the walks before walk 5", async () => {
    put("project.json", { ...baseProject, build: { adapter: "nope" } });
    try {
      // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
      await expect(validateProjectTree(ROOT)).rejects.toThrow("Unknown build adapter");
    } finally {
      put("project.json", baseProject);
    }
  });

  it("a project.json with no object $defs judges a document against its own", async () => {
    put("project.json", { extensions: ["@jxsuite/parser"], name: "No Defs" });
    try {
      const result = await validateProjectTree(ROOT);
      expect(result.issues.map((issue) => issue.file)).toEqual([
        "components/x-card.json",
        "pages/index.json",
      ]);
    } finally {
      put("project.json", baseProject);
    }
  });
});

describe("validateProjectTree: call cycles (spec.md §19.4c)", () => {
  const ROOT = resolve(import.meta.dir, "__test-validate-call-cycles__");
  const formula = (to: string) => ({
    $expression: { operator: "call", target: { $ref: `#/state/${to}` }, value: [] },
    parameters: ["x"],
  });
  const leaf = {
    $expression: { operator: "+", target: { $ref: "$args/x" }, value: 1 },
    parameters: ["x"],
  };

  function put(relPath: string, content: JsonValue) {
    const abs = resolve(ROOT, relPath);
    mkdirSync(resolve(abs, ".."), { recursive: true });
    writeFileSync(abs, JSON.stringify(content, null, 2), "utf8");
  }

  function project(state: JsonObject) {
    put("project.json", { extensions: ["@jxsuite/parser"], name: "Cycles", state });
  }

  beforeAll(async () => {
    rmSync(ROOT, { force: true, recursive: true });
    project({ a: formula("b") });
    put("pages/index.json", { children: [], state: { b: formula("a") }, tagName: "main" });
    await writeProjectSchemas(ROOT);
  });

  afterAll(() => {
    rmSync(ROOT, { force: true, recursive: true });
  });

  it("a page formula cycling through project.json state is an issue on the page", async () => {
    const result = await validateProjectTree(ROOT);
    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.file)).toEqual(["pages/index.json"]);
    expect(formatProjectTreeIssues(result)).toEqual([
      "pages/index.json:",
      "  - /state/b: $expression: call cycle b → a → b: a named formula may not reach itself (spec.md §19.4c)",
    ]);
  });

  it("a cycle inside project.json state is one issue on project.json, not one per page", async () => {
    project({ a: formula("b"), b: formula("a") });
    put("pages/index.json", { children: [], state: { n: 1 }, tagName: "main" });
    put("pages/about.json", { children: [], tagName: "main" });
    const result = await validateProjectTree(ROOT);
    expect(result.issues.map((issue) => issue.file)).toEqual(["project.json"]);
    expect(formatProjectTreeIssues(result)[1]).toContain(
      "/state/a: $expression: call cycle a → b → a",
    );
  });

  it("a component's own cycle is an issue on the component", async () => {
    project({});
    put("components/x-loop.json", {
      children: [],
      state: { loop: formula("loop") },
      tagName: "x-loop",
    });
    const result = await validateProjectTree(ROOT);
    expect(result.issues.map((issue) => issue.file)).toEqual(["components/x-loop.json"]);
    expect(formatProjectTreeIssues(result)[1]).toContain(
      "/state/loop: $expression: call cycle loop → loop",
    );
    rmSync(resolve(ROOT, "components"), { force: true, recursive: true });
  });

  it("an acyclic formula chain stays valid", async () => {
    project({ a: formula("b"), b: leaf });
    const result = await validateProjectTree(ROOT);
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
  });
});

describe("validateProjectTree: expression rules (spec.md §19.3 to §19.5)", () => {
  const ROOT = resolve(import.meta.dir, "__test-validate-expression-rules__");
  const push = { operator: "push", target: { $ref: "#/state/list" }, value: 1 };
  const nested = { $expression: { operator: "!", target: push } };

  function put(relPath: string, content: JsonValue) {
    const abs = resolve(ROOT, relPath);
    mkdirSync(resolve(abs, ".."), { recursive: true });
    writeFileSync(abs, JSON.stringify(content, null, 2), "utf8");
  }

  function project(state: JsonObject = {}) {
    put("project.json", { extensions: ["@jxsuite/parser"], name: "Rules", state });
  }

  beforeAll(async () => {
    rmSync(ROOT, { force: true, recursive: true });
    project();
    put("pages/index.json", { children: [], tagName: "main" });
    await writeProjectSchemas(ROOT);
  });

  afterAll(() => {
    rmSync(ROOT, { force: true, recursive: true });
  });

  it("reports findings as issues, without --strict", async () => {
    put("pages/index.json", { children: [], state: { list: [], bad: nested }, tagName: "main" });
    const result = await validateProjectTree(ROOT);
    expect(result.valid).toBe(false);
    expect(formatProjectTreeIssues(result)[1]).toContain(
      '/state/bad/$expression/target: "push" writes to its target',
    );
  });

  it("reports them first on a document the schema also refuses", async () => {
    put("pages/index.json", {
      children: [],
      state: { list: [], bad: nested },
      tagName: "main",
      zzz: 1,
    });
    const result = await validateProjectTree(ROOT);
    const [issue] = result.issues;
    expect(issue?.file).toBe("pages/index.json");
    expect(issue?.errors.length).toBeGreaterThan(1);
    expect(JSON.stringify(issue?.errors[0])).toContain("/state/bad/$expression/target");
  });

  it("judges project.json's state", async () => {
    put("pages/index.json", { children: [], tagName: "main" });
    project({ list: [], bad: nested });
    const result = await validateProjectTree(ROOT);
    expect(result.issues.map((issue) => issue.file)).toEqual(["project.json"]);
    expect(formatProjectTreeIssues(result)[1]).toContain("/state/bad/$expression/target");
  });

  it("adds the findings to the issue project.json already has", async () => {
    project({ list: [], bad: nested });
    const file = resolve(ROOT, "project.json");
    const written = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...written, zzz: 1 }), "utf8");
    const result = await validateProjectTree(ROOT);
    const issues = result.issues.filter((issue) => issue.file === "project.json");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.errors.length).toBeGreaterThan(1);
  });

  it("a clean tree stays valid", async () => {
    project();
    const result = await validateProjectTree(ROOT);
    expect(result.issues).toEqual([]);
  });
});
