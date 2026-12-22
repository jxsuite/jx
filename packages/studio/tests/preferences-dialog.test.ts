/**
 * Preferences (⌘,) — `src/settings/preferences-dialog.ts` and `src/surfaces/preferences.json`.
 *
 * The surface Studio did not have. Four sections, and one assertion each for the hole it closes:
 * Appearance renders the theme nothing else rendered; Assistant hosts the provider form that used
 * to be locked inside the assistant panel; Accounts can revoke a credential nothing could revoke;
 * and Keyboard is GENERATED from the registry's own `shortcutReference()`, so it cannot drift from
 * the app or from `docs/studio/interface/shortcuts.md`.
 *
 * The shot contract forbids a screenshot of generated content (scripts/screenshots/README.md,
 * "Authoring notes"), so the keyboard sheet's guarantee is checked here instead: the rows come from
 * the registry, and a record registered after this file was written appears without this file
 * knowing about it.
 *
 * Everything is addressed by `part`, because the sheet is a document now: there is no `.prefs-nav`
 * or `.prefs-key` to find, and no `sp-dialog-wrapper` to dispatch at — the box, the underlay,
 * Escape, focus restoration and the Close button all belong to `jx-dialog`. The Assistant section's
 * two islands are surfaces of their own mounted inside this one, which is why opening on that
 * section settles in six turns rather than three.
 */
import {
  clearSeededSettings,
  flush,
  installMockPlatform,
  key,
  pointer,
  seedSettings,
} from "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CfConnection } from "../src/types";

// Keep the credentials gate deterministic: no managed proxy, no probe fetch.
void mock.module("../src/services/ai-models", () => ({
  aiConnection: () => ({ apiKey: "", baseUrl: "" }),
  backendProviders: () => ["openai-compat"],
  cachedModels: () => null,
  preferredModel: () => "gpt-4o",
  ensureProxyProbe: () => {},
  fetchAvailableModels: async () => [],
  getProxyDefaultModel: () => "",
  hasAiCredentials: () => Boolean(globalThis.localStorage.getItem("jx.ai.openaiKey")),
  resetModelCache: () => {},
  isManagedProxy: () => false,
  isProxyConfigured: () => false,
  modelContextWindow: () => {},
  modelToolSupport: () => {},
  // Every named export ai-managed-connect.ts imports must be here: a partial mock.module() of a
  // Module someone else imports is a SyntaxError at link time, not a missing stub at call time.
  proxyStateCode: () => {},
  proxyActionOffer: () => null,
  proxyListingFailure: () => null,
}));

installMockPlatform();

const {
  closePreferences,
  DEFAULT_PREFERENCES_SECTION,
  isPreferencesOpen,
  isPreferencesSection,
  openPreferences,
  preferencesCommands,
  preferencesSection,
  PREFERENCES_SECTIONS,
  registerPreferencesCommands,
} = await import("../src/settings/preferences-dialog");
const { adoptRemoteSettings } = await import("../src/services/settings/kernel");
const { initLayers } = await import("../src/ui/layers");
const { createCommandRegistry } = await import("../src/commands/registry");
const { emptyContext } = await import("../src/commands/context");
const { setActiveRegistry } = await import("../src/commands/active-registry");
const { checkPlacements } = await import("../src/commands/levels");
const { shell } = await import("../src/shell");
const { developerPanelsShown, setDeveloperPanelsShown } =
  await import("../src/settings/developer-panels");

/** The sheet itself, which is the surface's own root. */
function sheet(): HTMLElement | null {
  return document.querySelector<HTMLElement>('#layer-dialog jx-dialog[part="preferences"]');
}

function d<T extends Element = HTMLElement>(sel: string): T | null {
  return document.querySelector<T>(`#layer-dialog ${sel}`);
}

function dAll(sel: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`#layer-dialog ${sel}`)];
}

function part<T extends Element = HTMLElement>(name: string): T | null {
  return d<T>(`[part="${name}"]`);
}

function navItem(id: string): HTMLElement {
  return d(`[part="nav-item"][data-section="${id}"]`)!;
}

/** The section the focused nav item names, or `""` when the focus is not on one. */
function focusedSection(): string {
  const active = document.activeElement;
  return active instanceof HTMLElement && active.getAttribute("part") === "nav-item"
    ? (active.dataset["section"] ?? "")
    : "";
}

/**
 * One rule of the sheet's own style block, by the selector it is written under.
 *
 * For the handful of properties happy-dom resolves nothing for — padding among them — so a rule
 * that can only be read from the document is still read from somewhere.
 */
function sheetRule(selector: string): Record<string, string> {
  /* SAFETY: preferences.json is a committed surface document, and a surface's `style` block maps
     each selector to a declaration block whose property values are CSS strings. */
  const doc = JSON.parse(
    readFileSync(resolve(import.meta.dir, "../src/surfaces/preferences.json"), "utf8"),
  ) as { style: Record<string, Record<string, string>> };
  return doc.style[selector]!;
}

/**
 * Dismiss it the way a reader would: the platform's `close`, which is what a native `<dialog>`
 * raises however it was closed — Escape, the Close button, or a script.
 */
function dismiss(): void {
  sheet()?.dispatchEvent(new Event("close", { bubbles: true }));
}

/** A registry with two bound records, as the Keyboard sheet reads it. */
function registryWithChords() {
  const registry = createCommandRegistry({ getContext: emptyContext });
  registry.registerAll([
    {
      id: "test.save",
      title: "Save Everything",
      category: "File",
      level: "document",
      keybinding: "mod+shift+alt+s",
      menus: ["palette"],
      run: () => {},
    },
    {
      id: "test.silent",
      title: "No Chord At All",
      category: "File",
      level: "document",
      menus: ["palette"],
      run: () => {},
    },
  ]);
  return registry;
}

/** A registry with a conflict available in it, and one binding outside the global scope. */
function editorRegistry() {
  const registry = createCommandRegistry({ getContext: emptyContext, mac: true });
  registry.registerAll([
    {
      id: "file.save",
      title: "Save",
      category: "File",
      level: "document",
      keybinding: "mod+s",
      menus: ["palette"],
      run: () => {},
    },
    {
      id: "edit.redo",
      title: "Redo",
      category: "Edit",
      level: "document",
      keybinding: "mod+y",
      menus: ["palette"],
      run: () => {},
    },
    {
      id: "selection.delete",
      title: "Delete",
      category: "Selection",
      level: "selection",
      keyScope: "canvas",
      keybinding: "backspace",
      menus: ["palette"],
      run: () => {},
    },
  ]);
  return registry;
}

/** The command ids the sheet is currently showing, in sheet order. */
function boundIds(): string[] {
  return dAll('[part="key"]').map((el) => el.dataset.command!);
}

function keyRow(id: string): HTMLElement {
  return d(`[part="key"][data-command="${id}"]`)!;
}

/** The verbs one row offers, in the order it offers them. */
function rowButtons(id: string): string[] {
  return [...keyRow(id).querySelectorAll('[part="change"], [part="reset"]')].map((el) =>
    el.textContent.trim(),
  );
}

function rowButton(id: string, label: string): HTMLElement {
  const found = [
    ...keyRow(id).querySelectorAll<HTMLElement>('[part="change"], [part="reset"]'),
  ].find((el) => el.textContent.trim() === label);
  if (!found) {
    throw new Error(`row "${id}" offers no "${label}" button`);
  }
  return found;
}

/** Whether a kit button is drawing its pressed state, which it reflects as `data-selected`. */
function isSelected(el: HTMLElement): boolean {
  return el.dataset.selected !== undefined;
}

/** The "search by keystroke" toggle — the only action button outside a row. */
function keystrokeButton(): HTMLElement {
  return part("keystroke")!;
}

/** The search box's native control, which is the element a reader actually types into. */
function searchInput(): HTMLInputElement {
  return d<HTMLInputElement>('[part="key-search"] [part="input"]')!;
}

async function search(value: string): Promise<void> {
  const field = searchInput();
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await flush(3);
}

beforeEach(() => {
  closePreferences();
  localStorage.clear();
  // The kernel owns the keyboard layer, so a rebinding must not outlive its case in memory.
  clearSeededSettings();
  /* The three overlay layers and nothing else. There was an `sp-theme` element above them, because
     the chrome's tokens were declared ON it and reached only its descendants; the kit declares them
     at `:root` and the theme is a `data-theme` stamp on `<html>`, so the wrapper is not part of the
     fixture any more. Verified dead before deleting: all 38 tests here pass identically without it. */
  document.body.innerHTML = `
    <div id="layer-popover"></div><div id="layer-modal"></div><div id="layer-dialog"></div>
  `;
  initLayers();
  setActiveRegistry(null);
  shell.theme = "dark";
});

describe("the section list", () => {
  test("four sections, each with a title and a blurb, opening on Appearance", () => {
    expect(PREFERENCES_SECTIONS.map((section) => section.id)).toEqual([
      "appearance",
      "assistant",
      "accounts",
      "keyboard",
    ]);
    for (const section of PREFERENCES_SECTIONS) {
      expect(section.title).toBeTruthy();
      expect(section.blurb).toBeTruthy();
    }
    expect(DEFAULT_PREFERENCES_SECTION).toBe("appearance");
    expect(isPreferencesSection("keyboard")).toBe(true);
    expect(isPreferencesSection("updates")).toBe(false);
  });
});

describe("opening and closing", () => {
  test("opens as a platform dialog, not an inset blackout", async () => {
    void openPreferences();
    await flush(3);
    expect(isPreferencesOpen()).toBe(true);
    expect(part("headline")!.textContent).toBe("Preferences");
    // The platform owns the box, the backdrop and the focus: the surface renders a body into it.
    expect(sheet()!.querySelector('dialog[part="dialog"]')).not.toBeNull();
    expect(part("sheet")).not.toBeNull();
    expect(part("title")!.textContent).toBe("Appearance");
    closePreferences();
    await flush(2);
    expect(part("sheet")).toBeNull();
    expect(isPreferencesOpen()).toBe(false);
  });

  test("resolves when dismissed, and Escape's `close` event is the dismissal", async () => {
    const done = openPreferences("accounts");
    await flush(3);
    dismiss();
    expect(await done).toBeNull();
    await flush(2);
    expect(part("sheet")).toBeNull();
  });

  test("`cancel` dismisses too — the Close button fires it", async () => {
    const done = openPreferences();
    await flush(3);
    sheet()!.dispatchEvent(new Event("cancel", { bubbles: true }));
    expect(await done).toBeNull();
  });

  test("an unknown section falls back to Appearance rather than a blank pane", async () => {
    void openPreferences("updates");
    await flush(3);
    expect(preferencesSection()).toBe("appearance");
    expect(part("title")!.textContent).toBe("Appearance");
  });

  test("re-opening while up SELECTS the section instead of stacking a second sheet", async () => {
    void openPreferences("appearance");
    await flush(3);
    void openPreferences("accounts");
    await flush(3);
    expect(dAll('jx-dialog[part="preferences"]')).toHaveLength(1);
    expect(part("title")!.textContent).toBe("Accounts");
  });

  test("the nav switches sections in place", async () => {
    void openPreferences();
    await flush(3);
    pointer(navItem("accounts"), "click");
    await flush(3);
    expect(preferencesSection()).toBe("accounts");
    // The selected row is marked once, in the accessibility tree, and drawn from that.
    expect(navItem("accounts").getAttribute("aria-current")).toBe("true");
    expect(navItem("appearance").getAttribute("aria-current")).toBe("false");
  });

  test("the keyboard opens on the section that is showing, not on the first one", async () => {
    /* `showModal()` focuses the first focusable descendant, which is always Appearance, so opening
       on a section left the focus ring on one row while the selected fill and `aria-current` were on
       another: two rows looked active at once, and an arrow key moved from the wrong one. */
    void openPreferences("keyboard");
    await flush(6);
    /* By the attribute and not by `toBe(element)`: a live element is what this assertion would have
       to print on a failure, and printing one in this DOM is minutes of serialised tree. */
    expect(focusedSection()).toBe("keyboard");
    expect(navItem("keyboard").getAttribute("aria-current")).toBe("true");
    closePreferences();
    await flush(3);
    // And the default section is still the default section's item, not a special case.
    void openPreferences();
    await flush(6);
    expect(focusedSection()).toBe(DEFAULT_PREFERENCES_SECTION);
  });

  test("the nav names every section, in sheet order", async () => {
    void openPreferences();
    await flush(3);
    expect(dAll('[part="nav-item"]').map((el) => el.textContent.trim())).toEqual(
      PREFERENCES_SECTIONS.map((section) => section.title),
    );
  });

  test("closing when nothing is open is inert", () => {
    expect(() => closePreferences()).not.toThrow();
  });
});

describe("Appearance", () => {
  /* The title said "paints `sp-theme`" and the body never asserted it. That element is gone and
     `applyChromeTheme()` has one channel left — the `data-theme` stamp on `<html>`, which
     `chrome-theme.test.ts` owns. What this test actually covers is the SHEET: the pressed state
     repaints so the button does not lie about the theme the record now holds. */
  test("renders the theme the shell record holds, and choosing one repaints the row", async () => {
    void openPreferences("appearance");
    await flush(3);
    const buttons = dAll('[part="theme"]');
    expect(buttons.map((el) => el.dataset.theme)).toEqual(["light", "dark"]);
    expect(isSelected(buttons[1]!)).toBe(true);

    pointer(buttons[0]!, "click");
    await flush(3);
    expect(shell.theme).toBe("light");
    expect(localStorage.getItem("jx-studio-theme")).toBe("light");
    // And the sheet repaints so the pressed state is not a lie.
    expect(isSelected(dAll('[part="theme"]')[0]!)).toBe(true);
  });

  test("Show developer panels is off, and turning it on is stored and drawn (§5.1)", async () => {
    void openPreferences("appearance");
    await flush(3);
    /* SAFETY: `[part="developer-panels"]` is the Appearance section's one `jx-switch`, whose
       document installs a boolean `checked` accessor on the element. */
    const toggle = (): HTMLElement & { checked: boolean } =>
      dAll('[part="developer-panels"]')[0] as HTMLElement & { checked: boolean };
    expect(toggle().checked).toBe(false);
    expect(developerPanelsShown()).toBe(false);
    const input = toggle().querySelector("input")!;
    input.checked = true;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await flush(3);
    expect(developerPanelsShown()).toBe(true);
    expect(localStorage.getItem("jx.panels.developer")).toBe("true");
    expect(toggle().checked).toBe(true);
    setDeveloperPanelsShown(false);
  });
});

describe("Assistant", () => {
  test("hosts the provider form that used to be locked inside the assistant panel", async () => {
    void openPreferences("assistant");
    /* Six turns: the provider form is a mounted Jx document inside a mounted Jx document, so it is
       addressed by `part` and it is not there on the turn the sheet renders. */
    await flush(6);
    expect(part("assistant")).not.toBeNull();
    expect(part("ai-creds-form")).not.toBeNull();
    // Kit controls, not raw inputs with inline styles.
    expect(dAll('[part="ai-creds-form"] jx-textfield').length).toBeGreaterThan(0);
    // And the key is masked, which is the one thing about this form that must never regress.
    expect(d('[part="key"] [part="input"]')!.getAttribute("type")).toBe("password");
  });

  /**
   * The form is a document mounted in this sheet's own light DOM, so every rule the sheet writes as
   * a bare descendant reaches it. Two did: `[part="key"]` is the Keyboard sheet's binding ROW, and
   * it laid a 16px flex row over the API-key field (drawing it 24px tall beside the 20px endpoint
   * under it); `[part="title"]` is the section heading, and it set that size on the form's own
   * title. Each rule now says which of the two it means, and this is where the guest's side of it
   * is read — `tests/surface-part-names.test.ts` holds the sheet's side.
   */
  test("the sheet's own row and heading rules stop at the form it hosts", async () => {
    void openPreferences("assistant");
    await flush(6);
    const field = d('[part="ai-creds-form"] [part="key"]')!;
    expect(field.tagName.toLowerCase()).toBe("jx-textfield");
    // The kit's own host layout, not the binding row's: `flex` and `center` were the row's.
    expect(getComputedStyle(field).display).toBe("inline-flex");
    expect(getComputedStyle(field).alignItems).not.toBe("center");
    /* The heading rule is a CHILD of the sheet's section, and the form's title is a child of the
       form, so the selector cannot reach it. (The matcher in surface-part-names.test.ts is what
       proves the rule itself; this is the shape of the tree it relies on.) */
    const title = d('[part="ai-creds-form"] [part="title"]')!;
    expect(title.parentElement?.getAttribute("part")).toBe("ai-creds-form");
    // And the form's own title is no longer centred over a column that starts at the inline edge.
    expect(getComputedStyle(title).alignSelf).not.toBe("center");
  });

  test("a failed model listing wraps to a line of the form, not to an indented aside", async () => {
    /* Beside the button the reason began 96px into a 320px column, so six lines of an upstream body
       read as a paragraph indented past the control they answer for, and the button floated at that
       block's middle. The row wraps now, and the reason's basis is the whole line, so it cannot
       share one. What the reason itself carries is read in `ai-credentials-form.test.ts`, where a
       listing can actually be made to fail. */
    void openPreferences("assistant");
    await flush(6);
    const row = getComputedStyle(d('[part="ai-creds-form"] [part="models"]')!);
    expect(row.flexWrap).toBe("wrap");
    // A line that does hold two boxes lines up their first lines, not their middles.
    expect(row.alignItems).toBe("flex-start");
  });

  test("saving a key lands in the store and repaints the Accounts row", async () => {
    void openPreferences("assistant");
    await flush(6);
    const field = d<HTMLInputElement>('[part="key"] [part="input"]')!;
    field.value = "sk-from-preferences";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    // The edit is what draws Save; give the kit button its turn to render before pressing it.
    await flush(2);
    pointer(part("save")!, "click");
    await flush(3);
    expect(localStorage.getItem("jx.ai.openaiKey")).toBe("sk-from-preferences");
    // The sheet stays up — Preferences is a place, not a wizard step.
    expect(part("assistant")).not.toBeNull();

    pointer(navItem("accounts"), "click");
    await flush(3);
    expect(d('[part="account"][data-account="ai"]')!.textContent).toContain("Key stored");
  });

  test("the form survives leaving the section and coming back, drafts and all", async () => {
    void openPreferences("assistant");
    await flush(6);
    const field = d<HTMLInputElement>('[part="key"] [part="input"]')!;
    field.value = "sk-half-typed";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await flush(3);

    pointer(navItem("accounts"), "click");
    await flush(3);
    expect(part("ai-creds-form")).toBeNull();
    pointer(navItem("assistant"), "click");
    await flush(6);
    /* The island is MOVED rather than rebuilt: the element belongs to the controller, and a sheet
       that rebuilt it would take the caret out of a field the reader is typing in. */
    expect(d<HTMLInputElement>('[part="key"] [part="input"]')!.value).toBe("sk-half-typed");
  });

  /**
   * The reported defect. At rest the form used to show Save always, and Cancel whenever a key was
   * stored — a Save that would re-store what was there and a Cancel that abandoned nothing, beside
   * the sheet's own Close. Scoped to the form, because the sheet's Close is a `[part="cancel"]`
   * too.
   */
  test("the Assistant form offers no Save or Cancel until something changes", async () => {
    clearSeededSettings();
    seedSettings({ "jx.ai.openaiKey": "sk-stored" });
    void openPreferences("assistant");
    await flush(6);
    expect(d('[part="ai-creds-form"] [part="save"]')).toBeNull();
    expect(d('[part="ai-creds-form"] [part="cancel"]')).toBeNull();

    const field = d<HTMLInputElement>('[part="key"] [part="input"]')!;
    field.value = "sk-replacement";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await flush(2);
    expect(d('[part="ai-creds-form"] [part="save"]')).not.toBeNull();
    expect(d('[part="ai-creds-form"] [part="cancel"]')).not.toBeNull();
  });

  /**
   * The drafts are loaded once, when the sheet opens. A Disconnect in Accounts used to leave the
   * Assistant form holding the key it had just revoked — as an unsaved "edit", now, and one its
   * Save would have stored straight back. An untouched draft is a view of the store instead.
   */
  test("Disconnect in Accounts leaves the Assistant form clean, not holding the revoked key", async () => {
    clearSeededSettings();
    seedSettings({ "jx.ai.openaiKey": "sk-revoke-me" });
    void openPreferences("assistant");
    await flush(6);
    expect(d<HTMLInputElement>('[part="key"] [part="input"]')!.value).toBe("sk-revoke-me");

    pointer(navItem("accounts"), "click");
    await flush(3);
    pointer(d('[part="account"][data-account="ai"] [part="account-action"]')!, "click");
    await flush(3);
    expect(localStorage.getItem("jx.ai.openaiKey")).toBeNull();

    pointer(navItem("assistant"), "click");
    await flush(6);
    expect(d<HTMLInputElement>('[part="key"] [part="input"]')!.value).toBe("");
    expect(d('[part="ai-creds-form"] [part="save"]')).toBeNull();
    expect(d('[part="ai-creds-form"] [part="cancel"]')).toBeNull();
  });
});

describe("Accounts", () => {
  test("lists all three, offering Disconnect only for the connected ones", async () => {
    localStorage.setItem("jx_github_token", "gho_x");
    void openPreferences("accounts");
    await flush(3);
    expect(dAll('[part="account"]').map((el) => el.dataset.account)).toEqual([
      "github",
      "ai",
      "cloudflare",
    ]);
    expect(d('[part="account"][data-account="github"] [part="account-action"]')).not.toBeNull();
    expect(d('[part="account"][data-account="cloudflare"] [part="account-action"]')).toBeNull();
  });

  test("Disconnect forgets the credential — the call `clearGithubToken` never had", async () => {
    localStorage.setItem("jx_github_token", "gho_x");
    void openPreferences("accounts");
    await flush(3);
    pointer(d('[part="account"][data-account="github"] [part="account-action"]')!, "click");
    await flush(3);
    expect(localStorage.getItem("jx_github_token")).toBeNull();
    expect(d('[part="account"][data-account="github"] [part="account-action"]')).toBeNull();
    expect(d('[part="account"][data-account="github"]')!.textContent).toContain("Not signed in");
  });

  /**
   * The reported defect: a Cloudflare AI Gateway endpoint has no break opportunity in its first 70
   * characters, so the AI row's detail ran out of its column, under Disconnect, past the card and
   * scrolled the section sideways. The fix is reflow, not truncation: the endpoint is what tells
   * two gateways apart, so the whole URL stays in the row. happy-dom does not lay out, so this
   * asserts the rules that produce the layout (studio-ui-guidelines.md §4.6); the pixels were
   * measured in a real browser. The wrap sits on the detail itself because happy-dom does not
   * compute inheritance, and because the detail is the only unbounded part of the row.
   */
  test("a long endpoint reflows inside its card instead of widening the sheet", async () => {
    const endpoint =
      "https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/my-very-long-gateway-name/openai-compatible/endpoint/v1";
    clearSeededSettings();
    seedSettings({ "jx.ai.baseUrl": endpoint, "jx.ai.openaiKey": "sk-x" });
    try {
      void openPreferences("accounts");
      await flush(3);
      const row = d('[part="account"][data-account="ai"]')!;
      // Shown whole: nothing ellipsizes it.
      expect(row.textContent).toContain(endpoint);
      expect(row.querySelector('[part="account-action"]')).not.toBeNull();

      const detail = row.querySelector<HTMLElement>('[part="account-detail"]')!;
      expect(getComputedStyle(detail).overflowWrap).toBe("anywhere");

      /* A wrapping row whose threshold is a basis, with the actions kept at its end once they
         wrap onto a line of their own. */
      expect(getComputedStyle(row).flexWrap).toBe("wrap");
      /* Started, not centred: the endpoint wraps to five lines, and centred that put Disconnect
         level with the fourth line of a URL while the heading it acts on sat at the top. */
      expect(getComputedStyle(row).alignItems).toBe("flex-start");
      const text = getComputedStyle(row.querySelector<HTMLElement>('[part="account-text"]')!);
      expect(text.flexGrow).toBe("1");
      expect(text.flexBasis).toBe("120px");
      expect(text.minWidth).toBe("0");
      const actions = row.querySelector<HTMLElement>('[part="account-actions"]')!;
      expect(getComputedStyle(actions).marginInlineStart).toBe("auto");
    } finally {
      clearSeededSettings();
    }
  });
});

describe("Keyboard", () => {
  test("is generated from the running registry, grouped by scope", async () => {
    setActiveRegistry(registryWithChords());
    void openPreferences("keyboard");
    await flush(3);
    expect(part("keys")).not.toBeNull();
    expect(dAll('[part="scope"]').map((el) => el.textContent)).toEqual(["Anywhere"]);
    const rows = dAll('[part="key"]');
    // One row per BINDING: the chordless record is not listed, because there is nothing to press.
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("Save Everything");
    expect(part("chord")!.textContent).toBeTruthy();
  });

  test("a row's title takes the free space, so the actions line up down the sheet", async () => {
    /* The chord is a fixed 96px column because the answer to "what is bound to this" is read by
       scanning one column. The action needed the same: with the title at its content width, Change
       landed at fourteen different offsets in the first twenty rows. */
    setActiveRegistry(registryWithChords());
    void openPreferences("keyboard");
    await flush(3);
    const row = dAll('[part="key"]')[0]!;
    expect(row.dataset["command"]).toBeTruthy();
    expect(getComputedStyle(row.querySelector<HTMLElement>('[part="key-title"]')!).flexGrow).toBe(
      "1",
    );
    /* And the column they line up in stops short of the scroller. The sheet always scrolls at 64
       bindings, and a row whose title wraps puts its `Change` at the very end of the line, which
       landed exactly on the section's content edge and read as touching the scrollbar track.
       happy-dom resolves no padding at all through `getComputedStyle`, so the document is what
       says the column has it. */
    expect(d('[part="keys"]')).not.toBeNull();
    expect(sheetRule('& [part="keys"]')["paddingInlineEnd"]).toBe("var(--jx-space-2)");
  });

  test("with no registry composed it says so rather than rendering an empty table", async () => {
    setActiveRegistry(null);
    void openPreferences("keyboard");
    await flush(3);
    expect(part("empty")!.textContent).toContain("Every shortcut in Studio is listed here");
    // And there is no search box over a sheet that has nothing in it.
    expect(part("keys")).toBeNull();
  });
});

describe("Keyboard — finding a shortcut", () => {
  test("by name, over the title, the id and the printed chord alike", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    expect(dAll('[part="key"]')).toHaveLength(3);

    await search("redo");
    expect(boundIds()).toEqual(["edit.redo"]);
    await search("selection.");
    expect(boundIds()).toEqual(["selection.delete"]);
    await search("⌘S");
    expect(boundIds()).toEqual(["file.save"]);
    await search("");
    expect(dAll('[part="key"]')).toHaveLength(3);
  });

  test("by pressing it — the question a list cannot answer by being read", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    pointer(keystrokeButton(), "click");
    await flush(3);
    expect(isSelected(keystrokeButton())).toBe(true);

    key(keystrokeButton(), "s", { metaKey: true });
    await flush(3);
    expect(boundIds()).toEqual(["file.save"]);
    // One press answers and stops listening: the sheet is not a keylogger.
    expect(isSelected(keystrokeButton())).toBe(false);
    expect(searchInput().value).toBe("⌘S");
  });

  test("a chord nothing is bound to says so, which is the honest answer", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    pointer(keystrokeButton(), "click");
    await flush(3);
    key(keystrokeButton(), "j", { metaKey: true, altKey: true });
    await flush(3);
    expect(dAll('[part="key"]')).toHaveLength(0);
    expect(part("empty")!.textContent).toContain("Nothing is bound to ⌘⌥J");
  });

  test("a name that matches nothing does not pretend the keyboard is empty", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    await search("xyzzy");
    expect(part("empty")!.textContent).toContain("No shortcut matches that");
  });
});

/* The kernel's listener set is module-level, so a follower left subscribed would keep rewriting an
   old registry in every later case. */
const followers: (() => void)[] = [];
function register(registry: ReturnType<typeof createCommandRegistry>): () => void {
  const off = registerPreferencesCommands(registry);
  followers.push(off);
  return off;
}
afterEach(() => {
  for (const off of followers.splice(0)) {
    off();
  }
});

describe("Keyboard — rebinding", () => {
  test("the open sheet follows a rebinding made in another window", async () => {
    clearSeededSettings();
    const registry = editorRegistry();
    setActiveRegistry(registry);
    register(registry);
    void openPreferences("keyboard");
    await flush(3);
    expect(keyRow("file.save").textContent).toContain("⌘S");
    expect(keyRow("file.save").textContent).not.toContain("changed");
    adoptRemoteSettings({ "jx.keybindings": '{"file.save":["mod+alt+s"]}' });
    await flush(3);
    expect(keyRow("file.save").textContent).toContain("⌘⌥S");
    expect(keyRow("file.save").textContent).toContain("changed");
  });

  test("a rebinding is a LAYER: the live chord moves and the declared one does not", async () => {
    const registry = editorRegistry();
    setActiveRegistry(registry);
    void openPreferences("keyboard");
    await flush(3);
    pointer(rowButton("file.save", "Change"), "click");
    await flush(3);
    expect(keyRow("file.save").textContent).toContain("Press a shortcut…");

    key(rowButton("file.save", "Cancel"), "s", { metaKey: true, altKey: true });
    await flush(3);
    expect(registry.keymap.bindingsFor("file.save")).toEqual(["mod+alt+s"]);
    expect(registry.keymap.declaredFor("file.save")).toEqual(["mod+s"]);
    // The sheet is the projection, so it repainted from the same source the rest of the app reads.
    expect(keyRow("file.save").textContent).toContain("⌘⌥S");
    expect(keyRow("file.save").textContent).toContain("changed");
    expect(localStorage.getItem("jx.keybindings")).toBe('{"file.save":["mod+alt+s"]}');
  });

  test("capturing a chord never RUNS it — Preferences does not suspend the app", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    const seen: string[] = [];
    const listener = (event: KeyboardEvent) => seen.push(event.key);
    document.addEventListener("keydown", listener);
    pointer(rowButton("file.save", "Change"), "click");
    await flush(3);
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "s",
      metaKey: true,
      altKey: true,
    });
    rowButton("file.save", "Cancel").dispatchEvent(event);
    document.removeEventListener("keydown", listener);
    // The app's dispatcher is a `document` keydown listener; ⌘S would have SAVED.
    expect(seen).toEqual([]);
    expect(event.defaultPrevented).toBe(true);
  });

  test("a modifier on its own is not a chord and does not end the capture", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    pointer(rowButton("file.save", "Change"), "click");
    await flush(3);
    key(keyRow("file.save"), "Meta", { metaKey: true });
    await flush(3);
    expect(keyRow("file.save").textContent).toContain("Press a shortcut…");
  });

  test("a chord that is taken is refused, naming who has it and offering to show them", async () => {
    const registry = editorRegistry();
    setActiveRegistry(registry);
    void openPreferences("keyboard");
    await flush(3);
    pointer(rowButton("file.save", "Change"), "click");
    await flush(3);
    key(keyRow("file.save"), "y", { metaKey: true });
    await flush(3);
    expect(part("refusal-reason")!.textContent).toContain("⌘Y is already Redo.");
    expect(part("refusal-reason")!.getAttribute("role")).toBe("status");
    expect(part("refusal")!.dataset.shown).toBe("true");
    // Neither silently winning nor silently losing: nothing moved.
    expect(registry.keymap.bindingsFor("file.save")).toEqual(["mod+s"]);
    expect(registry.keymap.bindingsFor("edit.redo")).toEqual(["mod+y"]);
    expect(localStorage.getItem("jx.keybindings")).toBeNull();

    expect(part("show-conflict")!.textContent).toContain("Show Redo");
    pointer(part("show-conflict")!, "click");
    await flush(3);
    expect(boundIds()).toEqual(["edit.redo"]);
    expect(part("refusal-reason")!.textContent).toBe("");
    expect(part("refusal")!.dataset.shown).toBeUndefined();
  });

  test("a bare printable key is refused with what to do instead", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    pointer(rowButton("file.save", "Change"), "click");
    await flush(3);
    key(keyRow("file.save"), "k");
    await flush(3);
    expect(part("refusal-reason")!.textContent).toContain("would fire while you type");
    // No conflict, so nothing to jump to.
    expect(part("show-conflict")).toBeNull();
  });

  test("Reset is offered only where there is something to reset, and restores every chord", async () => {
    const registry = editorRegistry();
    setActiveRegistry(registry);
    void openPreferences("keyboard");
    await flush(3);
    expect(rowButtons("edit.redo")).toEqual(["Change"]);

    pointer(rowButton("edit.redo", "Change"), "click");
    await flush(3);
    key(keyRow("edit.redo"), "y", { metaKey: true, altKey: true });
    await flush(3);
    expect(rowButtons("edit.redo")).toEqual(["Change", "Reset"]);

    pointer(rowButton("edit.redo", "Reset"), "click");
    await flush(3);
    expect(registry.keymap.bindingsFor("edit.redo")).toEqual(["mod+y"]);
    expect(rowButtons("edit.redo")).toEqual(["Change"]);
    expect(localStorage.getItem("jx.keybindings")).toBeNull();
  });

  test("Escape and the Cancel button both abandon a capture, and neither closes the sheet", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    pointer(rowButton("file.save", "Change"), "click");
    await flush(3);
    key(keyRow("file.save"), "Escape");
    await flush(3);
    expect(isPreferencesOpen()).toBe(true);
    expect(rowButtons("file.save")).toEqual(["Change"]);

    pointer(rowButton("file.save", "Change"), "click");
    await flush(3);
    pointer(rowButton("file.save", "Cancel"), "click");
    await flush(3);
    expect(keyRow("file.save").textContent).toContain("⌘S");
  });

  test("typing in the search box while a capture is armed disarms it", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    pointer(rowButton("file.save", "Change"), "click");
    await flush(3);
    await search("save");
    expect(rowButtons("file.save")).toEqual(["Change"]);
  });

  test("a keystroke with no registry composed cannot rebind anything", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    pointer(rowButton("file.save", "Change"), "click");
    await flush(3);
    // The window's registry goes away under the open sheet — the rendered handler is still live.
    setActiveRegistry(null);
    key(keyRow("file.save"), "s", { metaKey: true, altKey: true });
    await flush(3);
    expect(localStorage.getItem("jx.keybindings")).toBeNull();
    expect(part("empty")!.textContent).toContain("Every shortcut in Studio is listed here");
  });

  test("leaving the section abandons the capture rather than arming the next visit", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    pointer(rowButton("file.save", "Change"), "click");
    await search("save");
    await flush(3);
    pointer(navItem("accounts"), "click");
    await flush(3);
    pointer(navItem("keyboard"), "click");
    await flush(3);
    expect(searchInput().value).toBe("");
    expect(rowButtons("file.save")).toEqual(["Change"]);
  });

  test("re-opening the sheet never resumes a capture", async () => {
    setActiveRegistry(editorRegistry());
    void openPreferences("keyboard");
    await flush(3);
    pointer(rowButton("file.save", "Change"), "click");
    await search("save");
    await flush(3);
    closePreferences();
    await flush(2);
    void openPreferences("keyboard");
    await flush(3);
    expect(searchInput().value).toBe("");
    expect(rowButtons("file.save")).toEqual(["Change"]);
  });
});

describe("the app.preferences record", () => {
  test("is application level, ⌘,, and satisfies the placement matrix", () => {
    const [command] = preferencesCommands();
    expect(command!.id).toBe("app.preferences");
    expect(command!.level).toBe("application");
    expect(command!.keybinding).toBe("mod+,");
    expect(checkPlacements(preferencesCommands())).toEqual([]);
  });

  test("runs with no project open — the welcome screen is where a first run needs it", async () => {
    const registry = createCommandRegistry({ getContext: emptyContext });
    register(registry);
    expect(registry.isVisible("app.preferences")).toBe(true);
    void registry.run("app.preferences", { section: "accounts" });
    await flush(3);
    expect(preferencesSection()).toBe("accounts");
  });

  test("opens on Appearance when no section is named", async () => {
    const registry = createCommandRegistry({ getContext: emptyContext });
    register(registry);
    void registry.run("app.preferences", {});
    await flush(3);
    expect(preferencesSection()).toBe("appearance");
  });

  test("registering the verb also applies the keyboard this author already chose", () => {
    // The bootstrap's one contact point with Preferences, and the reason a rebinding survives a
    // Reload: the layer lives in the keymap, so records registered AFTER this call are indexed
    // Against it too (`tests/preferences-keymap.test.ts` pins that half).
    seedSettings({ "jx.keybindings": JSON.stringify({ "app.preferences": ["mod+alt+,"] }) });
    const registry = createCommandRegistry({ getContext: emptyContext, mac: true });
    register(registry);
    expect(registry.keymap.bindingsFor("app.preferences")).toEqual(["mod+alt+,"]);
    expect(registry.keymap.declaredFor("app.preferences")).toEqual(["mod+,"]);
    expect(registry.keymap.resolveChord("mod+,", ["global"])).toBeUndefined();
  });

  test("refuses a section it does not declare, naming the ones it does", () => {
    // The schema's sentence: `section` is an enum, and `registry.run` coerces against it before
    // `run` is entered, so every caller reads enumArg's refusal with the declared set in full.
    const registry = createCommandRegistry({ getContext: emptyContext });
    register(registry);
    expect(() => registry.run("app.preferences", { section: "updates" })).toThrow(
      'command "app.preferences" argument "section": "updates" is not declared — ' +
        "declared: appearance, assistant, accounts, keyboard",
    );
  });
});

/**
 * The Cloudflare row, on a platform that brokers the connection.
 *
 * Under hosted OAuth there is no local token to enumerate, so this row said "Not connected" to
 * every Jx Cloud user, named no account, and offered a Disconnect that cleared nothing server-side
 * — with no reconnect entry point anywhere in Preferences.
 */
describe("Accounts, when the platform brokers Cloudflare", () => {
  test("shows the hosted state, and Reconnect is a verb the sheet actually has", async () => {
    let connection: CfConnection = {
      code: "cf_reconnect_required",
      connected: true,
      needsReconnect: true,
    };
    const cfConnect = mock(async () => {
      connection = { accountId: "acc-1", accountName: "Acme", connected: true };
      return { connection, status: "connected" as const };
    });
    installMockPlatform({ cfConnect, cfConnection: async () => connection });

    void openPreferences("accounts");
    await flush(3);
    const row = () => d('[part="account"][data-account="cloudflare"]')!;
    expect(row().textContent).toContain("expired");
    expect(
      dAll('[part="account"][data-account="cloudflare"] [part="account-action"]').map(
        (el) => el.dataset.action,
      ),
    ).toEqual(["reconnect", "disconnect"]);

    pointer(d('[part="account"][data-account="cloudflare"] [data-action="reconnect"]')!, "click");
    await flush(3);
    expect(cfConnect).toHaveBeenCalledTimes(1);
    // The row re-read itself: a Reconnect that leaves "expired" on screen is the defect this fixes.
    expect(row().textContent).toContain("Acme");
    expect(
      dAll('[part="account"][data-account="cloudflare"] [part="account-action"]').map(
        (el) => el.dataset.action,
      ),
    ).toEqual(["disconnect"]);
    installMockPlatform();
  });
});

/*
 * The platform's own rows (desktop.md §10.4) appear only where the platform sends some, and opening
 * the sheet re-reads them: whatever they report can change between visits, and a row that repainted
 * the last answer would be stating something it has no reason to believe.
 */
describe("Accounts, when the platform adds rows", () => {
  test("opening re-reads the account status, and the row paints what came back", async () => {
    const getAccountStatus = mock(async () => ({
      entries: [{ connected: true, detail: "Member since spring.", id: "team", label: "Team" }],
      installations: [],
    }));
    installMockPlatform({ getAccountStatus });
    void openPreferences("accounts");
    await flush(4);
    expect(getAccountStatus).toHaveBeenCalledTimes(1);
    expect(d('[part="account"][data-account="platform:team"]')!.textContent).toContain(
      "Member since spring.",
    );
    installMockPlatform();
  });
});
