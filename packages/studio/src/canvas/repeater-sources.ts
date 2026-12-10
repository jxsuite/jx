/**
 * The data a repeater is drawn from in Edit and Design, resolved before the canvas renders.
 *
 * Edit mode draws a repeater as one instance of its row template, with the repeater's first item as
 * that instance's sample row (`utils/edit-display.ts`). A collection is a class-backed state entry
 * (`ContentCollection`) the canvas runtime resolves through the dev proxy AFTER its first render,
 * so the instance connected with an empty row: a component that formats a date or a locale threw,
 * was reported as not rendered, and drew itself only when the data arrived. Resolving the entry
 * here, the way `page-params.ts` bakes a param-bound entry for a route, puts the row in the state
 * the canvas builds its scope from, so the first render is a render of the data.
 *
 * The same resolution serves every mode for an entry that names an enabled extension's class by a
 * bare `$prototype` ({@link extensionClassKeys}), which the build also resolves before rendering.
 *
 * Only an entry whose configuration holds no template is baked: one that does is re-resolved by the
 * runtime whenever what it reads changes, and a baked copy would freeze it. Answers are cached by
 * the entry's configuration until the project's content changes ({@link
 * invalidateRepeaterSources}).
 *
 * @docs studio/interface/canvas
 */

import {
  isJsonObject,
  isNodeObject,
  isRef,
  isString,
  templateExpressions,
} from "@jxsuite/schema/guards";
import { getPlatform } from "../platform";
import { withWorkingLanguage } from "../i18n/working-language";
import { REMOTE_TIMEOUT_MS } from "./iframe-protocol";
import type {
  JsonObject,
  JsonValue,
  JxDocumentValue,
  JxMutableNode,
  JxStateDefinition,
} from "@jxsuite/schema/types";

/** What the backend answered for one entry, or `null` when it could not resolve it. */
type Resolved = JsonValue | null;

/** One entry asked of the backend. */
interface Lookup {
  answer: Promise<Resolved>;
  /** Whether the backend has answered, with a value or a refusal. */
  settled: boolean;
  /** Whether a render gave up waiting for it once, so no later render waits for it again. */
  late: boolean;
  /** Whether the backend refused it (an error or a failed response), as opposed to answering. */
  failed: boolean;
}

/** What a wait answers with when the time runs out first. */
const TIMED_OUT = Symbol("timed out");

/** Lookups by their request body, so a re-render does not ask the backend again. */
let _cache = new Map<string, Lookup>();

/** `answer`, or {@link TIMED_OUT} when it has not come within `ms`. */
function within(answer: Promise<Resolved>, ms: number): Promise<Resolved | typeof TIMED_OUT> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(TIMED_OUT);
    }, ms);
    void answer.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

/** Forget every resolved entry; the next render asks the backend again. */
export function invalidateRepeaterSources(): void {
  _cache = new Map();
}

/** The top-level state key a `#/state/<key>/…` pointer reads, or null for any other pointer. */
function stateKeyOf(ref: string): string | null {
  if (!ref.startsWith("#/state/")) {
    return null;
  }
  const [key] = ref.slice("#/state/".length).split("/");
  return key ? key.replaceAll("~1", "/").replaceAll("~0", "~") : null;
}

/** Whether a configuration value holds a `${…}` template anywhere inside it. */
function holdsTemplate(value: JsonValue | undefined): boolean {
  if (isString(value)) {
    return value.includes("${");
  }
  if (Array.isArray(value)) {
    return value.some((member) => holdsTemplate(member));
  }
  return isJsonObject(value) && Object.values(value).some((member) => holdsTemplate(member));
}

/** Extension class names to their descriptor paths, as `getEffectiveImports` merges them. */
export type ClassPaths = Readonly<Record<string, string>>;

/**
 * The `$src` a class-backed state entry resolves from: its own, else the enabled extension class
 * its bare `$prototype` names (spec.md §12.5), else null.
 */
function classSourceOf(entry: JsonObject, classes: ClassPaths): string | null {
  if (isString(entry.$src)) {
    return entry.$src;
  }
  return isString(entry.$prototype) && Object.hasOwn(classes, entry.$prototype)
    ? (classes[entry.$prototype] ?? null)
    : null;
}

/** Whether a state entry is a class-backed source the backend can resolve once, for good. */
/** A `{ "$ref" }` into the route or into state: what only the host that resolves the page knows. */
const PAGE_REF_RE = /^#\/(?:\$params|state)\//u;

/** Whether a class entry's query reads the route or another entry. */
function readsPage(
  entry: JsonValue | JxStateDefinition | undefined,
  prefix = PAGE_REF_RE,
): boolean {
  if (Array.isArray(entry)) {
    return entry.some((member) => readsPage(member, prefix));
  }
  if (!isJsonObject(entry)) {
    return false;
  }
  return isString(entry.$ref)
    ? prefix.test(entry.$ref)
    : Object.values(entry).some((member) => readsPage(member, prefix));
}

/** Whether a class entry's query reads a value of another entry (`#/state/…`). */
export function readsState(entry: JsonValue | JxStateDefinition | undefined): boolean {
  return readsPage(entry, /^#\/state\//u);
}

/** The class entries of `doc` whose query reads the route or another entry. */
export function refBoundKeys(doc: JxMutableNode): string[] {
  return Object.entries(doc.state ?? {})
    .filter(([, entry]) => isJsonObject(entry) && isString(entry.$prototype) && readsPage(entry))
    .map(([key]) => key);
}

/**
 * A query with its references to the page followed, as the build follows them (site-architecture.md
 * §6.4): the host that resolves a class is handed the entry alone, so it has neither the route nor
 * the page's state. A parameter nobody chose is left as written; a state pointer that finds nothing
 * is `null`.
 */
function followPageRefs(
  value: JsonValue,
  state: Record<string, JxStateDefinition>,
  params: Record<string, string>,
): JsonValue {
  if (Array.isArray(value)) {
    return value.map((member) => followPageRefs(member, state, params));
  }
  if (!isJsonObject(value)) {
    return value;
  }
  const { $ref } = value;
  if (isString($ref) && $ref.startsWith("#/$params/")) {
    return params[$ref.slice("#/$params/".length)] ?? value;
  }
  if (isString($ref) && $ref.startsWith("#/state/")) {
    /* SAFETY: the render document's state is JSON by construction, and is only read here. */
    let current = state as JsonValue | undefined;
    for (const token of $ref.slice("#/state/".length).split("/")) {
      const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
      current =
        (isJsonObject(current) || Array.isArray(current)) && Object.hasOwn(current, key)
          ? /* SAFETY: an array's indices are its keys, so one record type reads both. */
            (current as JsonObject)[key]
          : undefined;
    }
    return current ?? null;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, member]) => [key, followPageRefs(member, state, params)]),
  );
}

function isStaticClassEntry(
  entry: JxStateDefinition | undefined,
  classes: ClassPaths = {},
): entry is JsonObject {
  return (
    isJsonObject(entry) &&
    isString(entry.$prototype) &&
    classSourceOf(entry, classes) !== null &&
    !holdsTemplate(entry)
  );
}

/**
 * The state keys of `doc` that name an enabled extension's class by a bare `$prototype` (a layout's
 * `{ "$prototype": "ContentEntry", ... }`) and can be resolved once.
 *
 * The build resolves these before any template runs (`compiler/src/site/prototype-resolver.ts`).
 * Left to the canvas runtime, the class's descriptor path, a file on disk, was first fetched as a
 * URL of the canvas, answered 404, and only then asked of the dev proxy: one failed request per
 * entry per render, on every page of a site whose layout reads its navigation this way.
 */
export function extensionClassKeys(doc: JxMutableNode, classes: ClassPaths): string[] {
  return Object.entries(doc.state ?? {})
    .filter(
      ([, entry]) =>
        isJsonObject(entry) && !isString(entry.$src) && isStaticClassEntry(entry, classes),
    )
    .map(([key]) => key);
}

/** Every state key a template reads by name: `state.key`, `state?.key`, `state["key"]`. */
const STATE_READ =
  /(?<![\w$])(?<!(?<!\.\.)\.)state\s*(?:\??\.\s*([A-Za-z_$][\w$]*)|\??\.?\[\s*["']([^"']+)["']\s*\])/g;

/** The state keys the expressions of one template string read. Its literal runs name nothing. */
function templateStateKeys(text: string): string[] {
  return templateExpressions(text).flatMap(({ start, end }) =>
    [...text.slice(start, end).matchAll(STATE_READ)].flatMap((match) => match[1] ?? match[2] ?? []),
  );
}

/**
 * The state keys `doc`'s lists read their items from, among them only the class-backed entries
 * {@link bakeRepeaterSources} can resolve.
 *
 * A list is a repeater, whose `items` points at its collection, or computed children (spec.md
 * §8.4): a `children` that is one template, or a string member of a `children` array, which draws
 * the nodes its expression answers with. A converted site writes most of its lists the second way
 * (`"${state.posts.map(…)}"`), and left to the runtime each drew nothing on the first render and
 * its nodes on a second, after the collection had come back through the dev proxy.
 */
export function repeaterSourceKeys(doc: JxMutableNode): string[] {
  const keys = new Set<string>();
  const read = (text: string): void => {
    for (const key of templateStateKeys(text)) {
      keys.add(key);
    }
  };
  const walk = (value: JxDocumentValue | undefined): void => {
    if (Array.isArray(value)) {
      for (const member of value) {
        // A string member of `children` is computed children when it holds an expression.
        if (isString(member)) {
          read(member);
        } else {
          walk(member);
        }
      }
      return;
    }
    if (isString(value)) {
      read(value);
      return;
    }
    if (!isNodeObject(value)) {
      return;
    }
    if (value.$prototype === "Array" && isRef(value.items)) {
      const key = stateKeyOf(value.items.$ref);
      if (key) {
        keys.add(key);
      }
    }
    walk(value.map);
    walk(value.children);
    for (const branch of Object.values(value.cases ?? {})) {
      walk(branch);
    }
  };
  walk(doc.children);
  const state = doc.state ?? {};
  return [...keys].filter((key) => isStaticClassEntry(state[key]));
}

/** Say why an entry could not be resolved, and answer that it was not. */
function unresolved(key: string, error: Error | string): Resolved {
  console.warn(`canvas: could not resolve state.${key} before the render:`, error);
  return null;
}

/** What a bake made of a render document. */
export interface BakedSources {
  /** The render document with each entry the backend resolved replaced by its value. */
  renderDoc: JxMutableNode;
  /**
   * The keys this render draws as written because the backend did not resolve them: the host has no
   * backend to ask (`resolveClass` absent), or the backend refused the entry (an error, a failed
   * response, a class it does not serve), or it has not answered in time. Each list that reads one
   * draws its template row, and the canvas says so once for the tab (studio.md §4.5).
   */
  unresolved: string[];
}

/**
 * `renderDoc` with each of `keys` replaced by its resolved value, or `renderDoc` itself when there
 * is nothing to resolve, and which of `keys` it left as written. A rebuild, never a write: the
 * render document shares its `state` with the tab's source document. An entry the backend cannot
 * resolve is left as written, and the runtime's own resolution remains the fallback.
 *
 * **The render is held for a bounded time.** A backend that never answers would otherwise hold the
 * first render for good, with nothing drawn to say why. An entry not resolved within `timeoutMs`
 * (the 30 seconds a frame gives a lookup of its own) is left as written and said in the console,
 * and no later render waits for that lookup again: it is used from the render after it answers.
 *
 * Which entries went unresolved is read off the bake itself, not off whether the host has a
 * resolver: a host that has one can still fail an entry (a platform that predates the route, a
 * project-local class the backend will not run, a lookup that does not answer in time), and the
 * list that reads it then draws its template row just as it would on a host with none.
 */
export async function bakeRepeaterSources(
  renderDoc: JxMutableNode,
  keys: readonly string[],
  docBase?: string,
  classes: ClassPaths = {},
  timeoutMs: number = REMOTE_TIMEOUT_MS,
  params: Record<string, string> = {},
): Promise<BakedSources> {
  const platform = getPlatform();
  const { resolveClass } = platform;
  const source = renderDoc.state;
  if (keys.length === 0 || !source) {
    return { renderDoc, unresolved: [] };
  }
  if (!resolveClass) {
    return {
      renderDoc,
      unresolved: keys.filter((key) => isStaticClassEntry(source[key], classes)),
    };
  }
  const state = { ...source };
  const unresolvedKeys: string[] = [];
  const bake = async (key: string) => {
    const written = state[key];
    if (!isStaticClassEntry(written, classes)) {
      return;
    }
    /* SAFETY: following references rebuilds the entry key for key, so it is still an object. */
    const entry = followPageRefs(written, state, params) as JsonObject;
    /* In the working language (studio.md §20.6), which is also what keys the cache: a list
         resolved in English is not the Spanish one, so a changed language asks again. */
    const body: JsonObject = withWorkingLanguage({
      ...entry,
      $src: classSourceOf(entry, classes),
    });
    if (docBase) {
      body.$base = docBase;
    }
    const id = JSON.stringify(body);
    let lookup = _cache.get(id);
    if (!lookup) {
      const asked: Lookup = {
        answer: resolveClass.call(platform, body).then(
          (value): Resolved => value ?? null,
          (error: Error | string) => {
            asked.failed = true;
            _cache.delete(id);
            return unresolved(key, error);
          },
        ),
        failed: false,
        late: false,
        settled: false,
      };
      void asked.answer.then(() => {
        asked.settled = true;
      });
      lookup = asked;
      _cache.set(id, lookup);
    }
    // Given up on once and still out: this render does not wait for it either.
    if (lookup.late && !lookup.settled) {
      unresolvedKeys.push(key);
      return;
    }
    const value = await within(lookup.answer, timeoutMs);
    if (value === TIMED_OUT) {
      lookup.late = true;
      unresolvedKeys.push(key);
      unresolved(key, `no answer from the backend in ${Math.round(timeoutMs / 1000)} seconds`);
      return;
    }
    if (lookup.failed) {
      unresolvedKeys.push(key);
      return;
    }
    if (value !== null) {
      /* SAFETY: the backend answers with the class's resolved JSON value (no `$prototype`), which
           the runtime reads as a naked-value state entry, so it is a JxStateDefinition. */
      state[key] = value as JxStateDefinition;
    }
  };
  /* An entry that reads another one waits for it, and those are taken in declaration order, which
     is the order the build resolves them in. The rest are asked together. */
  const reading = new Set(keys.filter((key) => readsState(source[key])));
  const independent = keys.filter((key) => !reading.has(key));
  await Promise.all(independent.map((key) => bake(key)));
  for (const key of Object.keys(source)) {
    if (reading.has(key)) {
      await bake(key);
    }
  }
  return { renderDoc: { ...renderDoc, state }, unresolved: unresolvedKeys };
}
