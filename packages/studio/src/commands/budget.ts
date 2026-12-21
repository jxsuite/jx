/**
 * Budget.ts — chrome is earned by frequency and capped by a build check.
 *
 * The chrome budget, studio-ui-guidelines.md §12.2: at most five commands may declare `menus:
 * ["commandbar/primary"]`, and at most four tabs per dock. `scripts/check-chrome-budget.ts` fails
 * CI otherwise, which is what turns "we should keep the toolbar small" from a code-review opinion
 * into a build error.
 *
 * The cap is not arbitrary. The toolbar once hid every label below a fixed breakpoint rather than
 * concede it was crowded, and an unlabelled icon is a control the user has to hover to identify; a
 * crowded bar now drops its words only when it measures that they do not fit, and gives up whole
 * commands to the Studio menu when even the icons do not (studio-ui-guidelines.md §12.2). A hard
 * number is what keeps the labelled bar fitting an ordinary window, and what makes "retire this
 * control, keep its name and its chord" the cheap option.
 *
 * The dock/tab sets used to be a flat declaration — written out by hand from the shell redesign's
 * region table, because `registerPanel()` did not exist. It does now, so the two `rail/*` rows are
 * a QUERY over `railDeclarations()` ({@link dockTabs}) and adding a ninth rail panel fails this
 * check without anyone remembering to update a list. The two rows that remain declared are the two
 * docks whose tab sets this module cannot see from a bare Bun process: the Inspector's three come
 * from `commands/defaults.ts`'s `INSPECTOR_STRIP` (a query in all but name), and the Bottom dock's
 * four are records in `panels/bottom-dock.ts`, which renders lit templates and therefore cannot be
 * imported here. `tests/bottom-dock.test.ts` asserts the declared row and the registered set are
 * the same four titles, so the copy cannot drift — the same bargain `tests/right-panel.test.ts`
 * strikes for the Inspector. Both become real queries the day `scripts/check-chrome-budget.ts`
 * joins them the way it already joins the rail.
 */

import { INSPECTOR_STRIP } from "./defaults";

/** The caps. Raising either one is a design decision, so it happens here, in one place. */
export const CHROME_BUDGET = {
  /** Commands allowed in the Command Bar's primary verb cluster. */
  commandbarPrimary: 5,
  /** Tabs allowed in any one dock (or rail group). */
  dockTabs: 4,
  /**
   * Verbs allowed in the block action bar's inline-format cluster.
   *
   * Eight, which is the whole vocabulary `data/elements-meta.json` declares — bold, italic,
   * underline, strikethrough, superscript, subscript, code, link. It is a cap and not a count: an
   * element offers the SUBSET its `$inlineActions` names, so the bar never draws eight, and a ninth
   * verb is a design decision that has to be made here rather than by appending to a data file.
   */
  blockbarFormat: 8,
  /**
   * Tools the assistant may be advertised in its richest state — the hand-registered rows of
   * `AI_TOOL_TIERS` plus every command record that declares `aiTool`.
   *
   * A prompt is chrome for a model: every tool costs attention, and issue 273's finding was that a
   * naive projection of every declaration would have taken the list from 22 to 67. Thirty is
   * headroom over today's 29 (18 hand + 11 projected), not a target. Asserted in
   * `tests/ai-command-tools.test.ts` rather than `scripts/check-chrome-budget.ts`, because the hand
   * table lives in `ai-system-prompt.ts`, which imports `../store.js` and is not bare-Bun loadable;
   * the number lives here either way, and raising it is a design decision.
   */
  assistantTools: 30,
} as const;

/** One tabbed region and what it currently hosts. */
export interface DockDeclaration {
  /** Region key. Rail groups count separately — they are separate placements. */
  dock: string;
  tabs: readonly string[];
}

/**
 * The tabbed regions that are still WRITTEN DOWN rather than observed.
 *
 * The Inspector's row is a query in all but name — `INSPECTOR_STRIP` is the strip `right-panel.ts`
 * renders (Page · Element · Assistant), so a fifth strip tab fails this check in the commit that
 * adds it. Element's Content · Style · Logic sub-switch lives inside a tab's body and is not
 * counted: it is three views of one target, not three places (`studio-ui-guidelines.md` §12.2). The
 * Bottom dock's row is the same shape: the four ids live in `shell.ts`'s `BOTTOM_TAB_IDS` (so
 * `view.setBottomTab`'s enum can be read in a bare Bun process) and the four RECORDS live in
 * `panels/bottom-dock.ts`. It inherited this cap before it existed, which is why Deploy folded into
 * Activity rather than becoming a fifth tab.
 *
 * The rail's two groups are NOT here. They come from `panels/panel-registry.ts`'s
 * `railDeclarations()` and are joined on by {@link dockTabs} — the registry is the single source of
 * what a panel is called and which group it sits in, and a duplicate list here was the last place
 * those could disagree.
 */
export const DECLARED_DOCK_TABS: readonly DockDeclaration[] = [
  { dock: "inspector", tabs: INSPECTOR_STRIP.map((tab) => tab.title) },
  { dock: "bottom", tabs: ["Problems", "Logic", "Activity"] },
];

/**
 * Every tabbed region: the declared ones plus the rail groups the panel registry observes.
 *
 * The rails arrive as an ARGUMENT rather than by import so this module keeps the property that lets
 * three CI checks load it in a bare Bun process — `panel-registry.ts` reaches the DOM, the shell
 * record and the workspace. `scripts/check-chrome-budget.ts` is the one place that joins them.
 *
 * @param rails - `railDeclarations()`, or `[]` where no registry has been populated.
 */
export function dockTabs(rails: readonly DockDeclaration[] = []): DockDeclaration[] {
  return [...DECLARED_DOCK_TABS, ...rails];
}

/** The subset of a command record the budget check reads. */
export interface BudgetableRecord {
  id: string;
  menus?: readonly string[] | undefined;
}

/** One exceeded cap. */
export interface BudgetViolation {
  /** What was counted: a placement key, or a dock key. */
  subject: string;
  count: number;
  limit: number;
  message: string;
}

/** Commands declaring the primary Command Bar cluster. */
export function primaryCommandIds(commands: readonly BudgetableRecord[]): string[] {
  return commands.flatMap((command) =>
    (command.menus ?? []).includes("commandbar/primary") ? [command.id] : [],
  );
}

/**
 * Check both caps.
 *
 * @param input.commands - Every registered command record.
 * @param input.docks - The shell's tabbed regions. Defaults to {@link dockTabs} with no rails.
 */
export function checkChromeBudget(input: {
  commands: readonly BudgetableRecord[];
  docks?: readonly DockDeclaration[];
}): BudgetViolation[] {
  const violations: BudgetViolation[] = [];
  const primary = primaryCommandIds(input.commands);
  if (primary.length > CHROME_BUDGET.commandbarPrimary) {
    violations.push({
      subject: "commandbar/primary",
      count: primary.length,
      limit: CHROME_BUDGET.commandbarPrimary,
      message:
        `${primary.length} commands declare menus:["commandbar/primary"], the cap is ` +
        `${CHROME_BUDGET.commandbarPrimary} — ${primary.join(", ")}. Retire one to ` +
        `"commandbar/overflow": it keeps its name, its chord and its palette row.`,
    });
  }
  const formatting = input.commands
    .filter((command) => (command.menus ?? []).includes("blockbar/format"))
    .map((command) => command.id);
  if (formatting.length > CHROME_BUDGET.blockbarFormat) {
    violations.push({
      subject: "blockbar/format",
      count: formatting.length,
      limit: CHROME_BUDGET.blockbarFormat,
      message:
        `${formatting.length} commands declare menus:["blockbar/format"], the cap is ` +
        `${CHROME_BUDGET.blockbarFormat} — ${formatting.join(", ")}. The cluster sits over a text ` +
        `range in a floating bar; a ninth verb belongs in the palette.`,
    });
  }
  for (const dock of input.docks ?? dockTabs()) {
    if (dock.tabs.length > CHROME_BUDGET.dockTabs) {
      violations.push({
        subject: dock.dock,
        count: dock.tabs.length,
        limit: CHROME_BUDGET.dockTabs,
        message:
          `dock "${dock.dock}" declares ${dock.tabs.length} tabs, the cap is ` +
          `${CHROME_BUDGET.dockTabs} — ${dock.tabs.join(", ")}. Fold two together or move one ` +
          `to another dock.`,
      });
    }
  }
  return violations;
}
