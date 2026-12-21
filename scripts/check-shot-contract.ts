/**
 * Check-shot-contract.ts — Lane 1 of the screenshot gate (scripts/screenshots/README.md).
 *
 * `docs:verify` does not verify screenshots. `scripts/docs/check-doc-refs.ts:209-231` asserts only
 * that a referenced image resolves into `docs/images/`, that its basename is a name the manifest
 * COULD produce, and `existsSync`. No CI job runs `bun run screenshots`. So a panel rename ships
 * wrong pictures under green CI, which is exactly how two shots stayed red on main for weeks.
 *
 * This check closes that half in seconds, with no browser: it reads `scripts/screenshots/
 * manifest.json` and the command projection, and fails NAMING BOTH SIDES OF THE BREAK —
 *
 *     manifest shot "properties-bar" step 3 names command "view.setActivity" with tab "head";
 *     the panel registry declares "page"
 *
 * — in the PR that caused it, so the renamer sees it rather than an archaeologist three weeks
 * later. It enforces the shot contract's two rules (scripts/screenshots/README.md):
 *
 * R1. A shot may name inputs the app accepts, never values the app derives. R2. The pipeline may
 * only ask the app to do sooner what the design already commits to.
 *
 * Rules, in the order they fire:
 *
 * 1. Every command step names a declared, scriptable command, and every seed step names a declared
 *    seed. The projection is the app's registry ∪
 *    {@link import("../packages/studio/src/services/automation").seedIds} ∪ the shrinking
 *    `AUTOMATION_COMMANDS` gap list.
 * 2. No command id matches `/\.toggle[A-Z]/` — the idempotence rule, studio.md §13.5. A toggle is a
 *    delta against unstated state, which is what silently inverted 18 steps when the assistant's
 *    default flipped. {@link TOGGLE_DEBT} is **empty**, so any toggle id is a hard error the first
 *    time it appears.
 * 3. `args` validate against the command's own `args` JSON Schema, where one is declared.
 * 4. No CSS or XPath selector anywhere in the manifest, and no hand-stamped (non-derived) region id
 *    beyond the committed count — the `ALLOWED_ORPHANS` idiom from
 *    `packages/studio/scripts/check-styles.ts`. The selector counters are all at **zero**.
 * 5. The `input`-step and `unstable` budgets (scripts/screenshots/README.md, "The gate"), same shape.
 * 6. `manifest.contract` matches {@link CONTRACT_VERSION}.
 *
 * **Quarantined shots are read past.** A shot carrying `status: {state: "quarantined"}` is one the
 * repo admits is broken; the runner skips it too, `docs:check` fails if a page still illustrates
 * itself with it, and its ids are checked again the moment the quarantine is lifted — which is the
 * moment someone is looking. Holding a disabled shot to the contract only means fixing it twice.
 *
 * The manifest is read in BOTH shapes: contract 0 (`actions`/`waitFor`/`regions`/`variants`, which
 * only the fixtures under `scripts/screenshots/fixtures/contract/` still use) and contract 1
 * (`steps`/`expect`/`capture`), so the fixtures that prove each rule need not be rewritten with
 * it.
 *
 * Run in the CI `checks` job: `bun scripts/check-shot-contract.ts` Against fixtures: `bun
 * scripts/check-shot-contract.ts --manifest <m.json> --commands <mod.ts>`
 */

import { isAbsolute, resolve } from "node:path";

import {
  isBoolean,
  isFunction,
  isJsonObject,
  isNonNullObject,
  isNumber,
  isString,
} from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";

import { CONTRACT_VERSION, DEFAULT_MANIFEST } from "./screenshots/lib/contract.ts";

/**
 * Paths in this file are repo-relative, resolved against the repo root rather than `cwd`.
 *
 * CI runs the check from the root; a test runs it from `packages/studio`. A path that means two
 * different things depending on where you stand is exactly the class of bug this file exists to
 * catch, so it does not have one.
 */
const REPO_ROOT = resolve(import.meta.dir, "..");

function fromRoot(path: string): string {
  return isAbsolute(path) ? path : resolve(REPO_ROOT, path);
}

// ─── The command projection ───────────────────────────────────────────────────
// The projection rule (studio.md §13.5) makes `__jxAutomation.run` a projection of the command
// Registry. It is not one yet: the registry (`commands/defaults.ts`) holds the records written in
// The new form, and the 39-entry `AUTOMATION_COMMANDS` table holds the ids the manifest actually
// Addresses. The projection is their union, registry first, so a record's `args` schema wins over
// The shim's. When `AUTOMATION_COMMANDS` is deleted, one entry leaves DEFAULT_COMMAND_SOURCES and
// Nothing else here changes.

/** One command as this check sees it — the three fields a manifest step can break against. */
export interface CommandRecord {
  id: string;
  /** JSON Schema for `run`'s args, when the record declares one. */
  args?: ArgsSchema;
  /** `false` once a record opts out of the `run()` projection. */
  scriptable: boolean;
  /** Module that declared it, so a failure says where to look. */
  source: string;
}

export type CommandTable = ReadonlyMap<string, CommandRecord>;

export const DEFAULT_COMMAND_SOURCES = [
  "packages/studio/src/commands/app-commands.ts",
  "packages/studio/src/services/automation.ts",
] as const;

/**
 * The runner and this checker read one manifest file at one contract version, so both constants
 * live in the constants-only `screenshots/lib/contract.ts`. Re-exported because the Studio suite
 * imports them from here.
 */
export { CONTRACT_VERSION, DEFAULT_MANIFEST } from "./screenshots/lib/contract.ts";

// ─── Committed budgets ────────────────────────────────────────────────────────

/**
 * The budgets scripts/screenshots/README.md caps ("The gate"), committed at what the CONVERTED
 * manifest holds.
 *
 * The check fails when a count goes UP — that is the whole contract. When a count goes down the run
 * prints a ratchet line naming the new value; lowering the committed number is then a one-line
 * edit, and raising one needs the same written justification as lowering a coverage threshold
 * (AGENTS.md).
 *
 * - `selectorActions` `click`/`hover`/`type`/`canvasClick`/`dispatchDragOver` with a selector. **0**
 *   — the contract has no verb that takes one.
 * - `waitForSelectors` `waitFor: {type: "selector"}` steps. **0** — all 43 became `expect`.
 * - `regionSelectors` region captures addressed by CSS instead of a region id. **0**.
 * - `clipSelectors` `clip: {selector}`. **0** — `of: "viewport"` names the camera's own frame.
 * - `argSelectors` a puppeteer handler prefix (`xpath/`, `pierce/`) inside a step's `args`. Always
 *   zero, and landing it at zero is what keeps it zero.
 * - `inputSteps` raw input: keystrokes, typing, caret placement, synthetic drags. The contract's
 *   migration aimed for ≤6. It lands at **14**, and the gap was almost entirely the two ids that
 *   had no command record (`element.insertData`, `media.browse`) plus `tab-strip-shot`, which types
 *   into a real editor because the dirty flag is EARNED, not asserted. Both records have landed
 *   (`insert.data`, `media.browse`); each of their shots still types, because its subject is the
 *   control the step presses rather than the state the record names.
 *
 *   **14 → 13 when "resolving with" became a popover.** `counter-test-prop` typed into
 *   `pane.primary/prop:count`, which a popover puts behind a gesture — so the value got a record
 *   (`canvas.setTestProp`, folded since into `canvas.setStateValue`) and the shot names it. The
 *   change that could have cost a step paid one back, because the fields moving out of reach is
 *   exactly what forced the capability to be named.
 *
 *   **19 → 14 when Project Settings became a document** (studio.md §17.1), the ratchet moving the way
 *   it is meant to: `settings.selectEntry` was the five of them, and it did not become a record of
 *   its own — `settings.open` grew an `entry` argument, because a map-layout section's entry is a KEY
 *   in that section and naming it is naming state. Not one `settings.open {section}` step changed.
 *
 *   **18 → 19 when a quarantined shot came back, and it is the one direction this file says a number
 *   may not move**, so here is the justification the rule asks for. A quarantined shot's steps are
 *   not counted (they are read past, below), so `block-action-bar-shot` being broken since ff4269a6
 *   is what took this to 18 — the count fell because a shot STOPPED WORKING. What broke it was then
 *   fixed (`probe.revealPath` was inert on the Edit surface: it panned `view.panY`, which only
 *   reaches the screen through a panzoom transform Edit does not render), and lifting the quarantine
 *   hands its one `caret` step back. No step was added, and the number of shots the app can actually
 *   be driven through went up. This is the only way this budget may rise: a step returning from
 *   quarantine, named.
 *
 *   **13 → 14, and it is the same way and the same reason.** `slash-menu-shot` came back from
 *   quarantine, handing its one `caret` step back. It went in because a synthetic "/" opened nothing,
 *   and the diagnosis in its `status` was too kind to the app: the menu had NO working trigger at
 *   all, in a browser or out of one. `editor/inline-edit.ts` recognised the keystroke in a listener
 *   bound to the BLOCK, while the editing host is the canvas container — so the listener never fired,
 *   for anyone. The gesture is fixed at the host, and the shot's two `type` steps became ONE command
 *   step (`insert.openSlashMenu`), which is the conversion this file exists to ask for: the step now
 *   names an input the app accepts by name. Net input steps for the shot: three to one. The budget
 *   rises by the one `caret` step quarantine was hiding.
 * - `nonDerivedRegions` DISTINCT region ids no registry stamps for free — the hand-stamped leaves the
 *   README's "The gate" budgets for (`pane.primary/publish/commit`, `navigator/statements`, the
 *   settings entry rows…). Contract 0 counted 17 CSS selectors here.
 *
 *   **11 → 10 when "resolving with" became a popover**, and `pane.primary/prop:count` is the one that
 *   left: a test value is set by a command now (`canvas.setStateValue`), so no shot addresses the
 *   field.
 *
 *   **12 → 11 with the second pane**, and the media-picker's browse button is the one that left. It
 *   was hand-stamped `inspector/field:<prop>/browse`, and the stamp was a claim about location the
 *   picker cannot make: the Document Header card drew the same control inside every pane's STAGE, so
 *   with two panes the id resolved to two elements and `resolveRegion` answered with the side pane's
 *   — an `inspector/…` id on a control that is not in the Inspector. `ui/regions.ts` derives it now,
 *   scoped to the one Inspector, and the number falls the way this file says a number should: because
 *   a hand-stamp became unnecessary.
 *
 *   **10 → 11 with the Styles workspace's Variables view**, and `pane.primary/variables` is the one
 *   that arrived. `css-variables-shot` photographs that view, and the only derived id it could
 *   otherwise expect is `pane.primary`, which exists whatever the pane shows: a `styles.open` that
 *   landed on Elements, or a view that never mounted, would pass and photograph the wrong surface for
 *   `studio/design/tokens`. The view stamps its root through `paneRegion()`, as
 *   `pane.primary/media-library` does, and the id is counted for the same reason it is: a view
 *   authors it, no registry does.
 *
 *   **11 → 10 when Edit stopped drawing the Document Header card** (studio.md §4.2), and
 *   `pane.primary/frontmatter` is the one that left: the card it named is gone, the document's
 *   settings are the Inspector's Page tab, and `document-panel-shot` photographs that tab through the
 *   derived `inspector/tab:page`.
 *
 *   **10 → 11 when Project Settings became a workspace** (studio.md §17.1, §22.9), and
 *   `pane.primary/settings` is the one that arrived. Six shots expect or crop Settings, and while it
 *   was a dialog its id was `overlay.dialog:settings`, which the layer slot derives. Its home now
 *   stands in a pane's stage and stamps its root through `paneRegion()`, as `pane.primary/publish`
 *   and `pane.primary/media-library` do, so it is counted for the reason they are: a home authors it,
 *   no registry does. Its entry rows and editor (`…/settings/entry:<key>`, `…/settings/editor`) were
 *   hand-stamped leaves under either name and moved without changing the count.
 * - `unstable` `{reason, until}` escape hatches. **2** after Project Settings became a document and
 *   retired the five `settings.selectEntry` steps. **2 → 1 when `media.browse` landed as a
 *   record**: `media-picker-shot`'s hatch existed only because the id had none, and its step stays
 *   an ordinary budgeted input because the shot's subject is the compact browser the field's own
 *   Browse control opens. What is left is `blog-insert-data`'s, whose id has since LANDED
 *   (`insert.data`) and whose step survives because the shot's subject is the merge-tag LIST, a
 *   control — a docs decision, not a registry gap. See {@link REMEDY}.
 */
export const CONTRACT_BUDGET = {
  selectorActions: 0,
  waitForSelectors: 0,
  regionSelectors: 0,
  clipSelectors: 0,
  argSelectors: 0,
  inputSteps: 14,
  nonDerivedRegions: 11,
  unstable: 1,
} as const;

export type BudgetKey = keyof typeof CONTRACT_BUDGET;
export type ContractCounts = Record<BudgetKey, number>;

/* SAFETY: `Object.keys` of a const object literal whose keys are all own, non-numeric strings
 * returns exactly its declared keys, in declaration order, which is every `BudgetKey`. */
const BUDGET_KEYS = Object.keys(CONTRACT_BUDGET) as BudgetKey[];

/**
 * The toggle ids the manifest still names, and how many steps name each. **Empty, and staying so.**
 *
 * The idempotence rule (studio.md §13.5) requires zero: a toggle cannot say which state it ends in,
 * so six screenshots taken through one photographed whichever way the default happened to point
 * that week. The manifest conversion replaced all ten steps with the state each was reaching for —
 * six `canvas.setMode` steps (`edit` now that Preview is gone), `inspector.setSection {section:
 * "__element", open: true}` ×3, and the one `view.toggleActivity {tab: "layers"}` in
 * `block-action-bar-shot`, which was not switching panel at all: it was COLLAPSING the dock, and
 * now says `view.setNavigator {open: false}`.
 *
 * With the list empty, any toggle id is a hard error the first time it appears. Re-opening it is a
 * deliberate act in a PR that argues for it, the same bar as raising a budget.
 */
export const TOGGLE_DEBT: Readonly<Record<string, number>> = {};

/**
 * Region ids the app stamps for free, per the region grammar `<surface>[.<instance>][/<part>]`
 * (scripts/screenshots/README.md, "The region grammar").
 *
 * Anything else is hand-stamped and counts against `nonDerivedRegions`. A CSS selector never
 * matches any of these, which is what makes the contract-1 manifest count 16/16 non-derived today
 * and what made the manifest conversion visible as the number falling.
 */
export const DERIVED_REGION_PATTERNS: readonly RegExp[] = [
  // Bare surfaces and instances.
  /^(?:rail|navigator|inspector|commandbar|statusbar|overlay|dock\.bottom)$/,
  /^pane(?:\.(?:primary|secondary))?$/,
  /^overlay\.(?:palette|dialog|menu|toasts)$/,
  // Stamped by the panel host from `registerPanel()`.
  /^navigator\/panel:[a-z][\w-]*$/,
  // Stamped by the inspector's tab record and by `ui/field-row.ts:50`'s `data-prop`.
  /^inspector\/tab:[a-z][\w-]*$/,
  /^inspector\/field:[\w$.-]+$/,
  /* The Browse control of an Inspector field. It WAS hand-stamped — `ui/media-picker.ts` wrote
     `inspector/field:${prop}/browse` onto the button — and that stamp was a claim about location
     the picker was in no position to make: the same control was drawn by the Document Header card
     (since removed), inside each PANE's stage, where two panes made the id resolve to two elements
     and neither of them was in the Inspector. `ui/regions.ts` derives it now, by finding `.media-picker-browse`
     inside the Inspector's own `[data-prop]` row, so it is one of the ids nobody authors. */
  /^inspector\/field:[\w$.-]+\/browse$/,
  // The status bar's field regions (`packages/studio/src/surfaces/statusbar.ts`).
  /^statusbar\/(?:project|document|selection|zoom)$/,
  // The pane's own tab strip — names the pane, not `#tab-strip`.
  /^pane(?:\.(?:primary|secondary))?\/tabs$/,
  // `ui/layers.ts:550` already keys `_namedSlots` as `${layer}:${id}`.
  /^overlay\.[a-z][a-z\d]*:[\w-]+$/,
];

/** Puppeteer selector-handler prefixes — unambiguous evidence of a selector in a value. */
const HANDLER_PREFIXES = ["xpath/", "pierce/", "aria/", "text/"];

/** Contract-1 action kinds that are raw input rather than a named state transition. */
const INPUT_ACTIONS = new Set([
  "canvasClick",
  "canvasKey",
  "canvasType",
  "click",
  "dispatchDragOver",
  "hover",
  "type",
]);

/** A contract-1 verb: the command id it stands for, and the argument its `value` field carries. */
interface LegacyVerb {
  id: string;
  valueAs?: string;
}

/**
 * Contract-1 bespoke verbs, read as the command step each one already is.
 *
 * This is the manifest conversion's own table, applied at READ time rather than waiting for the
 * conversion to apply it at edit time — and it is what makes the gate's promise true today: a panel
 * rename fails Lane 1 (scripts/screenshots/README.md, "The gate") on exactly the four `setActivity`
 * steps that name `blocks`, `imports` and `head`, in the renaming PR, naming both ids. Without it
 * the check would see 58 of the manifest's 400 actions and the 46 `setActivity` steps would rename
 * silently.
 *
 * `valueAs` names the argument the verb's single `value` field carries; verbs without it pass their
 * own named fields through (`openSettings {section}`, `editFunction {path, eventKey}`). When the
 * conversion rewrites the manifest into `cmd:` steps, this table is deleted and nothing else
 * moves.
 */
const LEGACY_ACTIONS: ReadonlyMap<string, LegacyVerb> = new Map([
  ["editDef", { id: "formula.editDef" }],
  ["editFunction", { id: "formula.editEvent" }],
  ["openDataGrid", { id: "data.openGrid" }],
  ["openNewProject", { id: "project.new" }],
  ["openQuickSearch", { id: "search.openPalette" }],
  ["openSettings", { id: "settings.open" }],
  ["seedAssistant", { id: "seed.assistant" }],
  ["seedCollab", { id: "seed.collab" }],
  ["seedPublish", { id: "seed.publish" }],
  ["select", { id: "selection.set" }],
  ["setActivity", { id: "view.setActivity", valueAs: "tab" }],
  ["setCanvasMode", { id: "canvas.setMode", valueAs: "mode" }],
  ["setRightTab", { id: "view.setRightTab", valueAs: "tab" }],
  ["setStatus", { id: "view.setStatus", valueAs: "text" }],
  ["setTheme", { id: "view.setTheme", valueAs: "color" }],
  ["setZoom", { id: "canvas.setZoom", valueAs: "zoom" }],
  ["showWelcome", { id: "project.showWelcome" }],
]);

// ─── Pure rules ───────────────────────────────────────────────────────────────

/** `view.toggleAssistant` names a delta; `view.setAssistant` names a state (studio.md §13.5). */
export function isToggleId(id: string): boolean {
  return /\.toggle[A-Z]/.test(id);
}

/** The idempotent id a toggle should have become — printed so the fix is in the error. */
export function setterFor(id: string): string {
  return id.replace(/\.toggle([A-Z])/, (_match, initial: string) => `.set${initial}`);
}

/** True when a registry stamps this region id without anyone authoring it. */
export function isDerivedRegionId(id: string): boolean {
  return DERIVED_REGION_PATTERNS.some((pattern) => pattern.test(id));
}

/** True when a string is a CSS or XPath selector rather than a region id or a document path. */
export function looksLikeSelector(value: string): boolean {
  return HANDLER_PREFIXES.some((prefix) => value.startsWith(prefix));
}

/** Classic Levenshtein — small, and only ever run over ~40 ids on the failure path. */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_unused, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min(current[j - 1]! + 1, previous[j]! + 1, substitution);
    }
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * The declared id a stale one most plausibly renamed into, or `undefined`.
 *
 * Same-namespace candidates are preferred, because `project.browse → library.open` is a rename
 * nobody can spell-check and `view.setActivty → view.setActivity` is one nobody should have to.
 */
export function nearestId(id: string, known: Iterable<string>): string | undefined {
  const namespace = id.slice(0, Math.max(0, id.indexOf(".") + 1));
  let best: string | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidate of known) {
    const distance = editDistance(id, candidate);
    const score = candidate.startsWith(namespace) ? distance - 0.5 : distance;
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best !== undefined && bestScore <= Math.max(3, id.length / 3) ? best : undefined;
}

/** How many sibling ids a failure lists before it stops being help and starts being a wall. */
const MAX_SIBLINGS = 8;

/**
 * The other side of the break, for an id nothing declares.
 *
 * A typo has a near neighbour and gets named one. A RENAME usually does not — `view.setActivity →
 * view.showPanel` is 9 edits apart — so the fallback lists what the namespace does declare, which
 * is where the new name is. Naming neither side is what sends people digging through git log.
 */
export function suggestFor(id: string, known: Iterable<string>): string {
  // Materialised once: `known` is usually `Map.keys()`, and reading it twice reads it empty.
  const ids = [...known];
  const nearest = nearestId(id, ids);
  if (nearest !== undefined) {
    return ` — nearest declared id is "${nearest}"`;
  }
  const namespace = id.slice(0, Math.max(0, id.indexOf(".") + 1));
  const siblings = namespace
    ? ids.filter((candidate) => candidate.startsWith(namespace)).toSorted()
    : [];
  if (siblings.length === 0) {
    return "";
  }
  const shown = siblings
    .slice(0, MAX_SIBLINGS)
    .map((sibling) => `"${sibling}"`)
    .join(" | ");
  const more = siblings.length > MAX_SIBLINGS ? `, +${siblings.length - MAX_SIBLINGS} more` : "";
  return ` — "${namespace}" declares ${shown}${more}`;
}

/** A JSON Schema keyword subset — everything a command's `args` schema realistically declares. */
export interface ArgsSchema {
  type?: string | readonly string[];
  properties?: Record<string, ArgsSchema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  enum?: readonly JsonValue[];
  const?: JsonValue;
  oneOf?: readonly ArgsSchema[];
  items?: ArgsSchema;
  minimum?: number;
  maximum?: number;
  /**
   * Non-standard, and the reason Lane 1's error string reads the way it does: the registry that
   * owns the value space, so the failure says "the panel registry declares" rather than "the schema
   * declares". JSON Schema ignores unknown keywords, so this costs nothing at runtime.
   */
  declaredBy?: string;
}

/** The JSON Schema `type` name of a JSON value: `array` and `null` are their own types. */
function jsonTypeOf(value: JsonValue): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  if (isString(value)) {
    return "string";
  }
  if (isNumber(value)) {
    return "number";
  }
  return isBoolean(value) ? "boolean" : "object";
}

function show(value: JsonValue): string {
  return isString(value) ? `"${value}"` : JSON.stringify(value);
}

function typeMatches(expected: string | readonly string[], value: JsonValue): boolean {
  /* JSON Schema's `type` may be a UNION, and two shipped commands declare one — `canvas.setBreakpoint`'s
     `media` is `["string", "null"]` and `canvas.setStateValue`'s `value` is the whole JSON ladder. This
     compared an array to a string, so any union type failed every value; no shot named one of those
     commands, so the check was wrong in a way nothing could observe. Reading the union is not a
     loosening — an arg still has to match one of the types the app declares. */
  if (Array.isArray(expected)) {
    return expected.some((option) => typeMatches(option, value));
  }
  if (expected === "integer") {
    return isNumber(value) && Number.isInteger(value);
  }
  return jsonTypeOf(value) === expected;
}

/** The interval a bounded property declares, as the fragment prints it. */
function boundsOf(property: ArgsSchema): string {
  if (property.minimum !== undefined && property.maximum !== undefined) {
    return `a number from ${property.minimum} to ${property.maximum}`;
  }
  return property.minimum === undefined
    ? `a number of at most ${property.maximum}`
    : `a number of at least ${property.minimum}`;
}

/** One `oneOf` branch, as the fragment lists it when no branch admits the value. */
function describeBranch(branch: ArgsSchema): string {
  if (branch.enum) {
    return branch.enum.map((option) => show(option)).join(" | ");
  }
  if (branch.const !== undefined) {
    return show(branch.const);
  }
  if (branch.type === undefined) {
    return "anything";
  }
  return Array.isArray(branch.type) ? branch.type.join(",") : String(branch.type);
}

/**
 * One property against one value: the fragment naming what disagrees, or nothing.
 *
 * The rules are the RUNTIME's, row for row — `coerceArgs` in `packages/studio/src/commands/
 * command-args.ts` dispatches each declared property to a typed reader, and a manifest step that
 * passes here has to pass there by construction, or the `checks` job is green for a capture that
 * will refuse. Three of its refusals were missing from here (issue 333): `stringArg` refuses the
 * empty string, `boundedNumberArg` refuses a number outside `minimum`..`maximum`, and a `oneOf` is
 * read by the first branch that admits the value's type — and a fourth the parity sweep in
 * `packages/studio/tests/shot-contract-args.test.ts` found on the way: `pathArg` refuses an array
 * whose elements are not what `items` declares. Each is checked below, after the type, const and
 * enum rows that were already here, and in the runtime's order.
 */
function propertyIssue(
  property: ArgsSchema,
  key: string,
  value: JsonValue,
  source: string,
): string | undefined {
  if (property.type !== undefined && !typeMatches(property.type, value)) {
    return `with ${key} ${show(value)} (${jsonTypeOf(value)}); ${source} declares ${property.type}`;
  }
  if (property.const !== undefined) {
    /* `coercionRowOf`'s `const` row decides alone, so a satisfied const is the whole answer: the
       rules below do not get to refuse a `{ type: "string", const: "" }` the runtime admits. */
    return value === property.const
      ? undefined
      : `with ${key} ${show(value)}; ${source} declares ${show(property.const)}`;
  }
  if (property.enum) {
    if (property.enum.includes(value)) {
      return undefined;
    }
    const allowed = property.enum.map((option) => show(option)).join(" | ");
    return `with ${key} ${show(value)}; ${source} declares ${allowed}`;
  }
  if (Array.isArray(property.oneOf)) {
    return oneOfIssue(property.oneOf, key, value, source);
  }
  /* `pathArg`'s rule, and `pathListArg`'s through the recursion: every element is held to `items`.
     The runtime refuses a bare path handed where a list of paths was declared by naming the entry,
     and a `[["children", 0]]` handed to `selection.set` the same way; a static check that stopped
     at "it is an array" admitted both. */
  if (Array.isArray(value) && property.items !== undefined) {
    const { items } = property;
    for (const [i, element] of value.entries()) {
      const nested = propertyIssue(items, `${key}[${i}]`, element, source);
      if (nested !== undefined) {
        return nested;
      }
    }
  }
  /* `stringArg`'s rule, for the bare `type: "string"` row only: a union such as `["string", "null"]`
     is read by `typedArg`, which admits "" as a string. An enum or a const above has already
     returned, whichever way it decided. */
  if (property.type === "string" && value === "") {
    return `with ${key} ""; ${source} declares a non-empty string`;
  }
  if (
    isNumber(value) &&
    ((property.minimum !== undefined && value < property.minimum) ||
      (property.maximum !== undefined && value > property.maximum))
  ) {
    return `with ${key} ${value}; ${source} declares ${boundsOf(property)}`;
  }
  return undefined;
}

/**
 * `oneOf`, by the runtime's rule: a branch is tried only when it admits the value's JSON type (a
 * branch with no `type` admits everything), the first admitting branch that accepts wins, and a
 * value exactly one branch refused reads THAT branch's fragment — `canvas.setFit { fit: 10 }` reads
 * the range, not the list of shapes. Only a value no branch could take is answered with the list.
 */
function oneOfIssue(
  branches: readonly ArgsSchema[],
  key: string,
  value: JsonValue,
  source: string,
): string | undefined {
  const refusals: string[] = [];
  for (const branch of branches) {
    if (branch.type !== undefined && !typeMatches(branch.type, value)) {
      continue;
    }
    const issue = propertyIssue(branch, key, value, branch.declaredBy ?? source);
    if (issue === undefined) {
      return undefined;
    }
    refusals.push(issue);
  }
  if (refusals.length === 1) {
    return refusals[0];
  }
  const alternatives = branches.map((branch) => describeBranch(branch)).join(" | ");
  return `with ${key} ${show(value)} (${jsonTypeOf(value)}); ${source} declares ${alternatives}`;
}

/**
 * Validate one step's `args` against a command's schema, returning message FRAGMENTS.
 *
 * Fragments, not sentences: the caller prefixes `manifest shot "x" step n names command "id" `, so
 * every failure in this file reads as one sentence naming both sides of the break.
 */
export function validateArgs(spec: ArgsSchema, args: JsonObject): string[] {
  const properties = spec.properties ?? {};
  const issues: string[] = [];
  for (const key of spec.required ?? []) {
    if (!(key in args)) {
      issues.push(`with no "${key}"; its args schema requires one`);
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const property = properties[key];
    if (!property) {
      if (spec.additionalProperties === false) {
        const declared = Object.keys(properties)
          .map((name) => `"${name}"`)
          .join(" | ");
        issues.push(
          `with unknown argument "${key}"; its args schema declares ${declared || "none"}`,
        );
      }
      continue;
    }
    const issue = propertyIssue(property, key, value, property.declaredBy ?? "its args schema");
    if (issue !== undefined) {
      issues.push(issue);
    }
  }
  return issues;
}

// ─── Manifest traversal ───────────────────────────────────────────────────────
// Deliberately shape-tolerant: it reads contract 1 (`actions`/`waitFor`/`regions`/`variants`) and
// Contract 2 (`steps`/`expect`/`capture`) in one pass, so the manifest conversion shows up as the
// Budgets falling rather than as a rewrite of this file.

interface CommandStep {
  /** `manifest shot "tab-strip-shot" step 12`, or `… variant "cleanup" step 3`. */
  at: string;
  id: string;
  args: JsonObject;
}

interface Sighting {
  at: string;
  value: string;
}

interface ManifestFacts {
  shots: number;
  /** Shots carrying `status: {state: "quarantined"}` — read past, and reported rather than hidden. */
  quarantined: string[];
  commandSteps: CommandStep[];
  seedSteps: CommandStep[];
  regionIds: Sighting[];
  counts: ContractCounts;
  contract: number;
}

/** The plain objects in a manifest list; anything else, list or entry, reads as nothing. */
function records(value: JsonValue | undefined): JsonObject[] {
  return Array.isArray(value) ? value.filter((entry) => isJsonObject(entry)) : [];
}

function asArgs(value: JsonValue | undefined): JsonObject {
  return isJsonObject(value) ? value : {};
}

/** A contract-1 action's own fields, read as the command args the manifest conversion writes. */
function legacyArgs(verb: LegacyVerb, action: JsonObject): JsonObject {
  if (verb.valueAs) {
    // A key parsed from JSON always holds a value, so presence is "not undefined".
    const { value } = action;
    return value === undefined ? {} : { [verb.valueAs]: value };
  }
  const { do: _verb, ...rest } = action;
  return rest;
}

/** Read every fact the rules need out of a parsed manifest, in one traversal. */
export function readManifest(raw: JsonValue): ManifestFacts {
  const root = asArgs(raw);
  const counts: ContractCounts = {
    selectorActions: 0,
    waitForSelectors: 0,
    regionSelectors: 0,
    clipSelectors: 0,
    argSelectors: 0,
    inputSteps: 0,
    nonDerivedRegions: 0,
    unstable: 0,
  };
  const facts: ManifestFacts = {
    shots: 0,
    quarantined: [],
    commandSteps: [],
    seedSteps: [],
    regionIds: [],
    counts,
    contract: isNumber(root.contract) ? root.contract : 1,
  };
  const distinctRegions = new Set<string>();

  const countArgSelectors = (args: JsonObject) => {
    for (const value of Object.values(args)) {
      if (isString(value) && looksLikeSelector(value)) {
        counts.argSelectors += 1;
      }
    }
  };
  const countUnstable = (entry: JsonObject) => {
    if (entry.unstable !== undefined) {
      counts.unstable += 1;
    }
  };
  const takeRegion = (at: string, id: JsonValue | undefined) => {
    if (!isString(id) || !id) {
      return;
    }
    facts.regionIds.push({ at, value: id });
    if (!distinctRegions.has(id)) {
      distinctRegions.add(id);
      if (!isDerivedRegionId(id)) {
        counts.nonDerivedRegions += 1;
      }
    }
  };
  const takeClip = (at: string, clip: JsonValue | undefined) => {
    if (isJsonObject(clip) && isString(clip.selector)) {
      counts.clipSelectors += 1;
      takeRegion(at, clip.selector);
    }
  };
  // `waitFor` selectors are counted, not addressed: the manifest conversion turned all 43 into
  // `expect` entries, so nothing here ever needs to name the step that held one.
  const takeWaits = (waits: JsonValue | undefined) => {
    for (const wait of records(waits)) {
      if (wait.type === "selector") {
        counts.waitForSelectors += 1;
      }
    }
  };
  const takeSteps = (label: string, steps: JsonValue | undefined) => {
    for (const [index, step] of records(steps).entries()) {
      const at = `${label} step ${index + 1}`;
      countUnstable(step);
      const args = asArgs(step.args);
      countArgSelectors(args);
      const kind = isString(step.do) ? step.do : "";
      if (isString(step.selector)) {
        counts.selectorActions += 1;
      }
      if (INPUT_ACTIONS.has(kind) || step.input !== undefined) {
        counts.inputSteps += 1;
        // An `input` step addresses its target by region id, so it is exactly as much of a
        // Hand-stamped-region commitment as a capture is — and the three ids that only ever appear
        // On a gesture (`pane.primary/prop:count`, `…/insertData`, `inspector/field:src/browse`)
        // Would otherwise be invisible to the budget that exists to hold that number down.
        takeRegion(at, step.region);
      }
      const commandId = kind === "run" ? step.id : step.cmd;
      const legacy = LEGACY_ACTIONS.get(kind);
      if (isString(commandId)) {
        facts.commandSteps.push({ at, args, id: commandId });
      } else if (legacy) {
        facts.commandSteps.push({ at, args: legacyArgs(legacy, step), id: legacy.id });
      }
      if (isString(step.seed)) {
        facts.seedSteps.push({ at, args, id: step.seed });
      }
    }
  };

  takeWaits(isJsonObject(root.defaults) ? root.defaults.waitFor : undefined);
  takeClip("manifest defaults", isJsonObject(root.defaults) ? root.defaults.clip : undefined);

  for (const [index, shot] of records(root.shots).entries()) {
    facts.shots += 1;
    const name = isString(shot.name) ? shot.name : `#${index + 1}`;
    const label = `manifest shot "${name}"`;
    // A quarantined shot is one the repo ADMITS is broken (scripts/screenshots/README.md,
    // "Authoring notes"). The runner skips it, `docs:check` fails if a page still illustrates itself
    // With it, and holding a disabled shot to the contract would only mean the fix has to be made
    // Twice. Its ids are checked again the moment the quarantine is lifted, which is the point at
    // Which someone is looking.
    if (isJsonObject(shot.status) && shot.status.state === "quarantined") {
      facts.quarantined.push(name);
      continue;
    }
    countUnstable(shot);
    takeSteps(label, shot.actions);
    takeSteps(label, shot.steps);
    takeWaits(shot.waitFor);
    takeClip(label, shot.clip);
    for (const region of records(shot.regions)) {
      if (isString(region.selector)) {
        counts.regionSelectors += 1;
        takeRegion(label, region.selector);
      }
    }
    for (const capture of records(shot.capture)) {
      countUnstable(capture);
      takeRegion(label, capture.of);
    }
    for (const assertion of records(shot.expect)) {
      takeRegion(label, assertion.region);
    }
    for (const variant of records(shot.variants)) {
      const suffix = isString(variant.suffix) ? variant.suffix : "?";
      const variantLabel = `${label} variant "${suffix}"`;
      takeSteps(variantLabel, variant.actions);
      takeWaits(variant.waitFor);
    }
  }
  return facts;
}

// ─── The check ────────────────────────────────────────────────────────────────

export interface ContractResult {
  violations: string[];
  /** Names of the shots read past because they are quarantined. */
  quarantined: string[];
  /** `budget` lines for counters now BELOW their committed value — the ratchet, spelled out. */
  ratchets: string[];
  counts: ContractCounts;
  shots: number;
  commandSteps: number;
  commandIds: number;
  toggleSteps: number;
}

export interface ContractInput {
  manifest: JsonValue;
  commands: CommandTable;
  budget?: Readonly<ContractCounts>;
  toggleDebt?: Readonly<Record<string, number>>;
}

export function checkShotContract(input: ContractInput): ContractResult {
  const { commands, manifest } = input;
  const budget = input.budget ?? CONTRACT_BUDGET;
  const toggleDebt = input.toggleDebt ?? TOGGLE_DEBT;
  const facts = readManifest(manifest);
  const violations: string[] = [];
  const seenIds = new Set<string>();
  const toggleSeen = new Map<string, number>();

  if (facts.contract !== CONTRACT_VERSION) {
    violations.push(
      `manifest declares contract ${facts.contract}; ` +
        `scripts/check-shot-contract.ts implements ${CONTRACT_VERSION}`,
    );
  }

  for (const step of facts.commandSteps) {
    seenIds.add(step.id);
    const head = `${step.at} names command "${step.id}"`;
    if (isToggleId(step.id)) {
      toggleSeen.set(step.id, (toggleSeen.get(step.id) ?? 0) + 1);
      if (!(step.id in toggleDebt)) {
        violations.push(
          `${head}; a toggle names a delta against unstated state (the idempotence rule, studio.md §13.5) — ` +
            `declare "${setterFor(step.id)}" and name the value the step ends in`,
        );
        // A new toggle is usually also an unknown id. Reporting both buries the actionable one.
        continue;
      }
    }
    const record = commands.get(step.id);
    if (!record) {
      violations.push(
        `${head}; no command registry declares it${suggestFor(step.id, commands.keys())}`,
      );
      continue;
    }
    if (!record.scriptable) {
      violations.push(`${head}; ${record.source} declares it unscriptable`);
      continue;
    }
    if (record.args) {
      for (const issue of validateArgs(record.args, step.args)) {
        violations.push(`${head} ${issue}`);
      }
    }
  }

  for (const step of facts.seedSteps) {
    const id = step.id.startsWith("seed.") ? step.id : `seed.${step.id}`;
    if (!commands.has(id)) {
      violations.push(`${step.at} seeds "${step.id}"; no seed registry declares "${id}"`);
    }
  }

  for (const [id, allowed] of Object.entries(toggleDebt)) {
    const actual = toggleSeen.get(id) ?? 0;
    if (actual > allowed) {
      violations.push(
        `manifest names "${id}" in ${actual} step(s); the committed toggle debt is ${allowed} ` +
          `and may only shrink — replace it with "${setterFor(id)}"`,
      );
    }
  }

  const ratchets: string[] = [];
  // Canonical order, so a violation list reads the same whoever supplied the budget.
  for (const key of BUDGET_KEYS) {
    const actual = facts.counts[key];
    const allowed = budget[key];
    if (actual > allowed) {
      violations.push(
        `manifest holds ${actual} ${key} (committed budget ${allowed}); the budget is a ratchet ` +
          `and may only fall — see CONTRACT_BUDGET in scripts/check-shot-contract.ts`,
      );
    } else if (actual < allowed) {
      ratchets.push(`${key} is now ${actual} (committed ${allowed}) — lower it`);
    }
  }
  const toggleSteps = [...toggleSeen.values()].reduce((sum, n) => sum + n, 0);
  for (const [id, allowed] of Object.entries(toggleDebt)) {
    const actual = toggleSeen.get(id) ?? 0;
    if (actual < allowed) {
      ratchets.push(`toggle debt "${id}" is now ${actual} (committed ${allowed}) — lower it`);
    }
  }

  return {
    commandIds: seenIds.size,
    commandSteps: facts.commandSteps.length,
    counts: facts.counts,
    quarantined: facts.quarantined,
    ratchets,
    shots: facts.shots,
    toggleSteps,
    violations,
  };
}

/** The paragraph printed under a failure — what to do, not just what broke. */
export const REMEDY =
  "A manifest step names an INPUT the app accepts; it may never name a value the app derives " +
  "(scripts/screenshots/README.md, R1). Fix the step, not the check: rename the id, correct the args, or " +
  "delete the shot. Raising a number in CONTRACT_BUDGET or TOGGLE_DEBT needs the same written " +
  "justification as lowering a coverage threshold — those counts are the migration's scoreboard.";

export function formatSummary(result: ContractResult): string {
  const budgetLine = BUDGET_KEYS.map(
    (key) => `${key} ${result.counts[key]}/${CONTRACT_BUDGET[key]}`,
  ).join(" · ");
  const lines = [
    `shot-contract OK: ${result.shots} shot(s), ${result.commandSteps} command step(s) over ` +
      `${result.commandIds} id(s).`,
    `  budget: ${budgetLine}`,
  ];
  if (result.quarantined.length > 0) {
    lines.push(`  quarantined (not checked, not captured): ${result.quarantined.join(", ")}`);
  }
  if (result.toggleSteps > 0) {
    lines.push(
      `  toggle debt: ${result.toggleSteps} step(s) over ${Object.keys(TOGGLE_DEBT).length} id(s) ` +
        `— the idempotence rule (studio.md §13.5) requires zero; convert them to setters.`,
    );
  }
  return lines.join("\n");
}

// ─── CLI ──────────────────────────────────────────────────────────────────────

/** The shim's per-id record (`ManifestId` in packages/studio/src/services/automation.ts). */
interface ShimEntry {
  disposition: string;
  note: string;
}

interface CommandModule {
  defaultCommandSet?: () => { id: string; args?: ArgsSchema; isScriptable?: boolean }[];
  seedIds?: () => string[];
  AUTOMATION_COMMANDS?: Readonly<Record<string, ShimEntry>>;
}

/**
 * Import each module and fold its declarations into one table, first declaration winning.
 *
 * A module may export `defaultCommandSet()` (the registry), `seedIds()` (the seed registry),
 * `AUTOMATION_COMMANDS` (the shim table, which only shrinks), or any combination. Exporting NONE of
 * them is a usage error, not a silent empty projection.
 *
 * `seedIds()` is read rather than the shim's three `disposition: "seed"` entries because those
 * three were a hand-kept list, and `seed.git` and `seed.projectList` were both shipping while
 * absent from it — a manifest naming either failed against a check that was simply out of date.
 */
export async function loadCommandTable(modulePaths: readonly string[]): Promise<CommandTable> {
  const table = new Map<string, CommandRecord>();
  const add = (id: string, source: string, args?: ArgsSchema, scriptable = true) => {
    if (table.has(id)) {
      return;
    }
    const record: CommandRecord = { id, scriptable, source };
    if (args) {
      record.args = args;
    }
    table.set(id, record);
  };
  for (const path of modulePaths) {
    /* SAFETY: every path is a command source (DEFAULT_COMMAND_SOURCES, or a `--commands` fixture)
     * whose exports, when present, have the `CommandModule` signatures; each member is optional
     * and is checked to be a function or an object below before it is called or read. */
    const module_ = (await import(Bun.pathToFileURL(fromRoot(path)).href)) as CommandModule;
    let declared = false;
    if (isFunction(module_.defaultCommandSet)) {
      declared = true;
      for (const command of module_.defaultCommandSet()) {
        add(command.id, path, command.args, command.isScriptable !== false);
      }
    }
    if (isFunction(module_.seedIds)) {
      declared = true;
      for (const id of module_.seedIds()) {
        add(id, path);
      }
    }
    if (isNonNullObject(module_.AUTOMATION_COMMANDS)) {
      declared = true;
      for (const id of Object.keys(module_.AUTOMATION_COMMANDS)) {
        add(id, path);
      }
    }
    if (!declared) {
      throw new Error(
        `${path} exports none of defaultCommandSet(), seedIds() or AUTOMATION_COMMANDS`,
      );
    }
  }
  return table;
}

const USAGE =
  "Usage: bun scripts/check-shot-contract.ts [--manifest <manifest.json>] " +
  "[--commands <module.ts>]…";

export async function main(argv: readonly string[]): Promise<number> {
  let manifestPath = DEFAULT_MANIFEST;
  const sources: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if ((flag === "--manifest" || flag === "--commands") && value !== undefined) {
      i += 1;
      if (flag === "--manifest") {
        manifestPath = value;
      } else {
        sources.push(value);
      }
      continue;
    }
    console.error(USAGE);
    return 2;
  }

  let commands: CommandTable;
  try {
    commands = await loadCommandTable(sources.length > 0 ? sources : DEFAULT_COMMAND_SOURCES);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }

  let manifest: JsonValue;
  try {
    manifest = await Bun.file(fromRoot(manifestPath)).json();
  } catch (error) {
    console.error(`Cannot read ${manifestPath}: ${error instanceof Error ? error.message : error}`);
    return 2;
  }

  const result = checkShotContract({ commands, manifest });
  if (result.violations.length > 0) {
    console.error("Shot contract violations (scripts/screenshots/README.md):\n");
    for (const violation of result.violations) {
      console.error(`  ✗ ${violation}`);
    }
    console.error(`\n${REMEDY}`);
    return 1;
  }
  console.log(formatSummary(result));
  // Ratchet advice is about the COMMITTED manifest; a fixture run is under every budget by
  // Construction and would print eight meaningless lines.
  if (manifestPath === DEFAULT_MANIFEST) {
    for (const ratchet of result.ratchets) {
      console.log(`  ratchet: ${ratchet}`);
    }
  }
  return 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
