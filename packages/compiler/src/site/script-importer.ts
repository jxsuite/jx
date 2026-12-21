/**
 * Importing a document's own module, or a class's (spec.md §22.7, §23.2), in a host that runs it
 * in-process: the dev server calling a server function, a build resolving a class at compile time,
 * a node host invoking an extension capability.
 *
 * The module is text inside a file, so there is nothing to `import()`. The host does for one module
 * what a build does for a bundle, with the build's own plugin: it bundles the text from the place
 * it stands beside its file, which is where its relative imports resolve from, imports the bundle,
 * and removes the file it imported. A module is imported once for as long as its text stays the
 * same; an edited one is a different module.
 *
 * @docs framework/concepts/functions
 */
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptSpecifier } from "@jxsuite/schema/document-scripts";
import type { ScriptSide } from "@jxsuite/schema/document-scripts";
import { bundleEntry, useNodeFallback } from "./bundler.ts";
import { documentScripts } from "./document-scripts.ts";
import type { DocumentModule, DocumentScripts } from "./document-scripts.ts";

/**
 * Import one side of a file's own module.
 *
 * @param filePath - Absolute path of the document or class file. The caller has checked it may be
 *   read.
 * @param projectRoot - The project root, which bare imports resolve from and messages are relative
 *   to.
 * @param side - Which module: a server module is bundled for the server, and may import nothing a
 *   browser runs that it may not.
 * @throws {Error} When the file cannot be read, carries no module for that side, uses TypeScript
 *   that has to be compiled, or its module does not bundle.
 */
export type ScriptModuleImporter<T> = (
  filePath: string,
  projectRoot: string,
  side: ScriptSide,
) => Promise<T>;

/** A stable name for one file's module at one text. */
function scriptKey(modulePath: string, contents: string): string {
  return createHash("sha256")
    .update(modulePath)
    .update("\0")
    .update(contents)
    .digest("hex")
    .slice(0, 24);
}

/**
 * A host's importer of documents' and classes' own modules.
 *
 * @param importModule - How the host imports a file, so a module is typed as that host reads one.
 */
export function scriptModuleImporter<T>(
  importModule: (path: string) => Promise<T>,
): ScriptModuleImporter<T> {
  /** Every module imported so far, by its file and its text. */
  const imported = new Map<string, Promise<T>>();

  const bundled = async (
    scripts: DocumentScripts,
    module: DocumentModule,
    side: ScriptSide,
    key: string,
  ): Promise<T> => {
    const outfile = join(tmpdir(), `jx-${side}-script-${process.pid}-${key}.mjs`);
    try {
      await bundleEntry(
        { contents: module.contents, entryPath: module.path, outfile },
        {
          plugins: [side === "server" ? scripts.serverPlugin : scripts.clientPlugin],
          target: useNodeFallback() ? "node" : "bun",
        },
      );
      return await importModule(outfile);
    } finally {
      // Imported or not, the file has done all it is for.
      rmSync(outfile, { force: true });
    }
  };

  return async (filePath, projectRoot, side) => {
    // Read on every call: the text decides whether this is a module already imported.
    const scripts = documentScripts(projectRoot);
    const module = await scripts.module(scriptSpecifier(filePath, side));
    const key = scriptKey(module.path, module.contents);

    let pending = imported.get(key);
    if (pending === undefined) {
      pending = bundled(scripts, module, side, key);
      imported.set(key, pending);
    }
    try {
      return await pending;
    } catch (error) {
      // A module that failed may be one whose import is being fixed: the next call tries again.
      if (imported.get(key) === pending) {
        imported.delete(key);
      }
      throw error;
    }
  };
}
