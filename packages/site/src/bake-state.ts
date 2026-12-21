/**
 * Baking a composed page's build-time state on a host that cannot resolve it in the browser.
 *
 * A built page carries every class entry at `timing: "compiler"` (and every class entry with no
 * `timing`, which the build reads the same way) as the value its class resolved to: that is what
 * `resolvePrototypes` in the compiler does, and why a layout can template `state.ui.data.brand`
 * from a content entry. A live origin that composes pages instead of building them hands the
 * document to the runtime, which resolves such an entry through its dev proxy, and only when the
 * shell gave it a resolver credential (`ShellOptions.resolveToken`).
 *
 * A host that holds no credential (a cloud preview Worker serving the user's own script on a
 * capability URL) cannot give one. Without this, every such entry reaches the runtime unresolved,
 * reads as `null`, and the first template that dereferences it throws, which blanks the page. So a
 * host that CAN construct the class on its own side, with no credential the page could reach,
 * answers each entry here instead, and the page is shelled with values in their place: the shape a
 * build would have produced.
 *
 * What is baked, and in which order, is decided here and only here, so two hosts cannot disagree
 * about it: the document's `state` in declaration order, each entry seeing the route and every
 * entry already baked before it (a related-stories query that filters on `#/state/entry/id` reads
 * the entry resolved one line above it, as it does in a build).
 *
 * @docs framework/build/dev-server
 */

import { BUILT_IN_PROTOTYPES } from "@jxsuite/schema/defs";
import { isPrototypeDef } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import type { JsonValue, JxPrototypeDef, JxStateDefinition } from "@jxsuite/schema/types";
import type { ComposedPage, ComposedRoute } from "./compose.ts";

/** The route an entry is resolved for: what a build hands a class as `_document.route`. */
export interface EntryRoute extends ComposedRoute {
  /** The language the route serves, when the project declares any (site-architecture.md §13.4). */
  locale?: string;
}

/** What a host's resolver is told about the page an entry belongs to. */
export interface EntryContext {
  route: EntryRoute;
  /** The page's state as baking has left it so far: earlier entries already hold their values. */
  state: Record<string, JxStateDefinition>;
}

/**
 * Construct one class entry and return its resolved value, boxed so that a class resolving to
 * `null` is still an answer.
 *
 * `null` means "not this host's to answer": the entry is left as written, for the runtime. A throw
 * means the host tried and the class could not resolve, which the page reports by name, as a build
 * fails naming the entry.
 */
export type EntryResolver = (
  entry: JxPrototypeDef,
  context: EntryContext,
) => Promise<{ value: JsonValue } | null>;

const BUILT_IN_NAMES: ReadonlySet<string> = new Set(BUILT_IN_PROTOTYPES);

/**
 * Whether a state entry has a build-time value from its class: an external class (not a built-in,
 * spec.md §12) at `timing: "compiler"` or with no `timing`. The compiler's rule, restated against
 * the published guards so a Worker need not carry the compiler.
 */
export function bakesAtCompose(def: unknown): def is JxPrototypeDef {
  return (
    isPrototypeDef(def) &&
    !BUILT_IN_NAMES.has(def.$prototype) &&
    (def.timing === undefined || def.timing === "compiler")
  );
}

/**
 * Replace each build-time class entry in a composed page's `state` with what the host resolves it
 * to, in place.
 *
 * Every entry is tried, and every failure is collected rather than stopping at the first, so one
 * page names all of what is wrong with it.
 *
 * @param page - The composed page; its `doc.state` is rewritten
 * @param resolve - The host's resolver
 * @returns One sentence per entry that could not be resolved; empty when all were, or none applied
 */
export async function bakeComposedState(
  page: ComposedPage,
  resolve: EntryResolver,
): Promise<string[]> {
  const { state } = page.doc;
  if (!state) {
    return [];
  }
  const route: EntryRoute = {
    ...page.route,
    ...(page.locale !== undefined && { locale: page.locale }),
  };
  const failures: string[] = [];
  for (const [key, def] of Object.entries(state)) {
    if (!bakesAtCompose(def)) {
      continue;
    }
    try {
      const resolved = await resolve(def, { route, state });
      if (resolved !== null) {
        state[key] = resolved.value;
      }
    } catch (error) {
      failures.push(
        `State entry "${key}" ($prototype "${def.$prototype}"): ${errorMessage(error)}`,
      );
    }
  }
  return failures;
}
