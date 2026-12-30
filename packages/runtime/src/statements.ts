/// <reference lib="dom" />
/**
 * Jx Statement Engine (spec §20) — structured function bodies, run as async functions (§20.2).
 *
 * A Function entry's `body` may be a statement array instead of opaque JS source. This module is
 * the statements counterpart to expression.ts, with the same dual shape: `runStatements`
 * (interpreter) and `compileStatements` (JS emitter), shared by the runtime and every compiler
 * target. Statement kinds reuse web-platform names only: bare expression nodes (§19), the JSON
 * Schema `if`/`then`/`else` triple, `$switch`/`cases` in statement position, and WHATWG's
 * `dispatchEvent` with `CustomEventInit` members, `stopPropagation` and `preventDefault`.
 */

import { isFunction, isNonNullObject } from "@jxsuite/schema/guards";
import {
  applyAssignment,
  compileExpression,
  compileOperandSource,
  compileTargetSource,
  evaluateExpression,
  evaluateOperand,
  isAssignmentOperator,
} from "./expression.ts";

import type {
  JxDispatchStatement,
  JxExpressionNode,
  JxIfStatement,
  JxStatement,
  JxSwitchStatement,
} from "@jxsuite/schema/types";
import type { CompileOpts, IterCtx } from "./expression.ts";
import type { JxScope, JxScopeValue } from "./types.ts";

interface RunOpts {
  /** Named-formula-style arguments bound for $args/<name> refs in the body. */
  args?: IterCtx["args"];
  /**
   * Dispatch target for dispatchEvent statements when there is no event to read `currentTarget`
   * from — a parameterised body invoked through `call`, or a lifecycle hook. A thunk is read at
   * dispatch time, because a mount's root does not exist yet when its scope is built.
   */
  target?: EventTarget | null | (() => EventTarget | null);
}

/*
 * Statement bodies come from documents that are not schema-validated at runtime, so the branch
 * arrays the schema requires may still be absent; these views say so and keep the fallbacks
 * honest.
 */
interface UncheckedIfStatement extends Omit<JxIfStatement, "then"> {
  then?: JxStatement[];
}

interface UncheckedSwitchStatement extends Omit<JxSwitchStatement, "cases"> {
  cases?: JxSwitchStatement["cases"];
}

type ClassifiedStatement =
  | { kind: "expression"; node: JxExpressionNode }
  | { kind: "if"; node: UncheckedIfStatement }
  | { kind: "switch"; node: UncheckedSwitchStatement }
  | { kind: "dispatch"; node: JxDispatchStatement }
  | { kind: "stopPropagation" }
  | { kind: "preventDefault" };

function classifyStatement(statement: JxStatement): ClassifiedStatement {
  if ("operator" in statement) {
    return { kind: "expression", node: statement };
  }
  if ("if" in statement) {
    return { kind: "if", node: statement };
  }
  if ("$switch" in statement) {
    return { kind: "switch", node: statement };
  }
  if ("stopPropagation" in statement) {
    return { kind: "stopPropagation" };
  }
  if ("preventDefault" in statement) {
    return { kind: "preventDefault" };
  }
  return { kind: "dispatch", node: statement };
}

/** A value `await` would adopt: anything with a callable `then` (ECMA-262 thenable). */
function isThenable(value: unknown): value is PromiseLike<JxScopeValue> {
  return (isNonNullObject(value) || isFunction(value)) && "then" in value && isFunction(value.then);
}

/** The two statement shapes that may suspend a body (spec §20.2); a capture names its call. */
type Suspension = { kind: "call" } | { kind: "capture"; call: JxExpressionNode };

/** Whether an operand is a nested `call` expression node. */
function isCallNode(operand: JxExpressionNode["value"]): operand is JxExpressionNode {
  return (
    isNonNullObject(operand) &&
    !Array.isArray(operand) &&
    "operator" in operand &&
    operand.operator === "call"
  );
}

/**
 * Where a statement may suspend: a `call` statement, or an assignment whose `value` is a `call`
 * node. Every other statement, whatever it returns, runs to completion without waiting.
 */
function suspension(node: JxExpressionNode): Suspension | null {
  if (node.operator === "call") {
    return { kind: "call" };
  }
  const { value } = node;
  if (isAssignmentOperator(node.operator) && isCallNode(value)) {
    return { call: value, kind: "capture" };
  }
  return null;
}

/** Whether any statement in the list, or in a branch it holds, may suspend. */
function maySuspend(list: readonly JxStatement[]): boolean {
  return list.some((statement) => {
    const classified = classifyStatement(statement);
    switch (classified.kind) {
      case "expression": {
        return suspension(classified.node) !== null;
      }
      case "if": {
        return maySuspend(classified.node.then ?? []) || maySuspend(classified.node.else ?? []);
      }
      case "switch": {
        return (
          Object.values(classified.node.cases ?? {}).some((c) => maySuspend(c)) ||
          maySuspend(classified.node.default ?? [])
        );
      }
      default: {
        return false;
      }
    }
  });
}

/** Whether any statement in the list, or in a branch it holds, dispatches an event. */
function hasDispatch(list: readonly JxStatement[]): boolean {
  return list.some((statement) => {
    const classified = classifyStatement(statement);
    switch (classified.kind) {
      case "dispatch": {
        return true;
      }
      case "if": {
        return hasDispatch(classified.node.then ?? []) || hasDispatch(classified.node.else ?? []);
      }
      case "switch": {
        return (
          Object.values(classified.node.cases ?? {}).some((c) => hasDispatch(c)) ||
          hasDispatch(classified.node.default ?? [])
        );
      }
      default: {
        return false;
      }
    }
  });
}

/** Per-run state the synchronous driver threads through nested lists. */
interface RunCtx {
  opts: RunOpts;
  iterCtx: IterCtx | undefined;
  /** The `currentTarget` the body started on: the platform clears it once dispatch ends. */
  eventTarget: EventTarget | null;
}

/** Wait for a thenable the way `await` does, then resume `list` after statement `i`. */
function resume(
  pending: PromiseLike<unknown>,
  list: JxStatement[],
  state: JxScope,
  event: Event | null,
  ctx: RunCtx,
  i: number,
): Promise<void> {
  return Promise.resolve(pending).then(() => runList(list, state, event, ctx, i + 1));
}

/**
 * Run one statement. Returns a promise only when the statement suspended, so a caller can stay
 * synchronous when nothing did.
 */
function runOne(
  statement: JxStatement,
  state: JxScope,
  event: Event | null,
  ctx: RunCtx,
): Promise<void> | undefined {
  const { iterCtx, opts } = ctx;
  const classified = classifyStatement(statement);
  switch (classified.kind) {
    case "expression": {
      const { node } = classified;
      const kind = suspension(node);
      if (kind?.kind === "capture") {
        const result = evaluateExpression(kind.call, state, event, iterCtx);
        if (!isThenable(result)) {
          applyAssignment(node, result, state, event, iterCtx);
          return undefined;
        }
        return Promise.resolve(result).then((settled) => {
          applyAssignment(node, settled, state, event, iterCtx);
        });
      }
      const result = evaluateExpression(node, state, event, iterCtx);
      return kind && isThenable(result) ? Promise.resolve(result).then(() => {}) : undefined;
    }
    case "if": {
      const branch = classified.node;
      const taken = evaluateOperand(branch.if, state, event, iterCtx) ? branch.then : branch.else;
      return Array.isArray(taken) ? runList(taken, state, event, ctx) : undefined;
    }
    case "switch": {
      const branch = classified.node;
      const key = String(evaluateOperand(branch.$switch, state, event, iterCtx));
      const cases = branch.cases ?? {};
      const taken = Object.hasOwn(cases, key) ? cases[key] : branch.default;
      return Array.isArray(taken) ? runList(taken, state, event, ctx) : undefined;
    }
    case "dispatch": {
      const dispatch = classified.node;
      // The target the body started on wins; the option is the fallback for bodies run without one.
      const fallback = isFunction(opts.target) ? opts.target() : opts.target;
      const target = ctx.eventTarget ?? fallback;
      if (!target) {
        return undefined;
      }
      const init: CustomEventInit = {};
      if ("detail" in dispatch) {
        init.detail = evaluateOperand(dispatch.detail, state, event, iterCtx);
      }
      if (dispatch.bubbles !== undefined) {
        init.bubbles = dispatch.bubbles;
      }
      if (dispatch.composed !== undefined) {
        init.composed = dispatch.composed;
      }
      target.dispatchEvent(new CustomEvent(dispatch.dispatchEvent, init));
      return undefined;
    }
    case "stopPropagation": {
      // Acts only on an argument that is an event: a lifecycle hook's host has no such method.
      if (isFunction(event?.stopPropagation)) {
        event.stopPropagation();
      }
      return undefined;
    }
    default: {
      // The `preventDefault` kind is the one left once the others are handled.
      if (isFunction(event?.preventDefault)) {
        event.preventDefault();
      }
      return undefined;
    }
  }
}

/**
 * The synchronous driver: run statements in order from `from`, returning `undefined` when the list
 * finished without suspending. At the first pending statement it returns a promise that resumes the
 * list once that statement settles, so a branch that did not suspend never yields.
 */
function runList(
  list: JxStatement[],
  state: JxScope,
  event: Event | null,
  ctx: RunCtx,
  from = 0,
): Promise<void> | undefined {
  for (let i = from; i < list.length; i++) {
    const pending = runOne(list[i]!, state, event, ctx);
    if (pending !== undefined) {
      return resume(pending, list, state, event, ctx, i);
    }
  }
  return undefined;
}

/**
 * Execute a statement list as an async function (spec §20.2). It runs synchronously until a
 * statement suspends: a `call` that returns a thenable, or an assignment capturing one, which is
 * awaited before the next statement and stores its settled value. A branch that did not suspend
 * does not yield. No operand is awaited. The dispatch target is read on entry, because the platform
 * clears `event.currentTarget` once dispatch ends, and the verbs act only on an argument that has
 * the method.
 */
export async function runStatements(
  statements: JxStatement[],
  state: JxScope,
  event: Event | null,
  opts: RunOpts = {},
): Promise<void> {
  const ctx: RunCtx = {
    opts,
    iterCtx: opts.args ? { args: opts.args } : undefined,
    eventTarget: event?.currentTarget ?? null,
  };
  await runList(statements, state, event, ctx);
}

interface StatementCompileOpts extends CompileOpts {
  /** JS expression for the dispatchEvent target; defaults to `(event && event.currentTarget)`. */
  dispatchTarget?: string;
  /** Indentation prefix for emitted lines. */
  indent?: string;
}

/**
 * Compile a statement list to a JS statement block (no surrounding braces), meant to sit directly
 * inside an `async` function. Mirrors `runStatements` exactly; each statement kind lowers to its
 * genuine ECMAScript form: expression statements, `if`/`else`, `switch` over the discriminant's
 * string form, and `dispatchEvent(new CustomEvent(...))`. A `call` statement, and an assignment
 * whose value is a `call`, await a thenable result (`$jxr` is reserved for that). When the body may
 * suspend and dispatches, the target is read once on entry into `$jxt`, since the platform clears
 * `currentTarget` after dispatch.
 */
export function compileStatements(
  statements: JxStatement[],
  opts: StatementCompileOpts = {},
): string {
  if (maySuspend(statements) && hasDispatch(statements)) {
    const indent = opts.indent ?? "";
    const eventName = opts.eventParam ?? "event";
    const target = opts.dispatchTarget ?? `(${eventName} && ${eventName}.currentTarget)`;
    return `${indent}const $jxt = ${target};\n${compileList(statements, { ...opts, dispatchTarget: "$jxt" })}`;
  }
  return compileList(statements, opts);
}

function compileList(statements: JxStatement[], opts: StatementCompileOpts): string {
  const indent = opts.indent ?? "";
  const lines: string[] = [];
  for (const statement of statements) {
    const classified = classifyStatement(statement);
    switch (classified.kind) {
      case "expression": {
        const { node } = classified;
        const kind = suspension(node);
        if (kind?.kind === "call") {
          lines.push(
            `${indent}{ const $jxr = ${compileExpression(node, opts)}; if (typeof $jxr?.then === "function") await $jxr; }`,
          );
        } else if (kind?.kind === "capture") {
          lines.push(
            `${indent}{ let $jxr = ${compileExpression(kind.call, opts)}; if (typeof $jxr?.then === "function") $jxr = await $jxr; ${compileTargetSource(node.target, opts)} ${node.operator} $jxr; }`,
          );
        } else {
          lines.push(`${indent}${compileExpression(node, opts)};`);
        }
        break;
      }
      case "if": {
        const branch = classified.node;
        const test = compileOperandSource(branch.if, opts);
        const inner = { ...opts, indent: `${indent}  ` };
        lines.push(`${indent}if (${test}) {`, compileList(branch.then ?? [], inner));
        if (branch.else) {
          lines.push(`${indent}} else {`, compileList(branch.else, inner));
        }
        lines.push(`${indent}}`);
        break;
      }
      case "switch": {
        const branch = classified.node;
        const disc = compileOperandSource(branch.$switch, opts);
        const inner = { ...opts, indent: `${indent}    ` };
        lines.push(`${indent}switch (String(${disc})) {`);
        for (const [key, caseStatements] of Object.entries(branch.cases ?? {})) {
          lines.push(
            `${indent}  case ${JSON.stringify(key)}: {`,
            compileList(caseStatements, inner),
            `${indent}    break;`,
            `${indent}  }`,
          );
        }
        if (branch.default) {
          lines.push(`${indent}  default: {`, compileList(branch.default, inner), `${indent}  }`);
        }
        lines.push(`${indent}}`);
        break;
      }
      case "dispatch": {
        const dispatch = classified.node;
        const eventName = opts.eventParam ?? "event";
        const target = opts.dispatchTarget ?? `(${eventName} && ${eventName}.currentTarget)`;
        const init: string[] = [];
        if ("detail" in dispatch) {
          init.push(`detail: ${compileOperandSource(dispatch.detail, opts)}`);
        }
        if (dispatch.bubbles !== undefined) {
          init.push(`bubbles: ${JSON.stringify(dispatch.bubbles)}`);
        }
        if (dispatch.composed !== undefined) {
          init.push(`composed: ${JSON.stringify(dispatch.composed)}`);
        }
        const initSource = init.length > 0 ? `, { ${init.join(", ")} }` : "";
        lines.push(
          `${indent}${target}?.dispatchEvent(new CustomEvent(${JSON.stringify(dispatch.dispatchEvent)}${initSource}));`,
        );
        break;
      }
      case "stopPropagation": {
        lines.push(`${indent}${opts.eventParam ?? "event"}?.stopPropagation();`);
        break;
      }
      case "preventDefault": {
        lines.push(`${indent}${opts.eventParam ?? "event"}?.preventDefault();`);
        break;
      }
      default: {
        break;
      }
    }
  }
  return lines.join("\n");
}
