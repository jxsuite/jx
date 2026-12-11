/**
 * Expression rules — the compile-time errors of spec §19.3 to §19.5, as one position-aware walk.
 *
 * Three rules, each stated by the spec as a compile-time error, share one traversal because each
 * depends on _where_ an expression tree sits:
 *
 * - **Closed operator set (§19.4).** An `operator` outside the schema's enums is refused wherever it
 *   sits.
 * - **Mutating nodes at a handler boundary only (§19.3).** An assignment or array mutation may be the
 *   root of a mutating `state` entry or of an inline event handler, or a statement of a structured
 *   body. As an operand, a named formula's root or part of a `tagName` expression it is refused.
 * - **`event#/` in handler position only (§19.5).** A computed, a named formula, a structured body
 *   with `parameters`, a lifecycle hook and a `tagName` expression run with no event.
 *
 * `jx build` and `jx validate` both run {@link findExpressionDefects}, so a document that builds is
 * a document `jx validate` calls clean. The operator sets are derived from the schema's own enums,
 * never retyped, so the three tiers (schema, interpreter, compiler) cannot drift.
 *
 * @docs framework/concepts/expressions
 */
import {
  assignmentOperatorSchema,
  binaryOperatorSchema,
  callOperatorSchema,
  conditionalOperatorSchema,
  mapFilterMethodSchema,
  noArgMethodSchema,
  oneArgMethodSchema,
  pureMethodSchema,
  reduceMethodSchema,
  spliceMethodSchema,
  switchOperatorSchema,
  unaryOperatorSchema,
} from "../defs/expression-node.schema.ts";
import { LIFECYCLE_KEYS } from "./function-role.ts";
import {
  hasStructuredBody,
  isExpressionDef,
  isJsonObject,
  isNamedFormulaDef,
  isString,
} from "./guards.ts";
import { walk } from "./overlays.ts";
import type {
  JsonObject,
  JsonValue,
  JxDocumentValue,
  JxElement,
  JxStatement,
  ProjectConfig,
} from "../types";

/** Anything an expression slot may hold, as a document or a parsed file reads it. */
type Slot = JsonValue | JxDocumentValue | JxStatement[] | undefined;

/** A document, `project.json`, or the parsed JSON of either. */
export type ExpressionSource = JxElement | ProjectConfig | JsonValue;

/** Assignment and array-mutation operators: the nodes that write to their target (spec §19.3). */
export const MUTATING_OPERATORS: ReadonlySet<string> = new Set<string>([
  ...assignmentOperatorSchema.enum,
  ...noArgMethodSchema.enum,
  ...oneArgMethodSchema.enum,
  spliceMethodSchema.const,
]);

/** Operators that compute a value and write nothing: the only ones an operand may hold. */
export const PURE_OPERATORS: ReadonlySet<string> = new Set<string>([
  ...unaryOperatorSchema.enum,
  ...binaryOperatorSchema.enum,
  conditionalOperatorSchema.const,
  switchOperatorSchema.const,
  callOperatorSchema.const,
  ...pureMethodSchema.enum,
  reduceMethodSchema.const,
  ...mapFilterMethodSchema.enum,
]);

/** The closed operator set (spec §19.4). */
export const EXPRESSION_OPERATORS: ReadonlySet<string> = new Set<string>([
  ...MUTATING_OPERATORS,
  ...PURE_OPERATORS,
]);

/** Where an expression tree sits, which decides what it may contain. */
export type ExpressionPosition =
  | "handler"
  | "lifecycle"
  | "callable"
  | "computed"
  | "formula"
  | "tag";

/** One node or `$ref` operand met by {@link walkExpressions}. */
export interface ExpressionVisit {
  kind: "node" | "ref";
  value: JsonObject;
  /** Path from the document root, the segments its JSON Pointer is made of. */
  path: (string | number)[];
  position: ExpressionPosition;
  /** Whether a mutating node is admitted here: a handler or lifecycle root, or a statement. */
  handlerBoundary: boolean;
}

interface Context {
  position: ExpressionPosition;
}

const isOperatorNode = (value: JsonObject): boolean => isString(value.operator);

/**
 * An operand slot: a pointer, a node (descended) or data (skipped).
 *
 * @yields {ExpressionVisit} Each node and pointer inside the slot
 */
function* operand(
  value: Slot,
  path: (string | number)[],
  ctx: Context,
  boundary: boolean,
): Generator<ExpressionVisit> {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      yield* operand(item, [...path, index], ctx, boundary);
    }
    return;
  }
  if (!isJsonObject(value)) {
    return;
  }
  if ("$ref" in value) {
    yield { handlerBoundary: false, kind: "ref", path, position: ctx.position, value };
    return;
  }
  if (isOperatorNode(value)) {
    yield* tree(value, path, ctx, boundary);
  }
}

/**
 * A node and the operand slots under it, in key order.
 *
 * @yields {ExpressionVisit} The node, then each pointer and node inside it
 */
function* tree(
  node: JsonObject,
  path: (string | number)[],
  ctx: Context,
  boundary: boolean,
): Generator<ExpressionVisit> {
  yield { handlerBoundary: boundary, kind: "node", path, position: ctx.position, value: node };
  yield* operand(node.target, [...path, "target"], ctx, false);
  yield* operand(node.value, [...path, "value"], ctx, false);
  yield* operand(node.initial, [...path, "initial"], ctx, false);
  if (isJsonObject(node.cases)) {
    for (const [key, branch] of Object.entries(node.cases)) {
      yield* operand(branch, [...path, "cases", key], ctx, false);
    }
  }
  yield* operand(node.default, [...path, "default"], ctx, false);
}

/**
 * A statement list: nodes at a handler boundary, and the operand slots of each branch.
 *
 * @yields {ExpressionVisit} Each node and pointer inside the list
 */
function* statements(
  list: Slot,
  path: (string | number)[],
  ctx: Context,
): Generator<ExpressionVisit> {
  if (!Array.isArray(list)) {
    return;
  }
  for (const [index, statement] of list.entries()) {
    if (!isJsonObject(statement)) {
      continue;
    }
    const at = [...path, index];
    if (isOperatorNode(statement)) {
      yield* tree(statement, at, ctx, true);
      continue;
    }
    yield* operand(statement.if, [...at, "if"], ctx, false);
    yield* operand(statement.$switch, [...at, "$switch"], ctx, false);
    yield* operand(statement.detail, [...at, "detail"], ctx, false);
    yield* statements(statement.then, [...at, "then"], ctx);
    yield* statements(statement.else, [...at, "else"], ctx);
    if (isJsonObject(statement.cases)) {
      for (const [key, branch] of Object.entries(statement.cases)) {
        yield* statements(branch, [...at, "cases", key], ctx);
      }
    }
    yield* statements(statement.default, [...at, "default"], ctx);
  }
}

/**
 * One entry judged by what it is. A `state` entry (`stateKey` given) is a handler when its root
 * mutates or its body takes no parameters, and a lifecycle hook when its key says so; an `on*`
 * entry is always a handler.
 *
 * @yields {ExpressionVisit} Each node and pointer inside the entry
 */
function* entry(
  value: Slot,
  path: (string | number)[],
  stateKey: string | null,
): Generator<ExpressionVisit> {
  const handler: ExpressionPosition =
    stateKey !== null && LIFECYCLE_KEYS.has(stateKey) ? "lifecycle" : "handler";
  if (isExpressionDef(value)) {
    const root = value.$expression;
    if (!isJsonObject(root)) {
      return;
    }
    const at = [...path, "$expression"];
    if (stateKey === null) {
      yield* tree(root, at, { position: "handler" }, true);
    } else if (isNamedFormulaDef(value)) {
      yield* tree(root, at, { position: "formula" }, false);
    } else if (isString(root.operator) && MUTATING_OPERATORS.has(root.operator)) {
      yield* tree(root, at, { position: handler }, true);
    } else {
      yield* tree(root, at, { position: "computed" }, false);
    }
  } else if (hasStructuredBody(value)) {
    const callable =
      stateKey !== null && Array.isArray(value.parameters) && value.parameters.length > 0;
    yield* statements(value.body, [...path, "body"], {
      position: callable ? "callable" : handler,
    });
  }
}

/**
 * Every expression node and `$ref` operand of a document, with the position it sits in, in document
 * order. Anything malformed is skipped, never thrown on: the schema reports shape.
 *
 * @param doc - A document or `project.json`
 * @yields {ExpressionVisit} Each node and pointer
 */
export function* walkExpressions(doc: ExpressionSource): Generator<ExpressionVisit> {
  if (!isJsonObject(doc)) {
    return;
  }
  /* SAFETY: `walk` reads only `children`, `map` and `cases` through guards, so any JSON object is a
     tolerable root. */
  for (const { node, path } of walk(doc as JxElement)) {
    if (isJsonObject(node.state)) {
      for (const [key, value] of Object.entries(node.state)) {
        yield* entry(value, [...path, "state", key], key);
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith("on")) {
        yield* entry(value, [...path, key], null);
      }
    }
    const { tagName } = node;
    if (isJsonObject(tagName) && isJsonObject(tagName.$expression)) {
      yield* tree(
        tagName.$expression,
        [...path, "tagName", "$expression"],
        { position: "tag" },
        false,
      );
    }
  }
}

/** Which of the three §19 rules a defect breaks. */
export type ExpressionRule =
  | "unknown-operator"
  | "mutating-outside-handler"
  | "event-outside-handler";

/** One breach of a §19 rule. */
export interface ExpressionDefect {
  rule: ExpressionRule;
  path: (string | number)[];
  /** The path as an RFC 6901 JSON Pointer. */
  pointer: string;
  message: string;
}

const segment = (part: string | number): string =>
  String(part).replaceAll("~", "~0").replaceAll("/", "~1");

const pointerOf = (path: (string | number)[]): string =>
  path.map((part) => `/${segment(part)}`).join("");

const NO_EVENT: Record<Exclude<ExpressionPosition, "handler">, string> = {
  callable: "a structured body with parameters",
  computed: "a computed entry",
  formula: "a named formula",
  lifecycle: "a lifecycle hook",
  tag: "a tagName expression",
};

/**
 * Every breach of spec §19.3 to §19.5 in a document, in document order.
 *
 * @param doc - A document or `project.json`
 * @returns {ExpressionDefect[]} The breaches, none for a clean document
 */
export function findExpressionDefects(doc: ExpressionSource): ExpressionDefect[] {
  const defects: ExpressionDefect[] = [];
  const add = (rule: ExpressionRule, path: (string | number)[], message: string): void => {
    defects.push({ message, path, pointer: pointerOf(path), rule });
  };
  for (const visit of walkExpressions(doc)) {
    if (visit.kind === "ref") {
      const { $ref } = visit.value;
      if (isString($ref) && $ref.startsWith("event#/") && visit.position !== "handler") {
        add(
          "event-outside-handler",
          visit.path,
          `${$ref} reads the handler's event, but ${NO_EVENT[visit.position]} runs with no event (spec §19.5)`,
        );
      }
      continue;
    }
    const { operator } = visit.value;
    if (!isString(operator)) {
      continue;
    }
    if (!EXPRESSION_OPERATORS.has(operator)) {
      add(
        "unknown-operator",
        visit.path,
        `unknown operator "${operator}": the operator set is closed (spec §19.4), so this logic belongs in a Function body`,
      );
    } else if (MUTATING_OPERATORS.has(operator) && !visit.handlerBoundary) {
      let where = "an operand";
      if (visit.position === "tag") {
        where = "part of a tagName expression";
      } else if (visit.position === "formula" && visit.path.at(-1) === "$expression") {
        where = "the root of a named formula";
      }
      add(
        "mutating-outside-handler",
        visit.path,
        `"${operator}" writes to its target, so it may only be a handler's root or a statement (spec §19.3), not ${where}`,
      );
    }
  }
  return defects;
}
