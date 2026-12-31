/**
 * Type predicate guards for the Jx document model.
 *
 * These narrow `unknown`/union-typed values to precise domain types so call sites get real property
 * checking instead of casts. Every guard mirrors the runtime's actual detection logic (see
 * buildScope's five-shape algorithm in the runtime).
 */

import type {
  JsonObject,
  JsonPrimitive,
  JsonValue,
  JxClassDef,
  JxElement,
  JxElementTagName,
  JxEventBinding,
  JxExpressionDef,
  JxFunctionDef,
  JxMappedArray,
  JxMutableNode,
  JxPrototypeDef,
  JxRef,
  JxServerFnDef,
  JxServerRequestDef,
  JxStateObject,
  JxStatement,
  JxStyle,
  JxTagExpression,
} from "../types";

// ─── Primitive guards ───────────────────────────────────────────────────────────
/*
 * The one sanctioned home of `typeof`. Lint allows the operator only inside a type predicate
 * (`deslop/no-runtime-typeof`), so code that has to tell a string from a number calls one of these
 * and gets a narrowed type back instead of a bare boolean. Prefer a domain guard below when the
 * value is a Jx shape; these are for the primitives a decoder bottoms out on.
 */

/** A string primitive. */
export function isString(value: unknown): value is string {
  return typeof value === "string";
}

/** A number primitive, `NaN` and the infinities included (use `Number.isFinite` to refuse them). */
export function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

/** A boolean primitive. */
export function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

/** A bigint primitive. */
export function isBigInt(value: unknown): value is bigint {
  return typeof value === "bigint";
}

/** A symbol primitive. */
export function isSymbol(value: unknown): value is symbol {
  return typeof value === "symbol";
}

/**
 * Anything callable. The predicate admits no arguments (`never[]`), so a value that was `unknown`
 * still needs its real signature established before it is called; narrowing a declared union
 * (`string | (() => void)`) yields the union's own function member.
 */
export function isFunction(value: unknown): value is (...args: never[]) => void {
  return typeof value === "function";
}

/** Any non-null object, arrays included. {@link isJsonObject} is the narrower plain-object check. */
export function isNonNullObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** A JSON primitive: string, number, boolean or `null`. */
export function isJsonPrimitive(value: unknown): value is JsonPrimitive {
  return value === null || isString(value) || isNumber(value) || isBoolean(value);
}

// ─── JSON shape guards ──────────────────────────────────────────────────────────

/** A plain object: not null, not an array. The base check for all object-shaped defs. */
export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ─── Binding guards ─────────────────────────────────────────────────────────────

/** A `{ $ref: "#/..." }` JSON Pointer reference. */
export function isRef(value: unknown): value is JxRef {
  return isJsonObject(value) && typeof value.$ref === "string";
}

// ─── State definition guards (the five-shape algorithm) ────────────────────────

/** Shape 4: a function declaration — `{ $prototype: "Function", body | $src }`. */
export function isFunctionDef(value: unknown): value is JxFunctionDef {
  return isJsonObject(value) && value.$prototype === "Function";
}

/** Shape 5: a declarative expression entry — `{ $expression: { operator, target } }`. */
export function isExpressionDef(value: unknown): value is JxExpressionDef {
  return isJsonObject(value) && isJsonObject(value.$expression);
}

/**
 * Shape 5 with `parameters`: a named formula — a pure, reusable computation invoked via the `call`
 * operator rather than lowered to a computed value.
 */
export function isNamedFormulaDef(
  value: unknown,
): value is JxExpressionDef & { parameters: unknown[] } {
  return isExpressionDef(value) && Array.isArray(value.parameters) && value.parameters.length > 0;
}

/**
 * Shape 4 with a structured body: a Function entry whose `body` is a statement array (spec §20)
 * rather than opaque JS source.
 */
export function hasStructuredBody(
  value: unknown,
): value is JxFunctionDef & { body: JxStatement[] } {
  return isFunctionDef(value) && Array.isArray(value.body);
}

/** A non-Function `$prototype` instance (Request, Storage, ContentCollection, classes, …). */
export function isPrototypeDef(value: unknown): value is JxPrototypeDef {
  return (
    isJsonObject(value) && typeof value.$prototype === "string" && value.$prototype !== "Function"
  );
}

/** A `timing: "server"` function proxy (no `$prototype`, external `$src`/`$export`). */
export function isServerFnDef(value: unknown): value is JxServerFnDef {
  return (
    isJsonObject(value) &&
    value.timing === "server" &&
    typeof value.$src === "string" &&
    typeof value.$export === "string" &&
    !value.$prototype
  );
}

/** A `$prototype: "Request"` entry at `timing: "server"`, which the server sends (spec.md §11.3). */
export function isServerRequestDef(value: unknown): value is JxServerRequestDef {
  return isJsonObject(value) && value.$prototype === "Request" && value.timing === "server";
}

/** Shape 2: an expanded signal — an object carrying a `default` value. */
export function isExpandedSignal(value: unknown): value is JxStateObject & { default: JsonValue } {
  return isJsonObject(value) && !value.$prototype && !value.$expression && "default" in value;
}

/**
 * The JSON Schema keywords a state entry can be written in: the 2020-12 validation and applicator
 * vocabulary Jx meets, plus the annotations. It is the vocabulary spec.md §5.7's pure-type step
 * reads.
 */
export const SCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  "$comment",
  "$ref",
  "additionalProperties",
  "allOf",
  "anyOf",
  "const",
  "deprecated",
  "description",
  "enum",
  "examples",
  "exclusiveMaximum",
  "exclusiveMinimum",
  "format",
  "items",
  "maxItems",
  "maxLength",
  "maximum",
  "minItems",
  "minLength",
  "minimum",
  "multipleOf",
  "not",
  "oneOf",
  "pattern",
  "prefixItems",
  "properties",
  "readOnly",
  "required",
  "title",
  "type",
  "uniqueItems",
  "writeOnly",
]);

/** The keywords of {@link SCHEMA_KEYWORDS} that only describe a schema and assert nothing. */
export const SCHEMA_ANNOTATIONS: ReadonlySet<string> = new Set([
  "$comment",
  "deprecated",
  "description",
  "examples",
  "format",
  "readOnly",
  "title",
  "writeOnly",
]);

/**
 * Shape 2b (spec.md §5.7): a pure type definition. A state object with no `default`, `$prototype`
 * or `$expression` whose every key is a JSON Schema keyword, at least one of them not an
 * annotation, declares the entry and holds no value. `{ "type": "string" }` is one; `{}`, `{
 * "description": "x" }` and `{ "type": "admin", "name": "x" }` are values.
 */
export function isPureTypeDef(value: unknown): value is JxStateObject {
  if (!isJsonObject(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length === 0 || "default" in value || "$prototype" in value || "$expression" in value) {
    return false;
  }
  let assertion = false;
  for (const k of keys) {
    if (!SCHEMA_KEYWORDS.has(k)) {
      return false;
    }
    if (!SCHEMA_ANNOTATIONS.has(k)) {
      assertion = true;
    }
  }
  return assertion;
}

// ─── Document structure guards ──────────────────────────────────────────────────

/** A mapped (repeater) children object — `{ $prototype: "Array", items, map }`. */
export function isMappedArray(value: unknown): value is JxMappedArray {
  return isJsonObject(value) && value.$prototype === "Array";
}

/**
 * Whether a node's `children` holds at least one mapped array — either as the bare whole-children
 * slot (legacy) or as a member of the children array. Used by renderers and the compiler to decide
 * if a children list needs inline repeater expansion.
 */
export function childrenContainArray(
  children?: JxElement["children"] | JxMutableNode["children"] | JsonValue,
): boolean {
  // The legacy bare slot is a one-member list, so both forms take the same test.
  const members = Array.isArray(children) ? children : [children];
  return members.some((member) => isMappedArray(member));
}

/** A .class.json schema-defined class document — `{ $prototype: "Class" }`. */
export function isClassDef(value: unknown): value is JxClassDef {
  return isJsonObject(value) && value.$prototype === "Class";
}

/** An element-shaped node object (vs. a bare string/number child). */
export function isNodeObject(value: unknown): value is JxMutableNode & JxElement {
  return isJsonObject(value);
}

/** A `${...}` template-expression string. */
export function isTemplateString(value?: unknown): value is string {
  return typeof value === "string" && value.includes("${");
}

/**
 * Whether a function `body` returns a value — the heuristic that classifies a `$prototype:
 * "Function"` as a computed value vs an event handler. Uses a word boundary so identifiers like
 * `returned` do not match. Shared by the runtime interpreter and the compiler so both agree on the
 * classification.
 *
 * A bare `return;` does not count. It is an early-exit guard, which is handler code — reading it as
 * a value return turned any handler with a guard clause into a `computed()`, so the binding that
 * invoked it found a value where it expected a function. The value has to follow on the same line,
 * because a newline after `return` is an ASI bare return.
 *
 * The test is textual, so a `return` inside a nested callback counts too; a callable use of the
 * entry decides before this does (see `functionEntryRole`).
 */
export function bodyReturnsValue(body: string): boolean {
  return /\breturn\b[^\S\n]*(?![;}\s]|$)/.test(maskCode(body));
}

/**
 * Whether an object is a function entry, whose `body` is code (`spec.md` §23.1): a `Function`
 * entry, or a class member, which a `.class.json` names by its `role` alone. A field is a member
 * with no body. Any other `body` may be data, so it is never read as code.
 *
 * @param value - An object in a document or class definition.
 */
export function isFunctionEntry(value: JsonObject): boolean {
  return value.$prototype === "Function" || (isString(value.role) && value.role !== "field");
}

/**
 * A function body with its comments and the contents of its strings blanked, so a pattern reads
 * only code (`spec.md` §23.1). The result is the same length, every newline kept, so an offset in
 * it is an offset in the body. A string keeps its quotes, so `return "x"` still returns a value,
 * and a template literal's `${…}` keeps its contents, which are code.
 *
 * A scanner and not a parser, because the interpreter must answer the same way and cannot carry
 * one. Its known limit: a regular expression literal is read as code, so a quote inside one can
 * blank what follows it.
 *
 * @param body - The body, already JavaScript.
 */
export function maskCode(body: string): string {
  // Nothing can open a comment or a string: the body is all code, and most handlers are.
  if (!/[/'"`]/u.test(body)) {
    return body;
  }
  const known = masked.get(body);
  if (known !== undefined) {
    return known;
  }
  const result = scanCode(body);
  if (masked.size >= MASKED_LIMIT) {
    masked.clear();
  }
  masked.set(body, result);
  return result;
}

/**
 * Bodies already masked. Every pattern a compile runs over a body reads it masked, and a dev server
 * compiles the same bodies again on every change, so the scan is done once per text. Bounded,
 * because a long session sees many texts.
 */
const masked = new Map<string, string>();
const MASKED_LIMIT = 2048;

/**
 * One `${…}` of a template string: `start` is the offset of its `$`, `end` is one past its closing
 * `}`, and `expr` is the expression between the braces, exactly as written.
 */
export interface TemplateExpression {
  readonly start: number;
  readonly end: number;
  readonly expr: string;
}

/**
 * Each top-level `${…}` of a template string (`spec.md` §8.4), in order.
 *
 * A template string is the inside of a JavaScript template literal, and its expressions are code,
 * so where one ends is a question about code: a `}` inside a string, a comment, an object literal
 * or a nested template literal does not close it. This is the {@link maskCode} scan started inside
 * a template, so every reader of a template agrees with the engine that evaluates it. A pattern
 * such as `[^}]+` cuts `${f(x, { a: 1 })}` at the object's brace, and a brace count alone ends `${a
 * ? "}" : ""}` inside the string.
 *
 * Two things this scan does that {@link maskCode} does not, because an expression is short and the
 * cost of misreading one is a binding shown or stored wrong:
 *
 * - A regular expression literal is recognised where an operand may start, so a quote or a brace
 *   inside `/"/g` is not read as code.
 * - An expression the scan cannot close (an unterminated string) is closed by brace depth instead,
 *   and one with no closing brace at all is not reported: its `${` is literal text, and the scan
 *   goes on after it, so a complete expression later in the string is still found.
 *
 * The result is shared and must not be changed.
 *
 * @param template - The template string, without the backticks of a literal.
 */
export function templateExpressions(template: string): readonly TemplateExpression[] {
  if (!template.includes("${")) {
    return NO_EXPRESSIONS;
  }
  const known = scanned.get(template);
  if (known !== undefined) {
    return known;
  }
  const found: TemplateExpression[] = [];
  let from = 0;
  while (from < template.length) {
    const spans: number[] = [];
    scanCode(template.slice(from), spans);
    let unclosed = -1;
    for (let i = 0; i < spans.length; i += 2) {
      const start = from + (spans[i] ?? 0);
      const end = spans[i + 1] ?? -1;
      if (end === -1) {
        unclosed = start;
        break;
      }
      found.push(expressionAt(template, start, from + end));
    }
    if (unclosed === -1) {
      break;
    }
    // The scan lost its place (a quote it could not pair): brace depth closes this one expression.
    const end = closeByBraceDepth(template, unclosed);
    if (end === -1) {
      // Never closed, so this `${` is text; a complete expression may still follow it.
      from = unclosed + 2;
    } else {
      found.push(expressionAt(template, unclosed, end));
      from = end;
    }
  }
  if (scanned.size >= MASKED_LIMIT) {
    scanned.clear();
  }
  scanned.set(template, found);
  return found;
}

const NO_EXPRESSIONS: readonly TemplateExpression[] = [];

/** Templates already scanned: a renderer asks about the same template on every evaluation. */
const scanned = new Map<string, readonly TemplateExpression[]>();

function expressionAt(template: string, start: number, end: number): TemplateExpression {
  return { end, expr: template.slice(start + 2, end - 1), start };
}

/** One past the `}` that balances the `${` at `start` by brace depth alone, or -1 for none. */
function closeByBraceDepth(template: string, start: number): number {
  let depth = 0;
  for (let at = start + 1; at < template.length; at += 1) {
    const char = template.charAt(at);
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return at + 1;
      }
    }
  }
  return -1;
}

/** The characters after which a `/` starts a regular expression literal, not a division. */
const BEFORE_OPERAND = new Set("(,=:[!&|?{;+-*%<>~^");

/** A keyword an operand follows, so that a `/` after it starts a regular expression. */
const KEYWORD_BEFORE_OPERAND =
  /(?<![\w$.])(?:return|typeof|case|delete|void|throw|new|else|do|yield|await|of|in)$/;

/** Whether the word ending at `at` is one of those keywords. */
function endsKeyword(body: string, at: number): boolean {
  return at >= 0 && KEYWORD_BEFORE_OPERAND.test(body.slice(Math.max(0, at - 6), at + 1));
}

/**
 * Whether `before`, the operator character read at `at`, is the second half of `++` or `--`. A `/`
 * after one of those divides (`a++ / 2`): read as a regular expression it ran to the next `/` on
 * the line, which in `"${a++ / 2} and ${b / 3}"` is in the NEXT expression, and the two were
 * reported as one.
 */
function endsUpdateOperator(body: string, before: string, at: number): boolean {
  return (before === "+" || before === "-") && body.charAt(at - 1) === before;
}

/**
 * One past the end of the regular expression literal opening at `at`, or -1 when the `/` there is
 * not one: it does not close on its line. A `/` inside a character class does not close it.
 */
function regexLiteralEnd(body: string, at: number): number {
  let inClass = false;
  for (let i = at + 1; i < body.length; i += 1) {
    const char = body.charAt(i);
    if (char === "\n") {
      return -1;
    }
    if (char === "\\") {
      i += 1;
    } else if (char === "[") {
      inClass = true;
    } else if (char === "]") {
      inClass = false;
    } else if (char === "/" && !inClass) {
      return i + 1;
    }
  }
  return -1;
}

/**
 * {@link maskCode} with the insides of regular expression literals blanked as well, for a reader
 * that would lose its place at the quote in `/'/g`. Not cached.
 *
 * @param body - Code, such as a function body or one `${…}` expression.
 */
export function maskExpressions(body: string): string {
  return scanCode(body, undefined, true);
}

/**
 * The scan {@link maskCode} caches. With `regexes` it recognises a regular expression literal in
 * code too ({@link maskExpressions}). With `spans` it reads `body` as a template string instead of
 * code (it starts inside the template), recognises regular expression literals, and records each
 * top-level substitution for {@link templateExpressions} as a pair of offsets: its `$`, then one
 * past its `}`, which is -1 while it is still open.
 */
function scanCode(body: string, spans?: number[], regexes = spans !== undefined): string {
  /* UTF-16 units, as `at` counts them. Code points (`[...body]`) made an astral character in a
     string one element for two offsets, so the result came back short and every offset after it,
     which is what a caller splices the body at, was off by one. */
  const out = body.split("");
  const blank = (at: number): void => {
    if (out[at] !== undefined && out[at] !== "\n") {
      out[at] = " ";
    }
  };
  /** The brace depth of each template substitution still open, innermost last. */
  const substitutions: number[] = [];
  let inTemplate = spans !== undefined;
  /** The last character of code read that is not white space: what a `/` follows. */
  let before = "";
  /** Where `before` was read, when it is an operator or part of a name; stale otherwise. */
  let beforeAt = -1;
  let at = 0;
  while (at < body.length) {
    const char = body.charAt(at);
    if (inTemplate) {
      if (char === "\\") {
        blank(at);
        blank(at + 1);
        at += 2;
      } else if (char === "`" && !(spans && substitutions.length === 0)) {
        // A template STRING has no closing backtick: one in its own text is text.
        inTemplate = false;
        before = char;
        at += 1;
      } else if (char === "$" && body.charAt(at + 1) === "{") {
        if (substitutions.length === 0) {
          spans?.push(at, -1);
        }
        substitutions.push(0);
        inTemplate = false;
        before = "{";
        at += 2;
      } else {
        blank(at);
        at += 1;
      }
    } else if (char === "/" && body.charAt(at + 1) === "/") {
      while (at < body.length && body.charAt(at) !== "\n") {
        blank(at);
        at += 1;
      }
    } else if (char === "/" && body.charAt(at + 1) === "*") {
      const end = body.indexOf("*/", at + 2);
      const stop = end === -1 ? body.length : end + 2;
      for (; at < stop; at += 1) {
        blank(at);
      }
    } else if (char === "'" || char === '"') {
      at += 1;
      while (at < body.length && body.charAt(at) !== char && body.charAt(at) !== "\n") {
        if (body.charAt(at) === "\\") {
          blank(at);
          at += 1;
        }
        blank(at);
        at += 1;
      }
      before = char;
      at += 1;
    } else if (char === "`") {
      inTemplate = true;
      at += 1;
    } else if (
      regexes &&
      char === "/" &&
      (BEFORE_OPERAND.has(before) || endsKeyword(body, beforeAt)) &&
      !endsUpdateOperator(body, before, beforeAt) &&
      regexLiteralEnd(body, at) > 0
    ) {
      const stop = regexLiteralEnd(body, at);
      for (at += 1; at < stop - 1; at += 1) {
        blank(at);
      }
      before = "/";
      at = stop;
    } else {
      const open = substitutions.length - 1;
      if (open >= 0 && char === "{") {
        substitutions[open] = (substitutions[open] ?? 0) + 1;
      } else if (open >= 0 && char === "}") {
        if (substitutions[open] === 0) {
          substitutions.pop();
          inTemplate = true;
          if (spans && substitutions.length === 0) {
            spans[spans.length - 1] = at + 1;
          }
        } else {
          substitutions[open] = (substitutions[open] ?? 1) - 1;
        }
      }
      if (char.trim() !== "") {
        before = char;
        beforeAt = at;
      }
      at += 1;
    }
  }
  return out.join("");
}

// ─── Style guards & accessors ───────────────────────────────────────────────────

/**
 * A nested style object (selector/media block), as opposed to a scalar CSS value.
 *
 * An ARRAY of blocks is not one: it is a key written more than once (`@font-face`, spec.md §9.4),
 * and every caller here reads or edits a single block. Answering true for it would hand a caller an
 * array to look properties up on, which finds nothing and reports nothing.
 */
export function isNestedStyle(
  value: string | number | JxStyle | JxStyle[] | null | undefined,
): value is JxStyle {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a nested style block (`:hover`, `@--md`, `& > li`, …), if present. */
export function getNestedStyle(style: JxStyle | undefined, key: string): JxStyle | undefined {
  const value = style?.[key];
  return isNestedStyle(value) ? value : undefined;
}

/** Read a nested style block, creating an empty one in place when absent or scalar. */
export function ensureNestedStyle(style: JxStyle, key: string): JxStyle {
  const existing = style[key];
  if (isNestedStyle(existing)) {
    return existing;
  }
  const created: JxStyle = {};
  style[key] = created;
  return created;
}

// ─── Event binding guards ───────────────────────────────────────────────────────

/**
 * The value of an `on*` document key: a `$ref`, an inline function declaration, or a declarative
 * expression.
 */
export function isEventBinding(value: unknown): value is JxEventBinding {
  return isRef(value) || isFunctionDef(value) || isExpressionDef(value);
}

/** Read the event binding stored under an `on*` key of a node, if there is one. */
export function getEventBinding(
  node: JxMutableNode | JxElement,
  key: string,
): JxEventBinding | undefined {
  const value = node[key];
  return isEventBinding(value) ? value : undefined;
}

// ─── Parameter helpers ──────────────────────────────────────────────────────────

/** Resolve `parameters` entries (bare strings or CEM objects) to their names. */
export function paramNames(parameters: JxFunctionDef["parameters"]): string[] {
  if (!parameters) {
    return [];
  }
  return parameters.map((p) => (isString(p) ? p : p.name));
}

/**
 * What an element's `tagName` slot holds: one of the two declared forms, nothing, or whatever other
 * JSON a hand-edited document put there. The readers below take the slot as found, because refusing
 * a malformed one gracefully is part of their contract.
 */
export type TagNameSlot = JxElementTagName | JsonValue | undefined;

/**
 * Whether an element's `tagName` slot holds a plain name: the other form {@link isTagExpression}
 * admits.
 */
function isPlainTagName(tagName: TagNameSlot): tagName is string {
  return typeof tagName === "string";
}

/**
 * Whether an element's `tagName` is a choice rather than a name.
 *
 * **It reads the WHOLE shape, because it promises the whole shape.**
 * `defs/tag-expression.schema.ts` admits exactly two forms — `?:` with a `TagName` in `value` and
 * `initial`, and `switch` with a `TagName` per case and a required `default` — and this predicate
 * is the only thing standing between that promise and the four readers who trust it
 * ({@link tagNameCandidates}, the runtime's `resolveTagName`, the compiler's `resolveStaticTagName`
 * and its two target emitters). Answering `true` for any `{ $expression: … }` at all was the
 * unsound half: a general formula in tag position — which the Inspector's Tag row let a user pick
 * out of the formula catalog — then reached `Object.values(expression.cases)` with no `cases` to
 * read, and `Cannot convert undefined or null to object` came out of the Command Bar, the jump bar,
 * the Inspector and the canvas renderer at once.
 *
 * A `$expression` this refuses is not a tag choice, so it has no candidates and no static tag; the
 * readers fall back to their own "nothing declared" answer (`[]`, `"div"`) instead of throwing.
 */
export function isTagExpression(tagName: TagNameSlot): tagName is { $expression: JxTagExpression } {
  if (
    typeof tagName !== "object" ||
    tagName === null ||
    Array.isArray(tagName) ||
    !isJsonObject(tagName.$expression)
  ) {
    return false;
  }
  const expression = tagName.$expression;
  if (expression.operator === "?:") {
    return typeof expression.value === "string" && typeof expression.initial === "string";
  }
  if (expression.operator === "switch") {
    return (
      isJsonObject(expression.cases) &&
      Object.values(expression.cases).every((tag) => isString(tag)) &&
      typeof expression.default === "string"
    );
  }
  return false;
}

/**
 * Every tag an element could be, without evaluating anything.
 *
 * ONE implementation, shared by the runtime, the three compiler targets and the studio, because
 * four surfaces each writing their own enumeration is four chances to disagree about what an
 * element can be — and disagreeing about that is how the `${…}` tagName shipped a page whose SSR
 * markup and client render used different elements.
 *
 * A plain name yields itself, so every caller can treat the two forms alike.
 */
export function tagNameCandidates(tagName: TagNameSlot): string[] {
  if (isPlainTagName(tagName)) {
    return [tagName];
  }
  if (!isTagExpression(tagName)) {
    return [];
  }
  const expression = tagName.$expression;
  if (expression.operator === "?:") {
    return [...new Set([expression.value, expression.initial])];
  }
  return [...new Set([...Object.values(expression.cases), expression.default])];
}

/**
 * The tag to show a human when the element could be several.
 *
 * The Outline draws one row per node and needs a label that is stable, short and honest: `a|div`
 * says "this is one element whose tag is chosen" without pretending to know which. Rendering the
 * first candidate would have been a quieter lie.
 */
export function displayTagName(tagName: TagNameSlot): string {
  return isPlainTagName(tagName) ? tagName : tagNameCandidates(tagName).join("|");
}

/**
 * Whether a `state` key is private (`spec.md` §5.6).
 *
 * A `#`-prefixed entry is ordinary state in every respect but one: it is not part of the
 * component's interface. It never reaches the studio property panel, never appears in an exported
 * CEM manifest, and is never settable through `$props` — which is the clause that needs a predicate
 * rather than a convention, because the props paths are spread across two tiers.
 *
 * The rule lived inline at three call sites before it lived here, spelled `key.startsWith("#")`
 * each time. That is survivable for two and a drift risk at four, and the interesting direction of
 * drift is silent: a path that forgets the check does not fail, it just quietly makes a private
 * entry writable from outside.
 *
 * @param {string} key - A `state` key
 * @returns {boolean}
 */
export function isPrivateStateKey(key: string): boolean {
  return key.startsWith("#");
}

/**
 * The state key an observed attribute writes (spec.md §16.5): its name in camel case, each hyphen
 * followed by a lowercase letter dropped and the letter uppercased, so `user-name` writes
 * `userName`. One rule, because it has to hold identically wherever it is applied: the
 * interpreter's `absorbAttribute`, the compiler's observed defaults, and the `fieldName` a Custom
 * Elements Manifest links an attribute to its field by (spec.md §16.8). The compiled module's
 * inlined copy restates it, held by `observed-attr-agreement.test.ts`.
 *
 * @param {string} name - An attribute name
 * @returns {string}
 */
export function attributeStateKey(name: string): string {
  return name.replaceAll(/-([a-z])/g, (_: string, c: string) => c.toUpperCase());
}

/**
 * Whether a string can be an observed attribute name (spec.md §16.5): lowercase letters and digits
 * in hyphen-separated runs, starting with a letter. The HTML parser lowercases the attribute names
 * it reads, so a list entry with an uppercase letter never matches, and a double or trailing hyphen
 * does not camel-case back to the key it came from.
 *
 * @param {string} name - A candidate attribute name
 * @returns {boolean}
 */
export function isObservedAttributeName(name: string): boolean {
  return /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(name);
}

/**
 * The attribute that writes a state key (spec.md §16.5): the key in kebab case, so `userName` is
 * set by `user-name`. The inverse of {@link attributeStateKey} on the names
 * {@link isObservedAttributeName} accepts; a key with no such spelling (`URL`, `$open`) cannot be
 * set from markup and gives `null`.
 *
 * @param {string} key - A `state` key
 * @returns {string | null}
 */
export function observedAttributeFor(key: string): string | null {
  const name = key.replaceAll(/[A-Z]/gu, (c: string) => `-${c.toLowerCase()}`);
  return isObservedAttributeName(name) && attributeStateKey(name) === key ? name : null;
}

/**
 * The names an environment variable may have (extensions.md §13.2): what a shell accepts, so a name
 * a project declares is one wrangler, `.dev.vars` and a POSIX shell all read the same way.
 */
export const ENV_NAME_PATTERN = "^[A-Za-z_][A-Za-z0-9_]*$";

const ENV_NAME = new RegExp(ENV_NAME_PATTERN, "u");

/** Whether a value is a name an environment variable may have. */
export function isEnvName(value: unknown): value is string {
  return isString(value) && ENV_NAME.test(value);
}
