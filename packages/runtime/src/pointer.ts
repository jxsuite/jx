/**
 * The one `$ref` path grammar — the tokenizer, and the JavaScript accessor built from it.
 *
 * There used to be five, and they disagreed. Two read paths split a path on `/` **and** `.`; the
 * compiler's build-time evaluator split on `/` alone; `resolveWritableRef` split on `/` alone, so a
 * write to `#/state/a/b.c` landed on a key the matching read could never see; and four lowering
 * functions did neither — they ran `replaceAll("/", ".")` and emitted the result as raw member
 * access. That last one is why `#/state/items/0` compiled to `s.items.0`, a SyntaxError, while the
 * build reported success.
 *
 * Segments are separated by `/` and nothing else, which is RFC 6901 §3: the ABNF excludes only `/`
 * and `~` from a reference token, so `.` is an ordinary character and `#/state/user.name` denotes
 * one member literally named `user.name`. Making the dot ordinary is what lets all five paths share
 * this file — it was the only rule they differed on.
 *
 * @docs framework/concepts/references
 */

import type { JxScope, JxScopeValue } from "./types.ts";

/** `~1` is `/` and `~0` is `~`; RFC 6901 §4 fixes this order so `~01` becomes `~1`, not `/`. */
export function unescapeToken(token: string): string {
  return token.replaceAll("~1", "/").replaceAll("~0", "~");
}

/** `~` and `/` are the two characters a token cannot carry literally (RFC 6901 §3). */
export function escapeToken(key: string): string {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

/**
 * The one spelling of a `$map` pointer the resolvers read: `#/$map/item/x` as `$map/item/x`. Both
 * are accepted wherever a `$map` pointer may appear (spec.md §10.4), so every reader of a `$ref`
 * calls this first and then tests one prefix. Any other ref comes back as it is.
 *
 * @param {string} ref - A `$ref` as written
 * @returns {string}
 */
export function canonicalMapRef(ref: string): string {
  return ref.startsWith("#/$map/") ? ref.slice(2) : ref;
}

/**
 * Split a `$ref` path — the part after its scheme — into member names.
 *
 * An empty path is no segments rather than one empty segment, so `#/state/` reads `state` itself
 * rather than a member named "".
 *
 * @param {string} path - E.g. `user/name`, `items/0`, `a~1b`
 * @returns {string[]} Unescaped member names
 */
export function refSegments(path: string): string[] {
  if (path === "") {
    return [];
  }
  return path.split("/").map((token) => unescapeToken(token));
}

/**
 * Walk a value along a `$ref` path, or `undefined` where the path leaves the object.
 *
 * @param {JxScopeValue} root - A scope, or any member read from one
 * @param {string} path
 * @returns {JxScopeValue}
 */
export function readPath(root: JxScopeValue, path: string): JxScopeValue {
  let current = root;
  for (const key of refSegments(path)) {
    /* SAFETY: `?.` stops at null and undefined, and every other JavaScript value, primitives
       included, answers a member read by name (a string's `length`, an array's index). Reading by
       name is how the runtime sees any object, as the `JxScope` record of its members, so the
       member it answers is one more scope member. */
    current = (current as JxScope | null | undefined)?.[key];
  }
  return current;
}

/**
 * A segment that can follow a `.` — deliberately ASCII-only, so anything exotic takes the bracket
 * branch rather than relying on this regex to model ECMAScript's full identifier grammar. Reserved
 * words are fine: `s.class` and `s.new` are legal member accesses.
 */
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * A JavaScript expression reading `path` from `base`.
 *
 * Dotted where a segment is genuinely an identifier, bracketed with a JSON-quoted key where it is
 * not — the emitted module is read in devtools by the site's author, and `state.cart.push(3)` is
 * worth keeping over `state["cart"].push(3)`.
 *
 * The bug was never dot notation; it was dot notation with no other branch. The compiler ran
 * `replaceAll("/", ".")` unconditionally, so `#/state/items/0` became `s.items.0` — a SyntaxError
 * emitted by a build that reported success — and a key holding a hyphen or a space did the same.
 * `$args/` already bracketed everything, which is why shipped `$args/values/0` formulas worked
 * while `#/state/items/0` did not. One rule now, with the safe branch as the fallback.
 *
 * @param {string} base - Receiver expression, e.g. `s` or `_args`
 * @param {string} path
 * @returns {string}
 */
export function refAccessor(base: string, path: string): string {
  let expr = base;
  for (const key of refSegments(path)) {
    expr = memberAccessor(expr, key);
  }
  return expr;
}

/**
 * Emit one member of an object by its name. An entry's own key goes through this and not
 * {@link refAccessor}: an empty path names the object itself, and an empty key names a member.
 *
 * @param {string} base - Receiver expression, e.g. `state`
 * @param {string} key - The member's name, unescaped
 * @returns {string}
 */
export function memberAccessor(base: string, key: string): string {
  return IDENTIFIER.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`;
}

/**
 * A JavaScript expression reading `path` from `base` that answers `undefined` through a missing
 * step instead of throwing: `s.user?.name`, where {@link refAccessor} emits `s.user.name`.
 *
 * Same member forms as `refAccessor` (dotted where a segment is an identifier, bracketed and
 * JSON-quoted where it is not), with every step after the first optional. That is what the
 * interpreter's {@link readPath} already answers for a missing intermediate, so a compiled read of
 * state a server call or a fetch fills in later agrees with it while the value is still `null`.
 *
 * Every compiled read of a `$ref` takes this form. `refAccessor` is for the two positions that are
 * not reads: an assignment target, where `a?.b = x` is a syntax error, and a callee.
 *
 * @param {string} base - Receiver expression, e.g. `state`
 * @param {string} path
 * @param {boolean} [nullableBase] - The base is itself a value that may be missing (a loop
 *   variable, not `state` or `window`), so its first member is read optionally too
 * @returns {string}
 */
export function refReader(base: string, path: string, nullableBase = false): string {
  let expr = base;
  for (const [index, key] of refSegments(path).entries()) {
    const optional = index > 0 || nullableBase;
    expr += IDENTIFIER.test(key)
      ? `${optional ? "?." : "."}${key}`
      : `${optional ? "?." : ""}[${JSON.stringify(key)}]`;
  }
  return expr;
}

/**
 * An object-literal key: bare where it is an identifier, JSON-quoted where it is not.
 *
 * Both forms are valid JavaScript, so this is only about what the emitted module reads like — and
 * quoting is the branch that has to exist, because a document may legally declare a state key of
 * `user.name` and pasting that raw produced `user.name: 1,`, a SyntaxError.
 *
 * @param {string} key
 * @returns {string}
 */
export function objectKey(key: string): string {
  return IDENTIFIER.test(key) ? key : JSON.stringify(key);
}

/**
 * A safe identifier naming one binding in a generated `bind`/`on` map.
 *
 * The key is emitted as an object-literal key _and_ as a `data-bind` attribute value _and_ as
 * `on.<key>` member access, so unlike {@link objectKey} it cannot fall back to quoting — it has to
 * be an identifier outright. Every character outside `[A-Za-z0-9_$]` becomes `_` and a leading
 * digit gains a prefix; nothing else is touched.
 *
 * `$` is deliberately kept. Folding it would rename the `$handler` key while the emitted call site
 * still said `on.$handler`, unbinding the handler with no error anywhere. Runs of `_` are likewise
 * left alone: collapsing them made `a__b` and `a_b` collide for cosmetic reasons.
 *
 * Distinct paths can still collide (`a/b` and `a.b` both give `a_b`); callers needing uniqueness
 * compare the paths themselves.
 *
 * @param {string} ref - The ref, prefix already stripped by the caller
 * @returns {string}
 */
export function refBindingKey(ref: string): string {
  const safe = ref.replaceAll(/[^A-Za-z0-9_$]/g, "_");
  if (safe === "") {
    return "ref";
  }
  return /^\d/.test(safe) ? `_${safe}` : safe;
}
