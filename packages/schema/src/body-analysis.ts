/**
 * What the code of a document says about itself, read without running it: whether a function body
 * awaits (`spec.md` §5.3), and which `state` entries an expression or a body reads (`studio.md`
 * §4.5). Every tier asks here, so a body is `async` in all of them or in none.
 *
 * @docs framework/concepts/functions
 */
import { isJsonObject, isString, maskExpressions, templateExpressions } from "./guards.ts";
import type { JxDocumentValue } from "../types.ts";

/** A function made from a body: each caller says what it is called with and what it answers. */
export type MadeBody = (...args: never[]) => void;

/**
 * `AsyncFunction`, asked for when a body first awaits: compiling anything at import would break a
 * page whose content security policy forbids it and that compiles no body.
 */
function asyncFunction(): FunctionConstructor {
  // SAFETY: a function compiled from that source returns an async arrow.
  const make = new Function("return async () => {}") as () => () => Promise<void>;
  // SAFETY: the constructor of any async arrow is AsyncFunction, which is called as Function is.
  return make().constructor as FunctionConstructor;
}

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
  return !parses(Function, body.replaceAll(AWAIT, "await await")) && parses(asyncFunction(), body);
}

/** `async ` in front of the function made of a body that awaits, and nothing otherwise. */
export const asyncPrefix = (body: string): "" | "async " => (bodyAwaits(body) ? "async " : "");

/**
 * The function a body is, called with `params`: `async` where the body awaits.
 *
 * @throws {SyntaxError} When the body does not compile.
 */
export function bodyFunction(params: readonly string[], body: string, mayAwait = true): MadeBody {
  const Kind = mayAwait && bodyAwaits(body) ? asyncFunction() : Function;
  /* SAFETY: both constructors return an ordinary function of exactly the named parameters; each
     caller says what it is called with and what it returns. */
  return new Kind(...params, body) as MadeBody;
}

/** A character a JavaScript name goes on with. */
const PART = String.raw`[\p{ID_Continue}$\u200c\u200d]`;

const NAME = String.raw`[\p{ID_Start}$_]${PART}*`;

/** `state` as a name of its own: not another object's member, though `...state` is a spread of it. */
const STATE = new RegExp(String.raw`(?<!${PART})(?<!(?<!\.\.)\.)state(?!${PART})`, "gu");

/** What follows `state` when the key is written out: `.key`, `?.key`, `["key"]`. */
const MEMBER = new RegExp(
  String.raw`^\s*(?:\??\.\s*(${NAME})|(?:\?\.)?\s*\[\s*(["'\u0060])((?:(?!\2).)*)\2\s*\])`,
  "su",
);

/** What stands between a destructuring pattern and the `state` it takes apart. */
const TAKEN_FROM = /\}\s*(?::[\w$\s.,<>[\]|&]*)?=\s*(?:await\s+)?$/;

/** One property of such a pattern: the key is what comes before a rename or a default. */
const PROPERTY = new RegExp(String.raw`^(?:(["'])((?:(?!\1).)*)\1|(${NAME}))`, "u");

const POINTER = "#/state/";

/**
 * The keys of the pattern closing at `close`, as in `const { a, b: c } = state`. Braces and commas
 * are counted on the masked code, so one in a string or a comment counts for nothing, and each name
 * is read from the original.
 */
function patternReads(code: string, masked: string, close: number, into: Set<string>): void {
  /** Where each property of the pattern starts, found walking back from its closing brace. */
  const starts: number[] = [];
  let depth = 0;
  for (let at = close - 1; at >= 0; at -= 1) {
    const char = masked.charAt(at);
    if (char === "}" || char === "]" || char === ")") {
      depth += 1;
    } else if (depth > 0 && (char === "{" || char === "[" || char === "(")) {
      depth -= 1;
    } else if (depth === 0 && (char === "," || char === "{")) {
      starts.push(at + 1);
      if (char === "{") {
        break;
      }
    }
  }
  for (const start of starts) {
    // A comment is blank in the masked code, so the name is past it.
    const from = start + (/^\s*/.exec(masked.slice(start))?.[0].length ?? 0);
    const property = PROPERTY.exec(code.slice(from, close));
    const name = property?.[2] ?? property?.[3];
    if (name !== undefined) {
      into.add(name);
    }
  }
}

/** The `state` keys a stretch of code names. A computed key (`state[key]`) names none. */
function codeReads(code: string, into: Set<string>): void {
  if (!code.includes("state")) {
    return;
  }
  // Strings, comments and patterns blanked, offsets kept: what is found here is code.
  const masked = maskExpressions(code);
  for (const found of masked.matchAll(STATE)) {
    const member = MEMBER.exec(code.slice(found.index + found[0].length));
    const key = member?.[1] ?? member?.[3];
    if (key !== undefined && !(member?.[2] === "\u0060" && key.includes("${"))) {
      into.add(key);
      continue;
    }
    const taken = TAKEN_FROM.exec(masked.slice(0, found.index));
    if (taken) {
      patternReads(code, masked, taken.index, into);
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
 * that holds them, such as a state entry or a node's own properties. The `body` of a function is
 * code, and so is each of its lines; every other string is read by its `${}` expressions alone.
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
    // A request's `body` is what it sends, and only a Function entry's (or an accessor's) is code.
    const data = isString(value.$prototype) && value.$prototype !== "Function";
    for (const [key, child] of Object.entries(value)) {
      stateReads(child, into, key === "body" && !data);
    }
  }
  return into;
}
