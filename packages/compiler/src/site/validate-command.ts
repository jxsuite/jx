/**
 * Validate-command — `jx validate` whole-project implementation.
 *
 * Extends the original project.json check into the full compliance walk:
 *
 * 1. The committed entry documents are SELF-CONTAINED and SINGLE-RESOURCE: every `$ref` is a
 *    root-relative JSON Pointer that resolves inside the file — the editor-resolution guarantee of
 *    the committed form (specs/extensions.md §5.4). Checked first and fatal, since walks 2–4
 *    compile those documents;
 * 2. `project.json` against the generated entry schema (validateProjectFile), and every
 *    `#/$defs/<Name>` type reference in its own `$defs` against those definitions alone
 *    (site-architecture.md §3.1), and its `state` for a named formula that reaches itself, and
 *    against the expression rules (spec.md §19.3 to §19.5);
 * 3. Every document under `components/`, `pages/`, and `layouts/` against the bundled document schema
 *    (core + extension `$paths` union — the same schema the studio consumes), and every type
 *    reference a well-formed one carries against its own `$defs` and then the project's
 *    (site-architecture.md §3.1), and that no named formula reaches itself through `call` (spec.md
 *    §19.4c), a page judged together with `project.json`'s `state` as the build merges them, and
 *    that none breaks an expression rule (spec.md §19.3 to §19.5);
 * 4. Every project-local class file (`*.class.json`, `*.class.jxn`) against the generated class
 *    schema;
 * 5. Every enabled extension's schema fragments compile standalone against the shipped default union
 *    resources.
 *
 * Validation failures are data (issues in the result); infrastructure failures throw.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import {
  isClassFilePath,
  isJxnPath,
  isNativeDocumentPath,
  lintJxn,
  parseClassFile,
  parseJxn,
} from "@jxsuite/schema/jxn";
import { errorMessage, parseJson, parseJxDocument } from "@jxsuite/schema/parse";
import { findCallCycles } from "@jxsuite/runtime/expression";
import { callCycleMessage } from "../shared.ts";
import { eraseDocument } from "@jxsuite/erase";
import type { EraseWarning } from "@jxsuite/erase";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { generateClassSchema } from "@jxsuite/schema";
import {
  MAP_SUBSCHEMA_KEYWORDS,
  SUBSCHEMA_KEYWORDS,
  findDanglingTypeRefs,
} from "@jxsuite/schema/type-refs";
import { validateProjectFile } from "@jxsuite/schema/validate-project";
import { findA11yDefects } from "@jxsuite/schema/a11y";
import { findDialogDefects } from "@jxsuite/schema/dialogs";
import { findTagExpressionDefects } from "@jxsuite/schema/tag-expressions";
import { findExpressionDefects } from "@jxsuite/schema/expressions";
import type { ExpressionSource } from "@jxsuite/schema/expressions";
import { findScriptAdvice, moduleScriptProblems } from "@jxsuite/schema/document-scripts";
import { findPopoverDefects, overlayScopeFor } from "@jxsuite/schema/overlays";
import type { OverlayScope } from "@jxsuite/schema/overlays";
import { isJsonObject, isNonNullObject, isString } from "@jxsuite/schema/guards";
import type {
  JsonObject,
  JsonValue,
  JxElement,
  JxStateDefinition,
  ProjectConfig,
} from "@jxsuite/schema/types";
import { buildProjectExtensionRegistry } from "./format-host.ts";
import { loadProjectConfig } from "./site-loader.ts";
import { readBundledProjectSchemas } from "./schema-command.ts";

/** Directories that hold Jx documents validated against the document schema. */
const DOCUMENT_DIRS = ["components", "pages", "layouts"] as const;

/** Directory names never walked for class files. */
const SKIP_DIRS = new Set(["node_modules", "dist", ".git"]);

/** Shipped default union resources fragments may reference by canonical URI. */
const SHIPPED_RESOURCE_SPECIFIERS = [
  "@jxsuite/schema/schemas/project.core.schema.json",
  "@jxsuite/schema/schemas/project.fields.schema.json",
  "@jxsuite/schema/schemas/document.paths.schema.json",
];

export interface ProjectTreeIssue {
  /** Project-relative file path (or absolute for extension fragments outside the root). */
  file: string;
  /** Ajv error objects, or `{ message }` records for structural issues. */
  errors: unknown[];
}

/**
 * One overlay, dialog or accessibility finding in a document — `jx validate`'s rendering of the
 * lints Studio files as Problems (spec §8.7, §8.8). Advisory by default: a lint is a judgement
 * about a document that is well-formed, so it never makes the tree INVALID unless `strict` asks it
 * to.
 */
export interface ProjectTreeLintFinding {
  /** Project-relative file path. */
  file: string;
  /** The node's path inside the document. */
  path: (string | number)[];
  /**
   * Which lint: `popover`, `dialog`, `accessibility`, `expression` for a chosen tag the document
   * writes (`spec.md` §19.6), `notation` for a `.jxn` file's text, `function-body` for a body whose
   * meaning reading it as TypeScript changes (`spec.md` §23.1), or `module` for advice about how a
   * document names its modules (`spec.md` §23.2).
   */
  source:
    | "popover"
    | "dialog"
    | "accessibility"
    | "expression"
    | "notation"
    | "function-body"
    | "module";
  rule: string;
  message: string;
  detail: string;
  /**
   * `error` is certainly broken and `warn` very probably not what was meant. `info` is advice about
   * a document that is right as it stands, and no option makes it fail a tree.
   */
  severity: "error" | "warn" | "info";
  /** The WCAG success criterion, for accessibility findings. */
  criterion?: string;
}

export interface ValidateProjectTreeOptions {
  /** Fail the tree on a lint ERROR as well as on a schema error. Warnings never fail it. */
  strict?: boolean;
}

export interface ProjectTreeValidationResult {
  valid: boolean;
  /** Every lint finding, whatever `valid` says. */
  lint: ProjectTreeLintFinding[];
  /** Number of files checked across all five walks. */
  checked: number;
  issues: ProjectTreeIssue[];
}

// Minimal structural types for the optional `ajv` dependency (same pattern as validate-project).
interface AjvValidateFn {
  (doc: JsonValue): boolean;
  errors?: unknown[] | null;
}
/** What `compile` receives: parsed JSON, or the class schema generateClassSchema builds in memory. */
type AjvSchemaInput = JsonValue | ReturnType<typeof generateClassSchema>;
interface AjvInstance {
  compile: (schema: AjvSchemaInput) => AjvValidateFn;
  addSchema: (schema: JsonValue) => AjvInstance;
}
type AjvCtor = new (opts: {
  allErrors: boolean;
  ownProperties: boolean;
  strict: boolean;
}) => AjvInstance;
type AddFormatsFn = (ajv: AjvInstance) => void;

async function loadAjv(): Promise<{ Ajv: AjvCtor; addFormats: AddFormatsFn }> {
  try {
    /*
     * The schemas are JSON Schema 2020-12, so use the matching Ajv build.
     * SAFETY: the default export of `ajv/dist/2020` is the Ajv2020 class. AjvCtor restates, in
     * JSON terms, only the three constructor options, `compile`, `addSchema` and the validate
     * function's call and `errors` used below; ajv reports a schema value it cannot use as a thrown
     * error.
     */
    const { default: Ajv } = (await import("ajv/dist/2020")) as { default: AjvCtor };
    /*
     * SAFETY: ajv-formats' default export is the plugin function that takes an Ajv instance and
     * registers the formats on it; AddFormatsFn states only that call.
     */
    // @ts-expect-error — resolved through @jxsuite/schema's dependency
    const { default: addFormats } = (await import("ajv-formats")) as { default: AddFormatsFn };
    return { addFormats, Ajv };
  } catch (error) {
    throw new Error("Project validation requires ajv and ajv-formats: bun add ajv ajv-formats", {
      cause: error,
    });
  }
}

/**
 * Validate a whole project tree. See the module docstring for the five walks.
 *
 * @param {string} projectRoot - Absolute path to the project directory
 * @returns {Promise<ProjectTreeValidationResult>}
 */
export async function validateProjectTree(
  projectRoot: string,
  options: ValidateProjectTreeOptions = {},
): Promise<ProjectTreeValidationResult> {
  const root = resolve(projectRoot);
  const issues: ProjectTreeIssue[] = [];
  const lint: ProjectTreeLintFinding[] = [];
  let checked = 0;

  /* 1. Committed entry documents must be self-contained (the editor-resolution guarantee). This
     runs FIRST because every later walk compiles one of them: an unresolvable ref surfaces from ajv
     as a thrown MissingRefError, so diagnosing it here turns a stack trace into "regenerate with
     `jx schema`". Nothing downstream is meaningful until it holds, hence the early return. */
  for (const name of ["project.schema.json", "document.schema.json"]) {
    const path = resolve(root, name);
    if (!existsSync(path)) {
      continue;
    }
    checked += 1;
    const entry = readJson(path);
    const unresolvable = collectUnresolvableRefs(entry);
    if (unresolvable.length > 0) {
      issues.push({
        errors: unresolvable.map(({ reason, ref }) => ({
          message:
            `$ref "${ref}" ${reason} — committed entry documents must be self-contained ` +
            `single-resource schemas; regenerate with \`jx schema\``,
        })),
        file: name,
      });
    }
  }
  if (issues.length > 0) {
    return { checked, issues, lint, valid: false };
  }

  // 2. The project file against the generated entry schema.
  const projectResult = await validateProjectFile(root);
  checked += 1;
  if (!projectResult.valid) {
    issues.push({ errors: projectResult.errors ?? [], file: projectResult.file });
  }
  /* The project's own type definitions. A reference inside them resolves against them alone, and
     a document's resolves in its own `$defs` and then here (site-architecture.md §3.1). */
  const projectDefs = readProjectDefs(root);
  if (projectDefs !== undefined) {
    const dangling = findDanglingTypeRefs({ $defs: projectDefs }).map(({ at, ref }) => ({
      instancePath: at,
      message: `type reference "${ref}" names no definition in project.json's $defs`,
    }));
    if (dangling.length > 0) {
      const reported = issues.find((issue) => issue.file === projectResult.file);
      if (reported === undefined) {
        issues.push({ errors: dangling, file: projectResult.file });
      } else {
        reported.errors.push(...dangling);
      }
    }
  }

  const projectFile = readProjectFile(root);
  const projectState = projectFile?.state ?? {};
  if (projectFile !== undefined) {
    const projectRules = expressionErrors(projectFile);
    if (projectRules.length > 0) {
      const reported = issues.find((issue) => issue.file === projectResult.file);
      if (reported === undefined) {
        issues.push({ errors: projectRules, file: projectResult.file });
      } else {
        reported.errors.unshift(...projectRules);
      }
    }
  }
  const projectCycles = findCallCycles(projectState).map((cycle) => ({
    instancePath: `/state/${cycle[0]}`,
    message: callCycleMessage(cycle),
  }));
  if (projectCycles.length > 0) {
    issues.push({ errors: projectCycles, file: projectResult.file });
  }

  const { addFormats, Ajv } = await loadAjv();

  // 3. Documents against the bundled document schema (the same schema the studio consumes).
  const { document: documentSchema } = await readBundledProjectSchemas(root, { write: false });
  const docAjv = new Ajv({ allErrors: true, ownProperties: true, strict: false });
  addFormats(docAjv);
  const validateDoc = docAjv.compile(documentSchema);
  /* The project's own element definitions, so the overlay rules judge a custom element as what it
     renders. A component IS a popover when its definition declares one, and a component FORWARDS
     invocation when it observes the four invoker attributes — neither fact is visible in the page
     that uses it, so without this the CLI reports a target mismatch on correct markup that the
     studio, which passes the same scope, calls clean. */
  const scope = overlayScopeFor(
    walkClassFiles(root).flatMap((file) => {
      try {
        /*
         * SAFETY: not schema-checked here; the class-schema pass below reports a malformed
         * definition. overlayScopeFor tolerates any parsed JSON in this slot: it skips `null`,
         * reads `tagName` through isString (a primitive or array has none, so it is skipped), and
         * reads `observedAttributes` through Array.isArray.
         */
        return [
          // SAFETY: a class definition is an object, and the scope reads it as the element it renders.
          parseJson(
            readFileSync(file, "utf8"),
            relative(root, file),
            "class definition",
          ) as JxElement,
        ];
      } catch {
        // A malformed definition is reported by the class-schema pass below, not here.
        return [];
      }
    }),
  );
  for (const dir of DOCUMENT_DIRS) {
    for (const file of walkJsonFiles(resolve(root, dir))) {
      if (isClassFilePath(file)) {
        continue; // Validated against the class schema below.
      }
      checked += 1;
      const read = readDocumentFile(file, relative(root, file));
      lint.push(...read.warnings);
      if (read.failure !== null) {
        issues.push(read.failure);
        continue;
      }
      const doc = read.document;
      const bodies = checkBodies(doc, relative(root, file));
      lint.push(...bodies.warnings);
      if (bodies.failure !== null) {
        issues.push(bodies.failure);
        continue;
      }
      const rules = expressionErrors(doc);
      if (validateDoc(doc)) {
        if (rules.length > 0) {
          issues.push({ errors: rules, file: relative(root, file) });
        }
        /*
         * Only a well-formed document is judged; a schema error is the report for the rest.
         * SAFETY: validateDoc just accepted `doc` against the bundled document schema, which is
         * the JSON Schema rendering of JxElement.
         */
        const wellFormed = doc as JxElement;
        lint.push(...lintDocument(wellFormed, relative(root, file), scope));
        const cycles = documentCallCycles(wellFormed, dir === "pages", projectState);
        if (cycles.length > 0) {
          issues.push({
            errors: cycles.map((cycle) => ({
              instancePath: `/state/${cycle[0]}`,
              message: callCycleMessage(cycle),
            })),
            file: relative(root, file),
          });
        }
        const dangling = findDanglingTypeRefs(wellFormed, projectDefs);
        if (dangling.length > 0) {
          issues.push({
            errors: dangling.map(({ at, ref }) => ({
              instancePath: at,
              message: `type reference "${ref}" names no definition in this document's $defs or in project.json's $defs`,
            })),
            file: relative(root, file),
          });
        }
      } else {
        issues.push({
          errors: [...rules, ...(validateDoc.errors ?? [])],
          file: relative(root, file),
        });
      }
    }
  }

  // 4. Project-local class definitions against the generated class schema.
  const classAjv = new Ajv({ allErrors: true, ownProperties: true, strict: false });
  addFormats(classAjv);
  const validateClass = classAjv.compile(generateClassSchema());
  for (const file of walkClassFiles(root)) {
    checked += 1;
    let doc: JsonValue;
    try {
      // SAFETY: a parsed class definition is a JSON object, which is a JsonValue.
      doc = parseClassFile(readFileSync(file, "utf8"), relative(root, file)) as JsonObject;
    } catch (error) {
      issues.push({ errors: [{ message: errorMessage(error) }], file: relative(root, file) });
      continue;
    }
    const bodies = checkBodies(doc, relative(root, file));
    lint.push(...bodies.warnings);
    if (bodies.failure !== null) {
      issues.push(bodies.failure);
    } else if (!validateClass(doc)) {
      issues.push({ errors: validateClass.errors ?? [], file: relative(root, file) });
    }
  }

  // 5. Enabled extensions' schema fragments compile standalone against the shipped defaults.
  const { config } = loadProjectConfig(root);
  const registry = await buildProjectExtensionRegistry(root, config);
  const selfRequire = createRequire(import.meta.url);
  for (const ext of registry.extensions) {
    for (const kind of ["project", "document", "fields"] as const) {
      const fragmentPath = ext.schemas[kind];
      if (!fragmentPath) {
        continue;
      }
      checked += 1;
      const fragAjv = new Ajv({ allErrors: true, ownProperties: true, strict: false });
      addFormats(fragAjv);
      for (const specifier of SHIPPED_RESOURCE_SPECIFIERS) {
        const resourcePath = selfRequire.resolve(specifier);
        fragAjv.addSchema(readJson(resourcePath));
      }
      try {
        fragAjv.compile(readJson(fragmentPath));
      } catch (error) {
        issues.push({
          errors: [{ message: error instanceof Error ? error.message : String(error) }],
          file: `${ext.specifier} (${kind} fragment)`,
        });
      }
    }
  }

  const fatalLint = options.strict === true && lint.some((finding) => finding.severity === "error");
  return { checked, issues, lint, valid: issues.length === 0 && !fatalLint };
}

/** The expression-rule findings of a document as issue errors (spec.md §19.3 to §19.5). */
function expressionErrors(doc: ExpressionSource): { instancePath: string; message: string }[] {
  return findExpressionDefects(doc).map(({ message, pointer }) => ({
    instancePath: pointer,
    message,
  }));
}

/**
 * `project.json` as a config, or `undefined` when it is absent or does not parse: walk 2 reports
 * the file, so this hides nothing.
 */
function readProjectFile(root: string): ProjectConfig | undefined {
  try {
    return loadProjectConfig(root).config;
  } catch {
    return undefined;
  }
}

/**
 * The call cycles a document's `state` carries (spec.md §19.4c). A page is judged as the build
 * merges it, in `injectContext`'s order: its own entries, then each project entry it does not
 * declare, `$site` and `$page` excluded. Only a cycle through a key the page declares is the page's
 * to report, so a cycle made of project entries alone is reported once, on `project.json`.
 */
function documentCallCycles(
  doc: JxElement,
  isPage: boolean,
  projectState: Record<string, JxStateDefinition>,
): string[][] {
  const own = doc.state ?? {};
  if (!isPage) {
    return findCallCycles(own);
  }
  const merged = { ...own };
  for (const [key, value] of Object.entries(projectState)) {
    if (key !== "$site" && key !== "$page" && !(key in own)) {
      merged[key] = value;
    }
  }
  return findCallCycles(merged).filter((cycle) => cycle.some((key) => key in own));
}

/**
 * The project's `$defs`, when `project.json` loads and declares an object. A project file the
 * loader refuses answers `undefined` and hides nothing: walk 2 has already reported it, and walk 5
 * keeps its own load.
 */
function readProjectDefs(root: string): JsonObject | undefined {
  try {
    const defs: unknown = loadProjectConfig(root).config.$defs;
    return isJsonObject(defs) ? defs : undefined;
  } catch {
    return undefined;
  }
}

/** A document file as the validator takes it: its value, or why it has none. */
interface ReadDocumentFile {
  document: JsonValue;
  failure: ProjectTreeIssue | null;
  warnings: ProjectTreeLintFinding[];
}

/**
 * Read a document file for checking. A `.jxn` file that does not read is a finding with a line and
 * column, and not a stack trace, and an escape that changes what its code means is reported whether
 * or not the rest of the file reads.
 */
function readDocumentFile(file: string, name: string): ReadDocumentFile {
  if (!isJxnPath(file)) {
    try {
      return {
        // SAFETY: `parseJxDocument` answers a JSON object, which is a JsonValue.
        document: parseJxDocument(readFileSync(file, "utf8"), name) as JsonObject,
        failure: null,
        warnings: [],
      };
    } catch (error) {
      return {
        document: null,
        failure: { errors: [{ message: errorMessage(error) }], file: name },
        warnings: [],
      };
    }
  }
  const text = readFileSync(file, "utf8");
  const warnings = lintJxn(text).map((warning): ProjectTreeLintFinding => ({
    detail: warning.message,
    file: name,
    message: `line ${warning.line}, column ${warning.column}: ${warning.message}`,
    path: [],
    rule: "escape",
    severity: "warn",
    source: "notation",
  }));
  try {
    return { document: readJxnValue(text), failure: null, warnings };
  } catch (error) {
    return {
      document: null,
      failure: { errors: [{ message: errorMessage(error) }], file: name },
      warnings,
    };
  }
}

/** What checking a document's function bodies found: an issue that stops it, and warnings. */
interface BodyCheck {
  failure: ProjectTreeIssue | null;
  warnings: ProjectTreeLintFinding[];
}

/**
 * Whether every function body in a document is TypeScript that can be erased (`spec.md` §23.1): a
 * body that cannot is an issue, as it stops `jx build`, and one that reads differently as
 * TypeScript than as the JavaScript it already was is a warning.
 */
function checkBodies(document: JsonValue, name: string): BodyCheck {
  const found: EraseWarning[] = [];
  try {
    eraseDocument(document, name, found);
  } catch (error) {
    return { failure: { errors: [{ message: errorMessage(error) }], file: name }, warnings: [] };
  }
  const warnings = found.map(({ pointer, problem }): ProjectTreeLintFinding => ({
    detail: problem.message,
    file: name,
    message: `${pointer} (line ${problem.line}, column ${problem.column}): ${problem.message}`,
    path: pointer.split("/").slice(1),
    rule: "typescript-reading",
    severity: "warn",
    source: "function-body",
  }));
  return { failure: null, warnings };
}

/** A `.jxn` file's document, as the JSON value it is. */
function readJxnValue(text: string): JsonValue {
  const document = parseJxn(text);
  return isJsonObject(document) ? document : null;
}

/**
 * Read and parse a JSON file. `JSON.parse` without a reviver only ever produces JSON values, so the
 * declared type is exact; what shape of JSON it is stays for the caller to check.
 */
function readJson(path: string): JsonValue {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** The lints over one document, and the advice about its modules, as findings that name their file. */
function lintDocument(doc: JxElement, file: string, scope: OverlayScope): ProjectTreeLintFinding[] {
  const findings: ProjectTreeLintFinding[] = [];
  for (const defect of findPopoverDefects(doc, scope)) {
    findings.push({ ...pick(defect), file, source: "popover" });
  }
  for (const defect of findDialogDefects(doc, scope)) {
    findings.push({ ...pick(defect), file, source: "dialog" });
  }
  for (const defect of findA11yDefects(doc)) {
    findings.push({ ...pick(defect), criterion: defect.criterion, file, source: "accessibility" });
  }
  for (const defect of findTagExpressionDefects(doc)) {
    findings.push({ ...pick(defect), file, source: "expression" });
  }
  for (const problem of moduleScriptProblems(doc)) {
    const detail =
      "A document carries at most one client and one server module script, each a child of its " +
      "root element. The build refuses this document until it does.";
    findings.push({
      ...pick({ ...problem, detail, rule: "module-script", severity: "error" }),
      file,
      source: "module",
    });
  }
  for (const advice of findScriptAdvice(doc)) {
    findings.push({ ...pick({ ...advice, severity: "info" }), file, source: "module" });
  }
  return findings;
}

/** The fields every defect shape shares. */
function pick(defect: {
  rule: string;
  path: (string | number)[];
  message: string;
  detail: string;
  severity: ProjectTreeLintFinding["severity"];
}): Pick<ProjectTreeLintFinding, "rule" | "path" | "message" | "detail" | "severity"> {
  return {
    detail: defect.detail,
    message: defect.message,
    path: defect.path,
    rule: defect.rule,
    severity: defect.severity,
  };
}

/** One line per lint finding, for the CLI: `file: severity: message [source/rule, WCAG n]`. */
export function formatProjectTreeLint(result: ProjectTreeValidationResult): string[] {
  return result.lint.map((finding) => {
    const cite =
      finding.criterion === undefined
        ? `${finding.source}/${finding.rule}`
        : `${finding.source}/${finding.rule}, WCAG ${finding.criterion}`;
    return `${finding.file}: ${finding.severity}: ${finding.message} [${cite}]`;
  });
}

/**
 * Every `$ref` a committed entry document may carry must be a root-relative JSON Pointer that
 * resolves inside the same file. Three ways that fails, all of which break editor resolution: a
 * relative path (needs Node module resolution), a URI (VS Code fetches it over the network instead
 * of matching an embedded `$id`), and a pointer with no node at the other end.
 *
 * Walks only subschema keyword positions, since `examples`/`default`/`const`/`enum` hold instance
 * data and Jx document examples legitimately contain `$ref` strings of their own.
 *
 * @param {JsonValue} entry - Parsed committed entry document
 * @returns {{ ref: string; reason: string }[]} One entry per offending `$ref`
 */
function collectUnresolvableRefs(entry: JsonValue): { ref: string; reason: string }[] {
  const out: { ref: string; reason: string }[] = [];
  const seen = new Set<JsonObject>();

  const resolvePointer = (pointer: string): boolean => {
    let current: JsonValue | undefined = entry;
    for (const raw of pointer.slice(1).split("/")) {
      if (raw === "") {
        continue;
      }
      const segment = raw.replaceAll("~1", "/").replaceAll("~0", "~");
      if (!isNonNullObject(current)) {
        return false;
      }
      /*
       * SAFETY: `current` is a JSON object or array. Both are read by string key here, exactly as
       * the original property access did (an array segment such as "0" is a string key too); the
       * result is only compared with `undefined`, so JsonObject merely types the lookup.
       */
      current = (current as JsonObject)[segment];
      if (current === undefined) {
        return false;
      }
    }
    return true;
  };

  const walk = (node: JsonValue): void => {
    if (!isJsonObject(node) || seen.has(node)) {
      return;
    }
    seen.add(node);
    const ref = node.$ref;
    if (isString(ref)) {
      if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(ref)) {
        out.push({ reason: "is an absolute URI editors resolve over the network", ref });
      } else if (!ref.startsWith("#")) {
        out.push({ reason: "is a relative path only Node module resolution can follow", ref });
      } else if (ref.length > 1 && !ref.startsWith("#/")) {
        out.push({ reason: "is an $anchor reference, which has no root-pointer form", ref });
      } else if (ref.length > 1 && !resolvePointer(ref.slice(1))) {
        out.push({ reason: "points at no node in this document", ref });
      }
    }
    for (const [keyword, value] of Object.entries(node)) {
      if (!SUBSCHEMA_KEYWORDS.has(keyword)) {
        continue;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          walk(item);
        }
      } else if (isJsonObject(value)) {
        // Map-valued keywords hold subschemas one level down; single-valued ones are the schema.
        walk(value);
        if (MAP_SUBSCHEMA_KEYWORDS.has(keyword)) {
          for (const item of Object.values(value)) {
            walk(item);
          }
        }
      }
    }
  };
  walk(entry);
  return out;
}

/** Recursively list document files under a directory (absent directories yield nothing). */
function walkJsonFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      out.push(...walkJsonFiles(path));
    } else if (isNativeDocumentPath(name)) {
      out.push(path);
    }
  }
  return out.toSorted();
}

/**
 * Recursively list class files, `*.class.json` and `*.class.jxn` (spec.md §22.7), under the root,
 * skipping vendored/output dirs.
 */
function walkClassFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) {
        continue;
      }
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
      } else if (isClassFilePath(name)) {
        out.push(path);
      }
    }
  };
  walk(root);
  return out.toSorted();
}

/** Format a result's issues as printable lines (one per error) for the CLI. */
export function formatProjectTreeIssues(result: ProjectTreeValidationResult): string[] {
  const lines: string[] = [];
  for (const issue of result.issues) {
    lines.push(`${issue.file}:`);
    for (const error of issue.errors) {
      /*
       * An ajv error object or a `{ message }` record. Destructuring a primitive, an array or a
       * null slot (via `{}`) yields neither member, so the fallback covers every non-object.
       */
      const fields: JsonObject = isJsonObject(error) ? error : {};
      const { instancePath, message } = fields;
      lines.push(`  - ${instancePath || "/"}: ${message ?? JSON.stringify(error)}`);
    }
  }
  return lines;
}
