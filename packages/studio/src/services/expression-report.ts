/**
 * Chosen-tag warnings over the document an author is editing.
 *
 * A tag expression is read once, when its element is created (`spec.md` §19.6), so a value the same
 * document writes cannot change it. The rule lives in `@jxsuite/schema/tag-expressions`, which `jx
 * validate` also calls, so the two surfaces judge a document alike.
 *
 * The findings carry no repair button: which write is wrong is the author's decision.
 *
 * @docs studio/interface/problems-and-progress
 */

import { clearProblems, notify } from "./notify";
import type { NotifyOptions } from "./notify";
import { findTagExpressionDefects } from "@jxsuite/schema/tag-expressions";
import type { JxElement } from "@jxsuite/schema/types";

/** The `source` every record here files under, so a re-run clears exactly its own. */
export const EXPRESSION_PROBLEM_SOURCE = "Expressions";

/**
 * File every chosen-tag defect in `doc` as a Problem, replacing whatever this source filed before.
 *
 * @param doc - The document to check.
 * @param path - The document's project-relative path, for the Problem's file column.
 * @returns How many findings were filed.
 */
export function reportExpressionProblems(doc: JxElement, path?: string): number {
  clearProblems((record) => record.source === EXPRESSION_PROBLEM_SOURCE);
  const defects = findTagExpressionDefects(doc);
  for (const defect of defects) {
    const options: NotifyOptions = {
      detail: defect.detail,
      key: `expression.${defect.rule}.${defect.path.join("/")}.${defect.pointer}`,
      source: EXPRESSION_PROBLEM_SOURCE,
      tier: "problem",
    };
    if (path !== undefined) {
      options.path = path;
    }
    notify(defect.severity, defect.message, options);
  }
  return defects.length;
}
