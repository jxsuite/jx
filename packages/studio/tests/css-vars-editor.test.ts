/**
 * Tests for the CSS Variables settings section — `src/settings/css-vars-editor.ts`, the flow, and
 * `src/surfaces/settings-css-vars.jxn`, the document it mounts.
 *
 * Everything is addressed by `part`, because the section is a document: there is no
 * `.css-vars-group` or `.css-var-media-row` to find any more, and the class that only ever existed
 * so a test could name a scheme row (`.css-var-scheme-row`, which no stylesheet defined) is now
 * `data-kind="scheme"` on the row itself. The controls are the kit's, so a reader's edit is
 * performed on the NATIVE control inside each element — writing the host's property instead would
 * move a control no reader can move.
 *
 * Persistence goes through `updateSiteConfig` → `platform.writeFile("project.json")`, and the
 * writes are asserted against both the live config and the serialized file.
 */
import {
  flush,
  installMockPlatform,
  pointer,
  resetStudioState,
  resetWorkspaceWithTab,
} from "./harness";
import { hintOf } from "./kit-readers";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { projectState } from "../src/store";
import {
  contrastLine,
  focusCssVar,
  focusCssVarGroup,
  renderCssVarsEditor,
  usedBy,
} from "../src/settings/css-vars-editor";
import { revealCssVarsGroup, revealCssVarsToken } from "../src/surfaces/settings-css-vars";
import { getNestedStyle, isJsonObject } from "@jxsuite/schema/guards";

import type { JsonObject, JsonValue, JxStyle } from "@jxsuite/schema/types";
import type { MockPlatformState } from "./harness";
import type { StudioPlatform } from "../src/types";

/**
 * Draw the section into a fresh container and let the surface mount.
 *
 * Four turns rather than one: `mountSurface` settles when the DOCUMENT has rendered, and each kit
 * element's own template is one `connectedCallback` later — so a single turn finds `jx-textfield`
 * with no `input` inside it.
 */
async function setup(
  styleObj: JsonObject,
  media?: Record<string, string>,
  overrides: Partial<StudioPlatform> = {},
): Promise<{ container: HTMLElement; state: MockPlatformState }> {
  const { state } = installMockPlatform(overrides);
  const projectConfig: JsonObject = { style: styleObj };
  if (media) {
    projectConfig.$media = media;
  }
  resetStudioState({ projectConfig });
  const container = document.createElement("div");
  document.body.append(container);
  renderCssVarsEditor(container);
  await flush(4);
  return { container, state };
}

/** The live project config's `style` block, which every setup() seeds. */
function style(): JxStyle {
  const current = projectState?.projectConfig?.style;
  if (!current) {
    throw new Error("the project config has no style block");
  }
  return current;
}

/** The `style` block of the project.json the platform was last handed. */
function writtenStyle(state: MockPlatformState): JsonObject {
  const text = state.files.get("project.json");
  if (text === undefined) {
    throw new Error("project.json was never written");
  }
  const config: JsonValue = JSON.parse(text);
  if (!isJsonObject(config) || !isJsonObject(config.style)) {
    throw new TypeError("project.json was written without a style object");
  }
  return config.style;
}

/** One nested block (`@--sm`, `@--dark`) of the written style, when it is an object. */
function writtenBlock(state: MockPlatformState, key: string): JsonObject | undefined {
  const block = writtenStyle(state)[key];
  return isJsonObject(block) ? block : undefined;
}

/** The group whose heading reads `title`. */
function groupByTitle(container: HTMLElement, title: string): HTMLElement {
  const group = [...container.querySelectorAll('[part="token-group"]')].find(
    (g) => g.querySelector('[part="group-title"]')?.textContent.trim() === title,
  );
  if (!(group instanceof HTMLElement)) {
    throw new TypeError(`no token group titled "${title}"`);
  }
  return group;
}

/** One token's block: its row, its preview and its overrides, addressed by the label on the row. */
function tokenByName(group: HTMLElement, displayName: string): HTMLElement {
  const token = [...group.querySelectorAll('[part="token"]')].find(
    (t) => t.querySelector('[part="name"]')?.textContent.trim() === displayName,
  );
  if (!(token instanceof HTMLElement)) {
    throw new TypeError(`no token row named "${displayName}"`);
  }
  return token;
}

/** A colour's swatch tile, by its custom property. */
function tileOf(container: HTMLElement, name: string): HTMLElement {
  const tile = container.querySelector(`[part="tile"][data-name="${name}"]`);
  if (!(tile instanceof HTMLElement)) {
    throw new TypeError(`no colour tile named "${name}"`);
  }
  return tile;
}

/** The chosen colour's detail beside the swatches. */
function detail(container: HTMLElement): HTMLElement {
  const aside = container.querySelector('[part="detail"]');
  if (!(aside instanceof HTMLElement)) {
    throw new TypeError("no colour is chosen");
  }
  return aside;
}

/** Choose a colour by pressing its tile, and hand back its detail. */
async function choose(container: HTMLElement, name: string): Promise<HTMLElement> {
  tileOf(container, name).click();
  await flush(4);
  return detail(container);
}

/** The native text input of the detail's colour field. */
function colorText(root: ParentNode): HTMLInputElement {
  return nativeInput(root, '[part="detail-color"] [part="text"] [part="input"]');
}

/** The token block for a name in a group — the two lookups every assertion below starts with. */
function tokenIn(container: HTMLElement, groupTitle: string, name: string): HTMLElement {
  return tokenByName(groupByTitle(container, groupTitle), name);
}

/** The first native `<input>` under `root` matching `selector`. */
function nativeInput(root: ParentNode, selector: string): HTMLInputElement {
  const input = root.querySelector(selector);
  if (!(input instanceof HTMLInputElement)) {
    throw new TypeError(`no <input> matches ${selector}`);
  }
  return input;
}

/** The native input inside a kit text field. */
function field(root: ParentNode, part: string): HTMLInputElement {
  return nativeInput(root, `[part="${part}"] [part="input"]`);
}

/** Commit an edit into a kit text field, the way a reader does. */
async function commit(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flush(4);
}

/** Type without committing — what the add row reads on every keystroke. */
async function type(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await flush(2);
}

/** Fill a group's add row and press Add. */
async function addVar(group: HTMLElement, name: string, value: string): Promise<void> {
  await type(field(group, "add-name"), name);
  await type(field(group, "add-value"), value);
  pointer(group.querySelector('[part="add-button"] [part="control"]')!, "click");
  await flush(4);
}

/** The `[value, label]` pairs a token's add-an-override picker offers, placeholder excluded. */
function offered(token: HTMLElement): [string, string][] {
  return [...token.querySelectorAll('[part="add-picker"] option[part="option"]')].flatMap(
    (o): [string, string][] => {
      const value = o.getAttribute("value") ?? "";
      return value === "" ? [] : [[value, o.textContent.trim()]];
    },
  );
}

/** The native `<select>` of a token's add-an-override picker. */
function addPicker(token: HTMLElement): HTMLSelectElement {
  const select = token.querySelector('[part="add-picker"] select');
  if (!(select instanceof HTMLSelectElement)) {
    throw new TypeError("no add-override picker on this token");
  }
  return select;
}

/** Pick a context in a token's add-an-override picker. */
async function pickContext(token: HTMLElement, value: string): Promise<void> {
  const select = addPicker(token);
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await flush(4);
}

function texts(root: ParentNode, part: string): string[] {
  return [...root.querySelectorAll(`[part="${part}"]`)].map((n) => n.textContent.trim());
}

function baseStyle() {
  return {
    "--color-accent": "tomato",
    "--color-primary": "#007acc",
    "--font-body": "'Georgia', serif",
    "--radius-md": 8,
    "--shadow-soft": "0 1px 2px rgba(0,0,0,.2)",
    "--size-gap": "16px",
    "--spacing-lg": "32px",
    "@--sm": { "--size-gap": "8px" },
    color: "blue", // Not a custom property — skipped
    "--weird": { nested: true }, // Object value — skipped
  } satisfies JsonObject;
}

/** A platform whose every write is refused. */
const failing: Partial<StudioPlatform> = {
  writeFile: () => Promise.reject(new Error("EROFS: read-only file system")),
};

beforeEach(() => {
  resetWorkspaceWithTab();
});

afterEach(async () => {
  document.body.replaceChildren();
  await flush();
});

// ─── Grouping ────────────────────────────────────────────────────────────────

describe("css vars grouping", () => {
  test("vars are bucketed into Colors / Fonts / Sizes / Other", async () => {
    const { container } = await setup(baseStyle());
    // Colours are a palette of swatches; every other group is rows.
    expect(groupByTitle(container, "Colors").querySelectorAll('[part="tile"]').length).toBe(2);
    expect(groupByTitle(container, "Fonts").querySelectorAll('[part="token"]').length).toBe(1);
    expect(
      groupByTitle(container, "Sizes & Spacing").querySelectorAll('[part="token"]').length,
    ).toBe(3);
    expect(groupByTitle(container, "Other").querySelectorAll('[part="token"]').length).toBe(1);
  });

  test("non-custom-property keys and object values are skipped", async () => {
    const { container } = await setup(baseStyle());
    const names = texts(container, "name");
    expect(names).not.toContain("color");
    expect(names).not.toContain("--weird");
  });

  test("Other group is omitted when empty", async () => {
    const { container } = await setup({ "--color-primary": "#fff" });
    expect(() => groupByTitle(container, "Other")).toThrow();
    expect(() => groupByTitle(container, "Colors")).not.toThrow();
  });

  test("renders with a missing project config without crashing", async () => {
    installMockPlatform();
    resetStudioState({ projectConfig: null });
    const container = document.createElement("div");
    document.body.append(container);
    expect(() => renderCssVarsEditor(container)).not.toThrow();
    await flush(4);
    expect(container.querySelectorAll('[part="token"]').length).toBe(0);
  });

  test("size, spacing and radius prefixes share a group, each row named by its real --name", async () => {
    const { container } = await setup(baseStyle());
    const names = texts(groupByTitle(container, "Sizes & Spacing"), "name");
    expect(names).toContain("--size-gap");
    expect(names).toContain("--spacing-lg");
    expect(names).toContain("--radius-md");
    // No friendly rewording stands in for the property: what the row says is what CSS reads.
    expect(names).not.toContain("Gap");
  });
});

// ─── Color section ───────────────────────────────────────────────────────────

describe("color section", () => {
  test("each colour is a swatch of its value, and the first is chosen until another is", async () => {
    const { container } = await setup(baseStyle());
    const primary = tileOf(container, "--color-primary");
    expect(primary.querySelector('[part="tile-value"]')?.textContent).toBe("#007acc");
    expect(getComputedStyle(primary.querySelector('[part="tile-swatch"]')!).background).toContain(
      "#007acc",
    );
    // Colours are listed as the file holds them; the first is chosen while nothing else is.
    expect(detail(container).dataset.name).toBe("--color-accent");
    expect(tileOf(container, "--color-accent").getAttribute("aria-pressed")).toBe("true");
    const chosen = await choose(container, "--color-primary");
    expect(chosen.dataset.name).toBe("--color-primary");
    expect(primary.getAttribute("aria-pressed")).toBe("true");
    expect(tileOf(container, "--color-accent").getAttribute("aria-pressed")).toBe("false");
  });

  test("the colour field writes the chosen colour and persists", async () => {
    const { container, state } = await setup(baseStyle());
    await choose(container, "--color-primary");
    await commit(colorText(detail(container)), "#ff0000");
    expect(style()["--color-primary"]).toBe("#ff0000");
    expect(writtenStyle(state)["--color-primary"]).toBe("#ff0000");
    // The swatch followed the field, which is what makes them one colour rather than two.
    expect(
      tileOf(container, "--color-primary").querySelector('[part="tile-value"]')?.textContent,
    ).toBe("#ff0000");
  });

  test("text the colour field refuses is not saved", async () => {
    const { container, state } = await setup(baseStyle());
    await choose(container, "--color-primary");
    await commit(colorText(detail(container)), "not a colour");
    expect(style()["--color-primary"]).toBe("#007acc");
    expect(writeCount(state)).toBe(0);
    expect(colorText(detail(container)).getAttribute("aria-invalid")).toBe("true");
  });

  test("one committed colour is one write of the project file", async () => {
    const { container, state } = await setup(baseStyle());
    await choose(container, "--color-primary");
    await commit(colorText(detail(container)), "#ff0000");
    expect(writeCount(state)).toBe(1);
    expect(writtenStyle(state)["--color-primary"]).toBe("#ff0000");
  });

  test("delete removes the chosen colour and re-renders without its tile", async () => {
    const { container, state } = await setup(baseStyle());
    const chosen = await choose(container, "--color-accent");
    const remove = chosen.querySelector('[part="detail-remove"] [part="control"]')!;
    // The button is named after the token it deletes, not after the icon it draws.
    expect(remove.getAttribute("aria-label")).toBe("Delete --color-accent");
    pointer(remove, "click");
    await flush(4);
    expect(style()["--color-accent"]).toBeUndefined();
    expect(() => tileOf(container, "--color-accent")).toThrow();
    expect(writtenStyle(state)["--color-accent"]).toBeUndefined();
  });

  test("add row creates a slugged var; empty name or value is a no-op", async () => {
    const { container, state } = await setup(baseStyle());
    await addVar(groupByTitle(container, "Colors"), "Brand Green!", "#00aa55");
    expect(style()["--color-brand-green"]).toBe("#00aa55");
    expect(writtenStyle(state)["--color-brand-green"]).toBe("#00aa55");
    // A committed add empties the row it was typed into.
    expect(field(groupByTitle(container, "Colors"), "add-name").value).toBe("");

    const writes = state.calls.filter(([n]) => n === "writeFile").length;
    // A name that slugs to "" is refused, and so is an empty value.
    await addVar(groupByTitle(container, "Colors"), "$$$", "#123456");
    await addVar(groupByTitle(container, "Colors"), "Ghost", "");
    expect(state.calls.filter(([n]) => n === "writeFile").length).toBe(writes);
    expect(style()["--color-ghost"]).toBeUndefined();
  });

  test("a refused add keeps what was typed, so the reader can correct it", async () => {
    const { container } = await setup(baseStyle());
    const colors = groupByTitle(container, "Colors");
    await addVar(colors, "$$$", "#123456");
    /* The predecessor held these two values in the DOM through `ref()`, so a redraw emptied them.
       They are the section's state now, and a refusal leaves them where the reader can fix them. */
    expect(field(colors, "add-name").value).toBe("$$$");
    expect(field(colors, "add-value").value).toBe("#123456");

    /* And it survives the redraw nobody asked for. The half-typed values are the SECTION's state,
       not the field's, so an outside render — a nav click, an extension registering — re-derives
       them rather than writing an empty string over what the reader is still typing. */
    renderCssVarsEditor(container);
    await flush(4);
    expect(field(groupByTitle(container, "Colors"), "add-name").value).toBe("$$$");
    expect(field(groupByTitle(container, "Colors"), "add-value").value).toBe("#123456");
  });
});

// ─── Font section ────────────────────────────────────────────────────────────

describe("font section", () => {
  test("renders a preview line and updates on change", async () => {
    const { container } = await setup(baseStyle());
    const body = tokenIn(container, "Fonts", "--font-body");
    const preview = body.querySelector('[part="font-preview"]')!;
    expect(preview.textContent).toContain("quick brown fox");
    expect(getComputedStyle(preview).fontFamily).toContain("Georgia");

    await commit(field(body, "value"), "monospace");
    expect(style()["--font-body"]).toBe("monospace");
  });

  test("add row creates a font var", async () => {
    const { container } = await setup(baseStyle());
    await addVar(groupByTitle(container, "Fonts"), "Heading Sans", "system-ui");
    expect(style()["--font-heading-sans"]).toBe("system-ui");
  });
});

// ─── The chosen colour's detail (§7.1) ────────────────────────────────────────

describe("the chosen colour's detail", () => {
  const palette = (): JsonObject => ({
    "--color-ink": "#1a1a1a",
    "--color-paper": "#ffffff",
    "--color-pale": "#eeeeee",
    a: { color: "var(--color-ink)" },
    backgroundColor: "var(--color-paper)",
  });
  const textOf = (root: ParentNode, name: string) =>
    root.querySelector(`[part="${name}"]`)?.textContent.trim() ?? "";

  test("contrast is read against the page's background, and the background against its text", async () => {
    const { container } = await setup(palette());
    const ink = await choose(container, "--color-ink");
    expect(textOf(ink, "contrast-text")).toBe("17.4:1 on --color-paper, passes AA");
    expect(ink.querySelector<HTMLElement>('[part="contrast"]')?.dataset["state"]).toBe("pass");
    // The background itself is read against the text colour the page names after it.
    expect(textOf(await choose(container, "--color-paper"), "contrast-text")).toBe(
      "17.4:1 on --color-ink, passes AA",
    );
    const pale = await choose(container, "--color-pale");
    expect(textOf(pale, "contrast-text")).toBe("1.1:1 on --color-paper, fails AA");
    expect(pale.querySelector<HTMLElement>('[part="contrast"]')?.dataset["state"]).toBe("fail");
  });

  test("it names the rules that use the colour, and says when none does", async () => {
    const { container } = await setup(palette());
    expect(textOf(await choose(container, "--color-ink"), "used-text")).toBe("a");
    expect(textOf(await choose(container, "--color-paper"), "used-text")).toBe(
      "the page's background color",
    );
    expect(textOf(await choose(container, "--color-pale"), "used-text")).toBe(
      "No rule in the project's styles uses it yet.",
    );
  });

  test("the scheme switch shows every swatch in that scheme, and the field edits it there", async () => {
    const { container } = await setup(
      { ...palette(), "@--dark": { "--color-paper": "#111111" } },
      { "--dark": "(prefers-color-scheme: dark)" },
    );
    const schemes = [...container.querySelectorAll<HTMLElement>('[part="scheme"]')];
    expect(schemes.map((button) => button.textContent.trim())).toEqual(["Base", "Dark"]);
    // A segment of a radio group is checked by "true" or "false", never by a boolean.
    const checkedOf = (button: Element) => ("checked" in button ? button.checked : undefined);
    expect(schemes.map((button) => checkedOf(button))).toEqual(["true", "false"]);
    pointer(schemes[1]!, "click");
    await flush(4);
    expect(
      [...container.querySelectorAll('[part="scheme"]')].map((button) => checkedOf(button)),
    ).toEqual(["false", "true"]);
    // Swatches show the Dark value where there is one, and the base value where it inherits.
    const caption = (name: string) =>
      tileOf(container, name).querySelector('[part="tile-value"]')?.textContent;
    expect(caption("--color-paper")).toBe("#111111");
    expect(caption("--color-ink")).toBe("#1a1a1a");
    const paper = await choose(container, "--color-paper");
    expect(textOf(paper, "detail-scheme")).toBe("Dark");
    // Contrast is measured in the scheme being looked at.
    expect(textOf(paper, "contrast-text")).toBe("1.0:1 on --color-ink, fails AA");
    await commit(colorText(paper), "#000000");
    expect(getNestedStyle(style(), "@--dark")?.["--color-paper"]).toBe("#000000");
    expect(style()["--color-paper"]).toBe("#ffffff");

    // Back to Base, the field edits the base value again.
    pointer(container.querySelector<HTMLElement>('[part="scheme"][data-scheme=""]')!, "click");
    await flush(4);
    expect(textOf(detail(container), "detail-scheme")).toBe("Base");
    await commit(colorText(detail(container)), "#fafafa");
    expect(style()["--color-paper"]).toBe("#fafafa");
  });

  test("with no colour tokens there is no detail to show", async () => {
    const { container } = await setup({ "--size-gap": "8px" });
    expect(container.querySelector('[part="detail"]')).toBeNull();
  });
});

describe("contrastLine and usedBy", () => {
  test("a ratio between 3 and 4.5 passes for large text only", () => {
    expect(contrastLine("#666666", "#000000", "--bg")).toEqual({
      contrast: "3.6:1 on --bg, passes AA for large text only",
      contrastIcon: "warning-circle",
      contrastState: "fail",
    });
  });

  test("a value that is not a colour, or nothing to read it against, says nothing", () => {
    for (const [value, against] of [
      ["linear-gradient(red, blue)", "#fff"],
      ["#fff", undefined],
      [undefined, "#fff"],
    ] as const) {
      expect(contrastLine(value, against, "").contrastState).toBe("none");
    }
  });

  test("a named colour is read by the platform, so it has a ratio too", () => {
    const painted = new Map([
      ["#000000", "#000000"],
      ["#ffffff", "#ffffff"],
      ["navy", "#000080"],
    ]);
    const context = () => {
      let current = "#000000";
      return {
        get fillStyle() {
          return current;
        },
        set fillStyle(next: string) {
          current = painted.get(next) ?? current;
        },
      };
    };
    Object.assign(globalThis, {
      /* A function rather than a class: `new` on one that returns an object hands that back. */
      OffscreenCanvas: function OffscreenCanvas() {
        return { getContext: context };
      },
    });
    try {
      expect(contrastLine("navy", "#ffffff", "--bg")).toEqual({
        contrast: "16.0:1 on --bg, passes AA",
        contrastIcon: "check",
        contrastState: "pass",
      });
    } finally {
      Reflect.deleteProperty(globalThis, "OffscreenCanvas");
    }
  });

  test.each([
    ["a transparent colour", "#00000000", "#ffffff"],
    ["a half-opaque colour", "rgb(0 0 0 / 50%)", "#ffffff"],
    ["a translucent background", "#000000", "#ffffff80"],
  ])("%s gets no verdict, as what shows through it is not known", (_case, value, against) => {
    expect(contrastLine(value, against, "--bg")).toEqual({
      contrast: "",
      contrastIcon: "check",
      contrastState: "none",
    });
  });

  test("a colour left unclosed never reaches the stylesheet", async () => {
    const { container } = await setup(baseStyle());
    const chosen = await choose(container, "--color-accent");
    await commit(colorText(chosen), "rgb(1, 2, 3");
    expect(style()["--color-accent"]).toBe("tomato");
  });

  test("a variable declared by the root block is not a use of another", () => {
    expect(usedBy({ "--a": "var(--b)", h1: { color: "var(--b)" } }, "--b")).toBe("h1");
  });
});

// ─── Size section + media overrides ──────────────────────────────────────────

describe("size section and media overrides", () => {
  const media = { "--": "1280px", "--sm": "(max-width: 600px)" };

  test("no declared context → no overrides UI at all, not even the add affordance", async () => {
    const { container } = await setup(baseStyle());
    expect(container.querySelector('[part="overrides"]')).toBeNull();
    expect(container.querySelector('[part="override-add"]')).toBeNull();
  });

  test("only the var with an @--sm entry shows an override ROW; the rest show only the add picker", async () => {
    const { container } = await setup(baseStyle(), media);
    const rows = [...container.querySelectorAll('[part="override"]')];
    expect(rows).toHaveLength(1); // Only --size-gap has an @--sm entry
    expect(rows[0]!.querySelector('[part="override-label"]')?.textContent).toBe("@--sm");

    /* Every OTHER token is now reachable too: the block exists for the add picker alone, which is
       the affordance that was missing — a token with no @media block could not be given one. Four
       rows carry one each, and the colours carry one between them, in the chosen colour's detail. */
    expect(container.querySelectorAll('[part="override-add"]').length).toBe(5);
  });

  test("changing an override writes into the media block and persists", async () => {
    const { container, state } = await setup(baseStyle(), media);
    await commit(
      field(tokenIn(container, "Sizes & Spacing", "--size-gap"), "override-value"),
      "12px",
    );
    expect(getNestedStyle(style(), "@--sm")?.["--size-gap"]).toBe("12px");
    expect(writtenBlock(state, "@--sm")?.["--size-gap"]).toBe("12px");
  });

  test("override change recreates a media block deleted after render", async () => {
    const { container } = await setup(baseStyle(), media);
    delete style()["@--sm"];
    await commit(
      field(tokenIn(container, "Sizes & Spacing", "--size-gap"), "override-value"),
      "10px",
    );
    expect(style()["@--sm"]).toEqual({ "--size-gap": "10px" });
  });

  test("size textfield change and add row work", async () => {
    const { container } = await setup(baseStyle(), media);
    const sizes = groupByTitle(container, "Sizes & Spacing");
    await commit(field(tokenByName(sizes, "--size-gap"), "value"), "20px");
    expect(style()["--size-gap"]).toBe("20px");

    await addVar(groupByTitle(container, "Sizes & Spacing"), "Gutter", "24px");
    expect(style()["--size-gutter"]).toBe("24px");
  });
});

// ─── Other section ───────────────────────────────────────────────────────────

describe("other section", () => {
  test("shows raw names, updates values, and supports media overrides", async () => {
    const { container } = await setup(
      { ...baseStyle(), "@--sm": { "--shadow-soft": "none", "--size-gap": "8px" } },
      { "--": "1280px", "--sm": "(max-width: 600px)" },
    );
    const other = groupByTitle(container, "Other");
    expect(texts(other, "name")).toEqual(["--shadow-soft"]);
    const shadow = tokenByName(other, "--shadow-soft");
    expect(shadow.querySelector('[part="overrides"]')).not.toBeNull();

    await commit(field(shadow, "value"), "none");
    expect(style()["--shadow-soft"]).toBe("none");

    pointer(
      tokenIn(container, "Other", "--shadow-soft").querySelector(
        '[part="remove"] [part="control"]',
      )!,
      "click",
    );
    await flush(4);
    expect(style()["--shadow-soft"]).toBeUndefined();
  });

  test("add row in Other uses the bare -- prefix", async () => {
    const { container } = await setup(baseStyle());
    await addVar(groupByTitle(container, "Other"), "Z Index Modal", "100");
    expect(style()["--z-index-modal"]).toBe("100");
  });
});

// ─── Scheme-aware color tokens (spec.md §9.5) ────────────────────────────────

describe("color scheme overrides", () => {
  const SCHEME_MEDIA = { "--dark": "(prefers-color-scheme: dark)" };

  test("scheme rows render per color token with the current override or an inherits placeholder", async () => {
    const { container } = await setup(
      { ...baseStyle(), "@--dark": { "--color-primary": "#111111" } },
      SCHEME_MEDIA,
    );
    /** The chosen colour's one Dark row, by its value. */
    const darkOf = async (name: string) => {
      const chosen = await choose(container, name);
      const rows = [...chosen.querySelectorAll('[part="override"][data-kind="scheme"]')];
      expect(rows).toHaveLength(1);
      expect(rows[0]!.querySelector('[part="override-label"]')?.textContent.trim()).toBe("Dark");
      return nativeInput(rows[0]!, '[part="input"]').value;
    };
    expect(await darkOf("--color-primary")).toBe("#111111");
    expect(await darkOf("--color-accent")).toBe("");
  });

  test("editing a scheme row writes the token into the @--dark block", async () => {
    const { container } = await setup(baseStyle(), SCHEME_MEDIA);
    await commit(field(await choose(container, "--color-accent"), "override-value"), "#0a0a0a");
    expect(getNestedStyle(style(), "@--dark")?.["--color-accent"]).toBe("#0a0a0a");
  });

  test("clearing a scheme override deletes the key and drops the emptied block", async () => {
    const { container } = await setup(
      { ...baseStyle(), "@--dark": { "--color-accent": "#0a0a0a" } },
      SCHEME_MEDIA,
    );
    await commit(field(await choose(container, "--color-accent"), "override-value"), "");
    expect(style()["@--dark"]).toBeUndefined();
  });

  test("the scheme row's colour well writes into the scheme block, not into the base value", async () => {
    const { container } = await setup(
      { "--color-primary": "#007acc" },
      { "--dark": "(prefers-color-scheme: dark)" },
    );
    const well = nativeInput(
      container,
      '[part="override"][data-kind="scheme"] [part="swatch-input"]',
    );
    well.value = "#222222";
    well.dispatchEvent(new Event("input", { bubbles: true }));
    await flush(4);
    expect(getNestedStyle(style(), "@--dark")?.["--color-primary"]).toBe("#222222");
    expect(style()["--color-primary"]).toBe("#007acc");
  });

  test("a size token overridden in a SCHEME shows that row too — one override vocabulary", async () => {
    /* The predecessor filtered scheme queries out of the size group's media rows, so a
       `"@--dark": { "--size-gap": … }` written by hand was invisible in the form and survived
       every edit unseen. A context is a context: the row is labelled by its KIND ("Dark" vs the
       raw "@--sm"), not filtered by it. */
    const { container } = await setup(
      { ...baseStyle(), "@--dark": { "--size-gap": "4px" } },
      { "--dark": "(prefers-color-scheme: dark)", "--sm": "(max-width: 600px)" },
    );
    const gap = tokenIn(container, "Sizes & Spacing", "--size-gap");
    expect(texts(gap, "override-label")).toEqual(["Dark", "@--sm"]); // Schemes first, then breakpoints
    expect(gap.querySelectorAll('[part="override"][data-kind="scheme"]')).toHaveLength(1);
    // A size token's scheme row is a plain field — the colour well belongs to colour tokens.
    expect(gap.querySelector('[data-kind="scheme"] [part="swatch-input"]')).toBeNull();
  });

  test("with no scheme declared the section points at Contexts and defines nothing", async () => {
    /* This button used to APPEND `--dark: (prefers-color-scheme: dark)` to $media — the fourth and
       least discoverable of the four places a $media entry could be created, filed under
       "variables" and never using the word breakpoint. §7.4: this level overrides, the
       Contexts section defines. What replaced it can only NAVIGATE. */
    const { container } = await setup(baseStyle(), { "--sm": "(max-width: 600px)" });
    const colors = groupByTitle(container, "Colors");
    expect(colors.querySelectorAll('[part="override"][data-kind="scheme"]')).toHaveLength(0);
    const link = colors.querySelector('[part="manage"] [part="control"]')!;
    expect(link.textContent).toContain("Manage contexts");
    // Enabled, so the hint is the tip the kit button renders rather than a title.
    expect(hintOf(link)).toContain("Project Settings");
  });

  test("pressing it opens Project Settings on Contexts — it never defines one", async () => {
    /* The editor is hosted outside Settings (the Styles workspace's Variables view), so the link is
       the command, not a write to the section registry: a section chosen in a dialog that is not
       open would change nothing the reader can see. */
    const { createCommandRegistry } = await import("../src/commands/registry");
    const { emptyContext } = await import("../src/commands/context");
    const { setActiveRegistry } = await import("../src/commands/active-registry");
    const asked: unknown[] = [];
    const commands = createCommandRegistry({ getContext: emptyContext });
    commands.registerAll([
      {
        category: "Project",
        id: "settings.open",
        level: "application",
        menus: ["palette"],
        run: (_ctx, args) => {
          asked.push(args);
        },
        title: "Open Project Settings",
      },
    ]);
    setActiveRegistry(commands);
    try {
      const { container } = await setup(baseStyle(), { "--sm": "(max-width: 600px)" });
      pointer(
        groupByTitle(container, "Colors").querySelector('[part="manage"] [part="control"]')!,
        "click",
      );
      await flush(4);
      expect(asked).toEqual([{ section: "contexts" }]);
      expect(projectState?.projectConfig?.$media).toEqual({ "--sm": "(max-width: 600px)" });
    } finally {
      setActiveRegistry(null);
    }
  });
});

// ─── The add-an-override affordance (§7.4) ───────────────────────────────────

describe("adding an override", () => {
  const media = {
    "--": "1280px",
    "--dark": "(prefers-color-scheme: dark)",
    "--print": "print",
    "--sm": "(max-width: 600px)",
  };

  test("the picker offers every declared context the token has no value in, schemes first", async () => {
    const { container } = await setup(baseStyle(), media);
    // --size-gap already has @--sm, so only the scheme and the feature query remain.
    expect(offered(tokenIn(container, "Sizes & Spacing", "--size-gap"))).toEqual([
      ["--dark", "Dark"],
      ["--print", "@--print"],
    ]);
  });

  test("picking a context seeds the override from the base value and persists it", async () => {
    const { container, state } = await setup(baseStyle(), media);
    await pickContext(tokenIn(container, "Sizes & Spacing", "--spacing-lg"), "--sm");
    expect(getNestedStyle(style(), "@--sm")?.["--spacing-lg"]).toBe("32px");
    expect(writtenBlock(state, "@--sm")?.["--spacing-lg"]).toBe("32px");

    // The row it created is now editable, and the picker no longer offers that context.
    const token = tokenIn(container, "Sizes & Spacing", "--spacing-lg");
    expect(offered(token).map(([value]) => value)).not.toContain("--sm");
    expect(field(token, "override-value").value).toBe("32px");
    /* The picker went back to its placeholder. A binding writes only when what it read changed —
       so the row objects are rebuilt on every refresh, and the runtime then corrects any control
       whose live value has parted from the file. That is what `live()` did for the template. */
    expect(addPicker(token).value).toBe("");
  });

  test("a context name the picker does not offer is ignored rather than written", async () => {
    const { container } = await setup(baseStyle(), media);
    const gap = tokenIn(container, "Sizes & Spacing", "--size-gap");
    const select = addPicker(gap);
    // A context the picker never offered, asked for anyway: a stale row, or an extension.
    const injected = document.createElement("option");
    injected.value = "--nonesuch";
    select.append(injected);
    select.value = "--nonesuch";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flush(4);
    expect(getNestedStyle(style(), "@--sm")?.["--size-gap"]).toBe("8px");
    expect(style()["@--nonesuch"]).toBeUndefined();
  });

  test("a colour token's scheme rows are shown unprompted, so the picker offers only the rest", async () => {
    const { container } = await setup(baseStyle(), media);
    expect(offered(await choose(container, "--color-accent")).map(([value]) => value)).toEqual([
      "--sm",
      "--print",
    ]);
  });

  test("a token with no value is not offered an override it could not carry", async () => {
    const { container } = await setup({ "--size-empty": "", "--size-gap": "16px" }, media);
    expect(
      tokenIn(container, "Sizes & Spacing", "--size-gap").querySelector('[part="add-picker"]'),
    ).not.toBeNull();
    expect(
      tokenIn(container, "Sizes & Spacing", "--size-empty").querySelector('[part="add-picker"]'),
    ).toBeNull();
  });

  test("clearing the last override drops the block, and the context returns to the picker", async () => {
    const { container } = await setup(
      { "--size-gap": "16px", "@--sm": { "--size-gap": "8px" } },
      media,
    );
    await commit(field(tokenIn(container, "Sizes & Spacing", "--size-gap"), "override-value"), "");
    expect(style()["@--sm"]).toBeUndefined();
    expect(offered(tokenIn(container, "Sizes & Spacing", "--size-gap")).map(([v]) => v)).toContain(
      "--sm",
    );
  });
});

// ─── Token references render as chips, not as raw var() text ─────────────────

describe("token reference chips", () => {
  test("an alias colour wears a chip naming its token, and its swatch resolves through it", async () => {
    const { container } = await setup({
      "--color-accent": "var(--color-brand)",
      "--color-brand": "#00aa55",
    });
    // A swatch says what the value is written as, and is painted in what it ends up at.
    const accent = tileOf(container, "--color-accent");
    expect(accent.querySelector('[part="tile-value"]')?.textContent).toBe("var(--color-brand)");
    expect(getComputedStyle(accent.querySelector('[part="tile-swatch"]')!).background).toContain(
      "#00aa55",
    );
    // A swatch carries the reference in its caption, so no chip is drawn beside it.
    expect(container.querySelector('[part="chip"]')).toBeNull();
  });

  test("a chain of aliases resolves to the value at its end", async () => {
    const { container } = await setup({
      "--color-a": "var(--color-b)",
      "--color-b": "var(--color-c)",
      "--color-c": "#123456",
    });
    expect(
      getComputedStyle(tileOf(container, "--color-a").querySelector('[part="tile-swatch"]')!)
        .background,
    ).toContain("#123456");
  });

  test("a reference that leads nowhere says so instead of inventing a value", async () => {
    const { container } = await setup({ "--size-gap": "var(--size-missing)" });
    const gap = tokenIn(container, "Sizes & Spacing", "--size-gap");
    expect(gap.querySelector('[part="chip"]')?.getAttribute("title")).toBe(
      "var(--size-missing) → unresolved",
    );
    expect(gap.querySelector('[part="chip-swatch"]')).toBeNull(); // Not a colour group
  });

  test("a plain value wears no chip", async () => {
    const { container } = await setup(baseStyle());
    expect(container.querySelector('[part="chip"]')).toBeNull();
  });
});

// ─── A write that fails says so (§17.1) ──────────────────────────────────────

describe("a refused write", () => {
  test("is reported under the title rather than dropped on the floor", async () => {
    const { container } = await setup(baseStyle(), undefined, failing);
    await commit(colorText(await choose(container, "--color-accent")), "#663399");
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Could not save project.json");
    /* The predecessor `void`ed the rejection, so a read-only project.json took every edit and kept
       none of them in silence. The edit is still true of the model the canvas is drawn from — what
       failed is the file, and that is what the sentence says. */
    expect(style()["--color-accent"]).toBe("#663399");
  });

  test("and the message clears once a write lands", async () => {
    const { container } = await setup(baseStyle(), undefined, failing);
    await commit(colorText(await choose(container, "--color-accent")), "#663399");
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    installMockPlatform();
    await commit(colorText(detail(container)), "#008080");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});

// ─── Pointed at from the Outline (§7.1) ──────────────────────────────────────

describe("pointing the editor at a token", () => {
  /** The token block for a custom property, by the property it names. */
  function byName(container: HTMLElement, name: string): HTMLElement {
    const found = [...container.querySelectorAll<HTMLElement>('[part="token"]')].find(
      (el) => el.dataset["token"] === name,
    );
    if (!found) {
      throw new Error(`no token row for ${name}`);
    }
    return found;
  }

  test("marks the token's row, scrolls it into view and puts the keyboard on its value", async () => {
    const { container } = await setup(baseStyle());
    const scrolled: string[] = [];
    const row = byName(container, "--size-gap");
    row.scrollIntoView = () => {
      scrolled.push("--size-gap");
    };
    focusCssVar(container, "--size-gap");
    await flush(4);
    expect(byName(container, "--size-gap").getAttribute("aria-current")).toBe("true");
    expect(container.querySelectorAll('[part="token"][aria-current="true"]')).toHaveLength(1);
    expect(scrolled).toEqual(["--size-gap"]);
    expect(row.querySelector('[part="value"]')?.contains(document.activeElement)).toBe(true);
  });

  test("reveal: false marks the row and leaves the keyboard where it was", async () => {
    const { container } = await setup(baseStyle());
    const row = byName(container, "--size-gap");
    let scrolled = false;
    row.scrollIntoView = () => {
      scrolled = true;
    };
    focusCssVar(container, "--size-gap", { reveal: false });
    await flush(4);
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(scrolled).toBe(false);
  });

  test("a colour is chosen, its detail shown, and its swatch scrolled to and focused", async () => {
    const { container } = await setup(baseStyle());
    const scrolled: string[] = [];
    tileOf(container, "--color-primary").scrollIntoView = () => {
      scrolled.push("--color-primary");
    };
    focusCssVar(container, "--color-primary");
    await flush(4);
    const tile = tileOf(container, "--color-primary");
    expect(tile.getAttribute("aria-pressed")).toBe("true");
    expect(detail(container).dataset.name).toBe("--color-primary");
    expect(scrolled).toEqual(["--color-primary"]);
    expect(document.activeElement).toBe(tile);
  });

  test("a name the project does not declare marks nothing, and null clears the mark", async () => {
    const { container } = await setup(baseStyle());
    focusCssVar(container, "--nowhere");
    await flush(4);
    expect(container.querySelector('[part="token"][aria-current="true"]')).toBeNull();
    focusCssVar(container, "--color-accent", { reveal: false });
    await flush(2);
    focusCssVar(container, null);
    await flush(2);
    expect(container.querySelector('[part="token"][aria-current="true"]')).toBeNull();
  });
});

describe("revealing a token row (the surface's half)", () => {
  test("a host with no surface moves nothing", async () => {
    const stray = document.createElement("div");
    document.body.append(stray);
    expect(() => {
      revealCssVarsToken(stray, "--color-accent");
    }).not.toThrow();
    await flush(2);
    expect(stray.childElementCount).toBe(0);
  });

  test("a surface taken out of the document before the turn moves nothing", async () => {
    const { container } = await setup(baseStyle());
    const scrolled: string[] = [];
    const markScrolled = (name: string) => () => {
      scrolled.push(name);
    };
    for (const row of container.querySelectorAll<HTMLElement>('[part="token"]')) {
      row.scrollIntoView = markScrolled(row.dataset["token"] ?? "");
    }
    revealCssVarsToken(container, "--color-accent");
    container.remove();
    await flush(4);
    expect(scrolled).toEqual([]);
  });
});

describe("pointing the editor at a group (the Styles panel's headings and Add variable)", () => {
  /** Record which group headings were scrolled to. */
  function watchGroups(container: HTMLElement): string[] {
    const scrolled: string[] = [];
    for (const group of container.querySelectorAll<HTMLElement>("[data-group]")) {
      group.scrollIntoView = () => {
        scrolled.push(group.dataset["group"] ?? "");
      };
    }
    return scrolled;
  }

  test("a group is scrolled to, and with add its Add row's name field takes the keyboard", async () => {
    const { container } = await setup(baseStyle());
    const scrolled = watchGroups(container);
    focusCssVarGroup(container, "size");
    await flush(4);
    expect(scrolled).toEqual(["size"]);
    expect(document.activeElement?.closest('[part="add-name"]')).toBeNull();
    focusCssVarGroup(container, "font", { add: true });
    await flush(4);
    expect(scrolled).toEqual(["size", "font"]);
    expect(document.activeElement).toBe(
      container.querySelector('[data-group="font"] [part="add-name"] input'),
    );
  });

  test("a group the section does not draw, a host with no surface and a detached one move nothing", async () => {
    const { container } = await setup({ "--color-accent": "tomato" });
    const scrolled = watchGroups(container);
    // Other is drawn only when something is in it.
    focusCssVarGroup(container, "other", { add: true });
    await flush(4);
    expect(scrolled).toEqual([]);
    const stray = document.createElement("div");
    document.body.append(stray);
    expect(() => {
      revealCssVarsGroup(stray, "color", true);
    }).not.toThrow();
    revealCssVarsGroup(container, "color", true);
    container.remove();
    await flush(4);
    expect(scrolled).toEqual([]);
  });
});

// ─── The section's own part names stay its own ───────────────────────────────

describe("the section's style rules reach only its own nodes", () => {
  test("no rule names a part that a kit element drawn here carries inside it", async () => {
    // The kit is light DOM, so `& [part="preview"]` (the font specimen's rule) also reached the
    // Add override picker's own closed-state value: a 36px picker under every 20px field.
    const { container } = await setup(baseStyle(), {
      "--": "1280px",
      "--sm": "(max-width: 600px)",
    });
    const kitParts = new Set<string>();
    for (const el of container.querySelectorAll("*")) {
      if (el.localName.startsWith("jx-")) {
        for (const inner of el.querySelectorAll("[part]")) {
          kitParts.add(inner.getAttribute("part") ?? "");
        }
      }
    }
    // The picker is drawn, so the name that collided is among the kit's.
    expect(kitParts.has("preview")).toBe(true);
    const { default: doc } = await import("../src/surfaces/settings-css-vars.jxn?document");
    const ruled = Object.keys(doc.style ?? {}).flatMap((selector) =>
      [...selector.matchAll(/\[part="([^"]+)"\]/g)].map((match) => match[1] ?? ""),
    );
    expect(ruled).toContain("well");
    expect(ruled.filter((part) => kitParts.has(part))).toEqual([]);
  });
});

// ─── Adding a variable ───────────────────────────────────────────────────────

/** The sentence under a group's add-row name field, or `""` while nothing is refused. */
function addRefusal(group: HTMLElement): string {
  return group.querySelector('[part="add-name"] [part="error"]')?.textContent ?? "";
}

/** Press a key in a field, and report whether the field's handler claimed it. */
async function press(input: HTMLInputElement, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init });
  input.dispatchEvent(event);
  await flush(4);
  return event.defaultPrevented;
}

/** How many times the project file has been written. */
function writeCount(state: MockPlatformState): number {
  return state.calls.filter(([n]) => n === "writeFile").length;
}

describe("adding a name that is already taken", () => {
  const cases = [
    {
      existing: "--color-primary",
      group: "Colors",
      name: "Primary",
      sentence: "--color-primary already exists in Colors. Edit it there, or use another name.",
      value: "#007acc",
    },
    {
      existing: "--font-body",
      group: "Fonts",
      name: "Body",
      sentence: "--font-body already exists in Fonts. Edit it there, or use another name.",
      value: "'Georgia', serif",
    },
    {
      existing: "--size-gap",
      group: "Sizes & Spacing",
      name: "Gap",
      sentence: "--size-gap already exists in Sizes & Spacing. Edit it there, or use another name.",
      value: "16px",
    },
    {
      existing: "--shadow-soft",
      group: "Other",
      name: "Shadow Soft",
      sentence: "--shadow-soft already exists in Other. Edit it there, or use another name.",
      value: "0 1px 2px rgba(0,0,0,.2)",
    },
    // Other's bare prefix can name another group's variable, so the sentence says where it lives.
    {
      existing: "--color-accent",
      group: "Other",
      name: "Color Accent",
      sentence: "--color-accent already exists in Colors. Edit it there, or use another name.",
      value: "tomato",
    },
  ];

  for (const { existing, group, name, sentence, value } of cases) {
    test(`${group}: "${name}" is refused and ${existing} keeps its value`, async () => {
      const { container, state } = await setup(baseStyle());
      const section = groupByTitle(container, group);
      expect(addRefusal(section)).toBe("");
      await addVar(section, name, "#00ff00");
      expect(style()[existing]).toBe(value);
      expect(writeCount(state)).toBe(0);
      expect(addRefusal(section)).toBe(sentence);
      expect(field(section, "add-name").getAttribute("aria-invalid")).toBe("true");
      // What was typed stays, so it can be corrected.
      expect(field(section, "add-name").value).toBe(name);
      expect(field(section, "add-value").value).toBe("#00ff00");
    });
  }

  test("deleting the variable that held the name withdraws the sentence", async () => {
    const { container } = await setup(baseStyle());
    await addVar(groupByTitle(container, "Colors"), "Accent", "#00ff00");
    const chosen = await choose(container, "--color-accent");
    pointer(chosen.querySelector('[part="detail-remove"] [part="control"]')!, "click");
    await flush(4);
    expect(addRefusal(groupByTitle(container, "Colors"))).toBe("");
  });

  test("typing another name clears the sentence, and that name is added", async () => {
    const { container, state } = await setup(baseStyle());
    const colors = groupByTitle(container, "Colors");
    await addVar(colors, "Primary", "#00ff00");
    await type(field(colors, "add-name"), "Primary Two");
    await flush(4);
    expect(addRefusal(colors)).toBe("");
    expect(field(colors, "add-name").getAttribute("aria-invalid")).not.toBe("true");
    pointer(colors.querySelector('[part="add-button"] [part="control"]')!, "click");
    await flush(4);
    expect(writtenStyle(state)["--color-primary-two"]).toBe("#00ff00");
    expect(writtenStyle(state)["--color-primary"]).toBe("#007acc");
  });
});

describe("a name with accents", () => {
  test("Café and Caf are two variables, and Café typed either way is one", async () => {
    const { container, state } = await setup(baseStyle());
    const colors = groupByTitle(container, "Colors");
    await addVar(colors, "Café", "#111111");
    await addVar(colors, "Caf", "#222222");
    expect(writtenStyle(state)["--color-caf\u00E9"]).toBe("#111111");
    expect(writtenStyle(state)["--color-caf"]).toBe("#222222");

    await addVar(colors, "Cafe\u0301", "#333333");
    expect(style()["--color-caf\u00E9"]).toBe("#111111");
    expect(addRefusal(colors)).toBe(
      "--color-caf\u00E9 already exists in Colors. Edit it there, or use another name.",
    );
  });
});

describe("a name with no letter or digit", () => {
  const sentence = "Use at least one letter or number in the name.";

  for (const value of ["#00ff00", ""]) {
    test(`Add says why, with the value ${value === "" ? "empty" : "filled"}`, async () => {
      const { container, state } = await setup(baseStyle());
      const colors = groupByTitle(container, "Colors");
      await addVar(colors, "!!!", value);
      expect(addRefusal(colors)).toBe(sentence);
      expect(field(colors, "add-name").getAttribute("aria-invalid")).toBe("true");
      expect(field(colors, "add-name").value).toBe("!!!");
      expect(writeCount(state)).toBe(0);
    });
  }

  test("Enter says it too, and typing a letter takes it down", async () => {
    const { container, state } = await setup(baseStyle());
    const fonts = groupByTitle(container, "Fonts");
    await type(field(fonts, "add-name"), "!!!");
    await press(field(fonts, "add-name"), "Enter");
    expect(addRefusal(fonts)).toBe(sentence);
    expect(writeCount(state)).toBe(0);
    await type(field(fonts, "add-name"), "!!!a");
    await flush(4);
    expect(addRefusal(fonts)).toBe("");
  });

  test("an empty name is left alone", async () => {
    const { container, state } = await setup(baseStyle());
    const colors = groupByTitle(container, "Colors");
    await addVar(colors, "  ", "#00ff00");
    expect(addRefusal(colors)).toBe("");
    expect(writeCount(state)).toBe(0);
  });
});

describe("Enter in the add row", () => {
  for (const part of ["add-value", "add-name"]) {
    test(`Enter in ${part} adds the variable`, async () => {
      const { container, state } = await setup(baseStyle());
      const fonts = groupByTitle(container, "Fonts");
      await type(field(fonts, "add-name"), "Heading Sans");
      await type(field(fonts, "add-value"), "system-ui");
      expect(await press(field(fonts, part), "Enter")).toBe(true);
      expect(writtenStyle(state)["--font-heading-sans"]).toBe("system-ui");
      expect(field(fonts, "add-name").value).toBe("");
      expect(field(fonts, "add-value").value).toBe("");
    });
  }

  test("Enter on the Add button adds once", async () => {
    const { container, state } = await setup(baseStyle());
    const fonts = groupByTitle(container, "Fonts");
    await type(field(fonts, "add-name"), "Heading Sans");
    await type(field(fonts, "add-value"), "system-ui");
    const button = fonts.querySelector<HTMLElement>('[part="add-button"] [part="control"]')!;
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" });
    button.dispatchEvent(event);
    await flush(4);
    // Claimed, so the browser makes no click of it on top of the add.
    expect(event.defaultPrevented).toBe(true);
    expect(writeCount(state)).toBe(1);
  });

  test("Enter refuses a taken name the way Add does", async () => {
    const { container, state } = await setup(baseStyle());
    const colors = groupByTitle(container, "Colors");
    await type(field(colors, "add-name"), "Primary");
    await type(field(colors, "add-value"), "#00ff00");
    await press(field(colors, "add-value"), "Enter");
    expect(writeCount(state)).toBe(0);
    expect(style()["--color-primary"]).toBe("#007acc");
    expect(addRefusal(colors)).toBe(
      "--color-primary already exists in Colors. Edit it there, or use another name.",
    );
  });

  test("an input method's Enter and other keys add nothing", async () => {
    const { container, state } = await setup(baseStyle());
    const fonts = groupByTitle(container, "Fonts");
    await type(field(fonts, "add-name"), "Heading Sans");
    await type(field(fonts, "add-value"), "system-ui");
    expect(await press(field(fonts, "add-value"), "Enter", { isComposing: true })).toBe(false);
    // oxlint-disable-next-line typescript/no-deprecated -- the deprecated field is the one the guard reads.
    expect(await press(field(fonts, "add-value"), "Enter", { keyCode: 229 })).toBe(false);
    expect(await press(field(fonts, "add-value"), "a")).toBe(false);
    expect(writeCount(state)).toBe(0);
  });
});
