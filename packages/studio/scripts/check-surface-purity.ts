/**
 * A surface is ONE substrate (specs/studio-ui-guidelines.md §1, §9.4): a Jx document over the UI
 * kit, with lit reserved for the overlay layers, the canvas realm and the grid's cell editors. Two
 * things would blur that, and each is cheap to catch from the source alone:
 *
 * 1. A lit template that renders a kit element — the migration path is a document, not a tag swap,
 *    and a kit element under lit would need the child-part bridge this design avoids.
 * 2. An adapter (`src/surfaces/*.ts`) that imports lit — an adapter passes state in; its markup is
 *    the document beside it.
 * 3. A specimen (`src/surfaces/*.specimen.ts`) that imports a value from anywhere but the
 *    reactivity primitives and the specimen contract: its chunk runs in the canvas frame.
 * 4. A class (ui.md §3.1). A surface document, or an adapter writing onto one, names a box with
 *    `part` and a state with an attribute; a class is legal only for a platform contract
 *    ({@link CLASS_CONTRACTS}), and a surface's `style` selects one only on third-party or island
 *    markup no document draws ({@link ISLAND_CLASS_PREFIXES}, `isVendorClass`).
 *
 * **There were three, and the third is retired rather than kept as a matcher over a dead string.**
 * It failed on a surface document whose `tagName` began `sp-`, because a document could only use
 * the kit while Adobe Spectrum still drew half the app. Spectrum is removed, and two other gates
 * cover between them what that rule did — in both directions rather than one. `check-styles.ts`
 * bans `sp-` anywhere in the package, document or not, with an allow-list that is empty on purpose;
 * and `check-icons.ts` fails on a `"tagName": "jx-*"` the kit will not define, which is the general
 * form of "a document may only name an element that exists" that the old rule only ever asked about
 * one library. A third copy pointed at a string that can no longer appear would read as a live
 * constraint on a dead subject.
 *
 * Usage: `bun --cwd packages/studio scripts/check-surface-purity.ts` (CI's `checks` job).
 */
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import { KIT_TAGS } from "@jxsuite/ui";
import type { CliReport } from "../../../scripts/lib/cli-report.ts";
import type { Finding } from "./check-styles.ts";
import {
  extractEmittedClasses,
  isVendorClass,
  stripComments,
  surfaceClasses,
  surfaceSelectedClasses,
} from "./check-styles.ts";
import { toPosixPath } from "./lib/posix-path";
import { surfaceSource } from "./lib/surface-source";

export interface SourceFile {
  /** Path relative to the package root, forward slashes. */
  path: string;
  text: string;
}

const ADAPTER_TS = /^src\/surfaces\/.*\.ts$/;
const STUDIO_TS = /^src\/.*\.ts$/;
const LIT_IMPORT = /from\s+["'](?:lit|lit-html)(?:\/[^"']*)?["']/;
const KIT_TAG_IN_TEMPLATE = /<(jx-[a-z0-9-]+)/g;
const SURFACE_DOCUMENT = /^src\/surfaces\/[^/]+\.jxn$/;
/** A `class` key whose value is an object, an array or a `${…}` template: a computed class. */
const COMPUTED_CLASS = /"class(?:Name)?"\s*:\s*(?:[{[]|"[^"]*\$\{)/g;
/**
 * An adapter's class write whose class is not a plain quoted literal: `classList.add|remove|toggle|
 * replace(` over a variable, a `.className =` or `+=` (not a `==` comparison), or a
 * `setAttribute("class", …)`. `extractEmittedClasses` drops a computed name silently, which is the
 * shape `DOCK_CLASS[id]` had.
 */
const COMPUTED_CLASS_WRITE =
  /\bclassList\s*\.\s*(?:add|remove|toggle|replace)\s*\(\s*(?!["'])|\.className\s*\+?=(?!=)\s*(?!["'`])|\.setAttribute\(\s*["']class["']\s*,\s*(?!["'])/g;
const SPECIMEN_TS = /^src\/surfaces\/.*\.specimen\.ts$/;
/**
 * An import: the clause between the keyword and the module (empty for a side-effect import, a
 * parenthesis for a dynamic one), and the module it names.
 */
const IMPORT_STATEMENT =
  /\bimport(\s*\(\s*|\s+(?:type\s+)?(?:[^"';]*?\sfrom\s+)?)["']([^"']+)["']/g;
/** A clause that begins `type`: the whole statement is erased. */
const TYPE_ONLY = /^\s+type\s/;
/** The modules a specimen may import a VALUE from: the reactivity primitives and the contract. */
const SPECIMEN_VALUE_IMPORTS: ReadonlySet<string> = new Set(["../reactivity", "./specimen"]);

/**
 * The classes a surface may write: platform contracts the schema does not own (ui.md §3.1). Both
 * are the window-drag regions Electron and Tauri read, written by `surfaces/commandbar.jxn`,
 * `surfaces/boot-failure.jxn` and `surfaces/commandbar.ts`.
 */
export const CLASS_CONTRACTS: ReadonlySet<string> = new Set([
  "app-region-drag",
  "app-region-no-drag",
]);

/**
 * Class prefixes of markup no document draws, written by an island and styled by a surface's
 * `style`. `jx-grid-` is `grid/grid-view.ts`'s row and cell state on the rows and cells Tabulator
 * hands its formatters, styled by `surfaces/grid-panel.jxn`.
 */
export const ISLAND_CLASS_PREFIXES: readonly string[] = ["jx-grid-"];

const lineAt = (text: string, index: number): number => text.slice(0, index).split("\n").length;

/** A surface document's class findings: written, computed, or selected outside a contract. */
function documentClassFindings({ path, text }: SourceFile): Finding[] {
  const findings: Finding[] = [];
  for (const [name, line] of surfaceClasses(text)) {
    if (!CLASS_CONTRACTS.has(name)) {
      findings.push({
        file: path,
        line,
        text: `a surface document writes the class \`${name}\`; name the box with \`part\` and style it from the document's own \`style\` (ui.md §3.1)`,
      });
    }
  }
  for (const match of text.matchAll(COMPUTED_CLASS)) {
    findings.push({
      file: path,
      line: lineAt(text, match.index),
      text: "a surface document computes a class; no platform contract is computed, so write the state as an attribute (ui.md §3.1)",
    });
  }
  for (const [name, line] of surfaceSelectedClasses(text)) {
    if (
      !CLASS_CONTRACTS.has(name) &&
      !isVendorClass(name) &&
      !ISLAND_CLASS_PREFIXES.some((prefix) => name.startsWith(prefix))
    ) {
      findings.push({
        file: path,
        line,
        text: `a surface's style selects \`.${name}\`, which only third-party or island markup may carry; key the rule on \`part\` or an attribute (ui.md §3.1)`,
      });
    }
  }
  return findings;
}

/** An adapter's class findings: a class it writes onto its document, or computes. */
function adapterClassFindings({ path, text }: SourceFile): Finding[] {
  const findings: Finding[] = [];
  // `stripComments` blanks rather than removes, so the lines hold.
  const code = stripComments(text);
  for (const [name, line] of extractEmittedClasses(code)) {
    if (!CLASS_CONTRACTS.has(name)) {
      findings.push({
        file: path,
        line,
        text: `an adapter writes the class \`${name}\` onto its document; write the state as an attribute (ui.md §3.1)`,
      });
    }
  }
  for (const match of code.matchAll(COMPUTED_CLASS_WRITE)) {
    findings.push({
      file: path,
      line: lineAt(code, match.index),
      text: "an adapter computes a class; write the state as an attribute (ui.md §3.1)",
    });
  }
  return findings;
}

/**
 * A specimen that imports a value from the shell (studio-ui-guidelines.md §9.4).
 *
 * A specimen's chunk is loaded by the canvas frame, where there is no shell: an adapter imports the
 * store, the registry and the workspace, and a specimen that imported its adapter would carry all
 * of it into the frame. The bundler would not object, so this does. A type import is erased and
 * costs nothing, which is how a specimen is typed against its adapter's scope.
 *
 * @param {SourceFile} file - One `src/surfaces/*.specimen.ts` source
 * @returns {Finding[]}
 */
function specimenImportFindings({ path, text }: SourceFile): Finding[] {
  const findings: Finding[] = [];
  for (const match of text.matchAll(IMPORT_STATEMENT)) {
    // Both groups take part in every match, so neither is ever absent.
    const clause = String(match[1]);
    const source = String(match[2]);
    if (!TYPE_ONLY.test(clause) && !SPECIMEN_VALUE_IMPORTS.has(source)) {
      findings.push({
        file: path,
        line: text.slice(0, match.index).split("\n").length,
        text: `a specimen imports a value from "${source}"; import the adapter's types only, since its chunk runs in the canvas frame, where there is no shell`,
      });
    }
  }
  return findings;
}

/**
 * Every violation in the given sources.
 *
 * @param {SourceFile[]} files - The package's `src/**` TypeScript and `.jxn` files
 * @param {readonly string[]} [kitTags] - The kit's tag names; the real ones by default
 * @returns {Finding[]}
 */
export function surfacePurityFindings(
  files: SourceFile[],
  kitTags: readonly string[] = KIT_TAGS,
): Finding[] {
  const kit = new Set(kitTags);
  const findings: Finding[] = [];
  for (const { path, text } of files) {
    const lines = text.split("\n");
    if (SURFACE_DOCUMENT.test(path)) {
      const source = surfaceSource(text);
      for (const finding of documentClassFindings({ path, text: source.text })) {
        findings.push({ ...finding, line: source.lineOf(finding.line) });
      }
      continue;
    }
    if (!STUDIO_TS.test(path)) {
      continue;
    }
    const adapter = ADAPTER_TS.test(path);
    if (adapter) {
      findings.push(...adapterClassFindings({ path, text }));
    }
    if (SPECIMEN_TS.test(path)) {
      findings.push(...specimenImportFindings({ path, text }));
    }
    for (const [i, line] of lines.entries()) {
      if (adapter && LIT_IMPORT.test(line)) {
        findings.push({
          file: path,
          line: i + 1,
          text: "an adapter imports lit; a surface's markup is the document beside it",
        });
      }
      for (const match of line.matchAll(KIT_TAG_IN_TEMPLATE)) {
        if (kit.has(match[1]!)) {
          findings.push({
            file: path,
            line: i + 1,
            text: `a lit template renders the kit element <${match[1]}>; migrate the surface as a document instead of swapping the tag`,
          });
        }
      }
    }
  }
  return findings;
}

/** Read every `src/**` TypeScript and `.jxn` file under a package root. */
export function collectSources(root: string): SourceFile[] {
  const glob = new Bun.Glob("src/**/*.{ts,jxn}");
  return [...glob.scanSync({ cwd: root })].toSorted().map((path) => ({
    path: path.replaceAll("\\", "/"),
    text: readFileSync(resolve(root, path), "utf8"),
  }));
}

/**
 * The report a run prints and whether it failed. Separate from `import.meta.main` so a test can run
 * it, where a `process.exit` inside the block is something nothing can.
 *
 * @param {Finding[]} findings
 * @param {string} root - The package root the findings are relative to
 * @returns {CliReport}
 */
export function report(findings: Finding[], root: string): CliReport {
  if (findings.length > 0) {
    return {
      failed: true,
      lines: [
        `✗ check-surface-purity: ${findings.length} finding(s)`,
        ...findings.map(
          (f) =>
            `   ${toPosixPath(relative(process.cwd(), resolve(root, f.file)))}:${f.line}  ${f.text}`,
        ),
      ],
    };
  }
  return {
    failed: false,
    lines: [
      "✓ check-surface-purity: no kit tag in a lit template, no lit import in an adapter, no shell import in a specimen, no class outside a platform contract",
    ],
  };
}

/**
 * Collect, judge, print, and hand back the exit code.
 *
 * Separate from the `import.meta.main` block for the reason `check-icons.ts` and `check-styles.ts`
 * give at their own entry points: a function that RETURNS the code is one a test can run, where a
 * `process.exit` inside the block is one nothing can. It became worth extracting when this file
 * lost its Spectrum rule — the module got smaller, the four unreachable lines did not, and a file's
 * coverage floor is a ratio.
 *
 * @param {string} [root] - Default is the package root this script sits in
 * @returns {number} 0 when the package is pure, 1 when it is not
 */
export function runCli(root = resolve(import.meta.dir, "..")): number {
  const { failed, lines } = report(surfacePurityFindings(collectSources(root)), root);
  console.log(lines.join("\n"));
  return failed ? 1 : 0;
}

if (import.meta.main) {
  process.exit(runCli());
}
