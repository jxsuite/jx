/// <reference lib="dom" />
/**
 * Search — words found across the project's documents (§5.8).
 *
 * The palette matches file names, and under `@` the open document's elements. Nothing else looks
 * inside every page, and this panel does. What it reads, what matches and how an answer says it is
 * incomplete are in `services/project-search.ts` and §5.8; what is here is the panel: the query,
 * how hits are grouped and cut into snippets, what the summary sentence says, and what pressing a
 * row does.
 *
 * **Off the rail.** The rail is the Design workspace's alone (§5.1), so Search is registered `rail:
 * false` and is reached from the palette's `Show Search` and `view.setActivity`, like Languages.
 *
 * **The query is session state**, written by {@link setSearchQuery} alone: the field calls it and
 * `search.setQuery` runs it, so a keystroke is not a registry run. It is not debounced: matching
 * the in-memory entries is cheap, and a timer is outstanding work `probeIdle()` cannot see.
 *
 * **The body is a Jx document** (`surfaces/panel-search.json`), so `render` draws nothing and
 * `afterRender` mounts. The Navigator runs only the showing panel's `afterRender`, against the
 * content box, so a mount into a different container (another panel was shown, then this one) takes
 * the old document down first.
 *
 * @docs studio/interface
 */

import { optionalStringArg, stringProperty } from "../commands/command-args";
import { runActiveReported } from "../commands/run-reported";
import { effect, effectScope, reactive } from "../reactivity";
import { getNodeAtPath } from "../state";
import { openFileInTab } from "../files/files";
import { mountSearchSurface } from "../surfaces/panel-search";
import { nothing } from "lit-html";
import {
  ensureSearchIndex,
  invalidateSearchIndex,
  matchSearch,
  searchableEntries,
  searchIndex,
  SEARCH_RESULT_CAP,
} from "../services/project-search";
import { activeTab, workspace } from "../workspace/workspace";
import { registerPanel } from "./panel-registry";
import type { AnyCommand, CommandRegistry } from "../commands/registry";
import type { EffectScope } from "../reactivity";
import type { SearchGroupView, SearchSurfaceHandle, SearchValues } from "../surfaces/panel-search";
import type { SearchHit } from "../services/project-search";
import type { NavigatorPanelContext, PanelBody } from "./panel-registry";

/** How much of the string is shown either side of the match. */
const SNIPPET_CONTEXT = 40;

/** The Search panel's session state. Not persisted. */
export const searchView = reactive({ query: "" });

/** The one writer of the query: the field and `search.setQuery` both come here. */
export function setSearchQuery(query: string): void {
  searchView.query = query;
}

const plural = (count: number, noun: string): string =>
  `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;

/** The hits of the projection last handed to the surface, by the id its rows carry. */
let shownHits = new Map<string, SearchHit>();

/** The snippet around a match: about 40 characters either side, cut in the panel and not the file. */
function cut(hit: SearchHit) {
  const { start, end, text } = hit;
  const from = Math.max(0, start - SNIPPET_CONTEXT);
  const to = Math.min(text.length, end + SNIPPET_CONTEXT);
  return {
    after: `${text.slice(end, to)}${to < text.length ? "…" : ""}`,
    before: `${from > 0 ? "…" : ""}${text.slice(from, start)}`,
    match: text.slice(start, end),
  };
}

/** The second line of a row: the element's Outline label and the field the string came from. */
function detailOf(hit: SearchHit): string {
  return [hit.label, hit.kind === "text" ? "" : hit.field]
    .filter((part) => part !== "")
    .join(" · ");
}

/** The sentence that says how complete the answer is. */
function summarize(
  query: string,
  results: { total: number; files: number; hits: unknown[] },
): string {
  const failed = searchIndex.failures;
  const missing =
    failed.length === 0
      ? ""
      : ` Could not search ${plural(failed.length, "path")}: ${failed.map((f) => f.path).join(", ")}.`;
  if (results.total === 0) {
    return `Nothing in this project matches "${query.trim()}".${missing}`;
  }
  const count = results.total.toLocaleString("en-US");
  const head =
    results.total > results.hits.length
      ? `First ${results.hits.length.toLocaleString("en-US")} of ${count} matches`
      : `${count} ${results.total === 1 ? "match" : "matches"}`;
  return `${head} in ${plural(results.files, "file")}.${missing}`;
}

/**
 * The whole panel, as the document reads it.
 *
 * Read inside the mount's effect, so the query, the index version, the project root and the open
 * tabs are each a reason to project again.
 */
export function projectSearch(): SearchValues {
  const { query } = searchView;
  const hasProject = workspace.projectRoot !== null;
  void searchIndex.version;
  const base: SearchValues = {
    groups: [],
    hasProgress: false,
    hasProject,
    progress: "",
    query,
    summary: "",
    view: "idle",
  };
  shownHits = new Map();
  if (!hasProject || query.trim() === "") {
    return base;
  }
  const results = matchSearch(searchableEntries(), query, SEARCH_RESULT_CAP);
  const groups: SearchGroupView[] = [];
  for (const [index, hit] of results.hits.entries()) {
    const id = `hit-${index}`;
    shownHits.set(id, hit);
    let group = groups.at(-1);
    if (group?.file !== hit.file) {
      group = { count: "", file: hit.file, fileTitle: `Open ${hit.file}`, hits: [] };
      groups.push(group);
    }
    group.hits.push({
      ...cut(hit),
      detail: detailOf(hit),
      id,
      title: hit.text,
    });
  }
  for (const group of groups) {
    group.count = String(group.hits.length);
  }
  const reading = searchIndex.status === "reading";
  return {
    ...base,
    groups,
    hasProgress: reading,
    progress: reading ? `Reading ${searchIndex.read} of ${searchIndex.total} files…` : "",
    summary: summarize(query, results),
    view: "results",
  };
}

/**
 * Activate a hit: open its file as a preview, then select the element it names.
 *
 * A page hit selects nothing. A path that no longer addresses an element selects nothing and
 * re-reads the file, so the results are current the next time they are drawn.
 */
export async function openHit(hit: SearchHit): Promise<void> {
  await openFileInTab(hit.file, { preview: true });
  const tab = activeTab.value;
  if (tab?.documentPath !== hit.file || hit.path === null) {
    return;
  }
  if (hit.path.length > 0 && !getNodeAtPath(tab.doc.document, hit.path)) {
    invalidateSearchIndex([{ isDir: false, path: hit.file, type: "change" }]);
    return;
  }
  await runActiveReported("selection.set", { path: hit.path }, "Search");
}

/** What a control can ask for. */
const ACTIONS = {
  openFile: (file: string) => {
    void openFileInTab(file, { preview: true });
  },
  openHit: (id: string) => {
    const hit = shownHits.get(id);
    if (hit) {
      void openHit(hit);
    }
  },
  openProject: () => {
    void runActiveReported("project.open", undefined, "Search");
  },
  setQuery: setSearchQuery,
};

/** A mounted document, the body it stands in, and the effect feeding it. */
interface Standing {
  container: HTMLElement;
  handle: SearchSurfaceHandle;
  scope: EffectScope;
}

let standing: Standing | null = null;

function takeDown(): void {
  standing?.scope.stop();
  standing?.handle.dispose();
  standing = null;
}

/**
 * Mount the Search document into the body the Navigator just painted, once.
 *
 * Idempotent: the standing document is kept while it is still in the container it was given, and
 * the effect beside it keeps it current. A mount into a different container, or after the document
 * was taken out of its own, disposes the old one first.
 */
export function mountSearchPanel(_ctx: NavigatorPanelContext, host: HTMLElement): void {
  const container = host.querySelector<HTMLElement>(".panel-content") ?? host;
  if (standing && (standing.container !== container || !standing.handle.connected())) {
    takeDown();
  }
  if (standing) {
    return;
  }
  const handle = mountSearchSurface(container, projectSearch(), ACTIONS);
  const scope = effectScope();
  scope.run(() => {
    effect(() => {
      if (!handle.connected()) {
        // Another panel was painted into this body: the document is gone, and so is its reason.
        scope.stop();
        return;
      }
      void workspace.tabs;
      const values = projectSearch();
      if (values.view === "results") {
        void ensureSearchIndex();
      }
      handle.update(values);
    });
  });
  standing = { container, handle, scope };
}

/** Define the Search panel. One caller: `panels/navigator-panels.ts`. */
export function registerSearchPanel(): void {
  registerPanel({
    id: "search",
    title: "Search",
    level: "project",
    dock: "navigator",
    icon: "magnifying-glass",
    // The rail is the Design workspace's alone (§5.1): reached from the palette and
    // `view.setActivity`.
    rail: false,
    render: (): PanelBody => nothing,
    afterRender: (ctx, host) => {
      mountSearchPanel(ctx, host);
    },
  });
}

/** The Search panel's verbs. */
export function searchCommands(): AnyCommand[] {
  return [
    {
      args: {
        additionalProperties: false,
        properties: {
          query: stringProperty(
            "Text to find across the project's documents. Omit it to clear the results.",
          ),
        },
        type: "object",
      },
      category: "Project",
      id: "search.setQuery",
      level: "project",
      /* Never in the palette: it cannot prompt for a free string, so a `palette` placement would be
         one that is never drawn. The panel's field writes the same state. */
      menus: ["never"],
      requires: "an open project",
      when: (ctx) => ctx.project.open,
      /* No `aiTool`: a listing for a person; the model has `search_files`
         (studio-ui-guidelines.md §12.4, rule 1). */
      run: (_ctx, args) => {
        setSearchQuery(optionalStringArg("search.setQuery", args, "query") ?? "");
      },
      title: "Search: Find Text",
    },
  ];
}

/** Register the Search panel's verbs. */
export function registerSearchCommands(registry: CommandRegistry): void {
  registry.registerAll(searchCommands());
}
