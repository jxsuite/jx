/**
 * What a site build's errors are said as. One error can run to dozens of lines (a stack, a list of
 * modules tried), which a check row and a toast cannot hold, so they carry the first line and the
 * Problem carries the rest.
 *
 * @license MIT
 * @docs studio/publish
 */

/** One key for the build's report, shared by Check build and Build site so either can clear it. */
export const BUILD_PROBLEM = "project.buildSite";

/** The longest first line a check row shows before it is cut. */
const HEADLINE_LENGTH = 160;

/** `Built with 2 error(s): <first line of the first>`. */
export function buildErrorHeadline(errors: readonly string[]): string {
  const [line = ""] = (errors[0] ?? "").trim().split("\n");
  const short = line.length > HEADLINE_LENGTH ? `${line.slice(0, HEADLINE_LENGTH - 1)}…` : line;
  return `Built with ${errors.length} error(s): ${short}`;
}

/** Every error in full, as the Problem's detail. */
export const buildErrorDetail = (errors: readonly string[]): string => errors.join("\n\n");
