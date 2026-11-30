/**
 * Which components a site build compiles.
 *
 * Two rules meet here. Every file directly in `components/` is compiled whether or not anything
 * names it, because a page may use `components/<tag>.json` undeclared (imports.md §1.4) and the
 * build only learns which of those a page wrote by scanning its HTML for the tags it compiled. A
 * component anywhere else (a subdirectory of `components/`, a `_`-prefixed file beside the page
 * that uses it) reaches the build by being declared: a `{ "$ref" }` in the `$elements` of a page,
 * of a layout wrapping it, of `project.json`, or of a component already in the set
 * (site-architecture.md §10.3).
 *
 * The walk runs before any page is composed, over the documents as written, because a `$ref` is
 * relative to the file that declares it and the merged page no longer says which file that was.
 *
 * @docs framework/build
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import { projectFilePath } from "@jxsuite/schema/project-file/node";
import type { FormatRegistry } from "@jxsuite/schema/format-registry";
import type { JxDocument, ProjectConfig } from "@jxsuite/schema/types";
import { qualifiedDocument } from "./document-scripts.ts";
import { layoutChain } from "./layout-resolver.ts";
import { readPageDocument } from "./pages-discovery.ts";
import { caseTagName, forEachExternalCase } from "../switch-cases.ts";

/** One component a build compiles: where it was read from, the tag it defines, and its document. */
export interface SiteComponent {
  /** Absolute path of the component's source file. */
  path: string;
  tagName: string;
  doc: JxDocument;
}

/** What {@link collectSiteComponents} reads. A dependent that adds a declaring root adds it here. */
export interface SiteComponentInput {
  projectRoot: string;
  projectConfig: ProjectConfig;
  /** Absolute path of every route's source file. Repeats are read once. */
  pageSources: readonly string[];
  formatRegistry: FormatRegistry;
}

/** Who named a component: the declaring file (project-relative) and the entry as it wrote it. */
interface Declaration {
  declarer: string;
  ref: string;
}

/** The `{ "$ref" }` entries of a document's `$elements`. A bare string is an npm specifier. */
function refEntries(doc: { $elements?: unknown }): string[] {
  const { $elements: entries } = doc;
  if (!Array.isArray(entries)) {
    return [];
  }
  const refs: string[] = [];
  for (const entry of entries) {
    if (isJsonObject(entry) && isString(entry.$ref) && entry.$ref !== "") {
      refs.push(entry.$ref);
    }
  }
  return refs;
}

/**
 * The components a build of this project compiles, in compile order: the files directly in
 * `components/` (sorted by name), then every declared component not already among them, each
 * followed through its own `$elements`. Deduplicated by absolute path and unique by tag.
 *
 * A declared entry the build cannot compile is an error naming the declaring file, the entry and
 * the path it resolved to; so are two files that declare one `tagName`, where the first keeps the
 * tag. Nothing here throws: a page or layout that cannot be read is skipped, because compiling its
 * route reports it with the route.
 */
export async function collectSiteComponents(input: SiteComponentInput): Promise<{
  components: SiteComponent[];
  errors: string[];
  /** Every external `$switch` case accepted, in first-seen order, each once. */
  cases: SiteComponent[];
  /**
   * The tags a module renders or imports that no page scan can see: a component's or case's own
   * external cases, and the components a case declares (each with its own `$elements`).
   */
  caseReach: Map<string, string[]>;
}> {
  const { formatRegistry, pageSources, projectConfig, projectRoot } = input;
  const components: SiteComponent[] = [];
  const errors: string[] = [];
  const visited = new Set<string>();
  const pathByTag = new Map<string, string>();
  const cases: SiteComponent[] = [];
  const caseTagByPath = new Map<string, string>();
  const caseReach = new Map<string, string[]>();
  const componentByPath = new Map<string, SiteComponent>();
  const reported = new Set<string>();
  const rel = (path: string) => relative(projectRoot, path).replaceAll("\\", "/");

  const visit = async (path: string, from: Declaration | null): Promise<void> => {
    if (visited.has(path)) {
      return;
    }
    const where = rel(path);
    const named = from ? `${from.declarer}: $elements entry "${from.ref}" names` : "";
    if (from) {
      if (where.startsWith("..") || isAbsolute(where)) {
        visited.add(path);
        errors.push(`${named} ${where}, outside the project`);
        return;
      }
      if (!existsSync(path)) {
        visited.add(path);
        errors.push(`${named} no file (${where})`);
        return;
      }
    }
    visited.add(path);
    let doc: JxDocument;
    try {
      // Each `#client` and `#server` names this component from here on (spec.md §23.2).
      doc = qualifiedDocument(await readPageDocument(path, formatRegistry), path, projectRoot);
    } catch (error) {
      errors.push(`Error compiling component ${where}: ${errorMessage(error)}`);
      return;
    }
    const tagName = isString(doc.tagName) ? doc.tagName : "";
    if (!tagName.includes("-")) {
      errors.push(
        from
          ? `${named} ${where}, which is not a component (no hyphenated tagName)`
          : `Error compiling component ${where}: tagName "${tagName}" must contain a hyphen`,
      );
      return;
    }
    const holder = pathByTag.get(tagName);
    if (holder !== undefined) {
      errors.push(`${rel(holder)} and ${where} both declare tagName "${tagName}"; rename one`);
      return;
    }
    pathByTag.set(tagName, path);
    const component = { doc, path, tagName };
    components.push(component);
    componentByPath.set(path, component);
    await visitDeclared(doc, path);
    await visitCases(path, doc, tagName);
  };

  const reach = (owner: string, tag: string): void => {
    const held = caseReach.get(owner) ?? [];
    if (!held.includes(tag) && owner !== tag) {
      held.push(tag);
    }
    caseReach.set(owner, held);
  };

  /** The tags of the components a document's `$elements` name, and theirs in turn. */
  const declaredTags = (doc: { $elements?: unknown }, declarerPath: string, seen: Set<string>) => {
    for (const ref of refEntries(doc)) {
      const component = componentByPath.get(resolve(dirname(declarerPath), ref));
      if (component && !seen.has(component.tagName)) {
        seen.add(component.tagName);
        declaredTags(component.doc, component.path, seen);
      }
    }
    return seen;
  };

  const refuse = (declarerPath: string, key: string, ref: string, because: string): void => {
    const message = `${rel(declarerPath)}: $switch case "${key}" names ${ref}, ${because}`;
    if (!reported.has(message)) {
      reported.add(message);
      errors.push(message);
    }
  };

  /**
   * Visit the external `$switch` cases one declaring document names, each reference against that
   * document's directory. An accepted case is read once, compiled under one generated tag, and
   * followed through its own `$elements` and cases (spec.md §14.1).
   */
  const visitCases = async (
    declarerPath: string,
    doc: JxDocument,
    owner: string | null,
  ): Promise<void> => {
    const found: [string, string][] = [];
    forEachExternalCase(doc, (key, ref) => {
      found.push([key, ref]);
    });
    for (const [key, ref] of found) {
      if (/^[a-z][a-z0-9+.-]*:/iu.test(ref)) {
        refuse(declarerPath, key, ref, "a URL, which a build cannot compile");
        continue;
      }
      const path = resolve(dirname(declarerPath), ref);
      const where = rel(path);
      if (where.startsWith("..") || isAbsolute(where)) {
        refuse(declarerPath, key, ref, `outside the project (${where})`);
        continue;
      }
      if (!existsSync(path) || !statSync(path).isFile()) {
        refuse(declarerPath, key, ref, `which is not a file (${where})`);
        continue;
      }
      let tag = caseTagByPath.get(path);
      if (tag === undefined) {
        let caseDoc: JxDocument;
        try {
          // Each `#client` and `#server` names this document from here on (spec.md §23.2).
          // oxlint-disable-next-line no-await-in-loop -- Compile order is declaration order.
          caseDoc = qualifiedDocument(
            await readPageDocument(path, formatRegistry),
            path,
            projectRoot,
          );
        } catch (error) {
          refuse(declarerPath, key, ref, `which does not read (${where}): ${errorMessage(error)}`);
          continue;
        }
        tag = caseTagName(projectRoot, path);
        caseTagByPath.set(path, tag);
        cases.push({ doc: caseDoc, path, tagName: tag });
        // The case's own components, then its own cases.
        // oxlint-disable-next-line no-await-in-loop
        await visitDeclared(caseDoc, path);
        for (const declared of declaredTags(caseDoc, path, new Set())) {
          reach(tag, declared);
        }
        // oxlint-disable-next-line no-await-in-loop
        await visitCases(path, caseDoc, tag);
      }
      if (owner !== null) {
        reach(owner, tag);
      }
    }
  };

  /** Visit what one declaring document names, each `$ref` against that document's directory. */
  const visitDeclared = async (
    doc: { $elements?: unknown },
    declarerPath: string,
    baseDir = dirname(declarerPath),
  ): Promise<void> => {
    for (const ref of refEntries(doc)) {
      // oxlint-disable-next-line no-await-in-loop -- Compile order is declaration order.
      await visit(resolve(baseDir, ref), { declarer: rel(declarerPath), ref });
    }
  };

  const componentsDir = resolve(projectRoot, "components");
  if (existsSync(componentsDir)) {
    const extensions = [".json", ...formatRegistry.documentExtensions("component")];
    /* Sorted, because this order is the order of the sheets in every page's `<head>`, and readdir
       has none of its own: on ext4 it follows a hash of the name, so the same project built to
       different bytes on different machines. */
    const seeds = readdirSync(componentsDir)
      .filter((file) => extensions.some((ext) => file.endsWith(ext)))
      .toSorted();
    for (const file of seeds) {
      // oxlint-disable-next-line no-await-in-loop -- Compile order is listing order.
      await visit(resolve(componentsDir, file), null);
    }
  }

  await visitDeclared(projectConfig, projectFilePath(projectRoot), projectRoot);

  for (const pagePath of new Set(pageSources)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- Compile order is route order.
      const pageDoc = await readPageDocument(pagePath, formatRegistry);
      const levels = layoutChain(pageDoc, projectConfig, projectRoot);
      // oxlint-disable-next-line no-await-in-loop
      await visitDeclared(pageDoc, pagePath);
      // oxlint-disable-next-line no-await-in-loop
      await visitCases(pagePath, pageDoc, null);
      for (const level of levels) {
        // oxlint-disable-next-line no-await-in-loop
        await visitDeclared(level.doc, level.path);
        // oxlint-disable-next-line no-await-in-loop
        await visitCases(level.path, level.doc, null);
      }
    } catch {
      // A page or layout that cannot be read is reported by its route's compile, with the route.
    }
  }

  return { caseReach, cases, components, errors };
}
