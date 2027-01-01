/**
 * Validate-project suite: builds a tempdir project with a mini node_modules containing copies of
 * the REAL core fragment and parser project fragment, generates the entry document via
 * emitProjectSchema, and drives validateProjectFile end-to-end — valid project, unknown-key
 * rejection, unresolvable refs, path-escape rejection, and the host-resolution fallback for
 * projects without their own node_modules (in-repo starters).
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveI18n } from "../src/locale.ts";
import { CONVENTIONAL_PROJECT_CORE_REF, emitProjectSchema } from "../src/project-schemas";
import { explainJxnLists, validateProjectFile } from "../src/validate-project";
import { serializeProject } from "../src/jxn/index.ts";
import type { JsonObject } from "../types";

const CORE_FRAGMENT_SRC = resolve(import.meta.dir, "../schemas/project.core.schema.json");
const PARSER_FRAGMENT_SRC = resolve(
  import.meta.dir,
  "../../../extensions/parser/schemas/project.fragment.schema.json",
);

const PARSER_REF = "./node_modules/@jxsuite/parser/schemas/project.fragment.schema.json";

const ROOTS: string[] = [];

function makeProject(opts: {
  nodeModules?: boolean;
  fragments?: string[];
  project?: JsonObject;
}): string {
  const { nodeModules = true, fragments = [PARSER_REF], project = validProject() } = opts;
  const root = resolve(tmpdir(), `jx-validate-project-${Date.now()}-${ROOTS.length}`);
  ROOTS.push(root);
  mkdirSync(root, { recursive: true });

  if (nodeModules) {
    const schemaDir = join(root, "node_modules/@jxsuite/schema/schemas");
    const parserDir = join(root, "node_modules/@jxsuite/parser/schemas");
    mkdirSync(schemaDir, { recursive: true });
    mkdirSync(parserDir, { recursive: true });
    cpSync(CORE_FRAGMENT_SRC, join(schemaDir, "project.core.schema.json"));
    cpSync(PARSER_FRAGMENT_SRC, join(parserDir, "project.fragment.schema.json"));
  }

  const entry = emitProjectSchema({ corePath: CONVENTIONAL_PROJECT_CORE_REF, fragments });
  writeFileSync(join(root, "project.schema.json"), `${JSON.stringify(entry, null, 2)}\n`);
  writeFileSync(join(root, "project.json"), `${JSON.stringify(project, null, 2)}\n`);
  return root;
}

function validProject(): JsonObject {
  return {
    $schema: "./project.schema.json",
    content: {
      posts: {
        format: "Markdown",
        schema: {
          properties: {
            author: { $ref: "#/content/authors" },
            date: { format: "date", type: "string" },
            title: { type: "string" },
          },
          required: ["title"],
          type: "object",
        },
        source: "./content/posts/",
      },
    },
    extensions: ["@jxsuite/parser"],
    name: "Validate Me",
    url: "https://example.com",
  };
}

afterAll(() => {
  for (const root of ROOTS) {
    rmSync(root, { force: true, recursive: true });
  }
});

describe("validateProjectFile", () => {
  test("a valid project validates against its generated entry document", async () => {
    const root = makeProject({});
    const result = await validateProjectFile(root);
    expect(result.valid).toBe(true);
    expect(result.errors).toBeNull();
  });

  test("says nothing about the formats its schema names", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await validateProjectFile(makeProject({}));
      expect(result.valid).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("a project.json with a repeated key is a validation failure naming the key, not a throw", async () => {
    const root = makeProject({});
    writeFileSync(join(root, "project.json"), '{"name":"A","name":"B"}');
    const result = await validateProjectFile(root);
    expect(result.valid).toBe(false);
    expect(result.file).toBe("project.json");
    expect(JSON.stringify(result.errors)).toContain("duplicate key");
  });

  test("a project.json that is not JSON is a validation failure", async () => {
    const root = makeProject({});
    writeFileSync(join(root, "project.json"), "{ oops");
    const result = await validateProjectFile(root);
    expect(result.valid).toBe(false);
    expect(JSON.stringify(result.errors)).toContain("Failed to parse project config");
  });

  test("unknown top-level keys are rejected with unevaluatedProperties errors", async () => {
    const root = makeProject({
      project: { ...validProject(), contentTypez: {} },
    });
    const result = await validateProjectFile(root);
    expect(result.valid).toBe(false);
    expect(JSON.stringify(result.errors)).toContain("unevaluatedProperties");
  });

  /*
   * The half of `gap:bcp47-locale-validation` that was author-time. The build has always rejected
   * `en_US` (`canonicalizeLocale` returns null and `resolveI18n` files a build error); until the
   * schema carried the pattern, `jx validate` said the same project was fine, so the author learned
   * about the typo one command later than they should have. Both ends now refuse it.
   */
  test("a malformed locale tag is rejected at author time, as it is at build time", async () => {
    const root = makeProject({
      project: { ...validProject(), i18n: { defaultLocale: "en_US", locales: ["en_US", "fr"] } },
    });
    const result = await validateProjectFile(root);
    expect(result.valid).toBe(false);
    expect(JSON.stringify(result.errors)).toContain("pattern");
  });

  test("a padded locale tag is refused at author time and at build time", async () => {
    const i18n = { defaultLocale: "en", locales: ["en", "fr "] };
    const root = makeProject({ project: { ...validProject(), i18n } });
    const result = await validateProjectFile(root);
    expect(result.valid).toBe(false);
    expect(JSON.stringify(result.errors)).toContain("pattern");
    expect(resolveI18n({ name: "t", i18n }).errors.join("\n")).toContain('"fr "');
  });

  test("a well-formed locale block still validates", async () => {
    const root = makeProject({
      project: {
        ...validProject(),
        i18n: { defaultLocale: "en", locales: ["en", "fr-CA", "zh-Hant-TW"] },
      },
    });
    const result = await validateProjectFile(root);
    expect(result.valid).toBe(true);
  });

  test("resolves the core from the host when the project has no node_modules", async () => {
    // No extension, so no `content` section: the core alone answers for this project.
    const root = makeProject({
      fragments: [],
      nodeModules: false,
      project: { $schema: "./project.schema.json", name: "core-only" },
    });
    const result = await validateProjectFile(root);
    expect(result.valid).toBe(true);
  });

  test("never resolves an extension's fragment from the host, first-party ones included", async () => {
    // This package's own graph reaches @jxsuite/parser; a project that has not installed it must
    // Not (specs/extensions.md §5.4).
    const root = makeProject({ nodeModules: false });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(validateProjectFile(root)).rejects.toThrow(
      "is not resolvable from the project — is the package installed?",
    );
  });

  test("a version-skewed local @jxsuite/schema falls back to the validator's own files", async () => {
    // A stale local install whose exports map lacks the subpath makes both createRequire legs
    // Throw ERR_PACKAGE_PATH_NOT_EXPORTED (Node stops walking up once the package is found).
    // The loader then reads the running validator's own copy off disk. class-schema.json exists
    // In this package but is not in its exports map, so the fallback is the only working leg.
    const root = makeProject({
      fragments: ["./node_modules/@jxsuite/schema/class-schema.json"],
      nodeModules: false,
    });
    const staleDir = join(root, "node_modules/@jxsuite/schema");
    mkdirSync(staleDir, { recursive: true });
    writeFileSync(
      join(staleDir, "package.json"),
      JSON.stringify({ exports: { ".": "./index.js" }, name: "@jxsuite/schema" }),
    );
    // Infrastructure succeeds (no "is not resolvable" throw): the ref loaded through the
    // Fallback, and the class schema then rejects the project INSTANCE as ordinary data errors
    // (proof the loaded file is the real class schema, not a stub).
    const result = await validateProjectFile(root);
    expect(result.valid).toBe(false);
    expect(JSON.stringify(result.errors)).toContain("$prototype");
  });

  test("an unresolvable node_modules ref throws (project and host both miss)", async () => {
    const root = makeProject({
      fragments: ["./node_modules/@jx-nope/missing/project.fragment.schema.json"],
    });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(validateProjectFile(root)).rejects.toThrow("is not resolvable");
  });

  test("an @jxsuite/schema subpath absent from the validator's own files still throws", async () => {
    // The specifier hits the own-files fallback (its prefix matches), but no such file ships in
    // This package, so existsSync misses and the loader falls through to the not-resolvable throw
    // Rather than returning a stub. Covers the fallback's negative leg.
    const root = makeProject({
      fragments: ["./node_modules/@jxsuite/schema/does-not-exist.schema.json"],
    });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(validateProjectFile(root)).rejects.toThrow("is not resolvable");
  });

  test("a ref outside node_modules that does not exist throws", async () => {
    const root = makeProject({ fragments: ["./missing-local.fragment.schema.json"] });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(validateProjectFile(root)).rejects.toThrow("does not exist");
  });

  test("refs escaping the project root are rejected", async () => {
    const root = makeProject({ fragments: ["../escape.fragment.schema.json"] });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(validateProjectFile(root)).rejects.toThrow("escapes the project root");
  });

  test("non-file ref schemes are refused by the restricted loader", async () => {
    const root = makeProject({ fragments: ["https://fragments.invalid/x.schema.json"] });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(validateProjectFile(root)).rejects.toThrow(
      "only project-relative file refs are loadable",
    );
  });

  test("a missing project.schema.json names the jx schema fix", async () => {
    const root = resolve(tmpdir(), `jx-validate-project-noschema-${Date.now()}`);
    ROOTS.push(root);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "project.json"), "{}\n");
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(validateProjectFile(root)).rejects.toThrow("run `jx schema`");
  });

  test("a missing project.json throws", async () => {
    const root = resolve(tmpdir(), `jx-validate-project-empty-${Date.now()}`);
    ROOTS.push(root);
    mkdirSync(root, { recursive: true });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(validateProjectFile(root)).rejects.toThrow("No project.jxn or project.json");
  });
});

describe("validateProjectFile on a project.jxn", () => {
  /** A project whose file is this Jx Notation instead of its project.json. */
  function makeNotationProject(text: string): string {
    const root = makeProject({});
    rmSync(join(root, "project.json"));
    writeFileSync(join(root, "project.jxn"), text);
    return root;
  }

  test("reads it, and names it", async () => {
    const root = makeNotationProject(serializeProject(validProject()));
    const result = await validateProjectFile(root);
    expect(result).toEqual({ errors: null, file: "project.jxn", valid: true });
  });

  test("a list of one written as a value is said in Jx Notation's own terms", async () => {
    const root = makeNotationProject(
      '$schema "./project.schema.json"\nproject "Site"\nextensions "@jxsuite/parser"\n',
    );
    const result = await validateProjectFile(root);
    expect(result.valid).toBe(false);
    expect(JSON.stringify(result.errors)).toContain(
      String.raw`must be a list, written as extensions { - \"@jxsuite/parser\" }`,
    );
  });

  test("a file that does not read throws with its line and column", async () => {
    const root = makeNotationProject('project "Site"\ndefaults {\n');
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(validateProjectFile(root)).rejects.toThrow(
      "project.jxn: Invalid node children at end of input (line 3, column 1)",
    );
  });
});

describe("explainJxnLists", () => {
  const typeError = (instancePath: string) => ({
    instancePath,
    keyword: "type",
    message: "must be array",
    params: { type: "array" },
  });

  test("leaves what it cannot explain as it was", () => {
    const others = [
      null,
      "text",
      { keyword: "required" },
      { keyword: "type", params: null },
      { keyword: "type", params: { type: "string" } },
      { keyword: "type", params: { type: "array" } },
      typeError("/build"),
      typeError(""),
      typeError("/multi"),
      typeError("/url/x"),
    ];
    const project = { build: { a: 1 }, multi: "a\nb", url: "https://example.com" };
    expect(explainJxnLists(others, project)).toEqual(others);
  });

  test("explains a scalar, reaching into a list on the way", () => {
    const [explained] = explainJxnLists([typeError("/images/0/widths")], {
      images: [{ widths: 320 }],
    });
    expect(explained).toMatchObject({ message: "must be a list, written as widths { - 320 }" });
  });
});
