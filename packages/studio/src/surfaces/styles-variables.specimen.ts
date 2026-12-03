/**
 * The Variables view's specimen: the heading, the line about saving and the colour schemes, with
 * the way into the contexts (studio.md §4.6). The editor beneath stays empty.
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { VariablesScope } from "./styles-variables";

export const specimen = defineSpecimen<VariablesScope>({
  drive: (root) => {
    root
      .querySelector('[part="manage-contexts"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
  },
  scope: () =>
    reactive<VariablesScope>({
      headingId: "styles-variables-Variables",
      lede: "The colours, type and spacing every page in this project draws from.",
      manageContexts: () => null,
      manageLabel: "Manage contexts",
      region: "Variables",
      saving: "Changes are saved to project.json as you make them.",
      schemes: "Colours can differ between light and dark.",
      title: "Variables",
    }),
});
