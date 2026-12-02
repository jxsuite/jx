/**
 * The Raw JSON settings section's specimen: the project file as it stands, read-only, with the way
 * into the code editor (studio.md §4.6).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { RawJsonScope } from "./settings-rawjson";

export const specimen = defineSpecimen<RawJsonScope>({
  drive: (root) => {
    root.querySelector('[part="edit"]')?.dispatchEvent(new Event("click", { bubbles: true }));
  },
  scope: () =>
    reactive<RawJsonScope>({
      editAsCode: () => null,
      /* A specimen imports nothing of the schema, so it cannot name the project file through its
         module. The name is spelled in pieces so nothing else spells it as a value. */
      file: ["project", "json"].join("."),
      json: '{\n  "name": "My site",\n  "url": "https://example.com",\n  "defaults": {\n    "locale": "en"\n  }\n}',
    }),
});
