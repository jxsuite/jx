/// <reference lib="dom" />
/**
 * The one empty-state pattern.
 *
 * Every region in the shell that can be empty says its piece through {@link EmptyStateSpec} — drawn
 * by `surfaces/empty-state.json`, or by a converted panel's own `[part="empty"]` block — instead of
 * hand-writing one, so the copy rules below are inherited rather than re-decided:
 *
 * 1. **One sentence saying what the region is _for_.** Not what is absent — "No state defined" is a
 *    dead end, "Data this page can read, compute or fetch lives here" tells you what it is.
 * 2. **The action that fills it**, as a real button that does the thing. Compact states that sit
 *    directly above their own add form are the one exception: the form _is_ the action. An action
 *    that runs a command is {@link commandEmptyAction}'s, built from its record.
 * 3. **One shared verb across equivalent surfaces.** Everything that wants a canvas selection says
 *    {@link clickAnythingTo}; everything that wants an open document offers
 *    {@link openPageAction}.
 *
 * A region with no object to show renders one of these in its own words — it never paints a bare
 * container.
 */

import { runReported } from "../commands/run-reported";
import type { CommandArgValues } from "../commands/command-args";
import type { CommandRegistry } from "../commands/registry";

/**
 * A button offered by an empty state.
 *
 * There is no `icon` here any more, and its absence is the point rather than an omission: it was
 * typed `TemplateResult` and every value passed to it was an `sp-icon-*`, which is a Spectrum
 * element smuggled through a shared vocabulary into surfaces that have no other Spectrum in them.
 * The Source Control panel was the last caller and it became a document, so the field went with it
 * — `surfaces/empty-state.json` draws a word, and a region that needs a glyph beside one is asking
 * for a control the kit declares rather than for a hole in this type.
 */
export type EmptyStateAction = {
  /** Imperative naming what happens — "Add a value", not "Go to the Data panel". */
  label: string;
  run: () => void;
  /** The formatted binding, set only for an action that runs a command. */
  chord?: string;
} & (
  | { disabled?: false; requires?: undefined }
  | {
      disabled: true;
      /** What the action needs, as the command registry words it: completes "requires …". */
      requires: string;
    }
);

/** One action as a control draws it: its word, whether it can act, and the tooltip it carries. */
export interface EmptyStateActionView {
  label: string;
  disabled: boolean;
  hint: string;
}

/**
 * The action as a button draws it. Two of the three shapes `commandTooltip` builds: the reason
 * while disabled, the chord when enabled with one. The bare title is empty here, because an
 * empty-state button prints its label and a tooltip repeating it is noise.
 */
export function emptyActionView(action: EmptyStateAction): EmptyStateActionView {
  if (action.disabled === true) {
    return {
      disabled: true,
      hint: `${action.label} — requires ${action.requires}`,
      label: action.label,
    };
  }
  return {
    disabled: false,
    hint: action.chord ? `${action.label} (${action.chord})` : "",
    label: action.label,
  };
}

/**
 * An action that runs a command, built from its record: the title is the label, the formatted
 * binding is the chord, `disabledReason` is `requires` while the record refuses, and `run` goes
 * through `runReported`. `null` (the caller omits the button) with no registry, no record, or a
 * record whose `when` fails: a `when` that fails means the capability is absent, an `enablement`
 * that fails means disabled and explained.
 */
export function commandEmptyAction(
  registry: CommandRegistry | null,
  id: string,
  options: { args?: CommandArgValues; source?: string } = {},
): EmptyStateAction | null {
  const command = registry?.get(id);
  if (!registry || !command || !registry.isVisible(id)) {
    return null;
  }
  const chord = registry.keymap.formatBinding(id);
  const base: EmptyStateAction = {
    label: command.title,
    run: () => {
      void runReported(registry, id, options.args, options.source ?? id);
    },
  };
  if (chord) {
    base.chord = chord;
  }
  const requires = registry.disabledReason(id);
  return requires === undefined ? base : { ...base, disabled: true, requires };
}

export interface EmptyStateSpec {
  /** One sentence: what this region is for. */
  message: string;
  /** Optional second sentence: where its content comes from. */
  detail?: string;
  /** The action(s) that fill the region. */
  actions?: EmptyStateAction[];
  /** An inline section inside an otherwise populated panel — tighter and left-aligned. */
  compact?: boolean;
}

/** The one verb every selection-driven surface shares. */
export const CANVAS_VERB = "Click anything on the canvas";

/**
 * The shared selection prompt. `outcome` completes "…to ⟨outcome⟩": "edit its content", "style it",
 * "wire it up". Every inspector surface phrases its requirement this way so the rail does not read
 * as three different requirements.
 */
export function clickAnythingTo(outcome: string): string {
  return `${CANVAS_VERB} to ${outcome}.`;
}

/** Told the user something is gone: name it, then hand back the shared verb. */
export function staleSelectionMessage(): string {
  return `That element is no longer on the page. ${clickAnythingTo("pick another one")}`;
}

/**
 * The one action every "needs an open document" empty state offers.
 *
 * Quick Access is reached through a lazy import on purpose: this module is imported by every panel
 * in the shell, and a static edge would drag the file browser, the format host and the recents
 * store into all of them. A command id would replace the closure.
 */
export function openPageAction(label = "Open a page…"): EmptyStateAction {
  return {
    label,
    run: () => {
      void import("./quick-search.js").then((m) => {
        m.openQuickSearch();
      });
    },
  };
}

/*
 * `renderEmptyState` was here, and it is GONE rather than kept beside the document.
 *
 * It drew the pattern as a lit template over an `sp-action-button`, and by the end of this batch it
 * had no caller: the Navigator's bodies, the Bottom dock and a derived stage hand their box to
 * `surfaces/empty-state.ts`'s `emptyState()`, the nine panels that are documents draw a
 * `[part="empty"]` of their own, and `ui/expression-editor.ts` — the last lit caller — converted
 * alongside them.
 *
 * What is left here is the half that was never about drawing: {@link EmptyStateSpec}, which the
 * document reads verbatim, and the copy rules at the top of this file, which are the reason a
 * region says what it is FOR rather than what is absent. One vocabulary, one renderer.
 */
