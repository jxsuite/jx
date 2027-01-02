/// <reference lib="dom" />
/**
 * The Palette — one omnibox, several modes (specs/studio.md §13; its rendering rules are
 * specs/studio-ui-guidelines.md §12).
 *
 * This file used to be a filename-substring finder with one hidden domain swap in it: with no
 * project open the same trigger, the same chrome and the same placeholder silently listed recent
 * PROJECTS instead. It is now the surface the whole shell shrinks into — the place a capability
 * goes when it is retired from the chrome (the chrome budget, specs/studio-ui-guidelines.md §12.2),
 * which only works if everything is reachable here by name, with its chord printed beside it.
 *
 * Four properties earn that:
 *
 * 1. **Modes are named, prefixed and enumerable.** `>` commands, `@` document nodes, plain text
 *    files, and `?` lists them. The mode is echoed as a REMOVABLE CHIP, so the no-project case is a
 *    stated `Recent Projects` mode rather than a swap you have to infer. `PALETTE_MODES` is the
 *    namespace: a Problems mode or a content search is a new member, not a new widget.
 * 2. **Files are matched by fuzzy subsequence over the FULL PATH.** `pgblog` finds
 *    `pages/blog/index.md`. The backend glob (`**\/*q*.{json,md}`) can only do a basename
 *    substring, so the palette asks it once for the document set and ranks locally — which is also
 *    what lets the ranking prefer a basename hit, a word boundary and a consecutive run, in that
 *    order.
 * 3. **Every row prints its binding.** That is how a large surface stays discoverable without
 *    adding chrome, and it is the mechanism by which the palette teaches the keyboard it replaced.
 * 4. **An unavailable command is GREYED, not hidden**, with its `requires` sentence as the subtitle
 *    (`studio-ui-guidelines.md` §12.3). "Why can't I" is the question a palette is uniquely good at
 *    answering, and a row that vanishes answers it with silence.
 *
 * The exported names still read `…QuickSearch` because `src/studio.ts` and `src/panels/empty-state.
 * ts` import them and neither was this change's file. They are the palette's; the rename is one
 * find-replace in those two call sites.
 */

import { isJsonPrimitive, isString } from "@jxsuite/schema/guards";
import { getPlatform } from "../platform";
import { flattenTree, nodeLabel, projectState } from "../store";
import {
  documentExtensions,
  formatByExtension,
  formatIcon,
  loadFormats,
} from "../format/format-host";
import { openFileInTab } from "../files/files";
import { getRecentFiles, getRecentProjects, trackRecentFile } from "../recent-projects";
import { getLayerSlot } from "../ui/layers";
import { mountSurface, registerSurface } from "../ui/surface";
import { reactive } from "../reactivity";
import paletteDoc from "../surfaces/palette.json";
import { activeTab } from "../workspace/workspace";
import { activeRegistry } from "../commands/active-registry";
import { runActiveReported, runReported } from "../commands/run-reported";
import type { PaletteMode } from "../commands/defaults";
import type { AnyCommand, CommandRegistry } from "../commands/registry";
import type { CommandArgValues } from "../commands/command-args";
import type { SurfaceHandle } from "../ui/surface";
import type { JxPath } from "../state";

export type { PaletteMode } from "../commands/defaults";

// ─── The mode namespace ───────────────────────────────────────────────────────

/** One palette mode: its prefix, the chip it echoes, and what it says when it is empty. */
export interface PaletteModeSpec {
  mode: PaletteMode;
  /** The one character that switches into this mode from any other. `""` = the plain mode. */
  prefix: string;
  /** The removable chip's text, and the row label in `?`. */
  chip: string;
  placeholder: string;
  /**
   * What `?` prints under the mode's name. One sentence, no noun phrases (`studio-ui-guidelines.md`
   * §11.1).
   */
  description: string;
}

/**
 * Every mode, in the order `?` lists them.
 *
 * Declared as data rather than as a switch because three consumers read it: the prefix parser, the
 * chip, and the `?` listing itself — which is what makes the palette able to teach its own
 * namespace instead of hiding it in a docs page.
 */
export const PALETTE_MODES: readonly PaletteModeSpec[] = [
  {
    mode: "files",
    prefix: "",
    chip: "Files",
    placeholder: "Go to a file…",
    description: "Open a file by any part of its path — pgblog finds pages/blog/index.md.",
  },
  {
    mode: "commands",
    prefix: ">",
    chip: "Commands",
    placeholder: "Run a command…",
    description: "Run anything Studio can do, with its keyboard shortcut printed beside it.",
  },
  {
    mode: "nodes",
    prefix: "@",
    chip: "Symbols",
    placeholder: "Go to an element in this document…",
    description: "Select an element in the open document by its Outline name.",
  },
  {
    mode: "projects",
    prefix: "",
    chip: "Recent Projects",
    placeholder: "Open a recent project…",
    description: "Reopen a project you have had open before.",
  },
  {
    mode: "picker",
    prefix: "?",
    chip: "Modes",
    placeholder: "Type ? for modes, > for commands, @ for elements…",
    description: "List these modes.",
  },
];

const MODE_SPEC = new Map(PALETTE_MODES.map((spec) => [spec.mode, spec]));

/** The modes a prefix character switches into. `files` and `projects` have no prefix. */
const PREFIXED_MODES = PALETTE_MODES.filter((spec) => spec.prefix !== "");

/** The spec for a mode. Total: every {@link PaletteMode} is declared above. */
export function modeSpec(mode: PaletteMode): PaletteModeSpec {
  return MODE_SPEC.get(mode) ?? PALETTE_MODES[0]!;
}

/** The mode an input resolves to, and the query left once a prefix has moved into the chip. */
export interface ResolvedPaletteMode {
  mode: PaletteMode;
  query: string;
}

/**
 * The mode a raw input actually addresses.
 *
 * Three rules, in order:
 *
 * - A leading prefix character wins, whatever the palette was opened as — that is what `>` and `@`
 *   are FOR, and it is why the prefix is stripped out of the query and into the chip.
 * - `picker` with an empty query lists the modes; `picker` with anything typed means files, because
 *   ⌘K then typing a filename is the gesture every omnibox has trained people to expect.
 * - Files with no project open is `Recent Projects`. This is the one substitution the old widget
 *   made silently; here the chip says so, and `Project: Open Recent…` names it from the outside.
 */
export function resolvePaletteMode(
  requested: PaletteMode,
  raw: string,
  projectOpen: boolean,
): ResolvedPaletteMode {
  const prefixed = PREFIXED_MODES.find((spec) => raw.startsWith(spec.prefix));
  if (prefixed) {
    return resolvePaletteMode(prefixed.mode, raw.slice(1), projectOpen);
  }
  let mode = requested;
  if (mode === "picker" && raw.trim() !== "") {
    mode = "files";
  }
  if (mode === "files" && !projectOpen) {
    mode = "projects";
  }
  return { mode, query: raw };
}

// ─── Fuzzy subsequence ranking ────────────────────────────────────────────────

/** Characters after which a match counts as starting a word — the boundaries a path has. */
const BOUNDARY = new Set(["/", "-", "_", ".", " "]);

/**
 * Case and Latin accents removed, so `cafe` finds `Café` however its file name was composed. Only
 * that block of marks goes: in other scripts a mark is a different letter.
 */
function foldText(text: string): string {
  // Recomposed afterwards, so a mark that stays is still part of its letter.
  return text
    .normalize("NFD")
    .replaceAll(/[\u0300-\u036F]/gu, "")
    .normalize("NFC")
    .toLowerCase();
}

/**
 * Score `text` against `query` as a subsequence, or `null` when it is not one.
 *
 * Higher is better. The weights encode what a person means when they type six characters at a file
 * tree: a consecutive run is worth much more than scattered letters, a match that starts a path
 * segment is worth more than one mid-word, and — decisively — a match inside the BASENAME beats one
 * in a directory, so typing `index` does not bury `index.md` under `pages/index-partials/x.md`.
 *
 * An empty query scores 0 and matches everything, which is what makes "show me the recents" and
 * "show me every file" the same code path.
 */
export function fuzzyScore(text: string, query: string): number | null {
  if (query === "") {
    return 0;
  }
  const haystack = foldText(text);
  const needle = foldText(query);
  const basenameStart = haystack.lastIndexOf("/") + 1;
  let score = 0;
  let cursor = 0;
  let previousIndex = -2;
  for (const char of needle) {
    const index = haystack.indexOf(char, cursor);
    if (index === -1) {
      return null;
    }
    if (index === previousIndex + 1) {
      score += 8;
    }
    if (index === 0 || BOUNDARY.has(haystack[index - 1] ?? "")) {
      score += 6;
    }
    if (index >= basenameStart) {
      score += 4;
    }
    previousIndex = index;
    cursor = index + 1;
  }
  // Two tie-breaks, both small enough never to outrank a real structural signal: an earlier first
  // Match, and a shorter path — `pages/index.md` over `pages/blog/drafts/index.md`.
  return score - previousIndex * 0.01 - haystack.length * 0.001;
}

/** Rank candidates by {@link fuzzyScore}, dropping non-matches. Stable within equal scores. */
export function rankBy<T>(items: readonly T[], query: string, key: (item: T) => string): T[] {
  const scored: { item: T; score: number; index: number }[] = [];
  for (const [index, item] of items.entries()) {
    const score = fuzzyScore(key(item), query);
    if (score !== null) {
      scored.push({ index, item, score });
    }
  }
  return scored
    .toSorted((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

// ─── Argument prompts ─────────────────────────────────────────────────────────

/** One offered value for a command's single argument. */
export interface PaletteArgChoice {
  value: string | boolean;
  label: string;
}

/** What the palette can do with a command's `args` schema. */
export type PaletteArgs =
  | { kind: "none" }
  | { kind: "choice"; name: string; choices: PaletteArgChoice[] }
  | { kind: "unsupported" };

/**
 * How a command's arguments are asked for.
 *
 * The palette can prompt for exactly one closed value space — an `enum` or a boolean — because that
 * is a LIST, and a list is the one thing this widget is. `canvas.setZoom { zoom: number }` and
 * `selection.set { path }` are `"unsupported"`, so command mode does not render them: a row that
 * cannot be completed is worse than an absent one, and both are reachable from the surface that
 * owns them (the zoom cluster, the canvas). A command with several arguments and a useful run
 * without any says so itself (`runsBare`). Nothing here is a list of ids, so a command that gains
 * an enum argument becomes promptable without anyone editing this file.
 */
export function paletteArgs(command: AnyCommand): PaletteArgs {
  const schema = command.args;
  const properties = schema?.properties;
  if (!schema || !properties) {
    return { kind: "none" };
  }
  const names = Object.keys(properties);
  if (names.length !== 1) {
    return { kind: command.runsBare ? "none" : "unsupported" };
  }
  const name = names[0]!;
  const property = properties[name]!;
  if (property.enum) {
    return {
      kind: "choice",
      name,
      choices: property.enum.map((value) => ({ label: String(value), value })),
    };
  }
  if (property.type === "boolean") {
    return {
      kind: "choice",
      name,
      choices: [
        { label: "on", value: true },
        { label: "off", value: false },
      ],
    };
  }
  return { kind: "unsupported" };
}

// ─── Recently-used commands ───────────────────────────────────────────────────

/**
 * The ids the combobox relationship is built from (WAI-ARIA APG, combobox with listbox popup).
 *
 * The input already said `role="combobox"`, but nothing connected it to the list beneath: no
 * `aria-controls`, so a screen reader could not find the popup, and no `aria-activedescendant`, so
 * arrowing through the results moved a visual highlight and announced nothing. `aria-expanded` was
 * the literal string `"true"`, which claims a popup is showing even when the query matched
 * nothing.
 */

/**
 * A stable per-row id — the ONE string the highlight is, written once.
 *
 * The field points `aria-activedescendant` at it and the `jx-listbox` is handed the same string as
 * `active`; the listbox's sidecar is what turns it into the row's `selected`. The document spells
 * the same id on each row, which is what makes the reference resolve without either side reading
 * the other.
 */
function optionId(index: number): string {
  return `quick-search-option-${index}`;
}

const RECENT_COMMANDS_KEY = "jx-studio-recent-commands";
const RECENT_COMMANDS_MAX = 6;

/** The ids most recently run FROM THE PALETTE, newest first. Pinned above the rest of the list. */
export function getRecentCommands(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RECENT_COMMANDS_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((id) => isString(id)) : [];
  } catch {
    return [];
  }
}

function trackRecentCommand(id: string): void {
  const next = [id, ...getRecentCommands().filter((known) => known !== id)].slice(
    0,
    RECENT_COMMANDS_MAX,
  );
  try {
    localStorage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(next));
  } catch {
    // Storage full or unavailable — the command still ran, it is just not remembered.
  }
}

// ─── Rows ─────────────────────────────────────────────────────────────────────

interface FileRow {
  kind: "file";
  path: string;
  name: string;
  /** Directory part, shown as the subtitle. */
  detail: string;
  recent: boolean;
}
interface ProjectRow {
  kind: "project";
  root: string;
  name: string;
  detail: string;
}
interface CommandRow {
  kind: "command";
  id: string;
  /** `"View: Zen Mode"` — the palette's own naming convention (§13.1). */
  name: string;
  /** The `requires` sentence when disabled; otherwise empty. */
  detail: string;
  chord: string;
  enabled: boolean;
  recent: boolean;
}
interface NodeRow {
  kind: "node";
  path: JxPath;
  name: string;
  detail: string;
}
interface ModeRow {
  kind: "mode";
  mode: PaletteMode;
  name: string;
  detail: string;
  chord: string;
}
interface ArgRow {
  kind: "arg";
  commandId: string;
  argName: string;
  value: string | boolean;
  name: string;
  detail: string;
}

type PaletteRow = FileRow | ProjectRow | CommandRow | NodeRow | ModeRow | ArgRow;

// ─── State ────────────────────────────────────────────────────────────────────

interface QuickCtx {
  openRecentProject: (root: string) => void | Promise<void>;
}

let _ctx: QuickCtx | null = null;
let _open = false;
/** The mode the palette was OPENED as; the effective one is derived with the query. */
let _requested: PaletteMode = "picker";
let _query = "";
let _selectedIndex = 0;
/** The project's document set, fetched once per open. `null` while it has never been asked for. */
let _files: FileRow[] | null = null;
let _loading = false;
/** The command awaiting its one argument, or `null`. */
let _pending: { command: AnyCommand; name: string; choices: PaletteArgChoice[] } | null = null;

/** What had the keyboard when the palette opened, which is where closing it puts it back. */
let _opener: HTMLElement | null = null;

function getContainer() {
  return getLayerSlot("popover", "quick-search");
}

export function initQuickSearch(ctx?: QuickCtx) {
  _ctx = ctx ?? null;
}

/**
 * Open the palette in `mode`.
 *
 * The default is `"files"`, not the picker: every caller that names a mode names one (⌘K passes
 * `"picker"`, the pill's segments pass theirs), so the bare call is the "open a page…" gesture an
 * empty state offers — and that has to land on files rather than on a list of modes.
 *
 * @param mode - Which mode to open in. `"picker"` (⌘K) lists the modes until something is typed.
 */
export function openQuickSearch(mode: PaletteMode = "files") {
  // Asking again while open switches mode, and the first opener still stands.
  if (!_open) {
    _opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.addEventListener("keydown", holdKeyboard, true);
  }
  _open = true;
  _requested = mode;
  _query = "";
  _selectedIndex = 0;
  _pending = null;
  _files = null;
  renderOverlay();
  focusInput();
  void ensureFiles();
}

export function closeQuickSearch() {
  const container = getContainer();
  const focused = document.activeElement;
  // Only a palette that still has the keyboard hands it back: a click elsewhere has already moved it.
  const held = _open && (focused === document.body || container.contains(focused));
  _open = false;
  _pending = null;
  document.removeEventListener("keydown", holdKeyboard, true);
  renderOverlay();
  if (held && _opener?.isConnected) {
    _opener.focus();
  }
  _opener = null;
}

/**
 * The palette is over the whole window, so while it is open Escape closes it and Tab stays inside
 * it, between the field and the mode chip's remove button. On the document, in capture, because a
 * click on the panel's padding leaves focus on the body and the key still has to arrive here.
 */
function holdKeyboard(event: KeyboardEvent) {
  if (event.key !== "Escape" && event.key !== "Tab") {
    return;
  }
  event.preventDefault();
  // Closing moves focus, and the shortcut dispatcher would read the key against the new owner.
  event.stopPropagation();
  if (event.key === "Escape") {
    closeQuickSearch();
    return;
  }
  const container = getContainer();
  const input = container.querySelector<HTMLInputElement>('[part="input"]');
  const remove = container.querySelector<HTMLElement>('[part="chip-remove"] [part="control"]');
  (event.target === input && remove ? remove : input)?.focus();
}

/** Whether the palette is on screen — the fact the Command Bar's ⌘K affordance reflects. */
export function isQuickSearchOpen(): boolean {
  return _open;
}

/** The project root scoping the palette, or null when no project is open. */
function scopeRoot(): string | null {
  return projectState ? projectState.projectRoot : null;
}

function hasProject(): boolean {
  return projectState != null;
}

/** The mode and query the current input resolves to. */
function current(): ResolvedPaletteMode {
  return resolvePaletteMode(_requested, _query, hasProject());
}

// ─── Row sources ──────────────────────────────────────────────────────────────

function dirPart(path: string) {
  const parts = path.split("/");
  parts.pop();
  return parts.length > 0 ? parts.join("/") : "";
}

/** Collapse a home-prefixed absolute path for compact display. */
function shortenPath(path: string) {
  if (path.startsWith("/home/")) {
    return `~/${path.split("/").slice(3).join("/")}`;
  }
  return path;
}

/**
 * What a file row reads from a search hit. `name` is optional because the cloud adapter hands back
 * its response body unvalidated, so a hit without one falls back to the path's last segment.
 */
interface SearchHit {
  path: string;
  name?: string;
}

/**
 * Fetch the project's document set once per open.
 *
 * The empty query is deliberate: `searchFiles`'s glob is `**\/*<query>*.{json,md,…}`, so an empty
 * one IS "every document", and asking for it once buys a client-side fuzzy match over full paths
 * that the glob could never express.
 */
async function ensureFiles(): Promise<void> {
  if (!_open || _files !== null || _loading || !hasProject()) {
    return;
  }
  _loading = true;
  renderOverlay();
  try {
    await loadFormats();
    const hits: readonly SearchHit[] = await getPlatform().searchFiles("", [
      ".jxn",
      ...documentExtensions(),
    ]);
    _files = hits.map((hit) => ({
      kind: "file" as const,
      path: hit.path,
      name: hit.name ?? hit.path.split("/").pop() ?? "",
      detail: dirPart(hit.path),
      recent: false,
    }));
  } catch {
    // A search backend that is down leaves the palette usable in every other mode; the files mode
    // Says "No results" rather than pretending the project is empty.
    _files = [];
  }
  _loading = false;
  renderOverlay();
}

function fileRows(query: string): FileRow[] {
  if (query.trim() === "") {
    return getRecentFiles(scopeRoot() ?? undefined).map((file) => ({
      kind: "file" as const,
      path: file.path,
      name: file.name,
      detail: dirPart(file.path),
      recent: true,
    }));
  }
  return rankBy(_files ?? [], query.trim(), (row) => row.path);
}

function projectRows(query: string): ProjectRow[] {
  const rows = getRecentProjects().map((project) => ({
    kind: "project" as const,
    root: project.root,
    name: project.name,
    detail: shortenPath(project.root),
  }));
  return rankBy(rows, query.trim(), (row) => `${row.name}/${row.root}`);
}

/**
 * Every command the registry holds, ranked — including the ones that cannot run right now.
 *
 * Visibility (`when`) still hides; enablement does not. That split is the whole of §13.1's pair: a
 * command that does not apply to this app at all is absent, and one that does not apply to this
 * MOMENT is greyed and says why.
 */
function commandRows(registry: CommandRegistry, query: string): CommandRow[] {
  const recents = getRecentCommands();
  const rows: CommandRow[] = [];
  for (const command of registry.visible()) {
    if (paletteArgs(command).kind === "unsupported") {
      continue;
    }
    if (!(command.menus ?? ["palette"]).includes("palette")) {
      continue;
    }
    rows.push({
      kind: "command",
      id: command.id,
      // Some titles already lead with their category; printing it twice is noise.
      name: command.title.startsWith(`${command.category}: `)
        ? command.title
        : `${command.category}: ${command.title}`,
      detail: registry.disabledReason(command.id) ?? "",
      chord: registry.keymap.formatBinding(command.id) ?? "",
      enabled: registry.isEnabled(command.id),
      recent: recents.includes(command.id),
    });
  }
  const ranked = rankBy(rows, query.trim(), (row) => row.name);
  if (query.trim() !== "") {
    return ranked;
  }
  // Recents pin above the rest, newest first — the one ordering a palette owes a returning user.
  const pinned = recents
    .map((id) => ranked.find((row) => row.id === id))
    .filter((row): row is CommandRow => row !== undefined);
  return [...pinned, ...ranked.filter((row) => !pinned.includes(row))];
}

function nodeRows(query: string): NodeRow[] {
  const tab = activeTab.value;
  if (!tab) {
    return [];
  }
  const rows: NodeRow[] = flattenTree(tab.doc.document).map((row) => ({
    kind: "node" as const,
    path: row.path,
    // A primitive is exactly what `flattenTree` emits as a "text" row; every other row is a node.
    name: isJsonPrimitive(row.node) ? String(row.node).slice(0, 60) : nodeLabel(row.node),
    detail: row.nodeType,
  }));
  return rankBy(rows, query.trim(), (row) => row.name);
}

function modeRows(): ModeRow[] {
  return PALETTE_MODES.flatMap((spec) =>
    spec.mode === "picker"
      ? []
      : [
          {
            kind: "mode" as const,
            mode: spec.mode,
            name: spec.chip,
            detail: spec.description,
            chord: spec.prefix,
          },
        ],
  );
}

function argRows(query: string): ArgRow[] {
  const pending = _pending!;
  const rows: ArgRow[] = pending.choices.map((choice) => ({
    kind: "arg" as const,
    commandId: pending.command.id,
    argName: pending.name,
    value: choice.value,
    name: choice.label,
    detail: `${pending.command.title} → ${pending.name}`,
  }));
  return rankBy(rows, query.trim(), (row) => row.name);
}

/**
 * The most file rows the list draws. Every row is a live `jx-option`, so a large project drawing
 * each match stalled every keystroke; the ranking puts the wanted row near the top, and a longer
 * query reaches the rest.
 */
export const MAX_LIST_ROWS = 100;

/** What the list draws: its rows, and whether they are a "recent" listing rather than a search. */
interface CurrentRows {
  rows: PaletteRow[];
  showingRecent: boolean;
}

/** The rows for the current input, and whether they are a "recent" listing rather than a search. */
function currentRows(): CurrentRows {
  const { mode, query } = current();
  if (_pending) {
    return { rows: argRows(query), showingRecent: false };
  }
  switch (mode) {
    case "commands": {
      const registry = activeRegistry();
      return {
        rows: registry ? commandRows(registry, query) : [],
        // The list is every command; the recent ones are pinned and badged one by one.
        showingRecent: false,
      };
    }
    case "nodes": {
      return { rows: nodeRows(query), showingRecent: false };
    }
    case "projects": {
      return { rows: projectRows(query), showingRecent: query.trim() === "" };
    }
    case "picker": {
      return { rows: modeRows(), showingRecent: false };
    }
    default: {
      return { rows: fileRows(query), showingRecent: query.trim() === "" };
    }
  }
}

// ─── Interaction ──────────────────────────────────────────────────────────────

function onInput(raw: string) {
  const prefixed = PREFIXED_MODES.find((spec) => raw.startsWith(spec.prefix));
  if (prefixed) {
    // The prefix moves OUT of the input and into the chip, so the query the user reads back is the
    // Text they are searching for and Backspace has one obvious meaning at position zero.
    _requested = prefixed.mode;
    _query = raw.slice(1);
  } else {
    _query = raw;
  }
  _selectedIndex = 0;
  if (raw !== _query) {
    // The field and the query have PARTED: the prefix moved to the chip, and `_query` may be
    // Exactly what it already was — typing `>` into an empty field leaves both "". A binding only
    // Re-runs when what it reads CHANGES, so nothing would rewrite the field, it would keep the
    // `>` the state discarded, and the next keystroke would be parsed as a prefixed one all over
    // Again. Announcing the raw text first makes the projection below a change the binding can
    // See; the runtime skips a write equal to the live element, so the field still lands in one.
    scope().query = raw;
  }
  renderOverlay();
  void ensureFiles();
}

/** Drop the mode chip: back to the neutral picker, keeping what was typed. */
function clearMode() {
  _requested = "picker";
  _pending = null;
  _selectedIndex = 0;
  renderOverlay();
  // The button that was pressed has just gone, and took the keyboard with it.
  focusInput();
}

function enterMode(mode: PaletteMode) {
  _requested = mode;
  _query = "";
  _selectedIndex = 0;
  renderOverlay();
  void ensureFiles();
}

function runCommand(command: AnyCommand, args?: CommandArgValues) {
  const registry = activeRegistry();
  if (!registry) {
    return;
  }
  trackRecentCommand(command.id);
  closeQuickSearch();
  // Both shapes, through the one helper: `run` may throw synchronously (a coercion refusal from
  // `command-args.ts` does) or reject later. A palette that let either escape would take the
  // Keydown listener down with it, and the overlay is already closed by then — and a refusal that
  // Went to the console, as this one did, was read by nobody. Problems is where it is read.
  void runReported(registry, command.id, args, "Palette");
}

function selectRow(row: PaletteRow) {
  switch (row.kind) {
    case "project": {
      closeQuickSearch();
      void _ctx?.openRecentProject(row.root);
      return;
    }
    case "file": {
      closeQuickSearch();
      trackRecentFile({ name: row.name, path: row.path, root: scopeRoot() ?? "" });
      void openFileInTab(row.path);
      return;
    }
    case "mode": {
      enterMode(row.mode);
      return;
    }
    case "node": {
      closeQuickSearch();
      void runActiveReported("selection.set", { path: row.path }, "Palette");
      return;
    }
    case "arg": {
      runCommand(_pending!.command, { [row.argName]: row.value });
      return;
    }
    default: {
      selectCommandRow(row);
    }
  }
}

function selectCommandRow(row: CommandRow) {
  const registry = activeRegistry();
  const command = registry?.get(row.id);
  if (!registry || !command || !row.enabled) {
    // A greyed row is not a dead one: it stays on screen with its reason, and pressing Enter on it
    // Does nothing rather than closing the palette on a refusal the user never asked to see.
    return;
  }
  const args = paletteArgs(command);
  if (args.kind === "choice") {
    _pending = { choices: args.choices, command, name: args.name };
    _query = "";
    _selectedIndex = 0;
    renderOverlay();
    return;
  }
  runCommand(command);
}

// ─── Rendering ────────────────────────────────────────────────────────────────

/** The kit glyph a file row draws: its format's declared glyph, then by extension. */
function fileIcon(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase();
  if (ext === "json") {
    return "file-code";
  }
  const declared = formatIcon(name);
  if (declared) {
    return declared;
  }
  if (ext && formatByExtension(ext)) {
    return "file-text";
  }
  return "file";
}

function rowIcon(row: PaletteRow): string {
  switch (row.kind) {
    case "project": {
      return "folder-open";
    }
    case "file": {
      return fileIcon(row.name);
    }
    case "command": {
      return "play";
    }
    case "node": {
      return "stack";
    }
    default: {
      return "caret-right";
    }
  }
}

/** What a row prints at its right edge: its chord, a recent badge, or nothing. */
type RowTrailing = "chord" | "recent" | "none";

/** The {@link RowTrailing} for one row. */
function rowTrailing(row: PaletteRow, showingRecent: boolean): RowTrailing {
  if ((row.kind === "command" || row.kind === "mode") && row.chord) {
    return "chord";
  }
  if (row.kind === "command") {
    return row.recent ? "recent" : "none";
  }
  return showingRecent ? "recent" : "none";
}

/** A row's identity across renders, so the keyed list keeps its nodes while the ranking moves. */
function rowKey(row: PaletteRow): string {
  switch (row.kind) {
    case "project": {
      return `project:${row.root}`;
    }
    case "file": {
      return `file:${row.path}`;
    }
    case "command": {
      return `command:${row.id}`;
    }
    case "node": {
      return `node:${row.path.join("/")}`;
    }
    case "mode": {
      return `mode:${row.mode}`;
    }
    default: {
      return `arg:${row.value}`;
    }
  }
}

function emptyHint(mode: PaletteMode, query: string): string {
  if (_loading) {
    return "Reading the project's files…";
  }
  if (query.trim() !== "") {
    return "No results";
  }
  switch (mode) {
    case "projects": {
      return "Projects you open are listed here, to reopen in one click.";
    }
    case "nodes": {
      return "Open a document to jump to its elements";
    }
    case "commands": {
      return "Type to find any command in Studio";
    }
    default: {
      return modeSpec(mode).placeholder;
    }
  }
}

/** One row, as `surfaces/palette.json` draws it. */
export interface PaletteRowProjection {
  key: string;
  kind: PaletteRow["kind"];
  name: string;
  detail: string;
  icon: string;
  disabled: boolean;
  trailing: RowTrailing;
  chord: string;
}

interface PaletteScope {
  open: boolean;
  hasChip: boolean;
  chipLabel: string;
  placeholder: string;
  query: string;
  expanded: boolean;
  /**
   * The highlighted row's element id — the field's `aria-activedescendant` AND the listbox's
   * `active`, which is the one string this surface writes to move the caret. `""` when there is no
   * row to put it on.
   */
  activeId: string;
  rows: PaletteRowProjection[];
  isEmpty: boolean;
  emptyHint: string;
  showSection: boolean;
  sectionLabel: string;
  canClearMode: boolean;
  close: () => void;
  input: (value: string) => void;
  move: (delta: number) => void;
  activate: () => void;
  clearMode: () => void;
  hover: (index: number) => void;
  /** The `select` detail of the picked `jx-option`: its `value` attribute, a string. */
  activateRow: (value: string) => void;
}

registerSurface("palette", paletteDoc);

let _scope: PaletteScope | null = null;
let _mount: Promise<SurfaceHandle> | null = null;
/** The rows as last projected, so a key or a click addresses the row the reader sees. */
let _rows: PaletteRow[] = [];

/** The document's scope: what it draws, and the six things a gesture can ask for. */
function scope(): PaletteScope {
  _scope ??= reactive<PaletteScope>({
    activate: () => {
      const row = _rows[_selectedIndex];
      if (row) {
        selectRow(row);
      }
    },
    activateRow: (value) => {
      /* The row's own `select` carries its `value`, which is the index the document spelled — a
         string, because an attribute is what a row's value is. */
      const row = _rows[Number(value)];
      if (row) {
        selectRow(row);
      }
    },
    activeId: "",
    canClearMode: false,
    chipLabel: "",
    clearMode,
    close: closeQuickSearch,
    emptyHint: "",
    expanded: false,
    hasChip: false,
    hover: (index) => {
      _selectedIndex = index;
      scope().activeId = optionId(index);
    },
    input: onInput,
    isEmpty: true,
    move: (delta) => {
      /* ONE field, and the rows are not among the things it touches: the listbox is handed the id
         and its sidecar moves every row's `selected`. Arrow keys CLAMP rather than wrap — the kit's
         combobox wraps, and this list is a ranking whose first row is the answer, so falling off
         the bottom onto it would undo the search. */
      if (_rows.length === 0) {
        /* Nothing to move through, nothing to name. Clamping an empty list lands on index 0, and
           now that the id IS the highlight that would point the field at a row which is not
           there. */
        return;
      }
      _selectedIndex = Math.max(0, Math.min(_selectedIndex + delta, _rows.length - 1));
      scope().activeId = optionId(_selectedIndex);
    },
    open: false,
    placeholder: "",
    query: "",
    rows: [],
    sectionLabel: "",
    showSection: false,
  });
  return _scope;
}

/** Focus the field once the document has drawn it: a turn later than the open, never sooner. */
function focusInput(): void {
  setTimeout(() => {
    if (_open) {
      getContainer().querySelector<HTMLInputElement>('[part="input"]')?.focus();
    }
  }, 0);
}

/**
 * Project the palette's state onto the document's scope.
 *
 * The rows and the highlight are separate fields on purpose: a key moves `activeId` and nothing
 * else, while `rows` changes only when the query or the mode does and the keyed list reconciles.
 * The kit's `jx-listbox` is handed that one id as `active` and its sidecar is the single writer of
 * every `jx-option`'s `selected` — so the highlight costs one attribute write on the list rather
 * than a per-row comparison, and the row a reader hears is the row the field named.
 */
/** The heading over the list, whether or not it is shown. */
function sectionLabel(mode: PaletteMode, cut: { drawn: number; of: number } | null): string {
  if (_pending) {
    return `${_pending.command.title} — ${_pending.name}`;
  }
  if (cut) {
    return `First ${cut.drawn} of ${cut.of}. Type more to narrow.`;
  }
  if (mode === "projects") {
    return "Recent projects";
  }
  return mode === "commands" ? "Recently used" : "Recently opened";
}

function renderOverlay() {
  const state = scope();
  if (!_mount) {
    _mount = mountSurface("palette", state, getContainer());
  }
  state.open = _open;
  if (!_open) {
    _rows = [];
    return;
  }
  const { mode, query } = current();
  const { rows: ranked, showingRecent } = currentRows();
  // Only the file list is cut: a file is ranked on its name and folder, so typing reaches any of
  // Them, while elements often share a label and a cut would strand the later ones.
  const rows = mode === "files" ? ranked.slice(0, MAX_LIST_ROWS) : ranked;
  const spec = modeSpec(mode);
  _rows = rows;
  state.placeholder = _pending
    ? `Choose ${/^[aeiou]/i.test(_pending.name) ? "an" : "a"} ${_pending.name}…`
    : spec.placeholder;
  state.hasChip = _pending !== null || mode !== "picker";
  state.chipLabel = _pending ? _pending.command.title : spec.chip;
  state.query = _query;
  state.canClearMode = _query === "" && (_pending !== null || _requested !== "picker");
  state.rows = rows.map((row) => ({
    chord: (row.kind === "command" || row.kind === "mode") && row.chord ? row.chord : "",
    detail: row.detail,
    disabled: row.kind === "command" && !row.enabled,
    icon: rowIcon(row),
    key: rowKey(row),
    kind: row.kind,
    name: row.name,
    trailing: rowTrailing(row, showingRecent),
  }));
  state.expanded = rows.length > 0;
  /* No rows, no active descendant: an id pointing at a row that is not there is a field claiming a
     highlight a reader would never find. */
  state.activeId = rows.length > 0 ? optionId(_selectedIndex) : "";
  state.isEmpty = rows.length === 0;
  state.emptyHint = emptyHint(mode, query);
  const pinnedCommands =
    query.trim() === "" && rows.some((row) => row.kind === "command" && row.recent);
  const cut = ranked.length > rows.length;
  state.showSection = cut || (showingRecent && rows.length > 0) || pinnedCommands;
  state.sectionLabel = sectionLabel(mode, cut ? { drawn: rows.length, of: ranked.length } : null);
}
