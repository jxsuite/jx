/** How this suite's registry hosts and descriptor checks read a class file, in either spelling. */
import { readFileSync } from "node:fs";
import { isJsonObject } from "@jxsuite/schema/guards";
import { parseClassFile } from "@jxsuite/schema/jxn";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";

/** The descriptor a class file holds, as plain JSON. */
export function readClass(path: string): JsonObject {
  const text = JSON.stringify(parseClassFile(readFileSync(path, "utf8"), path));
  const descriptor: JsonValue = JSON.parse(text);
  if (!isJsonObject(descriptor)) {
    throw new TypeError(`${path} holds no class descriptor`);
  }
  return descriptor;
}
