/// <reference lib="dom" />
// ─── Convert to Component ─────────────────────────────────────────────────────
/**
 * Extract the selected element into a reusable component.
 *
 * The naming question is `showPromptDialog` — one headline, one sentence, one field, one refusal —
 * which is exactly the shape this used to hand-render as an `sp-dialog-wrapper` of its own, down to
 * the Enter binding, the focus move and the select-all. That helper is already a document over the
 * kit (`src/surfaces/dialog.json`, studio-ui-guidelines.md §8.7), so the conversion here is a
 * DELETION rather than a second surface: a prompt authored beside the prompt would be a second
 * answer to a question Studio has settled once, and the two would drift the first time one of them
 * was fixed.
 *
 * What is left is the flow, which is all this module ever owned that mattered: what the default
 * name is, whether the document actually took the reference, and what is written to disk once it
 * has. What makes a name usable is no longer this module's: it is HTML's valid custom element name,
 * stated once in `create/element-name.ts` and asked by Add new's Component kind too, which runs
 * {@link convertSelectionToComponent} for **Start from: Current selection** (`specs/studio.md`
 * §9.1.1).
 *
 * @docs studio/design/components
 */
import { displayTagName, isJsonObject } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import { getNodeAtPath } from "@jxsuite/schema/doc-ops";
import { childIndex, parentElementPath, projectState } from "../store";
import { primarySelection } from "../tabs/selection";
import { activeTab } from "../workspace/workspace";
import { transact } from "../tabs/transact";
import { componentRegistry, loadComponentRegistry } from "../files/components";
import { enableElement } from "../files/elements";
import type { ElementsEntry } from "../files/elements";
import { getPlatform } from "../platform";
import { jsonClone } from "../utils/studio-utils";
import { JXN_FORMAT_NAME, formatSerialize } from "../format/format-host";
import { serializeJson } from "@jxsuite/schema/json-layout";
import { defaultNativeExt } from "../format/default-format";
import { notify } from "../services/notify";
import { showPromptDialog } from "../ui/layers";
import { validateComponentSlots } from "../services/component-slots";
import { customElementNameProblem, deriveTagName } from "../create/element-name";
import { componentInputs } from "./component-inputs";
import { stateRef } from "../ui/state-pointer";
import type { ComponentInputs } from "./component-inputs";

import type { JsonValue, JxElement, JxMutableNode, JxPath } from "@jxsuite/schema/types";

/**
 * The selected element a conversion would lift out, or `null` when there is none to convert.
 *
 * The root is not convertible (it is the document, not an element in it), and neither is a
 * selection the document cannot resolve to a node with a tag. Exported so Add new can say WHY its
 * Current selection choice is disabled rather than offering a button that does nothing.
 */
export function convertibleSelection(): { path: JxPath; node: JxMutableNode } | null {
  const tab = activeTab.value;
  const selected = primarySelection(tab?.session.selection);
  if (!tab || !selected || selected.length < 2) {
    return null;
  }
  const node = getNodeAtPath(tab.doc.document, selected);
  if (!node || !node.tagName) {
    return null;
  }
  return { node, path: selected };
}

/** What the selection reads from the page, or `null` with the reason said when it cannot leave it. */
function inputsOf(subject: { path: JxPath; node: JxMutableNode }): ComponentInputs | null {
  /* SAFETY: a document is parsed JSON, and this round trip hands the walk exactly that. */
  const projectEntries = projectState?.projectConfig?.state ?? {};
  /* SAFETY: a document node and the state beside it are parsed JSON, which is all the walk reads. */
  const inputs = componentInputs(jsonClone(subject.node) as JsonValue, {
    inherited: new Set(
      Object.entries(projectEntries)
        .filter(
          ([, entry]) => isJsonObject(entry) && "$expression" in entry && "parameters" in entry,
        )
        .map(([name]) => name),
    ),
    inRepeater: subject.path.includes("map"),
    state: jsonClone(activeTab.value?.doc.document.state ?? {}) as Record<string, JsonValue>,
  });
  if (inputs.blocked.length === 0) {
    return inputs;
  }
  notify.warn(
    `This element cannot become a component: it uses ${inputs.blocked.join(", ")} from outside itself, which a component cannot see.`,
  );
  return null;
}

/** Convert the currently selected element into a reusable component. */
export async function convertToComponent() {
  const subject = convertibleSelection();
  if (!subject || !inputsOf(subject)) {
    return;
  }
  const chosen = await promptComponentName(deriveDefaultName(subject.node));
  if (!chosen) {
    return;
  }
  /* The prompt resolves the TRIMMED value; the case fold is this module's, because it is the case
     fold `validateName` already judged the name in. A tag name is lower-case by the same rule that
     made `Hero-Block` default to `hero-block`. */
  await convertSelectionToComponent(chosen.toLowerCase());
}

/**
 * Replace the selected element with an instance of a new component named `name`, and write the
 * component's definition to `components/<name>.jxn`, the notation every new document is written
 * in.
 *
 * The caller has validated `name` (`create/element-name.ts`). The reference goes into the document
 * FIRST, in one transaction, and the file is written only if that transaction landed — see below.
 *
 * @returns The component file's path, or `null` when nothing was converted or the write failed.
 */
export async function convertSelectionToComponent(name: string): Promise<string | null> {
  const tab = activeTab.value;
  const subject = convertibleSelection();
  if (!tab || !subject) {
    return null;
  }
  const { node, path: selected } = subject;
  const inputs = inputsOf(subject);
  if (!inputs) {
    return null;
  }

  // The component is the new element, wrapped around the selected tree exactly as it stands.
  const componentDef = wrapInComponent(node, name);
  const instance: JxMutableNode = { tagName: name };
  if (inputs.carried.length > 0) {
    const state = tab.doc.document.state ?? {};
    componentDef.state = Object.fromEntries(
      inputs.carried.map((input) => [input, jsonClone(state[input] ?? null)]),
    );
    instance.$props = Object.fromEntries(
      inputs.carried.map((input) => [input, { $ref: stateRef(input) }]),
    );
  }

  // Compute paths
  const componentFile = `components/${name}${defaultNativeExt()}`;

  // Single atomic mutation: replace node + add the $elements reference through the one service
  // (studio.md §9.1.3)
  const selectionPath = selected;
  const converted = transact(tab, (doc) => {
    // Navigate to parent's children array and replace the node
    const pp = parentElementPath(selectionPath) ?? [];
    /* SAFETY: an element with a sibling position ends in `"children", <index>`, so this is the
       numeric child index. A selected repeater template (`…, "map"`) or `$switch` case also passes
       the two-segment check above; callers do not exclude that case yet, so it reaches here with a
       string segment exactly as before this cast. */
    const idx = childIndex(selectionPath) as number;
    let parent = doc;
    for (const seg of pp) {
      /* SAFETY: `pp` is the parent element's path, and a `JxPath` alternates node keys with
         `"children"` and an index, so walking it from the root lands on a node (the same contract as
         getNodeAtPath). */
      parent = parent[seg] as JxMutableNode;
    }
    if (!Array.isArray(parent.children)) {
      parent.children = [];
    }
    parent.children[idx] = instance;

    /* SAFETY: a document's `$elements` holds npm specifiers and `$ref` / element objects, and the
       service returns the same members it was given, so the casts only widen between the two
       equivalent entry types. */
    doc.$elements = enableElement(
      (doc.$elements ?? []) as ElementsEntry[],
      { path: componentFile, tagName: name },
      tab.documentPath ?? null,
    ) as (string | JxElement)[];
  });
  /* THE FILE IS WRITTEN ONLY IF THE DOCUMENT TOOK THE REFERENCE.
     `transact` consults the collab gate, which pauses structural editing while source is canonical.
     A refusal used to be invisible here: the extraction still wrote `components/<name>.json` (as it was then) to
     disk and still said "Converted to <name>" — leaving a component file nothing references, in a
     document the author was told had been changed. The gate raises its own toast saying why the
     edit is paused; the honest thing to add to it is nothing at all. */
  if (!converted) {
    return null;
  }

  // Write component file and refresh registry
  try {
    const platform = getPlatform();
    /* Through the serializer a save of a `.jxn` file uses, so the first save from its tab is a
       clean diff. */
    await platform.writeFile(
      componentFile,
      componentFile.endsWith(".json")
        ? serializeJson(componentDef, null)
        : await formatSerialize(JXN_FORMAT_NAME, componentDef),
    );
    await loadComponentRegistry();
    const warning = validateComponentSlots(componentDef);
    notify.success(`Converted to <${name}>`);
    if (warning) {
      // A slot warning is a thing to FIX, not a thing to read once: the component is written and
      // Usable, and the defect stays listed until somebody edits it.
      notify.warn(`<${name}> has a slot problem: ${warning}`, {
        path: componentFile,
        source: "Components",
        tier: "problem",
      });
    }
    return componentFile;
  } catch (error) {
    notify.error(`Could not save the <${name}> component.`, {
      detail: errorMessage(error),
      path: componentFile,
      source: "Components",
    });
    return null;
  }
}

/**
 * The default tag name for a node: its `$id` when it has one, else its tag, through the shared
 * deriver — so `$id: "Hero"` proposes `site-hero` and a `<section>` proposes `site-section`, the
 * same answer Add new gives a component typed as "Hero".
 */
function deriveDefaultName(node: JxMutableNode) {
  if (node.$id) {
    const fromId = deriveTagName(node.$id);
    if (fromId !== "") {
      return fromId;
    }
  }
  const tag = (displayTagName(node.tagName) || "div").toLowerCase();
  return tag.includes("-") ? tag : deriveTagName(tag);
}

/**
 * The component definition for a selection: a root named `name` whose only child is a deep copy of
 * the selected element, untouched.
 *
 * The selection is NEVER made the component's root. Doing that renames the element (a `<section>`
 * would silently become `<hero-block>`) and drops its `$id`, so what the author built is not what
 * the component renders. Wrapping keeps every tag, attribute, style, id and descendant exactly as
 * it was, and the instance that replaces the selection in the page is the wrapper alone.
 */
function wrapInComponent(node: JxMutableNode, name: string): JxMutableNode {
  // JsonClone, not structuredClone: the selected node is a @vue/reactivity proxy,
  // Which structuredClone rejects with DataCloneError.
  return { children: [jsonClone(node)], tagName: name };
}

/**
 * The refusal a component name earns, or `""`: HTML's valid custom element name, then uniqueness
 * against the registry.
 */
function validateName(val: string): string {
  const name = val.trim().toLowerCase();
  const problem = customElementNameProblem(name);
  if (problem !== "") {
    return problem;
  }
  return componentRegistry.some((c) => c.tagName === name)
    ? `Component <${name}> already exists`
    : "";
}

/**
 * Ask for the new component's tag name.
 *
 * Resolves the trimmed name, or `null` when the dialog was dismissed. The refusal, the Enter
 * binding, the focus move and the select-all all belong to `showPromptDialog`, which owns them for
 * every prompt in Studio; the only thing this passes in that no other prompt has is what counts as
 * a usable tag name.
 *
 * @param {string} defaultName
 * @returns {Promise<string | null>}
 */
function promptComponentName(defaultName: string): Promise<string | null> {
  return showPromptDialog("Convert to Component", {
    confirmLabel: "Convert",
    message: "Enter a hyphenated tag name for the new component.",
    placeholder: "my-component",
    validate: validateName,
    value: defaultName,
  });
}
