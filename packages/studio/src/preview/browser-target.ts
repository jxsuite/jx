/**
 * What decides whether `View: Open in Browser` can act: the target it resolves, and the one phrase
 * that blocks it. Nothing else computes an Open in Browser reason (studio.md §10.1).
 */
import { harnessAddress } from "@jxsuite/protocol/preview-harness";
import { documentUrlPattern, dynamicRouteParams } from "../page-params";
import { projectState } from "../store";
import { activeTab } from "../workspace/workspace";
import { getPlatform, hasPlatform } from "../platform";
import { componentPropEntries } from "../component-props";
import { isPlainStateEntry } from "../canvas/state-values";
import type { Tab } from "../tabs/tab";
import type { JsonValue, StudioPlatform } from "../types";
import type { HarnessKind } from "@jxsuite/protocol/preview-harness";

/**
 * Where `View: Open in Browser` would go — the site-relative PATH, not a URL — or the sentence
 * explaining why it cannot go anywhere.
 *
 * A path rather than a URL because the origin is not this command's to know: the built site is
 * served by the backend, on a port of its own, and the build call is what names it.
 */
export type BrowserTarget =
  | {
      path: string;
      /**
       * Present when the address is a harness rather than a route: a component or a layout run on
       * its own (§4.5). Only a backend that previews the working tree can answer one, and what the
       * author is told names the document, because the address carries test values nobody wants
       * read back to them.
       */
      harness?: { documentPath: string; kind: HarnessKind; dropped: boolean };
    }
  | { reason: string };

/**
 * The harness target for a component or a layout, with a component's test values in its address.
 *
 * A component's test values are the state values set for the canvas on its props
 * (`canvas.setStateValue`): the values the canvas draws it with are the values it runs with. A
 * value set on an entry that is not a prop stays on the canvas, since the harness hands an instance
 * its props and nothing else.
 *
 * The address is `@jxsuite/protocol`'s to spell, because a backend reads what this writes. Values
 * too large for an address are left out and reported, and the component opens with its defaults,
 * which is still the component running.
 */
function harnessTarget(tab: Tab, documentPath: string, kind: HarnessKind) {
  const { dropped, path } = harnessAddress(
    documentPath,
    kind === "component" ? componentTestValues(tab) : null,
  );
  return { harness: { documentPath, dropped, kind }, path };
}

/**
 * The state values set for the canvas on a component's props, or null when none is set. Only a prop
 * that is still a plain entry carries one, the rule the canvas draws by (`withStateValues`) and the
 * popover lists by: a value left on a prop since turned into a request or a server entry is drawn
 * by neither, so the harness does not run with it either.
 */
function componentTestValues(tab: Tab): Record<string, JsonValue> | null {
  const set = tab.session.ui.stateValues;
  const entries = tab.doc.document.state ?? {};
  const props = Object.fromEntries(
    componentPropEntries(tab.doc.document).flatMap(({ name }) => {
      const value = set[name];
      return value === undefined || !isPlainStateEntry(entries[name])
        ? []
        : [[name, value] as const];
    }),
  );
  return Object.keys(props).length > 0 ? props : null;
}

/**
 * Resolve the active document to the ROUTE its built page will be published at, or to the REASON it
 * cannot be.
 *
 * The path mirrors the compiler's own `documentUrlPattern` plus the project's `trailingSlash`
 * setting, so it is the URL every link inside the built site already points at — which is exactly
 * why the reader can then browse from it.
 *
 * A component or a layout resolves to its HARNESS address instead, which a backend that previews
 * the working tree answers by running the document alone. Everything else resolves to a REASON
 * rather than to nothing: a disabled control the user can hover is discoverable, an absent one is
 * not.
 *
 * One resolution feeds the gate, the reason and the run (studio.md §10.1), so the control is never
 * enabled on a document the action would refuse. The first condition that holds is the reason,
 * project and backend before document, because one the author can act on must not be shown ahead of
 * one they cannot. Each reason is a noun phrase, since every surface prints it after "requires". A
 * component or a layout on a backend that only builds follows the document checks, because it can
 * only be known once the document is.
 *
 * @docs studio/interface
 */
export function openInBrowserTarget(
  tab: Tab | null,
  platform: StudioPlatform | null,
): BrowserTarget {
  if (!projectState?.isSiteProject) {
    return { reason: "a site project" };
  }
  if (!platform?.previewSite && !platform?.buildSite) {
    return { reason: "a backend that can preview the site" };
  }
  const documentPath = tab?.documentPath?.replace(/^\.\//, "");
  if (!tab || !documentPath) {
    return { reason: "an open page" };
  }
  /* A component and a layout have no route, and each has an address all the same: the backend
     runs it alone, a component with this tab's test values and a layout around placeholder
     content. It is how a component's real handlers are run (§4.5). A build has pages and nothing
     else, so a backend that only builds has no address to open for either. */
  const kind = documentPath.startsWith("components/")
    ? "component"
    : documentPath.startsWith("layouts/")
      ? "layout"
      : null;
  if (kind) {
    return platform.previewSite
      ? harnessTarget(tab, documentPath, kind)
      : { reason: "a backend that can run a component on its own" };
  }
  if (!documentPath.startsWith("pages/")) {
    return { reason: `a page, a component or a layout, which ${documentPath} is none of` };
  }
  let route = documentUrlPattern(documentPath);
  if (route.includes("*")) {
    return { reason: "a route that names one page, which a catch-all route does not" };
  }
  const params = dynamicRouteParams(documentPath);
  if (params.length > 0) {
    const chosen: Record<string, string> = tab.session.ui.previewParams;
    const missing = params.filter((name) => !chosen[name]);
    if (missing.length > 0) {
      const names = missing.map((name) => `:${name}`).join(", ");
      return {
        reason: `a value for ${names}, picked in the pane context bar's resolving-with popover`,
      };
    }
    route = route.replaceAll(/:(\w+)/g, (_m, name: string) => encodeURIComponent(chosen[name]!));
  }
  /* The page's URL, not its file's path.
     This used to answer `${origin}/dist${route}/index.html` — the compiler's OUTPUT PATH — and the
     browser then did exactly what a built page's own markup tells it to: a stylesheet at
     `/components/demo.css` and a link to `/basics/counter` are ROOT-absolute, so from a `/dist/…`
     URL the first 404s against the server root and the second leaves the site. Measured before the
     fix: the page 200, its CSS 404, its first link 404. */
  const trailingSlash = projectState.projectConfig?.build?.trailingSlash ?? "always";
  return { path: route === "/" ? "/" : trailingSlash === "always" ? `${route}/` : route };
}

/**
 * The `requires` phrase that blocks Open in Browser now, or `null` when it can act.
 *
 * Reads the active tab, the project and the registered platform, which is why the command record
 * takes it as a dependency rather than importing any of them.
 */
export function openInBrowserBlocked(): string | null {
  const target = openInBrowserTarget(activeTab.value ?? null, hasPlatform() ? getPlatform() : null);
  return "reason" in target ? target.reason : null;
}
