/**
 * Validate-project — project file validation against the generated per-project entry schema
 * (specs/extensions.md §5.4).
 *
 * Node-only by design (mirrors the dynamic-ajv-import pattern of `validateDocument`): reads
 * `<root>/project.jxn` or `<root>/project.json`, and `<root>/project.schema.json`, compiles the
 * entry document with ajv-2020, and resolves its relative `$ref`s through a file loader restricted
 * to the project root and its node_modules. The entry file's URL is injected as `$id` at load time
 * so the committed, machine-path-free relative refs resolve.
 *
 * When a `./node_modules/...` ref does not exist on disk (workspace hoisting leaves in-repo
 * starters without their own node_modules), the loader falls back to host resolution of the bare
 * specifier — the same project-first-then-host order as createNodeFormatIO.
 */

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { JsonObject, JsonValue } from "../types";
import { isJsonObject, isNonNullObject, isString } from "./guards.ts";
import { errorMessage } from "./parse.ts";
import { isJxnPath } from "./jxn/document.ts";
import { scalar } from "./jxn/serialize.ts";
import { parseProjectSource } from "./project-file.ts";
import { projectFilePath } from "./project-file-node.ts";

export interface ProjectValidationResult {
  valid: boolean;
  errors: unknown[] | null;
  /** The project file's name, `project.jxn` or `project.json`, which a report names. */
  file: string;
}

// Minimal structural types for the optional `ajv` peer dependency (no direct dependency, and it
// Ships no types usable from here) — same pattern as validateDocument in src/schema.ts.
interface AjvValidateFn {
  (doc: JsonValue): boolean;
  errors?: unknown[] | null;
}
interface AjvInstance {
  compileAsync: (schema: JsonValue) => Promise<AjvValidateFn>;
}
type AjvCtor = new (opts: {
  allErrors: boolean;
  strict: boolean;
  validateFormats: boolean;
  loadSchema: (uri: string) => Promise<JsonValue>;
}) => AjvInstance;

/**
 * Read and parse a JSON file. `JSON.parse` without a reviver only ever produces JSON values, so the
 * declared type is exact; what shape of JSON it is stays for the caller to check.
 *
 * @param {string} path - Absolute path to a JSON file
 * @returns {JsonValue}
 */
function readJson(path: string): JsonValue {
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * Validate `<projectRoot>/project.json` against `<projectRoot>/project.schema.json`.
 *
 * Validation failures are data (`{ valid: false, errors }`), and a project file that does not parse
 * or fails the parse boundary is one; infrastructure failures — missing files, unresolvable refs,
 * refs escaping the project root — throw.
 *
 * @param {string} projectRoot - Absolute path to the project directory
 * @returns {Promise<ProjectValidationResult>}
 */
export async function validateProjectFile(projectRoot: string): Promise<ProjectValidationResult> {
  const root = resolve(projectRoot);
  const projectPath = projectFilePath(root);
  const schemaPath = resolve(root, "project.schema.json");

  if (!existsSync(projectPath)) {
    throw new Error(
      `No project.jxn or project.json in ${root}. Run the command in your project folder or give ` +
        `it that folder's path.`,
    );
  }
  if (!existsSync(schemaPath)) {
    throw new Error(
      `project.schema.json not found in ${root} — run \`jx schema\` to generate it from ` +
        `the project file's extensions`,
    );
  }

  /* SAFETY: both readers answer an object: `parseProjectConfig` refuses anything else, and the
     project grammar has no top level but the configuration's members. */
  let project: JsonObject;
  try {
    // SAFETY: as above, a project file reads to an object.
    project = parseProjectSource(readFileSync(projectPath, "utf8"), projectPath) as JsonObject;
  } catch (error) {
    // A `project.jxn` that does not read keeps throwing with its line and column.
    if (isJxnPath(projectPath)) {
      throw error;
    }
    // A `project.json` that does not parse is a validation failure, and the data a caller reports.
    return {
      errors: [{ message: errorMessage(error) }],
      file: basename(projectPath),
      valid: false,
    };
  }
  /*
   * SAFETY: project.schema.json is written by `jx schema` (emitProjectSchema), which always emits a
   * JSON object. A hand-damaged file that is not one fails loudly either way: the `$id` write below
   * throws on a primitive in this strict-mode module, and ajv rejects an array as a schema.
   */
  const entrySchema = readJson(schemaPath) as JsonObject;
  // The committed entry document is machine-path-free; injecting its file URL as $id makes its
  // Relative ./node_modules/... refs resolve against the project root.
  entrySchema.$id = pathToFileURL(schemaPath).href;

  let Ajv: AjvCtor;
  try {
    /*
     * The entry document is JSON Schema 2020-12, so use the matching Ajv build.
     * SAFETY: the default export of `ajv/dist/2020` is the Ajv2020 class. AjvCtor restates, in
     * JSON terms, only the three constructor options, `compileAsync` and the validate function's
     * call and `errors` used below; ajv reports a schema value it cannot use as a thrown error.
     */
    ({ default: Ajv } = (await import("ajv/dist/2020")) as { default: AjvCtor });
  } catch (error) {
    throw new Error("Project validation requires ajv: bun add ajv", { cause: error });
  }

  const ajv = new Ajv({
    allErrors: true,
    loadSchema: (uri) => loadProjectSchemaRef(uri, root),
    strict: false,
    // No format is registered, so checking them only prints "unknown format" for each.
    validateFormats: false,
  });

  const validate = await ajv.compileAsync(entrySchema);
  const valid = validate(project);
  const errors = validate.errors ?? null;
  return {
    errors: errors && isJxnPath(projectPath) ? explainJxnLists(errors, project) : errors,
    file: basename(projectPath),
    valid,
  };
}

/** The value at a JSON Pointer. */
function valueAt(document: JsonValue, pointer: string): JsonValue | undefined {
  let current: JsonValue | undefined = document;
  for (const part of pointer.split("/").slice(1)) {
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    current = Array.isArray(current)
      ? current[Number(key)]
      : isJsonObject(current)
        ? current[key]
        : undefined;
  }
  return current;
}

/**
 * Say how to write a list of one in Jx Notation, where it is the mistake people make by hand.
 *
 * `extensions "@jxsuite/parser"` reads as a string, so the schema's "must be array" is true and of
 * no help. Coercing from the schema instead would make the reader need the schema.
 *
 * @param errors - Ajv's errors.
 * @param project - What the file read to.
 */
export function explainJxnLists(errors: unknown[], project: JsonValue): unknown[] {
  return errors.map((error) => {
    if (
      !isNonNullObject(error) ||
      !("keyword" in error) ||
      error.keyword !== "type" ||
      !("params" in error) ||
      !isNonNullObject(error.params) ||
      !("type" in error.params) ||
      error.params.type !== "array" ||
      !("instancePath" in error) ||
      !isString(error.instancePath)
    ) {
      return error;
    }
    const value = valueAt(project, error.instancePath);
    const spelled = scalar(value, "", error.instancePath);
    const key = error.instancePath.split("/").at(-1) ?? "";
    if (spelled === null || spelled.includes("\n") || key === "") {
      return error;
    }
    return { ...error, message: `must be a list, written as ${key} { - ${spelled} }` };
  });
}

/**
 * Restricted schema loader: only `file:` URLs inside the project root are served. A missing file
 * under `<root>/node_modules/` resolves its bare specifier through the project's own resolution
 * (in-repo starters have no local node_modules and walk up to the workspace's). Only this package's
 * own core schemas fall back to the host: an extension's fragments, first-party ones included, are
 * the project's to supply (specs/extensions.md §5.4).
 *
 * @param {string} uri - The `$ref` target ajv could not resolve from already-loaded resources
 * @param {string} root - Absolute project root
 * @returns {Promise<JsonValue>}
 */
async function loadProjectSchemaRef(uri: string, root: string): Promise<JsonValue> {
  if (!uri.startsWith("file:")) {
    throw new Error(
      `Cannot resolve schema ref "${uri}": only project-relative file refs are loadable ` +
        `(canonical URIs must resolve from already-loaded fragments)`,
    );
  }

  const filePath = fileURLToPath(uri);
  const rel = relative(root, filePath);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Schema ref "${uri}" escapes the project root ${root}`);
  }

  if (existsSync(filePath)) {
    return readJson(filePath);
  }

  // <root>/node_modules/<specifier> is absent — resolve the specifier through the project's own
  // Resolution (workspace symlinks resolve transparently), and through the host only for the core.
  const posixRel = rel.split("\\").join("/");
  const marker = "node_modules/";
  const markerIndex = posixRel.lastIndexOf(marker);
  if (markerIndex === -1) {
    throw new Error(`Schema ref "${uri}" does not exist`);
  }
  const specifier = posixRel.slice(markerIndex + marker.length);

  const ownPrefix = "@jxsuite/schema/";
  let resolved: string;
  try {
    const projRequire = createRequire(resolve(root, "package.json"));
    resolved = projRequire.resolve(specifier);
  } catch (error) {
    if (!specifier.startsWith(ownPrefix)) {
      throw new Error(
        `Schema ref "${uri}" does not exist and "${specifier}" is not resolvable from the ` +
          `project — is the package installed?`,
        { cause: error },
      );
    }
    try {
      const selfRequire = createRequire(import.meta.url);
      resolved = selfRequire.resolve(specifier);
    } catch (hostError) {
      // Exports-map subpath resolution is brittle against version-skewed shadowing installs (a
      // Stale local copy terminates Node's walk-up with ERR_PACKAGE_PATH_NOT_EXPORTED). Our own
      // Schema files are pure data and the running validator's copy is guaranteed to match, so
      // Read them straight off this package's disk as the last resort.
      const ownFile = fileURLToPath(
        new URL(`../${specifier.slice(ownPrefix.length)}`, import.meta.url),
      );
      if (existsSync(ownFile)) {
        return readJson(ownFile);
      }
      throw new Error(
        `Schema ref "${uri}" does not exist and "${specifier}" is not resolvable from the ` +
          `project or this host's core`,
        { cause: hostError },
      );
    }
  }
  return readJson(resolved);
}
