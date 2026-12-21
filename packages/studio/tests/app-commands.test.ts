/**
 * The app's whole command set, as the browserless CI checks read it.
 *
 * `src/commands/app-commands.ts` exists so `check-command-levels`, `check-chrome-budget` and
 * `check-shot-contract` can see the records that live beside their implementations rather than in
 * `commands/defaults.ts`. Two properties make that work, and both are asserted here: the set is
 * internally consistent (no duplicate ids, no misplacements, no toggles, no chord conflicts), and
 * the module loads in a BARE Bun process. The second is the fragile one — a `document` read added
 * at module scope anywhere in the import graph would break `check-shot-contract` in CI with a stack
 * trace nobody would connect to this file, so the subprocess test below fails here instead.
 */
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";
import { appCommandSet, defaultCommandSet, noopStage } from "../src/commands/app-commands";
import { checkPlacements } from "../src/commands/levels";
import { checkChromeBudget, dockTabs } from "../src/commands/budget";
import { railDeclarations } from "../src/panels/panel-registry";
import { emptyContext } from "../src/commands/context";
import { createCommandRegistry } from "../src/commands/registry";
import type { AnyCommand, Command } from "../src/commands/registry";
import type { CommandArgValues } from "../src/commands/command-args";
import type { ShortcutPointerContext } from "../src/editor/shortcuts";

const COMMANDS = appCommandSet();

/**
 * A record from the erased list, typed back to the argument record its `args` schema declares.
 * `AnyCommand` is `Command<never>` only so one array can hold records of every argument type.
 */
function withArgs(command: AnyCommand | undefined): Command<CommandArgValues> | undefined {
  /* SAFETY: callers pass only records that declare an `args` object schema (view.setAssistant's
     `{ open }`, view.setRightTab's `{ tab }`), and each run reads its args through the
     command-args readers (`booleanArg`, `enumArg`), which take a CommandArgValues record. */
  return command as Command<CommandArgValues> | undefined;
}

describe("the set", () => {
  /*
   * REGISTER IT. The docstring above has claimed "no duplicate ids, no chord conflicts" since this
   * file was written, and nothing asserted it: every test here reads the ARRAY, and both invariants
   * live in `registry.register`, which nothing called.
   *
   * They were latent for as long as the app had two registries — `editor/context-menu.ts` built its
   * own for the popover, so its `edit.copy` and the chord table's `edit.copy` never met, and its
   * `edit.pasteAfter` could claim ⌘V while `edit.paste` already held it in the same scope.
   * Composing that family into the app registry turned both into a boot crash, and this is the test
   * that would have said so first.
   */
  test("registers — which is where duplicate ids and chord conflicts are refused", () => {
    for (const mac of [true, false]) {
      const registry = createCommandRegistry({ getContext: emptyContext, mac });
      expect(() => registry.registerAll(appCommandSet())).not.toThrow();
      expect(registry.list().length).toBe(COMMANDS.length);
    }
  });

  test("covers every contribution point the bootstrap composes", () => {
    const namespaces = new Set(COMMANDS.map((c) => c.id.split(".")[0]));
    expect([...namespaces].toSorted()).toEqual([
      // `app.preferences` — ⌘, the application-preferences sheet (Appearance · Assistant ·
      // Accounts · Keyboard). Application configuration, as distinct from `settings.*`, which
      // Configures a project.
      "app",
      // `assistant.*` — the six ai.md §3.0 records (Focus Composer, New Chat, Chat History, Attach
      // Selection, Retry, Stop). The `Assistant` category has existed in `commands/levels.ts` since
      // The taxonomy landed and held ZERO records: every one of these was a button in the chat view
      // And nothing else, so none was in the palette, bindable, or reachable by name.
      "assistant",
      "canvas",
      "collab",
      "collection",
      // `content.*` — the content-entry verbs (site-architecture.md §7.4, §7.6): create one seeded
      // From its collection's schema, open one where it is written, mark one a draft, and choose
      // Whether drafts are listed; and the Content home's own (which collection it shows, and that
      // Collection's view, search, language and rescan, studio.md §22.5). The draft pair are `set*` because a toggle against unstated state can
      // Publish something the author believed was private.
      "content",
      "data",
      "diff",
      "document",
      "edit",
      "file",
      // The inline-format family — the app's first `caret`-scoped chords, and the case §13.2 uses
      // To justify `level` and `keyScope` being two fields.
      "format",
      "formula",
      "git",
      "grid",
      "help",
      // `i18n.*` — the translation verbs. Four of the five live in `i18n/i18n-commands.ts` and are
      // About FILES (a translation is a sibling document, not a re-rendering of one); the fifth,
      // `i18n.switchLocale`, is a rendering context and is declared with the other per-pane ones in
      // `canvas/canvas-utils.ts`. One namespace either way, because "which language" is one idea.
      "i18n",
      // `insert.data` — a `${…}` merge tag placed at the live caret. Its one definition site is
      // `canvas/canvas-render.ts`, beside `selection.set`: both name what the pane points at.
      "insert",
      "inspector",
      "media",
      // `outline.expandAll` and `outline.collapseAll` — the Outline action bar's two verbs
      // (studio.md §5.2), which are also palette verbs and change view state only.
      "outline",
      // `packages.remove` — uninstalling an extension's dependency, which the Extensions section
      // And the Packages table both render from.
      "packages",
      "palette",
      // `pane.splitRight` — the pane model (a parallel workstream).
      "pane",
      // One `panel.focus.<id>` per Navigator panel, generated from the panel registry's own roster.
      "panel",
      "project",
      "publish",
      "redirects",
      "search",
      "selection",
      "settings",
      "style",
      // `styles.open` — the Project Styles editor over `project.json`, a peer of `settings.open`
      // And the second named door into one document. NOT a member of `style.*`, which are the
      // Style inspector's SELECTION-level verbs over one element: the levels are the distinction,
      // And the plural is how the ids carry it.
      "styles",
      "view",
      // `workspace.focus.<id>` — ⌘1–5, one record per workspace, each running `view.setWorkspace`'s
      // Own path. A chord carries no argument, which is why the setter cannot hold them itself.
      "workspace",
    ]);
  });

  /*
   * The gear menu is a rendering of a placement, so what it holds is a fact about the RECORDS —
   * and the synthetic registries in `tests/settings-menu.test.ts` cannot see the real ones.
   */
  test("the gear menu is the settings family, and only the settings family", () => {
    const inMenu = COMMANDS.filter((c) => (c.menus ?? []).includes("settings/menu"))
      .map((c) => c.id)
      .toSorted();
    // Preferences and Project Settings; Styles is a workspace the top bar already names (§17.1).
    expect(inMenu).toEqual(["app.preferences", "settings.open"]);
    // The ⬢ menu is unchanged by this: `styles.open` never declared it.
    const overflow = COMMANDS.filter((c) => (c.menus ?? []).includes("commandbar/overflow"));
    expect(overflow.map((c) => c.id)).not.toContain("styles.open");
  });

  test("has no duplicate ids — a capability has exactly one definition site", () => {
    const seen = new Map<string, number>();
    for (const command of COMMANDS) {
      seen.set(command.id, (seen.get(command.id) ?? 0) + 1);
    }
    expect([...seen].filter(([, count]) => count > 1)).toEqual([]);
  });

  test("satisfies the level × placement matrix", () => {
    expect(checkPlacements(COMMANDS)).toEqual([]);
  });

  test("stays inside the chrome budget", () => {
    // The rail rows are OBSERVED from the panel registry, which `appCommandSet()` has already
    // Populated by generating the ⌘1–8 records from it.
    const docks = dockTabs(railDeclarations());
    expect(checkChromeBudget({ commands: COMMANDS, docks })).toEqual([]);
  });

  test("every toggle that survives is a CHORD, and has an idempotent counterpart", () => {
    // §13.5's idempotence rule governs the SCRIPTING surface, and `isScriptable()` already refuses
    // These three. They stay as records because ⌘B is a gesture a human makes while looking at the
    // Dock — what the rule forbids is a caller that cannot see the state naming a delta against it.
    // So the obligation is a setter beside each one, and this asserts the pairing rather than the
    // Absence.
    const toggles = COMMANDS.filter((c) => /\.toggle[A-Z]/.test(c.id)).map((c) => c.id);
    // `view.toggleBottomDock` sits last because it is `shell.ts`'s record now, composed after
    // `commands/defaults.ts`'s: the Bottom dock (§16.3) is on the shell record, so its verbs are
    // Declared beside the state they write, like the other two docks' setters.
    expect(toggles).toEqual([
      "view.toggleNavigator",
      "view.toggleInspector",
      "document.togglePinned",
      "view.toggleBottomDock",
    ]);
    const ids = new Set(COMMANDS.map((c) => c.id));
    expect(ids.has("view.setNavigator")).toBe(true);
    expect(ids.has("view.setRightPanel")).toBe(true);
    // Pin is the bargain: a ⌘-chord a human presses while looking at the tab, paired with the
    // Setter a script uses because a script cannot see that state. `pane.toggleZoom` was the
    // Fourth such pair and is gone with the state it wrote — nothing that draws ever read it.
    expect(ids.has("document.setPinned")).toBe(true);
    // The Bottom dock (§16.3) discharged the handoff: it is on the `shell` record, `DOCK_IDS` is
    // Left/right/bottom, and ⌘J's setter landed with it.
    expect(ids.has("view.setBottomDock")).toBe(true);
    expect(ids.has("view.setBottomTab")).toBe(true);
  });

  test("this workstream's own records add no toggle", () => {
    const namespaces = new Set(["canvas", "collection", "data", "formula", "inspector", "state"]);
    const added = COMMANDS.filter((c) => namespaces.has(c.id.split(".")[0] ?? ""));
    expect(added.filter((c) => /\.toggle[A-Z]/.test(c.id))).toEqual([]);
  });

  test("the injected getters are real — closing the Assistant reads the tab it is closing", () => {
    // `appCommandSet()` supplies stand-in deps so the CI checks can read DECLARATIONS in a bare Bun
    // Process. They still have to be honest functions: `view.setAssistant {open:false}` only acts
    // When the Assistant is the tab on screen, so it calls the getter rather than assuming.
    const byId = new Map(COMMANDS.map((c) => [c.id, c]));
    const setAssistant = withArgs(byId.get("view.setAssistant"))!;
    expect(() => setAssistant.run(emptyContext(), { open: false })).not.toThrow();
    expect(() => setAssistant.run(emptyContext(), { open: true })).not.toThrow();
  });

  test("every declared args schema is an object schema with named properties", () => {
    for (const command of COMMANDS) {
      if (!command.args) {
        continue;
      }
      const schema = command.args;
      expect(schema.type).toBe("object");
      expect(Object.keys(schema.properties ?? {}).length).toBeGreaterThan(0);
    }
  });

  test("every record carries a title and a level", () => {
    for (const command of COMMANDS) {
      expect(command.title).toBeTruthy();
      expect(command.level).toBeTruthy();
    }
  });

  test("`defaultCommandSet` is the name the three checks import by", () => {
    expect(defaultCommandSet).toBe(appCommandSet);
  });
});

describe("the ids the screenshot manifest names now have records", () => {
  const ids = new Set(COMMANDS.map((c) => c.id));

  test.each([
    "canvas.setEditZoom",
    "canvas.setMode",
    "canvas.setZoom",
    "collection.editInGrid",
    "data.expandRow",
    "data.openGrid",
    "formula.editDef",
    "formula.editEvent",
    "formula.openWorkspace",
    "inspector.setSection",
    "project.new",
    "selection.set",
    "settings.open",
    "style.openSelectorMenu",
    "view.setActivity",
    "view.setAssistant",
    "view.setNavigator",
    "view.setRightPanel",
    "view.setRightTab",
    "view.setTheme",
  ])("%s", (id) => {
    expect(ids.has(id)).toBe(true);
  });

  test("the convergences resolve to records that already existed", () => {
    // `search.openPalette` → `palette.open`; `element.convertToComponent` →
    // `selection.convertToComponent`. Neither gets a second record — the manifest step changes.
    expect(ids.has("palette.open")).toBe(true);
    expect(ids.has("selection.convertToComponent")).toBe(true);
    expect(ids.has("search.openPalette")).toBe(false);
    expect(ids.has("element.convertToComponent")).toBe(false);
  });
});

describe("the injected no-op deps", () => {
  test("the canvas keyboard's records are declared against a stage that does nothing", () => {
    /* `canvasCommands()` takes a live stage accessor, and the projection hands it a no-op one — the
       checks read `id`, `level`, `menus` and `args`, never behaviour. Running one here is what
       proves the stub is a stage and not an `undefined` waiting to throw the first time a check
       (or the palette's `enablement`) reaches it. */
    /* SAFETY: canvas.zoomReset declares no `args` (its run reads only the context), so it is a
       Command<void>; AnyCommand erases that to never only so one array can hold every record. */
    const zoom = appCommandSet().find((command) => command.id === "canvas.zoomReset") as
      | Command
      | undefined;
    expect(zoom).toBeDefined();
    expect(() => zoom?.run(emptyContext())).not.toThrow();
    // …and the stage itself is a STAGE: the zoom verbs only reach it with a document open, which
    // No check has, so nothing else would ever prove it is not an `undefined` waiting to throw.
    const stage: ShortcutPointerContext = noopStage();
    expect(stage.canvasMode).toBe("design");
    expect(() => {
      stage.setPan(0, 0);
      stage.applyTransform();
    }).not.toThrow();
  });

  const byId = new Map(COMMANDS.map((c) => [c.id, c]));

  test("a predicate that reads a dep answers rather than throwing", () => {
    // `canvas.setEditZoom`'s `enablement` calls the injected `getCanvasMode`. A check that
    // Evaluates predicates (the palette's own rendering, and anything that grows out of it) must
    // Not blow up on the CI-shaped dep set.
    const command = byId.get("canvas.setEditZoom");
    expect(command?.enablement?.(emptyContext())).toBe(false);
  });

  test("a `run` that reaches a dep is inert", () => {
    const command = withArgs(byId.get("view.setRightTab"));
    expect(() => command?.run(emptyContext(), { tab: "style" })).not.toThrow();
  });
});

describe("bare-Bun loadability", () => {
  test("the module imports with no DOM, which is what the checks job gives it", () => {
    const entry = fileURLToPath(new URL("../src/commands/app-commands.ts", import.meta.url));
    const result = Bun.spawnSync({
      cmd: [
        process.execPath,
        "-e",
        `const m = await import(${JSON.stringify(entry)});` +
          `if (m.defaultCommandSet().length === 0) { throw new Error("empty set"); }`,
      ],
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(new TextDecoder().decode(result.stderr)).toBe("");
    expect(result.exitCode).toBe(0);
  });
});
