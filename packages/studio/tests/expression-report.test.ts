/** The chosen-tag report: one Problem per finding, under its own source, with no repair button. */
import "./harness";
import { afterEach, describe, expect, test } from "bun:test";
import {
  EXPRESSION_PROBLEM_SOURCE,
  reportExpressionProblems,
} from "../src/services/expression-report";
import { problems, resetNotifications } from "../src/services/notify";
import type { JxElement, JxTagExpression } from "@jxsuite/schema/types";

/** A chosen tag reading `href`, `count` times, over a handler that writes it. */
function docReading(count: number, writes = true): JxElement {
  const tag: JxTagExpression = {
    initial: "div",
    operator: "?:",
    target: { $ref: "#/state/href" },
    value: "a",
  };
  return {
    children: Array.from({ length: count }, () => ({ tagName: { $expression: tag } })),
    state: {
      go: writes
        ? { $expression: { operator: "=", target: { $ref: "#/state/href" }, value: "/x" } }
        : "",
      href: "",
    },
    tagName: "div",
  };
}

/** The records this source filed. */
const filed = () => problems.filter((record) => record.source === EXPRESSION_PROBLEM_SOURCE);

afterEach(() => {
  resetNotifications();
});

describe("reportExpressionProblems", () => {
  test("files one warning per finding under Expressions, with its document path", () => {
    expect(reportExpressionProblems(docReading(1), "pages/link.json")).toBe(1);
    const [record] = filed();
    expect(record?.severity).toBe("warn");
    expect(record?.path).toBe("pages/link.json");
    expect(record?.action).toBeUndefined();
    expect(record?.key).toBe("expression.tag-discriminant-written.children/0.#/state/href");
    expect(record?.detail).toContain("written at");
  });

  test("a clean document files nothing and clears the previous run", () => {
    reportExpressionProblems(docReading(1));
    expect(filed()).toHaveLength(1);
    expect(reportExpressionProblems(docReading(1, false))).toBe(0);
    expect(filed()).toHaveLength(0);
  });

  test("two elements reading one written pointer are two Problems", () => {
    expect(reportExpressionProblems(docReading(2))).toBe(2);
    expect(filed().map((record) => record.key)).toEqual([
      "expression.tag-discriminant-written.children/0.#/state/href",
      "expression.tag-discriminant-written.children/1.#/state/href",
    ]);
  });
});
