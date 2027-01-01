/**
 * Registry.ts — one definition site per action.
 *
 * A {@link Command} is the whole record of a capability: its name, its containment level, the
 * predicate that decides whether it is available, the one sentence that says why it is not, its
 * default chord, and the surfaces it belongs in. Every surface — Command Bar, palette, rail,
 * context menus, the block action bar, the keymap, `__jxAutomation` and the assistant's tools —
 * becomes a RENDERING of these records. A surface may choose whether to show a command; it may
 * never decide what it is called, when it is available, or what it does (§13).
 *
 * Four things fail loudly at registration rather than degrading into a surface disagreement:
 *
 * - A duplicate id — the second definition site the whole design exists to prevent;
 * - A chord already claimed in the same `keyScope` (see `keymap.ts`) — this is exactly how ⌘W came
 *   to disagree with the tab strip's × button;
 * - A `menus` placement the level × placement matrix does not admit (see `levels.ts`), so a
 *   selection-level verb cannot appear in the Command Bar even in a hand-written test app;
 * - An `aiTool` projection that cannot be completed (see {@link AiToolProjection}): a name that is
 *   not snake_case or is already another record's, a projection with no `report`, an
 *   application-level record, a selection-level record that declares the `paths` the bridge
 *   supplies, or a gated record with no `requires` sentence for the model to act on.
 *
 * `when` / `enablement` are `(ctx) => boolean` closures, modelled on the shipped
 * `services/gated-registry.ts` `ToolAvailability`, and `requires` is ONE string with three
 * consumers: the disabled control's tooltip, the palette row's grey subtitle and the agent's
 * refusal message. §13.1 rejects a serialisable string DSL; do not add one.
 *
 * The registry takes its context by injection (`getContext`), so nothing here imports a state
 * module. That is what lets the CI checks import the command set in a bare Bun process and lets
 * every test build the exact state it wants to assert against. The one store it reaches is the
 * notification store, through `run-reported.ts`, and only from `handleKeyEvent`: a chord's refusal
 * has no caller to hand it to, so the registry files it where every other surface's refusal goes.
 */

import { createKeymap } from "./keymap";
import type { KeyChordEvent, Keymap, KeymapMatch } from "./keymap";
import { checkRecordPlacements } from "./levels";
import type { Category, KeyScope, Level, Placement } from "./levels";
import { isFunction } from "@jxsuite/schema/guards";
import { coerceArgs } from "./command-args";
import type { CommandArgsSchema, CommandArgValues } from "./command-args";
import { runReported } from "./run-reported";
import type { CommandContext } from "./context";

/** How an action's effect is undone — surfaced to the user before an agent runs it. */
export type UndoScope = "document" | "project" | "none";

/**
 * One capability, defined once.
 *
 * @template A The argument record `run` receives. Defaults to `void` for the (common) case of a
 *   command that takes none.
 */
export interface Command<A = void> {
  /** `"<category>.<verb>"` — the same namespace `scripts/screenshots/manifest.json` addresses. */
  id: string;
  /** Imperative human name. The ONLY place this action is named. */
  title: string;
  category: Category;
  /** REQUIRED containment level, checked against every declared placement. */
  level: Level;
  /** Keyboard dispatch scope. Deliberately separate from {@link Command.level}. */
  keyScope?: KeyScope;
  /** Icon key, resolved through the activity bar's existing icon map. */
  icon?: string;
  /** Hide entirely. Default: always visible. */
  when?: (ctx: CommandContext) => boolean;
  /** Show but disable. Defaults to {@link Command.when}. */
  enablement?: (ctx: CommandContext) => boolean;
  /** The human reason, e.g. "an element selection". Tooltip, palette subtitle, agent refusal. */
  requires?: string;
  /** Default chord(s), e.g. `"mod+shift+p"`. User overrides layer on top. */
  keybinding?: string | readonly string[];
  /**
   * JSON Schema for {@link Command.run}'s args — the palette's prompt, the AI tool's params, the
   * shot check's contract AND what {@link CommandRegistry.run} coerces the received record against
   * before `run` sees it (`command-args.ts`'s `coerceArgs`). One object, four readers.
   */
  args?: CommandArgsSchema;
  /**
   * The palette may run this with no arguments, though its {@link Command.args} has several. Only
   * for a command whose bare run does something useful from anywhere it is enabled.
   */
  runsBare?: boolean;
  /** Surfaces this command renders in. Defaults to `["palette"]`. */
  menus?: readonly Placement[];
  /**
   * `context/pane` only: the rows this record contributes to ONE pane's menu, each refusal answered
   * for that pane. It is never a focus read: the menu is about the pane it was opened on, wherever
   * the keyboard is (`studio-ui-guidelines.md` §12.1). An empty answer draws nothing.
   */
  paneRows?: (paneId: string) => readonly PaneRow[];
  /** Menu ordering key: "1_clipboard", "3_structure", "9_danger". */
  group?: string;
  /**
   * Position within its {@link Command.group}, lower first. A command without one follows the
   * ordered commands of its group, by title. A group whose members have a reading order of their
   * own (Undo before Redo) states it here, because the title is an accident of the language.
   */
  order?: number;
  /**
   * How the effect is undone. Also the LEDGER SCOPE of a bridged write:
   * `services/ai-command-tools.ts` records one "Changed N files" entry per path a projected run
   * touched, and it reads this field to know whether there was a write at all and whether ⌘Z can
   * reach it. A record that writes and forgets `undo` is invisible to the ledger.
   */
  undo?: UndoScope;
  destructive?: boolean;
  /**
   * Opt-in projection to the assistant. DECLARING IT MAKES A TOOL — see {@link AiToolProjection}.
   * The human's gate and the agent's gate stay one predicate because the tool IS `run`.
   */
  aiTool?: AiToolProjection<A>;
  run: (ctx: CommandContext, args: A) => void | Promise<void>;
}

/**
 * One row a record contributes to one pane's menu, its refusal answered for that pane. An absent
 * `label` is the record's `title`; `disabled` is the `requires` sentence, or null when it can run.
 */
export interface PaneRow {
  label?: string;
  args?: CommandArgValues;
  disabled: string | null;
}

/** What a projected command tells the model after `run` resolved. A string is a summary alone. */
export interface AiToolReport {
  /** ONE sentence describing the state the person now sees. Never "it worked". */
  summary: string;
  /** Structured facts the model can act on (a findings list). Reaches it as `ToolResult.data`. */
  data?: unknown;
  /**
   * Files this run changed, for the "Changed N files" ledger. Defaults from {@link Command.undo}:
   * `"document"` is the active document's path, `"project"` is `project.json`. A record with `undo:
   * "none"` MUST return it: a disk write with no path is exactly what the ledger exists to name,
   * and `tests/ai-command-tools.test.ts` holds every kept `undo: "none"` projection to it. An
   * idempotent verb whose run found the state it was asked for and wrote nothing returns `[]`, and
   * the ledger files nothing: the default is "what this record writes", not "what this run wrote",
   * and only the record can tell the two apart.
   */
  wrote?: readonly string[];
}

/**
 * Opt-in projection to the assistant. Declaring it MAKES a tool: `services/ai-command-tools.ts`
 * lists one per record that carries it, `execute` is `registry.run(id)`, `parameters` is the
 * record's own `args` object, and the tool is advertised exactly while `isEnabled(id)` holds (a
 * selection-level record composes through `selection.setPaths`, so its tool takes `paths` and is
 * advertised while a canvas document is open). Nothing else about the tool is written anywhere, so
 * nothing can forget to write it — issue 273 was forty-seven declarations that reached the
 * assistant from none of them, because each waited on a hand-registered tool nobody wrote.
 *
 * A projection without a `report` does not compile. `run` returns void, and a tool that can only
 * say "done" is one the model builds its next three edits on blind.
 *
 * @template A The argument record `run` receives — `report` reads the same one.
 */
export interface AiToolProjection<A = void> {
  /** Snake_case; unique across records AND the hand-registered tools (both asserted). */
  name: string;
  /**
   * The one description. The prompt blurb is derived from it (`name(params) — description`), and
   * the bridge appends the undo scope and the destructive flag, so say neither here.
   */
  description: string;
  /**
   * Called after `run` resolved. `before` is the context the verb ran against (for a selection
   * verb: after the selector step), `after` is the context now. May close over module state, as
   * `enablement` closures already do; never over injected deps, because the view reads the LIVE
   * record and `appCommandSet()`'s no-op instances are what the tests read. Refusals are `run`'s
   * job (throw); `report` only describes. One that throws anyway is answered as a failure that says
   * the run happened, with the ledger filed from `undo`'s defaults — never as a refusal.
   */
  report: (facts: {
    before: CommandContext;
    after: CommandContext;
    args: A;
  }) => string | AiToolReport;
}

/**
 * A command of unknown argument type, as stored.
 *
 * `never` (not `unknown`) is what makes an arbitrary `Command<A>` assignable: `run` is
 * contravariant in its argument, so a handler taking `{ path }` satisfies one taking `never`.
 */
export type AnyCommand = Command<never>;

/** `<namespace>.<verb>`, lowercase namespace, at least two dot-separated segments. */
const ID_PATTERN = /^[a-z][a-z\d]*(\.[a-zA-Z\d]+)+$/;

/**
 * `snake_case`, the wire shape every function-calling API accepts unquoted. A tool name is what the
 * model TYPES, so a projection named `deleteNode` or `delete-node` is refused here rather than
 * discovered as a model that keeps misspelling it.
 */
const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;

/** Thrown when a command is invoked while its own predicate refuses it. */
export class CommandUnavailableError extends Error {
  readonly commandId: string;
  /** The `requires` sentence, or a generic fallback when the record did not supply one. */
  readonly requires: string;

  constructor(commandId: string, requires: string) {
    super(refusalSentence(commandId, requires));
    this.name = "CommandUnavailableError";
    this.commandId = commandId;
    this.requires = requires;
  }
}

/** Wording shared by the disabled tooltip, the palette subtitle and the agent's refusal. */
const GENERIC_REQUIREMENT = "a different studio state";

/** The one refusal sentence. `CommandUnavailableError` and `refusalMessage` must not diverge. */
function refusalSentence(commandId: string, requires: string): string {
  return `Command "${commandId}" is not available right now — it requires ${requires}.`;
}

export interface CommandRegistry {
  /** Define a command. Throws on a duplicate id, a chord conflict or a misplacement. */
  register: <A>(command: Command<A>) => void;
  /** Define many, in order. Not transactional: the throwing record is the one that failed. */
  registerAll: (commands: readonly AnyCommand[]) => void;
  get: (id: string) => AnyCommand | undefined;
  /** Every command, in registration order. */
  list: () => readonly AnyCommand[];
  /** Commands whose `when` holds right now — what a surface iterates. */
  visible: () => readonly AnyCommand[];
  /** Commands declaring `placement`, visible right now, sorted by `group` then title. */
  forPlacement: (placement: Placement) => readonly AnyCommand[];
  /**
   * Every command declaring `placement`, hidden ones included, in `forPlacement`'s order. A surface
   * that answers per subject rather than for the focus reads membership here.
   */
  declaredIn: (placement: Placement) => readonly AnyCommand[];
  isVisible: (id: string) => boolean;
  isEnabled: (id: string) => boolean;
  /** The `requires` sentence when a visible command is disabled; `undefined` when it is usable. */
  disabledReason: (id: string) => string | undefined;
  /** The full refusal sentence, for an agent or a tooltip. `undefined` when the command is usable. */
  refusalMessage: (id: string) => string | undefined;
  /**
   * Run a command. Throws on an unknown id, {@link CommandUnavailableError} when refused, or a
   * `RangeError` naming the argument when `args` does not fit the record's schema — synchronously,
   * before `run` is entered, whichever surface the call came from.
   */
  run: (id: string, args?: CommandArgValues) => void | Promise<void>;
  /** The chord index, conflict-checked at registration. */
  keymap: Keymap;
  /** Resolve a keyboard event through a scope stack and run what it hits. */
  handleKeyEvent: (event: KeyChordEvent, scopeStack: readonly KeyScope[]) => string | undefined;
  /** The context the predicates are currently reading — exposed for surfaces that need a snapshot. */
  context: () => CommandContext;
}

export interface CommandRegistryOptions {
  /** The live context. Called per predicate evaluation; a reactive record makes this free. */
  getContext: () => CommandContext;
  /** Format chords with mac glyphs. Defaults to platform detection inside the keymap. */
  mac?: boolean;
}

/**
 * Refuse an `aiTool` declaration that cannot be completed into a tool.
 *
 * Each is a thrown `Error` naming the record, in the idiom of the id/title/placement checks above
 * it, because the alternative is the failure issue 273 catalogued: a declaration that reaches the
 * model as a tool it cannot use, or does not reach it at all. `report` is required by the TYPE as
 * well; the runtime check is for the JS caller `tsc` cannot stop.
 */
function checkProjection(command: AnyCommand, toolNames: ReadonlyMap<string, string>): void {
  const tool = command.aiTool;
  if (!tool) {
    return;
  }
  if (!TOOL_NAME_PATTERN.test(tool.name)) {
    throw new Error(`command "${command.id}" aiTool name "${tool.name}" is not snake_case`);
  }
  const claimant = toolNames.get(tool.name);
  if (claimant !== undefined) {
    throw new Error(
      `command "${command.id}" aiTool name "${tool.name}" is already projected by "${claimant}"`,
    );
  }
  if (!isFunction(tool.report)) {
    throw new TypeError(
      `command "${command.id}" declares aiTool without a report: a tool that can only say ` +
        `"done" is refused`,
    );
  }
  if (command.level === "application") {
    throw new Error(
      `command "${command.id}" is application-level and cannot project to the assistant: an ` +
        `application verb acts on the editor, which the model cannot see`,
    );
  }
  /* The bridge composes a selection-level verb through `selection.setPaths` and merges the
     selector's `paths` property in FRONT of the record's own `args`, so a record that declares its
     own `paths` would have two definitions of one argument — the model would read the record's
     description and the bridge would hand the value to the selector. */
  const properties = command.args?.properties;
  if (command.level === "selection" && properties && Object.hasOwn(properties, "paths")) {
    throw new Error(
      `command "${command.id}" is selection-level and may not declare "paths": the assistant ` +
        `supplies it`,
    );
  }
  if ((command.when || command.enablement) && !command.requires) {
    throw new Error(
      `command "${command.id}" projects to the assistant but has no requires sentence; ` +
        `"${GENERIC_REQUIREMENT}" is not a refusal a model can act on`,
    );
  }
}

/**
 * Build an empty registry.
 *
 * There is deliberately no module-level singleton here: the app creates one in its bootstrap and
 * passes it down, so tests, the CI checks and a future second window each get their own.
 */
export function createCommandRegistry(options: CommandRegistryOptions): CommandRegistry {
  const commands = new Map<string, AnyCommand>();
  const keymap = createKeymap(options.mac === undefined ? {} : { mac: options.mac });
  /** Projected tool name → the id that claimed it. A second claimant is refused by name. */
  const toolNames = new Map<string, string>();

  function mustGet(id: string): AnyCommand {
    const command = commands.get(id);
    if (!command) {
      throw new Error(`unknown command "${id}"`);
    }
    return command;
  }

  function visibleWith(command: AnyCommand, ctx: CommandContext): boolean {
    return command.when?.(ctx) ?? true;
  }

  function enabledWith(command: AnyCommand, ctx: CommandContext): boolean {
    if (!visibleWith(command, ctx)) {
      return false;
    }
    // `enablement` defaults to `when`: a command that only declared `when` is enabled exactly when
    // It is shown, which is the behaviour every existing hand-wired control already has.
    return command.enablement?.(ctx) ?? true;
  }

  const registry: CommandRegistry = {
    register(command) {
      if (!ID_PATTERN.test(command.id)) {
        throw new Error(
          `invalid command id "${command.id}" — ids are "<category>.<verb>", ` +
            `e.g. "selection.duplicate" or "view.toggleDock.right"`,
        );
      }
      if (commands.has(command.id)) {
        throw new Error(
          `duplicate command id "${command.id}" — a capability has exactly one definition site`,
        );
      }
      if (!command.title) {
        throw new Error(
          `command "${command.id}" has no title — the record is where actions are named`,
        );
      }
      const violations = checkRecordPlacements(command);
      if (violations.length > 0) {
        throw new Error(`command "${command.id}" ${violations[0]!.message}`);
      }
      checkProjection(command, toolNames);
      // Chord conflicts throw from the keymap; do this LAST so a rejected record leaves the
      // Registry untouched in every failure mode — the tool name is claimed only after it.
      keymap.add(command);
      commands.set(command.id, command);
      if (command.aiTool) {
        toolNames.set(command.aiTool.name, command.id);
      }
    },
    registerAll(list) {
      for (const command of list) {
        registry.register(command);
      }
    },
    get(id) {
      return commands.get(id);
    },
    list() {
      return [...commands.values()];
    },
    visible() {
      const ctx = options.getContext();
      return [...commands.values()].filter((command) => visibleWith(command, ctx));
    },
    declaredIn(placement) {
      return [...commands.values()]
        .filter((command) => (command.menus ?? ["palette"]).includes(placement))
        .toSorted(
          (a, b) =>
            (a.group ?? "").localeCompare(b.group ?? "") ||
            (a.order ?? Number.POSITIVE_INFINITY) - (b.order ?? Number.POSITIVE_INFINITY) ||
            a.title.localeCompare(b.title),
        );
    },
    forPlacement(placement) {
      const ctx = options.getContext();
      return registry.declaredIn(placement).filter((command) => visibleWith(command, ctx));
    },
    isVisible(id) {
      return visibleWith(mustGet(id), options.getContext());
    },
    isEnabled(id) {
      return enabledWith(mustGet(id), options.getContext());
    },
    disabledReason(id) {
      const command = mustGet(id);
      const ctx = options.getContext();
      return enabledWith(command, ctx) ? undefined : (command.requires ?? GENERIC_REQUIREMENT);
    },
    refusalMessage(id) {
      const reason = registry.disabledReason(id);
      return reason === undefined ? undefined : refusalSentence(id, reason);
    },
    run(id, args = {}) {
      const command = mustGet(id);
      const ctx = options.getContext();
      if (!enabledWith(command, ctx)) {
        throw new CommandUnavailableError(id, command.requires ?? GENERIC_REQUIREMENT);
      }
      /* Availability first, argument second. The schema is coerced HERE, once, for every caller —
         the palette, `__jxAutomation`, the assistant's tool and a chord — rather than inside each
         `run` body, so a caller that passes a value the record does not declare is refused with the
         sentence the palette would show before the implementation is entered. The `run` bodies keep
         their typed readers; `coerceArgs` dispatches to the same functions, so the two cannot
         disagree. A record with no `args` takes whatever it was handed, as it always has. */
      const coerced = command.args ? coerceArgs(id, command.args, args) : args;
      /* SAFETY: a stored record is `Command<never>` because the map erases each record's own `A`.
         The runtime contract for that erased `A` is the record's `args` schema, which `coerceArgs`
         has just applied (every key its reader's return value, an undeclared key refused); a
         record with no schema takes the caller's record as it always has. */
      return command.run(ctx, coerced as never);
    },
    keymap,
    handleKeyEvent(event, scopeStack) {
      /* NARROWEST AVAILABLE wins, not narrowest.
         A chord bound to a command whose `when` is false is not a hit — the key falls through to
         the browser rather than being swallowed by an action that is not there. It used to fall
         through to the browser and NOWHERE ELSE: `resolveEvent` answers with the first scope that
         binds the chord, so a hidden narrow binding also hid every wider one behind it. That is a
         defect the caret scope was about to make real. `format.link` binds ⌘K at `caret`, and the
         caret stack is live in every parent-realm text field too (`caret.active` folds both, by
         design — see `commands/context.ts`); its `when` is false there, so ⌘K would have resolved
         to a hidden record and stopped reaching `palette.open`, and the omnibox would have gone
         quiet in every panel field with nothing to show for it.
         Walking the stack one scope at a time and taking the first VISIBLE claimant is what
         "shadowing" has to mean: a command shadows a wider one while it is THERE. */
      let hit: KeymapMatch | undefined;
      for (const scope of scopeStack) {
        const match = keymap.resolveEvent(event, [scope]);
        if (match && registry.isVisible(match.commandId)) {
          hit = match;
          break;
        }
      }
      if (!hit) {
        return;
      }
      // Visible but disabled — ⌘Z with no history, Delete on the root. The chord IS claimed (the
      // Action exists here, it just cannot act right now, and letting the browser have it would be
      // Worse), but running it would throw CommandUnavailableError straight out of the keydown
      // Listener. Claim it silently instead of making every caller wrap dispatch in a try/catch.
      if (!registry.isEnabled(hit.commandId)) {
        return hit.commandId;
      }
      /* An ARGUMENT refusal is the one refusal that can still happen here, and it is REPORTED
         rather than thrown. A chord runs its record with `{}`, and `run` coerces that against the
         schema first, so a record whose schema requires a key cannot be a chord — every shipped
         keybinding is held to `required: []` by the sweep in `tests/command-args.test.ts`, and a
         user's own keymap override that binds one anyway hears about it as a Problems row naming
         the command and the key, rather than as a chord that silently does nothing. It used to
         leave as a `RangeError` out of the keydown listener, which named the same things to the
         console and to nobody; `run-reported.ts` is what catches that shape, and the rejection a
         `run` body may produce later, for every surface alike. A gate that closes BETWEEN the
         `isEnabled` above and `run`'s own re-read is reported the same way, and that is a choice:
         the silent claim above is for a chord the person can see is disabled, while a gate that
         moved under the chord is state the person cannot see, and the `requires` sentence in
         Problems is the one account of why nothing happened. */
      void runReported(registry, hit.commandId, undefined, "Keyboard");
      return hit.commandId;
    },
    context: options.getContext,
  };
  return registry;
}
