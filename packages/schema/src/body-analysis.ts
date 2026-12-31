/**
 * What the code of a document says about itself, read without running it: whether a function body
 * awaits (`spec.md` §5.3), and which `state` entries an expression or a body reads (`studio.md`
 * §4.5). Every tier asks here, so a body is `async` in all of them or in none.
 *
 * @docs framework/concepts/functions
 */
import { isJsonObject, isString, maskCode, templateExpressions } from "./guards.ts";
import type { JxDocumentValue } from "../types.ts";

/** A function made from a body: each caller says what it is called with and what it answers. */
export type MadeBody = (...args: never[]) => void;

// SAFETY: the constructor of any async arrow is AsyncFunction, which is called as Function is.
const AsyncFunction = (async () => {}).constructor as FunctionConstructor;

/** The word as an operator could be written: not a member (`a.await`) and not a key (`await:`). */
const AWAIT = /(?<![\w$.])await(?![\w$]|\s*:)/g;

function parses(kind: FunctionConstructor, body: string): boolean {
  try {
    Reflect.construct(kind, [body]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a JavaScript body awaits in its own function, so that the function made of it has to be
 * `async`. An `await` inside a nested `async` function is that function's.
 *
 * The parser is the judge. Outside an `async` function `await` is an ordinary name, so `await(x)`
 * parses as a call; two in a row never do, while inside a nested `async` function they still
 * parse.
 *
 * @param body - The body, its TypeScript already erased.
 */
export function bodyAwaits(body: string): boolean {
  if (!body.includes("await")) {
    return false;
  }
  return !parses(Function, body.replaceAll(AWAIT, "await await")) && parses(AsyncFunction, body);
}

/** `async ` in front of the function made of a body that awaits, and nothing otherwise. */
export const asyncPrefix = (body: string): "" | "async " => (bodyAwaits(body) ? "async " : "");

/**
 * The function a body is, called with `params`: `async` where the body awaits.
 *
 * @throws {SyntaxError} When the body does not compile.
 */
export function bodyFunction(params: readonly string[], body: string): MadeBody {
  const Kind = bodyAwaits(body) ? AsyncFunction : Function;
  /* SAFETY: both constructors return an ordinary function of exactly the named parameters; each
     caller says what it is called with and what it returns. */
  return new Kind(...params, body) as MadeBody;
}

/** `state` as a name of its own: not another object's member, though `...state` is a spread of it. */
const STATE = /(?<![\w$])(?<!(?<!\.\.)\.)state(?![\w$])/g;

/** What follows `state` when the key is written out: `.key`, `?.key`, `["key"]`. */
const MEMBER = /^\s*(?:\??\.\s*([A-Za-z_$][\w$]*)|(?:\?\.)?\s*\[\s*(["'`])((?:(?!\2).)*)\2\s*\])/s;

/** The pattern of `const { a, b: c } = state`, as it stands before `state`. */
const DESTRUCTURED = /\{([^{}]*)\}\s*=\s*$/;

/** One property of such a pattern: the key is what comes before a rename or a default. */
const PROPERTY = /^\s*(?:(["'])((?:(?!\1).)*)\1|([A-Za-z_$][\w$]*))/;

const POINTER = "#/state/";

/** The `state` keys a stretch of code names. A computed key (`state[key]`) names none. */
function codeReads(code: string, into: Set<string>): void {
  if (!code.includes("state")) {
    return;
  }
  // Strings and comments blanked, offsets kept: what is found here is code, and is read off `code`.
  const masked = maskCode(code);
  for (const found of masked.matchAll(STATE)) {
    const after = code.slice(found.index + found[0].length);
    const member = MEMBER.exec(after);
    const key = member?.[1] ?? member?.[3];
    if (key !== undefined && !(member?.[2] === "`" && key.includes("${"))) {
      into.add(key);
      continue;
    }
    const pattern = DESTRUCTURED.exec(masked.slice(0, found.index));
    if (!pattern) {
      continue;
    }
    const open = pattern.index + 1;
    let from = open;
    for (const part of (pattern[1] ?? "").split(",")) {
      // Split on the masked pattern, so a comma in a quoted key splits nothing; read the original.
      const property = PROPERTY.exec(code.slice(from, from + part.length));
      const name = property?.[2] ?? property?.[3];
      if (name !== undefined) {
        into.add(name);
      }
      from += part.length + 1;
    }
  }
}

function stringReads(text: string, isBody: boolean, into: Set<string>): void {
  if (isBody) {
    codeReads(text, into);
    return;
  }
  if (text.startsWith(POINTER)) {
    const [token = ""] = text.slice(POINTER.length).split("/");
    into.add(token.replaceAll("~1", "/").replaceAll("~0", "~"));
    return;
  }
  for (const { expr } of templateExpressions(text)) {
    codeReads(expr, into);
  }
}

/**
 * The `state` keys a document value reads: a template string, a `#/state/…` pointer, or anything
 * that holds them, such as a state entry or a node's own properties. A `body` is code, and so is
 * each of its lines; every other string is read by its `${}` expressions alone.
 *
 * A read through another entry (`state.total()`) names that entry, whose own reads say the rest. A
 * key worked out at run time (`state[key]`) cannot be named.
 */
export function stateReads(
  value: JxDocumentValue | undefined,
  into = new Set<string>(),
  isBody = false,
): Set<string> {
  if (isString(value)) {
    stringReads(value, isBody, into);
  } else if (Array.isArray(value)) {
    if (isBody && value.every((line) => isString(line))) {
      codeReads(value.join("\n"), into);
    } else {
      for (const member of value) {
        stateReads(member, into);
      }
    }
  } else if (isJsonObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      stateReads(child, into, key === "body");
    }
  }
  return into;
}
