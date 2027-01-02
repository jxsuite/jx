import "./with-dom.ts";

import { getNestedStyle } from "@jxsuite/schema/guards";
import { buildSiteStyleCSS } from "@jxsuite/site/site-style";
import project from "../project.jxn?document";
import accordionItem from "../components/jx-accordion-item.jxn?document";

import { describe, expect, test } from "bun:test";

import { parseHex, srgbToOklch } from "../src/color.ts";
import {
  installTheme,
  THEME_LAYER,
  themeCSS,
  themeInstalled,
  themeTokenNames,
  themeTokens,
} from "../src/theme.ts";
import type { JxStyle } from "@jxsuite/schema/types";

/** The semantic names Studio's own token layer aliases; they are the kit's public contract. */
const SEMANTIC = [
  "--jx-bg",
  "--jx-bg-panel",
  "--jx-bg-input",
  "--jx-bg-overlay",
  "--jx-border",
  "--jx-border-strong",
  "--jx-fg",
  "--jx-fg-dim",
  "--jx-fg-muted",
  "--jx-accent",
  "--jx-accent-8",
  "--jx-accent-10",
  "--jx-accent-15",
  "--jx-accent-20",
  "--jx-accent-50",
  "--jx-accent-solid",
  "--jx-accent-hover",
  "--jx-accent-fg",
  "--jx-hover-bg",
  "--jx-heading-color",
  "--jx-danger",
  "--jx-success",
  "--jx-warning",
  "--jx-tag",
  "--jx-signal",
  "--jx-handler",
  "--jx-map",
  "--jx-switch-c",
  "--jx-switch-track",
  "--jx-switch-thumb",
  "--jx-radius-sm",
  "--jx-focus-ring",
  "--jx-font-sans",
  "--jx-font-mono",
];

const RAMP_HUES = ["gray", "blue", "red", "green", "amber", "violet", "indigo"];
const RAMP = new RegExp(`^--jx-(${RAMP_HUES.join("|")})-(\\d+)$`);
/** Scale tokens that are not §4.1 colours. Shadows are §4.3 scale tokens. */
const NON_COLOUR =
  /^--jx-(font|text|leading|space|control-h|field-label-w|icon-size|popover-offset|heading-size|heading-weight|heading-tracking|radius|focus-ring|shadow|dur|ease)(-|$)/;

/** Every ramp step's hex, by token name. */
function rampSteps(): [string, string][] {
  return Object.entries(themeTokens)
    .filter(([k]) => RAMP.test(k))
    .map(([k, v]) => [k, String(v).toLowerCase()]);
}

/** One scheme's value of a token: `light-dark(a, b)` picks a side, `var(--x)` follows the name. */
function resolve(token: string, scheme: 0 | 1): string {
  let value = String(themeTokens[token] ?? token);
  for (let hops = 0; hops < 8; hops += 1) {
    const pair = /^light-dark\((.+),\s*(.+)\)$/.exec(value.trim());
    if (pair) {
      value = (scheme === 0 ? pair[1] : pair[2])!.trim();
      continue;
    }
    const ref = /^var\((--[\w-]+)\)$/.exec(value.trim());
    if (ref) {
      value = String(themeTokens[ref[1]!] ?? "");
      continue;
    }
    break;
  }
  return value.trim();
}

/** WCAG relative luminance of a `#rrggbb`. */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const linear = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

/** WCAG contrast ratio between two `#rrggbb` colours. */
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Every `property: value` pair in a sheet, flattened out of its rules. */
function declarationsIn(css: string): [string, string][] {
  const out: [string, string][] = [];
  for (const match of css.matchAll(/\{([^{}]*)\}/g)) {
    for (const decl of match[1]!.split(";")) {
      const at = decl.indexOf(":");
      if (at > 0) {
        out.push([decl.slice(0, at).trim(), decl.slice(at + 1).trim()]);
      }
    }
  }
  return out;
}

/** The raw `style` block, to prove the layer is a key in the document rather than a string here. */
function themeStyleBlock(): JxStyle {
  return project.style ?? {};
}

describe("theme", () => {
  test("a shadow follows the scheme in force, not only a forced one", () => {
    /* The light values used to live under [data-theme="light"] alone, so a page following a light
       operating system (no attribute at all) floated its panels on the dark theme's 60% shadow. */
    for (const name of ["--jx-shadow-popover", "--jx-shadow-dialog"] as const) {
      expect(String(themeTokens[name])).toContain("light-dark(rgb(0 0 0 / 0.");
    }
    expect(themeCSS()).not.toMatch(/data-theme="light"\] \{[^}]*--jx-shadow/u);
  });

  test("is one layered sheet of tokens on :root", () => {
    const css = themeCSS();
    expect(css.startsWith(`@layer ${THEME_LAYER} {`)).toBe(true);
    expect(css).toContain(":root { --jx-gray-0: #ffffff;");
    expect(css).toContain("color-scheme: light dark");
    expect(css).toContain(':root[data-theme="light"] { color-scheme: light }');
    expect(css).toContain(':root[data-theme="dark"] { color-scheme: dark }');
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("--jx-dur-1: 0ms");
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toContain('@property --jx-accent { syntax: "<color>"; inherits: true;');
  });

  test("declares every semantic token", () => {
    const names = themeTokenNames();
    for (const name of SEMANTIC) {
      expect(names, name).toContain(name);
    }
  });

  test("every colour token resolves to ramp steps in both schemes", () => {
    const colours = Object.keys(themeTokens)
      .filter((k) => k.startsWith("--jx-") && !RAMP.test(k) && !NON_COLOUR.test(k))
      .toSorted();
    expect(colours).toEqual(SEMANTIC.filter((n) => !NON_COLOUR.test(n)).toSorted());
    const ramp = new Set(rampSteps().map(([, v]) => v));
    for (const token of colours) {
      for (const scheme of [0, 1] as const) {
        const value = resolve(token, scheme).toLowerCase();
        if (ramp.has(value)) {
          continue;
        }
        const mix = /^color-mix\(in oklab, var\((--jx-[\w-]+)\) \d+%, transparent\)$/.exec(value);
        expect(mix, `${token} (${scheme}): ${value}`).not.toBeNull();
        expect(
          ramp.has(resolve(mix![1]!, scheme).toLowerCase()),
          `${token} (${scheme}) mixes ${mix![1]}`,
        ).toBe(true);
      }
    }
  });

  test("the only hexes in the sheet are ramp steps, and the accent's registered fallback is one of them", () => {
    const steps = rampSteps();
    const ramp = new Set(steps.map(([, v]) => v));
    expect(steps.length).toBeGreaterThanOrEqual(60);
    for (const [property, value] of declarationsIn(themeCSS())) {
      if (!/#[0-9a-f]{3,8}\b/i.test(value) || RAMP.test(property)) {
        continue;
      }
      expect(
        property === "initial-value" && ramp.has(value.toLowerCase()),
        `${property}: ${value}`,
      ).toBe(true);
    }
    expect(getNestedStyle(themeTokens, "@property --jx-accent")?.["initialValue"]).toBe(
      themeTokens["--jx-blue-500"],
    );
  });

  test("each ramp hue steps down in luminance, and the neutral ramp is one faint cool hue", () => {
    for (const hue of RAMP_HUES) {
      const steps = rampSteps()
        .map(([k, v]) => [k, v, Number(RAMP.exec(k)?.[2])] as const)
        .filter(([k]) => k.startsWith(`--jx-${hue}-`))
        .toSorted((a, b) => a[2] - b[2]);
      expect(steps.length, hue).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < steps.length; i += 1) {
        expect(luminance(steps[i]![1]), `${steps[i]![0]}`).toBeLessThan(
          luminance(steps[i - 1]![1]),
        );
      }
    }
    expect(themeTokens["--jx-gray-0"]).toBe("#ffffff");
    for (const [name, hex] of rampSteps().filter(([k]) => k.startsWith("--jx-gray-"))) {
      const { c, h } = srgbToOklch(parseHex(hex)!);
      expect(c, name).toBeLessThanOrEqual(0.025);
      if (c >= 0.002) {
        expect(h, name).toBeGreaterThanOrEqual(283);
        expect(h, name).toBeLessThanOrEqual(289);
      }
    }
  });

  test("the layer is AUTHORED, so this module writes no CSS text at all", async () => {
    /* `themeCSS` used to wrap the builder's output in a template literal — which made it a THIRD
       reader of the same `style` block, beside the runtime and the site builder, and three readers
       of one block can disagree about what it means. The layer is now an authored key, so the
       builder emits it like any other at-rule and this function is the builder and nothing else. */
    const source = await Bun.file(new URL("../src/theme.ts", import.meta.url)).text();
    const body = source.slice(source.indexOf("export function themeCSS"));
    const fn = body.slice(0, body.indexOf("\n}"));
    expect(fn).not.toContain("@layer");
    expect(fn).toContain("buildStyleRules");
    // And the wrapper really is in the document.
    expect(Object.keys(themeStyleBlock())).toEqual([`@layer ${THEME_LAYER}`]);
  });

  test("this module and the site builder agree about the same block", () => {
    /* The divergence that made this a third emitter. Both read `project.jxn`'s `style`; the site
       builder splits it by target (`--` and `color-scheme` to `:root`, the rest to `body`), and
       this one puts it all on `:root`. What must never differ is WHICH DECLARATIONS survive and
       what each one says — a token dropped or renamed by one and not the other is a page that
       looks different from the editor that made it. */
    const ours = declarationsIn(themeCSS());
    const theirs = declarationsIn(buildSiteStyleCSS(themeTokens, {}, (value: string) => value));
    for (const [prop, value] of ours) {
      // A scheme block is emitted twice by the site builder (spec.md §9.5), so compare membership.
      expect(
        theirs.some(([p, v]) => p === prop && v === value),
        `${prop}: ${value}`,
      ).toBe(true);
    }
    expect(ours.length).toBeGreaterThan(100);
  });

  test("the theme sheet is tokens and nothing else", () => {
    /* REPLACES the recipe-class test, which is deleted with the recipes. The kit shipped nine CSS
       classes and this was the only gate any of them had; each is now an element, and every
       declaration lives in the `style` object of the definition that owns the box it paints
       (ui.md §3.1). So the assertion inverts: a class in this sheet is the defect now.
       The replacement gate for the elements is `conformance.test.ts`, which walks each document. */
    const css = themeCSS();
    const classes = [...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]);
    expect(classes).toEqual([]);
    // What it does carry: the tokens, on :root, in the layer.
    expect(css.startsWith(`@layer ${THEME_LAYER} {`)).toBe(true);
    expect(css).toContain(":root { --jx-gray-0:");
    expect(css).toContain("--jx-field-label-w: 80px");
  });

  test("the switch track keeps 3:1 against the page and against its own thumb, in both schemes", () => {
    // WCAG 1.4.11. A switch's state is read from where the thumb sits in the track, so the track
    // Against the page and the thumb against the track are both "visual information required to
    // Identify a component's state". The off state is where a switch spends most of its life and
    // Is the pair that fails first: a track one step too light is invisible on a light page and
    // Carries a white thumb that cannot be seen either.
    const pairs: [string, string][] = [
      ["--jx-switch-track", "--jx-bg"],
      ["--jx-switch-track", "--jx-switch-thumb"],
    ];
    for (const [a, b] of pairs) {
      for (const scheme of [0, 1] as const) {
        const ratio = contrast(resolve(a, scheme), resolve(b, scheme));
        expect(
          ratio,
          `${a} vs ${b} (${scheme === 0 ? "light" : "dark"}): ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  test("a section heading is four tokens, and the accordion's summary draws all of them", () => {
    // `ui.md` §4.1. Studio drew its panel headings in seven combinations of size, tracking and
    // Weight; the recipe is the kit's now, so a heading reads as a heading wherever it stands and a
    // Theme retunes every one in one place.
    expect(themeTokens).toMatchObject({
      "--jx-heading-size": "var(--jx-text-sm)",
      "--jx-heading-weight": "600",
      "--jx-heading-tracking": "0.06em",
      "--jx-heading-color": "var(--jx-fg-dim)",
    });
    const summary = JSON.stringify(accordionItem.style);
    for (const token of ["size", "weight", "tracking", "color"]) {
      expect(summary).toContain(`var(--jx-heading-${token})`);
    }
    expect(summary).toContain('"textTransform":"uppercase"');
  });

  test("muted text keeps 4.5:1 on every surface it is painted on, in both schemes", () => {
    // WCAG 2.2 SC 1.4.3. `--jx-fg-muted` is TEXT, not decoration: a menu item's shortcut, a
    // Field's placeholder, a tab's secondary label, a disabled segment's caption. It used to be
    // `--jx-gray-500` in both schemes, which measured 3.84:1 on the light page and 3.66:1 on a dark
    // Popover, and nothing held it because the studio gate only checks `--fg-dim`. The four
    // Backgrounds are every surface the kit paints text on: the page, a panel, a field and a
    // Floating surface (a menu, a popover, a dialog).
    for (const bg of ["--jx-bg", "--jx-bg-panel", "--jx-bg-input", "--jx-bg-overlay"]) {
      for (const scheme of [0, 1] as const) {
        const ratio = contrast(resolve("--jx-fg-muted", scheme), resolve(bg, scheme));
        expect(
          ratio,
          `--jx-fg-muted on ${bg} (${scheme === 0 ? "light" : "dark"}): ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("muted text stays a step quieter than dim text, so the hierarchy survives the fix", () => {
    // The fix could have been to alias muted to dim. Then a hint under a label would read at the
    // Same weight as the label, and every `fg-muted` call site would be a no-op.
    for (const scheme of [0, 1] as const) {
      const bg = resolve("--jx-bg-panel", scheme);
      expect(contrast(resolve("--jx-fg-muted", scheme), bg)).toBeLessThan(
        contrast(resolve("--jx-fg-dim", scheme), bg),
      );
    }
  });

  test("compact density keeps the 24px control and buys its density from the type", () => {
    /* Compact used to draw `--jx-control-h` at 20px, which put every compact row under WCAG 2.2
       SC 2.5.8's 24×24 CSS px minimum and left ui.md §11 unable to claim the criterion (#309). The
       height is the floor now, at every density, and compact is still a visibly denser mode
       because what it re-declares is the body TYPE: `--jx-text-md` steps down to the small size
       and `--jx-leading-md` to the small step's leading, so a 24px row carries an 11px/16px line
       instead of a 12px/18px one. Comfortable keeps its taller control. The floor itself is held
       by `conformance.test.ts`; this pins what each density says. */
    const compact = getNestedStyle(themeTokens, '&[data-density="compact"]');
    expect(compact).toEqual({
      "--jx-control-h": "24px",
      "--jx-text-md": "11px",
      "--jx-leading-md": "16px",
    });
    expect(themeTokens["--jx-control-h"]).toBe("24px");
    expect(themeTokens['&[data-density="comfortable"]']).toEqual({ "--jx-control-h": "28px" });
    // The compact pair is the kit's own small step, not a fifth size.
    expect(compact?.["--jx-text-md"]).toBe(String(themeTokens["--jx-text-sm"]));
    expect(compact?.["--jx-leading-md"]).toBe(String(themeTokens["--jx-leading-sm"]));
    expect(themeCSS()).toContain(
      ':root[data-density="compact"] { --jx-control-h: 24px; --jx-text-md: 11px; --jx-leading-md: 16px }',
    );
  });

  test("--jx-switch-c is the $switch KEYWORD colour, not this kit's switch control", () => {
    // It sits in the syntax run beside --jx-tag, --jx-signal, --jx-handler and --jx-map, and the
    // Canvas and code views paint the `$switch` keyword with it. Reading the name as "the switch
    // Element's token" and repointing it turns every `$switch` in the editor a different colour
    // While every test stays green, which is why the value is pinned here rather than the name.
    expect(themeTokens["--jx-switch-c"]).toBe("var(--jx-danger)");
  });

  test("installs once per document, as a constructable sheet", () => {
    const doc = document.implementation.createHTMLDocument("theme");
    expect(themeInstalled(doc)).toBe(false);
    installTheme(doc);
    installTheme(doc);
    expect(themeInstalled(doc)).toBe(true);
    expect(doc.adoptedStyleSheets.length).toBe(1);
    expect(doc.querySelector("style[data-jx-theme]")).toBeNull();
  });

  test("falls back to a style element where constructable sheets are missing", () => {
    const doc = document.implementation.createHTMLDocument("theme-fallback");
    const original = globalThis.CSSStyleSheet;
    // @ts-expect-error — a host without replaceSync is the case under test.
    globalThis.CSSStyleSheet = class {};
    try {
      installTheme(doc);
    } finally {
      globalThis.CSSStyleSheet = original;
    }
    const style = doc.querySelector("style[data-jx-theme]");
    expect(style?.textContent.startsWith(`@layer ${THEME_LAYER}`)).toBe(true);
    expect(themeInstalled(doc)).toBe(true);
  });
});
