/**
 * `jx convert`: move a document between `.json` and `.jxn`, with every reference repaired, and the
 * project file between `project.json` and `project.jxn` (site-architecture.md §2.3). A class file
 * converts the same way, between `.class.json` and `.class.jxn` (spec.md §22.7).
 *
 * It is a rename, because that is what makes it safe: writing a new file beside the old one would
 * leave every `$ref` to it dangling, and the refactor pass is what repairs them. A project file is
 * named by nothing, so it needs no repair, and writing it beside the old one would leave a folder
 * holding both, which every host refuses. This runs under Bun for the same reason `jx dev` does, so
 * `@jxsuite/compiler`'s CLI resolves it from the project and spawns it.
 *
 * @docs framework/build/cli
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { buildProjectExtensionRegistry } from "@jxsuite/compiler/format-host";
import { loadProjectConfig } from "@jxsuite/compiler/site-loader";
import {
  countJxnComments,
  isClassFilePath,
  parseClassFile,
  parseJxn,
  serializeClass,
  serializeJxn,
} from "@jxsuite/schema/jxn";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import { errorMessage, parseJxDocument } from "@jxsuite/schema/parse";
import {
  isProjectFileName,
  parseProjectSource,
  serializeProjectFile,
} from "@jxsuite/schema/project-file";
import type { DocumentNotation, ProjectConfig } from "@jxsuite/schema/types";
import { applyRename } from "./refactor/index.ts";

/** What was asked. */
export interface ConvertOptions {
  /** Convert a `.jxn` file that has comments, which `.json` has nowhere to keep. */
  dropComments: boolean;
  /** Say what would happen, and change nothing. */
  dryRun: boolean;
  to: DocumentNotation;
}

/** What happened to one file. */
export interface ConvertRow {
  from: string;
  /** Other files whose references to this one were repaired. */
  references: number;
  /** Why it was left alone, or what is still wrong after moving it. */
  problem: string | null;
  to: string;
}

/** The directories that hold documents, which are conventions the build hard-codes. */
const DOCUMENT_ROOTS = ["components/", "layouts/", "pages/"];

/**
 * Where each content collection's files are, project-relative: the part of its `source` before any
 * `{locale}` or glob. Only a collection reaching into a document root can matter here.
 */
function collectionRoots(config: ProjectConfig): string[] {
  const content = isJsonObject(config.content) ? Object.values(config.content) : [];
  return content.flatMap((definition) => {
    const source = isJsonObject(definition) ? definition.source : null;
    // A `source` beside `store` is a path in an external store, and no file here.
    if (!isString(source) || (isJsonObject(definition) && definition.store !== undefined)) {
      return [];
    }
    const [fixed = ""] = /^[^{*]*/u.exec(source) ?? [];
    return [fixed.replace(/^\.\//u, "").replace(/\/+$/u, "")];
  });
}

/**
 * Every file a path names that a conversion is about. The project root stands for the project file
 * and the documents, so a `package.json` or a generated schema it passes is not mentioned. Any
 * other path was named for what it holds, and each file in it that cannot convert says why.
 */
function documentsNamed(root: string, path: string): string[] {
  if (relative(root, path) !== "") {
    return expand(path);
  }
  const files = DOCUMENT_ROOTS.flatMap((prefix) => {
    const folder = join(root, prefix);
    return existsSync(folder) ? expand(folder) : [];
  });
  return [...expand(root, false).filter((file) => isProjectFileAt(root, file)), ...files];
}

/** Every `.json` and `.jxn` file under a directory, or the path itself. */
function expand(path: string, deep = true): string[] {
  // A path that is not there comes through as itself, so `refusal` can say so.
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    return [path];
  }
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    if (entry.isDirectory()) {
      // Installed packages hold no document of this project's.
      return deep && entry.name !== "node_modules" ? expand(child) : [];
    }
    return /\.(?:json|jxn)$/iu.test(entry.name) ? [child] : [];
  });
}

/** Whether a path is the project's own file, which is the one root file that converts. */
function isProjectFileAt(root: string, path: string): boolean {
  return isProjectFileName(relative(root, path));
}

/**
 * Why the project file cannot be converted, or null when it can. The other name already being there
 * needs no check here: the folder then holds both, and loading the project has refused it.
 */
async function projectFileRefusal(path: string, options: ConvertOptions): Promise<string | null> {
  const ext = extname(path).toLowerCase();
  if (ext === `.${options.to}`) {
    return `already .${options.to}`;
  }
  return ext === ".jxn" ? commentRefusal(path, options) : null;
}

/** Why a `.jxn` file's comments keep it from becoming `.json`, or null when nothing would be lost. */
async function commentRefusal(path: string, options: ConvertOptions): Promise<string | null> {
  if (options.dropComments) {
    return null;
  }
  const comments = countJxnComments(await readFile(path, "utf8"));
  return comments > 0
    ? `it has ${comments} comment(s), and .json has nowhere to keep them. --drop-comments converts it anyway`
    : null;
}

/** Why a file cannot be converted, or null when it can. */
async function refusal(
  root: string,
  path: string,
  options: ConvertOptions,
  sources: readonly string[],
): Promise<string | null> {
  if (!existsSync(path)) {
    return "there is no such file";
  }
  if (isProjectFileAt(root, path)) {
    return projectFileRefusal(path, options);
  }
  const name = relative(root, path).replaceAll("\\", "/");
  if (!DOCUMENT_ROOTS.some((prefix) => name.startsWith(prefix))) {
    return `only ${DOCUMENT_ROOTS.join(", ")} hold documents`;
  }
  const ext = extname(path).toLowerCase();
  if (ext !== ".json" && ext !== ".jxn") {
    return `${ext || "this file"} is not a native document format`;
  }
  if (ext === `.${options.to}`) {
    return `already .${options.to}`;
  }
  if (sources.some((source) => name === source || name.startsWith(`${source}/`))) {
    // Both directions: an entry would drop out of its glob, and a neighbour would be enlisted.
    return "a content collection's file keeps its collection's format";
  }
  if (existsSync(targetOf(path, options.to))) {
    return `${basename(targetOf(path, options.to))} already exists`;
  }
  return ext === ".jxn" ? commentRefusal(path, options) : null;
}

/** The path a file has once converted. */
function targetOf(path: string, to: DocumentNotation): string {
  return join(dirname(path), `${basename(path, extname(path))}.${to}`);
}

/** The file's text in the other format. */
async function converted(root: string, path: string, to: DocumentNotation): Promise<string> {
  const text = await readFile(path, "utf8");
  if (isProjectFileAt(root, path)) {
    // Canonical form: the comments a `.jxn` had are what `--drop-comments` agreed to lose.
    return serializeProjectFile(parseProjectSource(text, path), null, targetOf(path, to));
  }
  if (isClassFilePath(path)) {
    // A class is a class by its name, since a `.class.json` may leave `$prototype` out.
    return to === "jxn"
      ? serializeClass(parseClassFile(text, path))
      : `${JSON.stringify(parseClassFile(text, path), null, 2)}\n`;
  }
  return to === "jxn"
    ? serializeJxn(parseJxDocument(text, path))
    : `${JSON.stringify(parseJxn(text, path), null, 2)}\n`;
}

/**
 * Convert documents in a project.
 *
 * @param root - The project root.
 * @param paths - Files and directories, relative to the root.
 * @param options - What was asked.
 */
export async function convertDocuments(
  root: string,
  paths: readonly string[],
  options: ConvertOptions,
): Promise<ConvertRow[]> {
  const { config } = loadProjectConfig(root);
  const sources = collectionRoots(config);
  const { formats } = await buildProjectExtensionRegistry(root, config);
  const rows: ConvertRow[] = [];
  for (const path of paths.flatMap((item) => documentsNamed(root, resolve(root, item)))) {
    const from = relative(root, path);
    const target = targetOf(path, options.to);
    const row: ConvertRow = { from, references: 0, problem: null, to: relative(root, target) };
    rows.push(row);
    row.problem = await refusal(root, path, options, sources);
    if (row.problem !== null) {
      continue;
    }
    try {
      const text = await converted(root, path, options.to);
      if (options.dryRun) {
        continue;
      }
      /* In place and then renamed, so a failure writing leaves the old name holding the old text or
         the new, and nothing beside it to be mistaken for the document. */
      await writeFile(path, text);
      await rename(path, target);
      if (isProjectFileAt(root, path)) {
        continue;
      }
      const report = await applyRename({ absFrom: path, absTo: target, registry: formats, root });
      row.references = report.references.filesChanged;
      if (report.errors.length > 0) {
        const unread = report.errors.map((item) => item.path).join(", ");
        row.problem = `converted, and ${unread} could not be read, so a reference in it may still name the old path`;
      }
    } catch (error) {
      row.problem = errorMessage(error);
    }
  }
  return rows;
}

/** What `jx convert` was given. */
export interface ConvertArgs extends ConvertOptions {
  paths: string[];
  root: string;
}

const USAGE = "Usage: jx convert <paths…> --to jxn|json [--dry-run] [--drop-comments]";

const OPTIONS = new Set(["--to", "--root", "--dry-run", "--drop-comments"]);

/** The first option `jx convert` does not have, when the arguments name one. */
function unknownOption(argv: readonly string[]): string | undefined {
  // A bare `--` only ends the options.
  return argv.find((arg) => arg.startsWith("-") && arg !== "--" && !OPTIONS.has(arg));
}

/**
 * Read `jx convert`'s arguments.
 *
 * @param argv - The arguments after the command.
 * @returns What was asked, or null when it does not say.
 */
export function parseConvertArgs(argv: readonly string[]): ConvertArgs | null {
  // A misspelled `--dry-run` would otherwise convert the files it was asked only to list.
  if (unknownOption(argv) !== undefined) {
    return null;
  }
  const paths: string[] = [];
  let to: string | undefined;
  let root = process.cwd();
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--to") {
      index += 1;
      to = argv[index];
    } else if (arg === "--root") {
      index += 1;
      root = resolve(argv[index] ?? root);
    } else if (arg.startsWith("--")) {
      if (arg !== "--") {
        flags.add(arg);
      }
    } else {
      paths.push(arg);
    }
  }
  if ((to !== "json" && to !== "jxn") || paths.length === 0) {
    return null;
  }
  return {
    dropComments: flags.has("--drop-comments"),
    dryRun: flags.has("--dry-run"),
    paths,
    root,
    to,
  };
}

/**
 * Run `jx convert`.
 *
 * @param argv - The arguments after the command.
 * @param print - Where the report goes.
 * @returns The exit code: 1 when anything was left unconverted.
 */
export async function runConvert(
  argv: readonly string[],
  print: (line: string) => void = console.log,
): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    print(USAGE);
    return 0;
  }
  const args = parseConvertArgs(argv);
  if (!args) {
    const unknown = unknownOption(argv);
    if (unknown !== undefined) {
      print(`Unknown option: ${unknown}`);
    }
    print(USAGE);
    return 2;
  }
  let rows: ConvertRow[];
  try {
    rows = await convertDocuments(args.root, args.paths, args);
  } catch (error) {
    // The project itself does not load, so there is nothing to convert in it.
    print(errorMessage(error));
    return 1;
  }
  for (const row of rows) {
    if (row.problem !== null) {
      print(`${row.from}: ${row.problem}`);
    } else if (args.dryRun) {
      print(`${row.from} would become ${row.to}`);
    } else {
      print(`${row.from} → ${row.to} (${row.references} file(s) repaired)`);
    }
  }
  return rows.some((row) => row.problem !== null) ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await runConvert(process.argv.slice(2));
}
