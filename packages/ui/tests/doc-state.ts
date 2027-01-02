/** What a component document says about one of its props, for the tests that hold the wording. */
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JxDocument } from "@jxsuite/schema/types";

/** The `description` a state entry carries. Throws when the entry has none. */
export function propDescription(doc: JxDocument, name: string): string {
  const entry = doc.state?.[name];
  const description = isJsonObject(entry) ? entry.description : undefined;
  if (!isString(description)) {
    throw new TypeError(`${doc.tagName}: state.${name} carries no description`);
  }
  return description;
}
