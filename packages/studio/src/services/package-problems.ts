/**
 * Package-problems.ts — the one Problem a package's failed change files
 *
 * @license MIT
 */

import { clearProblems } from "./notify";

/** A version or tag on the end of a spec, which a later try may well change. */
const VERSION = /(?<=.)@[^/@]*$/;

export const packageFailureKey = (spec: string): string => `packages:${spec.replace(VERSION, "")}`;

/** What Update all's own failure is filed under, as it names no package. npm refuses `*` in a name. */
export const ALL_PACKAGES = "*";

/** The @jxsuite update's own, as it can work while other packages are still behind. */
export const JXSUITE_UPDATE = "*jxsuite";

/** The same for Reinstall, which a successful update does not stand in for. */
export const REINSTALL = "*reinstall";

/** A change that now worked, from any surface, takes the package's earlier failure off the list. */
export function clearPackageFailure(spec: string): void {
  const key = packageFailureKey(spec);
  clearProblems((record) => record.key === key);
}
