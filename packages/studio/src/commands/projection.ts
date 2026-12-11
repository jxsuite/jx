/**
 * Projection.ts — what a command prints.
 *
 * A control that runs a command draws its name, its tooltip and its disabled state from the
 * command's record, never from a string of its own, so no surface offers what a record refuses
 * (`studio-ui-guidelines.md` §12.3, §12.5). This module imports types only, which keeps a surface
 * that draws a command loadable in a bare process: the Command Bar's projector reaches the canvas
 * and preview stack, and a Publish control cannot afford that.
 *
 * @docs studio/interface/commands
 */

import type { CommandRegistry } from "./registry";

/** One record, ready to draw as one control. */
export interface CommandControlView {
  id: string;
  /** The record's title, empty for an unknown record. */
  title: string;
  /** The title with the caller's state appended ("Push (1 ahead)"). */
  label: string;
  /** The tooltip: the label with why it is off, or with its chord. */
  hint: string;
  disabled: boolean;
  visible: boolean;
}

/**
 * Project the record under `id` onto one control.
 *
 * With no registry, or no record, the control is a disabled, invisible skeleton: a surface painted
 * a frame before the bootstrap published the registry shows nothing rather than guessing.
 *
 * @param suffix - State the caller owns, appended to the title (a count). Never part of the title.
 */
export function commandControl(
  registry: CommandRegistry | null,
  id: string,
  suffix = "",
): CommandControlView {
  const command = registry?.get(id);
  if (!registry || !command) {
    return { disabled: true, hint: "", id, label: "", title: "", visible: false };
  }
  const label = `${command.title}${suffix}`;
  const visible = registry.isVisible(id);
  const reason = registry.disabledReason(id);
  const chord = registry.keymap.formatBinding(id);
  let hint = label;
  if (reason) {
    hint = `${label} — requires ${reason}`;
  } else if (chord) {
    hint = `${label} (${chord})`;
  }
  return {
    disabled: !visible || !registry.isEnabled(id),
    hint,
    id,
    label,
    title: command.title,
    visible,
  };
}

/** The tooltip a control shows: the name with its chord, or with why it is off. */
export function commandTooltip(registry: CommandRegistry, id: string): string {
  return registry.get(id) ? commandControl(registry, id).hint : "";
}
