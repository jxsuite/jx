/**
 * State actions — the one button a class's `$studio.stateAction` hint puts on a state entry of that
 * class in the Data panel (specs/extensions.md §10), such as an email message's "Send test".
 *
 * The studio posts `{ entry, test: true }` to the mount path the hint names, through the platform,
 * and says what the mount answered in one line: its `error` when it refused, its `message` when it
 * gave one, otherwise that it was done. A backend that serves no mounts offers no button.
 *
 * @docs framework/site/email
 */

import { isFunction, isJsonObject, isString } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import { getPlatform } from "../platform";
import type { StateActionAnswer, StudioPlatform } from "../types";

/** The registered platform, or null before registration (early boot, bare tests). */
function platformOrNull(): StudioPlatform | null {
  try {
    return getPlatform();
  } catch {
    return null;
  }
}

/** True when the platform can run a state action, which needs a backend serving the mounts. */
export function stateActionAvailable(): boolean {
  return isFunction(platformOrNull()?.stateAction);
}

/** One line saying what a mount answered. */
export function describeAnswer({ body, status }: StateActionAnswer): string {
  const said = isJsonObject(body) ? body : {};
  if (status >= 400 || status === 0) {
    return isString(said.error) ? said.error : `Failed (status ${status})`;
  }
  return isString(said.message) ? said.message : "Done";
}

/**
 * Run a state action on one entry, keyed `<document path>#/state/<name>`, and say what came of it.
 * A failure to reach the backend is said as that, never thrown.
 */
export async function runStateAction(post: string, entry: string): Promise<string> {
  const platform = platformOrNull();
  if (!isFunction(platform?.stateAction)) {
    return "This backend runs no actions";
  }
  try {
    return describeAnswer(await platform.stateAction(post, entry));
  } catch (error) {
    return errorMessage(error);
  }
}
