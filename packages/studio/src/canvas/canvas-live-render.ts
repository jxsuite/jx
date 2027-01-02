/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Canvas live render — extracted from studio.js (Phase 4p). Async runtime rendering pipeline that
 * builds live canvas DOM using @jxsuite/runtime. Handles element registration, scope building, path
 * mapping ($map remapping), site-level style injection, and $head element injection.
 */

import { projectState, stripEventHandlers } from "../store";
import { displayTagName, isJsonObject, isNonNullObject, isString } from "@jxsuite/schema/guards";
import { canvasModeOfTab } from "./canvas-surface";
import {
  extensionClassPaths,
  getEffectiveHead,
  getEffectiveImports,
  getEffectiveLayoutPath,
  getEffectiveLocales,
  resolveLayoutDoc,
} from "../site-context";
import { documentBase } from "./canvas-origin";
import { scriptCollector } from "./canvas-scripts";
import { componentRegistry, computeRelativePath, goneComponentPath } from "../files/components";
import { collectUsedTags } from "@jxsuite/schema/component-meta";
import { inheritableFormulas } from "@jxsuite/runtime/expression";
import { singleOriginI18n } from "@jxsuite/schema/locale";
import { injectContext, injectSiteContext } from "@jxsuite/site/context";
import { unionElements } from "@jxsuite/site/compose";
import { LayoutCycleError, readPageFacts, resolveLayout } from "@jxsuite/site/layout";
import { entryBoundFields, entryRootsOf, prepareForEditMode } from "../utils/edit-display";
import { liveEntryState, noteEntryPage } from "./live-entry";
import { markEntryFields, queriedFields } from "./entry-marks";
import {
  applyPreviewPage,
  canvasPageRoute,
  pagePathsDef,
  paramBoundStateKeys,
  resolveParamBoundState,
  substitutePreviewParams,
} from "../page-params";
import { isComponentDoc } from "../component-props";
import { assetContextFor, hostAssetDeclarations } from "./asset-refs";
import { collectionForFile } from "../content/collection-match";
import { writesEntryOnCanvas } from "../content/content-collections";
import { collectionPage, entryLayoutPath, entryLocale } from "../content/collection-pages";
import { isPagePath, pageContextFor, translationsForRoute } from "./canvas-page-context";
import { loadExtensions } from "../format/format-host";
import {
  bakeRepeaterSources,
  extensionClassKeys,
  refBoundKeys,
  repeaterSourceKeys,
} from "./repeater-sources";
import { withStateValues } from "./state-values";
import { repeaterSampleItems, tagTitlesOf } from "../editor/repeater-scope";
import type { RepeaterSamples } from "../editor/repeater-scope";
import type { TagTitles } from "../utils/edit-display";
import { withSwitchCases } from "./switch-cases";
import { specimenOf } from "../surfaces/specimens";

import type { AssetContext } from "./asset-refs";
import type { CanvasScripts, ScriptCollector } from "./canvas-scripts";
import type {
  JsonValue,
  JxDocument,
  JxDocumentValue,
  JxElement,
  JxMutableNode,
  JxPath,
  JxStateDefinition,
  JxStyle,
} from "@jxsuite/schema/types";
import type { ComponentEntry } from "../files/components.js";
import type { LayoutMarker } from "./path-mapping";
import type { Tab } from "../tabs/tab";
import type { WireMapperCtx } from "./iframe-protocol";

/**
 * Walk the merged document tree to find where page children were distributed into the layout slot.
 * Returns the `prefix` path to the container whose children hold the page content (first container
 * with a non-$__layout child), plus the `offset` — the index of the first page-content child within
 * that container's children array. The offset is non-zero when the layout places sibling nodes
 * (e.g. a `<noscript>`) before the `<slot>`, which shifts every page child's render index relative
 * to its page-document index. The path mapper subtracts this offset so canvas paths line up with
 * the page document (and thus the layers panel).
 *
 * @param {JxMutableNode} node
 * @param {(string | number)[]} [path]
 * @returns {{ prefix: (string | number)[]; offset: number } | null}
 */
function findPageContentPrefix(
  node: JxMutableNode,
  isContent: (child: JxMutableNode) => boolean = (child) => !child.$__layout,
  path: (string | number)[] = [],
): { prefix: (string | number)[]; offset: number } | null {
  // Document JSON can hold a null or scalar where a node belongs; neither has page content.
  if (!isNonNullObject(node)) {
    return null;
  }
  if (Array.isArray(node.children)) {
    const firstPageIdx = node.children.findIndex(
      (child) => isNonNullObject(child) && isContent(child),
    );
    if (firstPageIdx !== -1) {
      return { offset: firstPageIdx, prefix: [...path, "children"] };
    }
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      if (isNonNullObject(child) && child.$__layout) {
        const found = findPageContentPrefix(child, isContent, [...path, "children", i]);
        if (found) {
          return found;
        }
      }
    }
  }
  return null;
}

/**
 * Recursively mark every node of a layout doc tree with its ORIGIN — `$__layout: { file, path }` —
 * so the renderer can both tell layout nodes apart from page content and say which node of which
 * file each one is. The marker used to be a bare `true`, which made a layout node identifiable but
 * unaddressable: the canvas could tell you had clicked something it could not edit, but not what
 * you had clicked or where to go to edit it. `path` is the node's own path inside `file`, so the
 * editor can open the layout with that node selected. See {@link LayoutMarker}.
 */
export function markLayoutNodes(node: JxMutableNode, file: string, path: JxPath = []) {
  // Layout JSON can hold a null or scalar where a node belongs; there is nothing to mark on it.
  if (!isNonNullObject(node)) {
    return;
  }
  node.$__layout = { file, path } satisfies LayoutMarker;
  if (Array.isArray(node.children)) {
    for (const [i, child] of node.children.entries()) {
      if (isString(child)) {
        continue;
      }
      markLayoutNodes(child, file, [...path, "children", i]);
    }
  }
  if (Array.isArray(node.$elements)) {
    for (const [i, el] of node.$elements.entries()) {
      if (!isString(el)) {
        /* SAFETY: a non-string `$elements` entry is an inline element definition or a `{ $ref }`
           import. markLayoutNodes stamps `$__layout` and walks `children` / `$elements`, which a
           `$ref` entry simply lacks, so it is marked as a childless node. */
        markLayoutNodes(el as JxMutableNode, file, [...path, "$elements", i]);
      }
    }
  }
}

/** A layout a page names that the project does not have: the page is drawn unwrapped. */
class CanvasLayoutMissingError extends Error {
  override readonly name = "CanvasLayoutMissingError";
}

/**
 * One layout file as the canvas wraps a document in it: read, its nodes marked with the file they
 * come from (`markLayoutNodes`), and its client script addressed to it before the levels merge
 * (`canvas-scripts.ts`), because the merged document cannot say which level an entry was written
 * in.
 *
 * @param {string} ref - The `$layout` reference, project-relative as authored
 * @param {ScriptCollector} scripts - Where each layout's client script is gathered
 * @returns {Promise<JxMutableNode>}
 */
async function loadCanvasLayout(ref: string, scripts: ScriptCollector): Promise<JxMutableNode> {
  const file = ref.replace(/^\.\//, "");
  const read = await resolveLayoutDoc(ref);
  if (!read) {
    throw new CanvasLayoutMissingError(ref);
  }
  const layoutDoc = scripts.own(read, file);
  markLayoutNodes(layoutDoc, file);
  return layoutDoc;
}

/**
 * A document wrapped in its whole layout chain, the way the build composes it (`resolveLayout`,
 * site-architecture.md §5.4, §4.1): every level is loaded and marked, the page fills the innermost
 * slot, and `$elements` is the union of every level's, outermost first, then the page's
 * (`unionElements`, the live preview's rule). A level that cannot load, or a cycle, leaves the page
 * unwrapped, as a missing layout does on the site.
 *
 * @param {JxMutableNode} page - The page's render document (not mutated)
 * @param {string} layoutPath - The page's `$layout`, as authored
 * @param {ScriptCollector} scripts
 * @returns {Promise<JxMutableNode | null>} The wrapped document, or null when it cannot be wrapped
 */
export async function wrapInLayout(
  page: JxMutableNode,
  layoutPath: string,
  scripts: ScriptCollector,
): Promise<JxMutableNode | null> {
  // Every level, innermost first, because `layoutLevels` loads in that order.
  const levels: JxMutableNode[] = [];
  let merged: JxDocument;
  try {
    /* SAFETY: a render document is a JxDocument in all but its declared (mutable) type; the wrap only
       reads it and the levels it is merged with, and `resolveLayout` clones every layout it merges. */
    merged = await resolveLayout(
      { ...page, $layout: layoutPath } as JxDocument,
      {},
      async (ref) => {
        const level = await loadCanvasLayout(ref, scripts);
        levels.push(level);
        /* SAFETY: a layout level is a document read from a project file, in the shape
           `resolveLayout` takes as a JxDocument. */
        return level as JxDocument;
      },
    );
  } catch (error) {
    if (error instanceof CanvasLayoutMissingError || error instanceof LayoutCycleError) {
      return null;
    }
    throw error;
  }
  /* SAFETY: a layout's and a page's `$elements` entries are tag-name strings, `{ $ref }` imports or
     inline element definitions, which `unionElements` dedups by the string or the `$ref`. */
  const elements = unionElements(
    ...levels.toReversed().map((level) => level.$elements as (JxElement | string)[] | undefined),
    page.$elements as (JxElement | string)[] | undefined,
  );
  if (elements) {
    merged.$elements = elements;
  }
  /* SAFETY: the merged document is the page's render copy, in the shape `resolveLayout` returns. */
  return merged as JxMutableNode;
}

/**
 * Re-address a layout's `$elements` imports from the layout's file to the document being drawn.
 *
 * A layout's `{ $ref: "../components/site-nav.json" }` is relative to the LAYOUT, but once the
 * layout is merged around a document the canvas resolves every `$ref` against the document's own
 * base. A page in `pages/` sits as deep as `layouts/`, so the two answers agreed by coincidence; an
 * entry in `content/menu/` or a page in `pages/blog/` resolved the same ref to
 * `content/components/…`, which 404s and leaves the nav and footer unregistered. Each entry is
 * re-addressed from the file its `$__layout` marker names, which is the file it was authored in at
 * every level of a layout chain. Bare specifiers and URLs are left alone, and so is an entry with
 * no marker (the document's own).
 *
 * @param {(JxElement | string)[] | undefined} elements - The merged document's `$elements`
 * @param {string} documentPath - The project-relative path of the document being drawn
 */
export function rebaseLayoutElementRefs(
  elements: readonly (JxElement | string | null)[] | undefined,
  documentPath: string,
) {
  for (const el of elements ?? []) {
    if (!isNonNullObject(el) || !isString(el.$ref) || !/^\.\.?\//.test(el.$ref)) {
      continue;
    }
    const marker = el["$__layout"];
    if (!isJsonObject(marker) || !isString(marker.file)) {
      continue;
    }
    const target = new URL(el.$ref, `jx-project:/${marker.file}`).pathname.replace(/^\//, "");
    el.$ref = computeRelativePath(documentPath, target);
  }
}

/**
 * A document's own layout override: its root's `$layout`, or a Markdown document's frontmatter
 * `$layout` (which the build reads, and which the Inspector's Page tab writes); `undefined` when it
 * names none.
 */
export function pageLayout(doc: JxMutableNode, tab: Tab | null): string | false | undefined {
  if (doc.$layout !== undefined) {
    return doc.$layout;
  }
  const fromFrontmatter = tab?.doc.content.frontmatter.$layout;
  return isString(fromFrontmatter) || fromFrontmatter === false ? fromFrontmatter : undefined;
}

/**
 * The layout a collection entry is drawn in (studio.md §22.5): the entry's own `$layout` (on its
 * document, or in its frontmatter for a Markdown entry, {@link pageLayout}), else its collection's
 * template page's `$layout`, else the project's `defaults.layout`. `null` when none applies.
 *
 * When the collection's page draws the entry's body, the entry is written inside that page first
 * ({@link entryInPage}) and this is the layout the PAGE is drawn in; otherwise it is the layout the
 * entry is drawn in alone.
 */
export async function entryLayout(
  doc: JxMutableNode,
  tab: Tab | null,
  path: string | null | undefined,
): Promise<string | null> {
  const own = pageLayout(doc, tab);
  const match = path ? collectionForFile(path) : null;
  const page = match ? await collectionPage(match.name, entryLocale(path)) : null;
  return entryLayoutPath(own, page);
}

/** A collection entry spliced into its collection's page, ready to be wrapped in a layout. */
export interface EntryPage {
  /** The page, its nodes marked as the page's, with the entry's own tree where its body goes. */
  doc: JxMutableNode;
  /** The page's `ContentEntry` state key the entry stands in for (`entry`). */
  root: string;
  /** The page file, project-relative. */
  file: string;
  /** Whether the page places the entry's body, which is then the region to write in. */
  body: boolean;
  /** The entry fields the page's queries filter by. */
  queried: ReadonlySet<string>;
}

/**
 * The node of a collection page that draws its entry's body: computed children reading the
 * `$children` of one of its `ContentEntry` state entries (`"${state.entry.$children ?? []}"`), with
 * the path to it. Null when the page draws no body.
 */
function entryBodyOf(
  node: JxMutableNode,
  roots: ReadonlySet<string>,
): { body: JxMutableNode; root: string } | null {
  if (!isNonNullObject(node)) {
    return null;
  }
  const { children } = node;
  if (isString(children)) {
    const fields = entryBoundFields(children, roots);
    const root = fields?.length === 1 && fields[0] === "body" ? entryRootOf(children, roots) : null;
    return root === null ? null : { body: node, root };
  }
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = isString(child) ? null : entryBodyOf(child, roots);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

/** Which of `roots` an entry-bound template reads (its first expression's `state.<root>`). */
function entryRootOf(template: string, roots: ReadonlySet<string>): string | null {
  const root = /\$\{\s*state\.([\w$]+)/u.exec(template)?.[1];
  return root !== undefined && roots.has(root) ? root : null;
}

/** The state key of the page's `ContentEntry` that reads `collection`, else its first one. */
function entryRootFor(doc: JxMutableNode, collection: string): string | null {
  const roots = [...entryRootsOf(doc)];
  const own = roots.find((key) => {
    const entry = doc.state?.[key];
    /* SAFETY: a state entry that is an object may be a class entry, whose `contentType` this reads. */
    return isNonNullObject(entry) && (entry as { contentType?: string }).contentType === collection;
  });
  return own ?? roots[0] ?? null;
}

/** The fields a collection's schema declares as pictures (`format: "image"`). */
function imageFieldsOf(collection: string): Set<string> {
  /* SAFETY: `content` is the project's collections, each with the JSON Schema its entries answer. */
  const content = projectState?.projectConfig?.content as
    | Record<string, { schema?: { properties?: Record<string, { format?: string }> } }>
    | undefined;
  return new Set(
    Object.entries(content?.[collection]?.schema?.properties ?? {})
      .filter(([, property]) => property.format === "image")
      .map(([name]) => name),
  );
}

/**
 * An entry written inside its collection's page (studio.md §22.5): the page the collection's
 * entries are published through, read and marked as locked template, with the entry's own tree in
 * place of the node that draws the entry's body. So a post is written under its page's title, date
 * and cover rather than in the bare layout, and every keystroke still lands in the entry's own
 * document: the spliced tree is the one unmarked run of nodes, which `findPageContentPrefix` finds
 * as the editable region exactly as it finds a page inside a layout.
 *
 * A page that draws no body (no `"${state.entry.$children}"`) is still what its entries look like,
 * so it is drawn all the same, with its fields to edit and no region to write in.
 *
 * Null, and the entry is drawn in its layout alone, when the collection has no page, the page
 * cannot be read, or it reads no `ContentEntry`.
 *
 * @param entry - The entry's document as this render draws it (prepared, in Edit and Design)
 * @param path - The entry's file, project-relative
 * @param editable - Whether the render can be edited, so the places the page draws the entry's
 *   fields are marked to be edited there (Edit and Design)
 * @param scripts - Where the page's client script is gathered
 * @param fields - The entry's fields as they stand
 */
export async function entryInPage(
  entry: JxMutableNode,
  path: string,
  editable = false,
  scripts: ScriptCollector | null = null,
  fields: Readonly<Record<string, JxDocumentValue | undefined>> = {},
): Promise<EntryPage | null> {
  const match = collectionForFile(path);
  const page = match ? await collectionPage(match.name, entryLocale(path)) : null;
  const read = page ? await resolveLayoutDoc(page.path) : null;
  if (!match || !page || !read) {
    return null;
  }
  const doc = scripts ? scripts.own(read, page.path.replace(/^\.\//, "")) : read;
  const found = entryBodyOf(doc, entryRootsOf(doc));
  const root = found?.root ?? entryRootFor(doc, match.name);
  if (root === null) {
    return null;
  }
  const queried = queriedFields(doc, root);
  // Marked BEFORE the entry goes in, so the page's nodes are locked and the entry's are not.
  markLayoutNodes(doc, page.path);
  if (editable) {
    markEntryFields(doc, { fields, imageFields: imageFieldsOf(match.name), root });
  }
  if (found) {
    const { children } = entry;
    found.body.children = Array.isArray(children) ? [...children] : [];
  }
  return { body: Boolean(found), doc, file: page.path, queried, root };
}

/**
 * Resolve a document into the form the iframe canvas renders: layout-distributed, edit-transformed,
 * with components/imports/$media/$head merged in, plus the path-mapper context and site style. This
 * is the "parent resolves, iframe renders" split — the realm-specific work (defineElement,
 * injecting $head/site-style into the DOM, buildScope/renderNode) happens inside the iframe from
 * this result.
 *
 * **`tab` is the tab the render is FOR, and it is a parameter because it is not "the active tab".**
 * This function opened with `const tab = activeTab.value` and took its mode from an injected
 * `getCanvasMode()` — the focused pane's, one layer down — which threw away everything the caller
 * had already resolved correctly: `canvas-render.ts` picks the document with
 * `tabOfPane(surface.paneId)` and threads that tab's id through `mountIframeCanvas` →
 * `preparePassRender`. Six values came from the wrong tab whenever the pane being drawn was not the
 * focused one: `documentPath` (hence `docBase` and the `isPage` test), `showLayout`,
 * `previewParams`, the values set for the canvas, and `canvasMode`.
 *
 * **`modeOverride` is the last of those, and `canvasModeOfTab` is not enough for it.** A LENS draws
 * the source pane's document in a mode of its own, and that mode is deliberately never written onto
 * the tab — so `tabOfPane` hops to the source tab and reports ITS mode. A Diff lens beside a page
 * in Design therefore resolved both of its artboards in `design`: editable frame, placeholders on,
 * anchors de-linked, and `classifyRenderNode` collapsing repeater hops that the primary pane's
 * `git-diff` render leaves alone. Two entry points to one comparison disagreed about both
 * editability and the coordinate space of every stamped path.
 *
 * `canvasModeOfPane(paneId)` is the answer, and it degrades to `canvasModeOfTab` for every pane
 * that is not a lens — so the one production caller passes it unconditionally, the way it already
 * passes `tabOfPane(surface.paneId)` for `tab`. Null keeps the old derivation for callers with a
 * tab and no pane.
 *
 * @param {JxMutableNode} doc
 * @param {Tab | null} tab - The tab whose document and view settings this render is of.
 * @param {string | null} modeOverride - The PANE's mode, when the caller has resolved one.
 */
export async function resolveCanvasDocument(
  doc: JxMutableNode,
  tab: Tab | null,
  modeOverride: string | null = null,
): Promise<{
  renderDoc: JxMutableNode;
  docBase: string | undefined;
  /** How the canvas must address project media, or null when its origin serves the site URL space. */
  assets: AssetContext | null;
  mapperCtx: WireMapperCtx;
  siteStyle: JxStyle | null;
  /** The project's pure named formulas, which a component inherits (spec.md §13.4), when any. */
  projectFormulas?: Record<string, JxStateDefinition>;
  /** The state key of the entry drawn live inside its collection's page, or null for none. */
  entryRoot: string | null;
  /** A sample item per repeater of the document, by the repeater's serialized path. */
  rowSamples: RepeaterSamples;
  /** The titles the project's schemas give row fields, which chips are named by (studio.md §6.9). */
  tagTitles: TagTitles;
  /** The client script of every document this render is composed from, by its specifier. */
  scripts: CanvasScripts;
  /**
   * The state keys of the collections this render reads that were not resolved before it: the host
   * has no backend to resolve a class through, or its backend refused the entry or did not answer
   * in time. Empty when every one resolved. Each list that reads one draws its template row
   * (studio.md §4.5).
   */
  unresolvedSources: string[];
  /**
   * The surface specimen the document resolves with, and the variant chosen for the tab: one of
   * Studio's own surfaces opened in Studio's own project (studio.md §4.6). Null for every other
   * document and every other project.
   */
  specimen: { name: string; variant: string | null } | null;
}> {
  const S = { documentPath: tab?.documentPath, mode: tab?.doc.mode };
  const canvasMode = modeOverride ?? canvasModeOfTab(tab);
  const fileBase = documentBase(projectState?.projectRoot);
  /* Each document is addressed BEFORE it is merged with another (canvas-scripts.ts), and after it
     is copied by the edit transform below. */
  const scripts = scriptCollector(fileBase);
  const unsaved = tab?.doc.dirty === true;
  /* What each row field is called, read off the project's schemas once for the render: every walk
     below names its chips by it, and so does the frame for a node it draws again. */
  const tagTitles = tagTitlesOf(doc, projectState?.projectConfig ?? null);

  /* A `$switch` case chosen for the canvas (`canvas.setSwitchCase`, studio.md §4.5) is in the
     document the views prepare, at the switch's own path; the value it reads joins the state at
     the end, with the values set for the canvas. */
  const switched = tab ? withSwitchCases(doc, tab.session.ui.switchCases) : { doc, state: {} };

  let renderDoc = scripts.own(
    prepareForEditMode(stripEventHandlers(switched.doc), tagTitles),
    S.documentPath,
    unsaved,
  );

  let layoutWrapped = false;
  const isPage = S.documentPath && projectState?.isSiteProject && isPagePath(S.documentPath);
  /* A collection entry written on the canvas is drawn the way a page is: inside a layout, with the
     layout's nodes locked and the entry's own tree the editable region (studio.md §22.5). */
  const isEntry =
    !isPage && Boolean(projectState?.isSiteProject) && writesEntryOnCanvas(S.documentPath);
  let pageContentPrefix: (string | number)[] | null = null;
  let pageContentOffset = 0;
  /* What the page says about itself, read from the page source (the document merged over the tab's
     frontmatter, which is where a format-backed page keeps `title`, `$head` and `$layout`) before any
     layout wraps it (site-architecture.md §5.5). */
  /* SAFETY: a page source is a document's JSON, and `readPageFacts` only reads its facts from it. */
  const pageSource = {
    ...tab?.doc.content.frontmatter,
    ...doc,
  } as JxDocument;
  const pageFacts = isPage ? readPageFacts(pageSource) : null;

  // Layout wrapping obeys the tab-bar's "show layout elements" toggle (default on); with it off, the
  // The page renders alone, as a page with no layout does.
  let entryPage: EntryPage | null = null;
  if ((isPage || isEntry) && tab?.session.ui.showLayout !== false) {
    const layoutPath = isEntry
      ? await entryLayout(doc, tab, S.documentPath)
      : getEffectiveLayoutPath(pageLayout(doc, tab));
    /* An entry goes into its collection's page first, and the page into the layout: the order the
       build composes them in (studio.md §22.5). */
    let pageForSlots = renderDoc;
    if (isEntry && S.documentPath) {
      entryPage = await entryInPage(
        pageForSlots,
        S.documentPath,
        true,
        scripts,
        tab?.doc.content.frontmatter ?? {},
      );
      pageForSlots = entryPage?.doc ?? pageForSlots;
    }
    const wrapped = layoutPath ? await wrapInLayout(pageForSlots, layoutPath, scripts) : null;
    if (wrapped) {
      renderDoc = prepareForEditMode(stripEventHandlers(wrapped), tagTitles);
      layoutWrapped = true;
      if (S.documentPath) {
        /* SAFETY: a document's `$elements` entries are tag-name strings, `{ $ref }` imports or
           inline element definitions (a hand-edited null among them is skipped by the walk). */
        rebaseLayoutElementRefs(
          renderDoc.$elements as (JxElement | string | null)[] | undefined,
          S.documentPath,
        );
      }
      /* A page with no body for the entry has no run of the entry's nodes to find, so the page's
         own are what the layout is wrapped around: what holds them is the page, not site chrome. */
      const bare = entryPage?.body === false ? entryPage.file : null;
      const pageContent =
        bare === null
          ? findPageContentPrefix(wrapped)
          : findPageContentPrefix(
              wrapped,
              /* SAFETY: markLayoutNodes is the only writer of `$__layout`. */
              (child) => (child.$__layout as LayoutMarker | undefined)?.file === bare,
            );
      pageContentPrefix = pageContent?.prefix ?? null;
      pageContentOffset = pageContent?.offset ?? 0;
    } else if (entryPage) {
      // An entry with no layout to wrap it (or one that cannot load): its page alone is the frame.
      const pageDoc = entryPage.doc;
      renderDoc = prepareForEditMode(stripEventHandlers(pageDoc), tagTitles);
      layoutWrapped = true;
      const pageContent = findPageContentPrefix(pageDoc);
      pageContentPrefix = pageContent?.prefix ?? null;
      pageContentOffset = pageContent?.offset ?? 0;
    }
  }

  /* The document's `$site`, `$page` and project context, exactly as the build injects it (§4.1). A
     page gets the whole injection, on the route `canvasPageRoute` gives it, with its translation set
     from the project's pages; a collection entry drawn in its page gets `$page` from its route; any
     other document gets the page-less site context (`injectSiteContext`), with no `$page`. The render
     copies `state`, `imports` and `$elements` first: the injection writes into them, and the
     edit-mode render shares them with the tab's source document, which must not gain keys it saves. */
  const projectConfig = projectState?.projectConfig;
  /* The canvas shows every locale from one origin, so `origin` routing is read as its prefixed tree
     (canvas-page-context.ts), the same tree the entry's own `$page` is drawn on. */
  const i18n = singleOriginI18n(getEffectiveLocales());
  if (projectConfig) {
    renderDoc = { ...renderDoc, state: { ...renderDoc.state } };
    if (renderDoc.imports) {
      renderDoc.imports = { ...renderDoc.imports };
    }
    if (renderDoc.$elements) {
      renderDoc.$elements = [...renderDoc.$elements];
    }
    /* SAFETY: a render document is a JxDocument in all but its declared (mutable) type; the injection
       writes `state`, `$media`, `imports` and `$elements`, all of which the copies above own. */
    const site = renderDoc as JxDocument;
    if (isPage && S.documentPath && pageFacts) {
      const route = canvasPageRoute(S.documentPath, tab?.session.ui.previewParams ?? {});
      injectContext(
        site,
        projectConfig,
        route,
        null,
        i18n,
        await translationsForRoute(route, i18n),
        pageFacts,
      );
    } else {
      injectSiteContext(site, projectConfig, i18n);
      const context =
        isEntry && S.documentPath
          ? await pageContextFor(
              {
                documentPath: S.documentPath,
                fields: tab?.doc.content.frontmatter ?? null,
                isEntry: true,
                lang: doc.$lang,
                params: tab?.session.ui.previewParams ?? {},
                title: doc.title,
              },
              projectConfig,
            )
          : null;
      if (context) {
        renderDoc.state = { ...renderDoc.state, $page: context.$page };
      }
    }
  }

  const docBase = S.documentPath ? new URL(S.documentPath, fileBase).href : undefined;
  // By the project's identity and the document's path under it, so a copy of Studio is Studio.
  const specimenName = specimenOf(projectConfig?.url, S.documentPath);
  /*
   * How this render addresses media, as PLAIN DATA — the resolver itself is a function and cannot
   * cross into the canvas realm, so the iframe rebuilds it from this.
   *
   * It replaces a walk over the render document that used to sit further down this function. A walk
   * can only ever see LITERAL values: `applyAttributes` resolves a `{"$ref": …}` or `"${…}"` src
   * inside a reactive effect, so at walk time a bound image src is not a string at all. That is why
   * a collection listing of thirty bound card images broke all at once wherever bound images were
   * drawn live, as every view now draws them (§4.5).
   */
  const assets = assetContextFor(S.documentPath, hostAssetDeclarations());

  // Substitute chosen dynamic route params ({$ref: "#/$params/x"} → literal), after the page's context injection,
  // And bake the substituted class-prototype state entries via the backend resolver — in every
  // Mode, so ContentEntry state is real data for the canvas's templates AND the data
  // Explorer. Pure rebuild: renderDoc shares node references with the tab's source document
  // (posted as shadowDoc), whose $refs must survive for editing/serialization.
  if (isPage && tab) {
    const { previewParams } = tab.session.ui;
    if (Object.keys(previewParams).length > 0) {
      const boundKeys = paramBoundStateKeys(doc.state ?? null);
      renderDoc = substitutePreviewParams(renderDoc, previewParams);
      await resolveParamBoundState(renderDoc, boundKeys, docBase);
    }
  }

  /* A paged route (site-architecture.md §4.3): its list is cut to the chosen page and `$page`
     carries the pager, after the context injection above, which writes `$page`. Before a
     page is chosen (the first render, ahead of the picker's list) that is page 1, so a template
     that reads `$page.pagination` finds it set rather than undefined. */
  if (isPage && tab) {
    await applyPreviewPage(
      renderDoc,
      pagePathsDef({ document: doc, frontmatter: tab.doc.content.frontmatter }),
      tab.session.ui.previewParams,
      S.documentPath,
      docBase,
    );
  }

  /* The page's entry state is the entry being written, set before the lists are resolved, because a
     list may be filtered by one of its fields (`#/state/entry/data/style`). The context injection
     above wrote `$page`, whose `params` are the route's. */
  let routeParams: Record<string, string> = {};
  if (entryPage && S.documentPath) {
    noteEntryPage(tab, entryPage);
    /* SAFETY: the injection wrote `$page`, whose `params` are the route's. */
    const page = renderDoc.state?.$page as { params?: Record<string, string> } | undefined;
    routeParams = page?.params ?? {};
    renderDoc = {
      ...renderDoc,
      state: { ...renderDoc.state, [entryPage.root]: liveEntryState(tab, S.documentPath) },
    };
  } else {
    noteEntryPage(tab, null);
    routeParams = tab?.session.ui.previewParams ?? {};
  }

  /* Class-backed state resolved before the render rather than by it (repeater-sources.ts), in every
     mode: an entry naming an enabled extension's class by a bare `$prototype`, as the build
     resolves it, and the collections a repeater reads, so its rows are drawn with the first render
     rather than after a second. */
  const extensions = await loadExtensions();
  const classes = extensionClassPaths(extensions);
  const bakeKeys = extensionClassKeys(renderDoc, classes);
  // The frame cannot follow a reference to the route or to another entry, so those are baked too.
  bakeKeys.push(...repeaterSourceKeys(doc), ...refBoundKeys(renderDoc));
  const sourceKeys = [...new Set(bakeKeys)];
  /* The keys left as written come from the bake's outcome, not from whether the host has a
     resolver: one that has one can still fail an entry (a platform that predates the route, a
     project-local class its backend will not run, a lookup that does not answer in time), and the
     list then draws its template row all the same, so it is said all the same. */
  const baked = await bakeRepeaterSources(
    renderDoc,
    sourceKeys,
    docBase,
    classes,
    undefined,
    routeParams,
  );
  ({ renderDoc } = baked);
  const { unresolved: unresolvedSources } = baked;

  /* A component inherits the project's pure named formulas (spec.md §13.4). An instance gets them
     from the frame's runtime, which is handed the same set below; a definition drawn as the
     document itself is not an instance, so they go under its own state here. A rebuild, as above. */
  const projectFormulas = inheritableFormulas(projectState?.projectConfig?.state);
  if (!isPage && isComponentDoc(renderDoc) && Object.keys(projectFormulas).length > 0) {
    renderDoc = { ...renderDoc, state: { ...projectFormulas, ...renderDoc.state } };
  }

  // Component auto-discovery (content mode, wrapped layout, or a layout opened on its own) —
  // Mirrors the legacy render path. A directly-opened layout is neither a page (so it never
  // Sets layoutWrapped) nor content mode (a plain .json file skips the mode-setting parse),
  // So it needs its own gate; scoping to layouts/ avoids the single-component-edit path, where
  // The doc's own root tag would otherwise inject a $ref to itself.
  const isLayoutDoc =
    S.documentPath != null &&
    (S.documentPath.startsWith("layouts/") || S.documentPath.startsWith("./layouts/"));
  /* A page's `title` is its tab and search-result title, and a layout's is no more the page's; neither
     is the root's `title` attribute, which the runtime would draw as a tooltip over the whole page
     (site-architecture.md §8.1). After the preview-parameter step above, whose `$page.title` reads
     it. A copy, so the deletion never reaches a document the tab saves; a component definition's
     root `title` is its own tooltip and stays. */
  if (isPage || isLayoutDoc) {
    renderDoc = { ...renderDoc };
    delete renderDoc.title;
  }
  /* SAFETY: a document's `$elements` entries are tag-name strings, `{ $ref }` imports or inline
     element definitions, each a JxElement or a string; getEffectiveElements only dedups them by the
     string itself or by `$ref`. */
  const effectiveElements = [...((renderDoc.$elements ?? []) as (JxElement | string)[])];
  if (S.mode === "content" || layoutWrapped || isLayoutDoc) {
    const existingRefs = new Set(
      // A null entry in a document's `$elements` names nothing, so it contributes no ref.
      effectiveElements.map((e: JxElement | string) => (isNonNullObject(e) ? e.$ref : e)),
    );
    /* Every tag the render can reach: the document's own, then — through the registry's `uses` —
       each component's, transitively. Components address one another by bare `tagName` and declare
       no `$elements` (the build finds them project-wide), so a tag that only appears INSIDE a
       component (a card's panel, a header's theme toggle) was never registered here and rendered as
       an empty, unstyled element. */
    const byTag = new Map(componentRegistry.map((c: ComponentEntry) => [c.tagName, c]));
    /* SAFETY: a render document is JSON by construction (it crosses into the canvas realm by
       `postMessage`); the walk only reads `tagName`, `children`, `map` and `cases` off it. */
    const reachable = collectUsedTags(renderDoc as JsonValue);
    if (renderDoc.tagName) {
      reachable.add(displayTagName(renderDoc.tagName));
    }
    for (const tag of reachable) {
      for (const used of byTag.get(tag)?.uses ?? []) {
        reachable.add(used);
      }
    }
    /* A Markdown page imports its components in frontmatter. One whose file is gone has no registry
       entry, so its declared import is handed to the frame, which fails to load it and says so. */
    const declared: unknown = tab?.doc.content.frontmatter.$elements;
    for (const tag of reachable) {
      const comp = byTag.get(tag);
      if (!comp && Array.isArray(declared)) {
        /* SAFETY: `Array.isArray` held; each entry is still checked below before it is read. */
        for (const entry of declared as unknown[]) {
          const ref = isNonNullObject(entry) && "$ref" in entry ? String(entry.$ref) : "";
          const file = ref.slice(ref.lastIndexOf("/") + 1);
          if (file.slice(0, file.lastIndexOf(".")) === tag && !existingRefs.has(ref)) {
            effectiveElements.push({ $ref: ref });
            existingRefs.add(ref);
          }
        }
      }
      const gone = comp ? undefined : goneComponentPath(tag);
      if (gone !== undefined) {
        // Handed to the frame to fail on, so that it labels the instances; the tag names them.
        const file = computeRelativePath(S.documentPath ?? null, gone);
        const ref = `${file}#${tag}`;
        if (!existingRefs.has(file) && !existingRefs.has(ref)) {
          effectiveElements.push({ $ref: ref });
          existingRefs.add(ref);
        }
      }
      if (comp && comp.source !== "npm" && comp.path) {
        const relPath = computeRelativePath(S.documentPath ?? null, comp.path);
        if (!existingRefs.has(relPath)) {
          effectiveElements.push({ $ref: relPath });
          existingRefs.add(relPath);
        }
      }
    }
  }
  if (effectiveElements.length > 0) {
    renderDoc.$elements = effectiveElements;
  }
  /* The extension classes a bare `$prototype` names sit beneath the document's own imports: the build
     resolves them through the extension registry, not `imports`. The project's imports are already
     merged by the injection above, so this adds only the classes, and the document's names win. */
  renderDoc.imports = getEffectiveImports(renderDoc.imports, extensions);
  renderDoc.$media ??= {};
  /* A page's `$head` is its layout's (when it is wrapped) and then its own, which the injection does not
     merge (the build merges it with `mergeHead`); any other document's is its own. */
  renderDoc.$head = getEffectiveHead(
    isPage
      ? [...(layoutWrapped ? (renderDoc.$head ?? []) : []), ...(pageFacts?.head ?? [])]
      : renderDoc.$head,
  );

  /* A state value set for the canvas (`canvas.setStateValue`, studio.md §4.5), last, so nothing
     above (an injected context) is drawn over the author's choice. A component's test values are
     these too. */
  if (tab) {
    renderDoc = withStateValues(renderDoc, doc.state, tab.session.ui.stateValues);
  }
  if (Object.keys(switched.state).length > 0) {
    renderDoc = { ...renderDoc, state: { ...renderDoc.state, ...switched.state } };
  }

  return {
    assets,
    docBase,
    entryRoot: entryPage?.root ?? null,
    mapperCtx: {
      canvasMode,
      layoutWrapped,
      pageContentOffset,
      pageContentPrefix,
    },
    projectFormulas,
    renderDoc,
    /* One sample item per repeater, for a list with nothing to draw (studio.md §4.5). Deduced here
       because the item's shape is in the project's content schemas, which the frame never sees. */
    rowSamples: repeaterSampleItems(doc, projectConfig),
    scripts: scripts.scripts,
    siteStyle: projectState?.projectConfig?.style ?? null,
    specimen: specimenName
      ? { name: specimenName, variant: tab?.session.ui.specimenVariant ?? null }
      : null,
    tagTitles,
    unresolvedSources,
  };
}
