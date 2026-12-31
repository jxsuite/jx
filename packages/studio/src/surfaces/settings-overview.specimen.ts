/**
 * The Overview settings section's specimen: the project's name, description, address, template and
 * favicon, and the same section with each refusal showing (studio.md §4.6).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { OverviewScope } from "./settings-overview";

/** The section; a non-empty message draws that field's refusal. */
function section(refusal: string, favicon: string): OverviewScope {
  const scope: OverviewScope = reactive<OverviewScope>({
    descriptionError: refusal,
    descriptionInvalid: refusal !== "",
    descriptionValue: "A site made with Jx.",
    favicon,
    faviconError: refusal,
    faviconSrc: favicon === "" ? "" : "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
    hasFavicon: favicon !== "",
    hasFaviconError: refusal !== "",
    hasSectionError: refusal !== "",
    nameError: refusal,
    nameInvalid: refusal !== "",
    nameValue: "My site",
    openStyles: () => null,
    sectionError: refusal,
    setDescription: (value) => {
      scope.descriptionValue = value;
    },
    setName: (value) => {
      scope.nameValue = value;
    },
    setTemplate: (value) => {
      scope.templateValue = value;
    },
    setUrl: (value) => {
      scope.urlValue = value;
    },
    stylesDisabled: false,
    stylesHint: "",
    stylesTitle: "Open the project's styles",
    templateError: refusal,
    templateInvalid: refusal !== "",
    templateOptions: [
      { label: "None", value: "" },
      { label: "Blog", value: "blog" },
    ],
    templateValue: "blog",
    uploadFavicon: () => null,
    urlError: refusal,
    urlInvalid: refusal !== "",
    urlValue: "https://example.com",
  });
  return scope;
}

export const specimen = defineSpecimen<OverviewScope>({
  drive: (root) => {
    const fire = (el: Element | null, type: string): void => {
      el?.dispatchEvent(new Event(type, { bubbles: true }));
    };
    for (const field of root.querySelectorAll('[part="row"] jx-textfield, [part="template"]')) {
      fire(field, "change");
    }
    fire(root.querySelector('[part="favicon-upload"]'), "click");
    fire(root.querySelector('[part="styles-open"]'), "click");
  },
  scope: () => section("", "favicon.svg"),
  variants: {
    failed: () => section("project.json could not be written: the file is read-only", ""),
  },
});
