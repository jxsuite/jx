/**
 * Token references — reading `var(--token)` as a binding, and rendering it as a chip.
 *
 * A style value that is exactly `var(--something)` is not a value, it is a reference to one. Raw
 * text says so only to a reader who already knows CSS: `var(--color-brand)` is eleven characters of
 * syntax around a name, and the thing the author actually wants to know — _which_ token, and what
 * it currently resolves to — is the part that is not shown. So a bound value renders as a **chip**
 * in the same vocabulary as the provenance chips (§6.7): the token's friendly name, and for a
 * colour, its resolved swatch.
 *
 * The resolver follows a chain of references, because an alias token (`--color-accent:
 * var(--color-brand)`) is the normal way a palette is built and a chip that stopped at the first
 * hop would report `var(--color-brand)` as a colour.
 */

import { isNumber, isString } from "@jxsuite/schema/guards";
import type { JxStyle } from "@jxsuite/schema/types";

/** A value that is EXACTLY one `var()` reference — not `calc(var(--a) * 2)`, which is a value. */
const TOKEN_REF_RE = /^var\(\s*(--[\p{L}\p{M}\p{N}_-]+)\s*\)$/u;

/** How many hops the resolver follows before it decides the chain is a cycle. */
const MAX_HOPS = 10;

/**
 * The token a value references, or null when the value is not a bare reference.
 *
 * @param {string | number} value
 * @returns {string | null}
 */
export function tokenRefName(value: string | number): string | null {
  if (!isString(value)) {
    return null;
  }
  return TOKEN_REF_RE.exec(value)?.[1] ?? null;
}

/**
 * The reference form of a token name — the value written into a style field that follows it.
 *
 * @param {string} name
 * @returns {string}
 */
export function toTokenRef(name: string): string {
  return `var(${name})`;
}

/**
 * Follow a value's references to the concrete value at the end of the chain.
 *
 * Returns undefined when the chain leaves the style block (a token defined by a stylesheet the
 * editor cannot see) or loops back on itself. A caller shows the raw text in both cases: an
 * unresolvable reference is still a reference, and inventing a value for it would be worse than
 * saying nothing.
 *
 * @param {JxStyle | null | undefined} style
 * @param {string | number | null | undefined} value
 * @returns {string | number | undefined}
 */
export function resolveTokenValue(
  style: JxStyle | null | undefined,
  value: string | number | null | undefined,
): string | number | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  let current: string | number = value;
  const seen = new Set<string>();
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const ref = tokenRefName(current);
    if (!ref) {
      return current;
    }
    if (seen.has(ref)) {
      return undefined;
    }
    seen.add(ref);
    const next = style?.[ref];
    if (!isString(next) && !isNumber(next)) {
      return undefined;
    }
    current = next;
  }
  return undefined;
}
