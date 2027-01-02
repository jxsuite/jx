/**
 * Studio's token layer and the kit's theme agree — the aliases in `styles/tokens.css` name tokens
 * the kit really declares, and the colours among them really change with the theme.
 *
 * This file used to hold the other half of that agreement: a stop-for-stop table binding the
 * Spectrum brand fragment (`src/ui/jx-theme.ts`) to the kit's ramp, so a Spectrum control and a kit
 * element on one screen painted one palette. Spectrum is gone and so is the fragment, but the
 * failure mode it existed for is not, because the seam simply moved. Studio does not use kit tokens
 * directly: every name in `tokens.css` is an ALIAS — `--bg: var(--jx-bg, #111114)` — and an alias
 * whose kit token does not exist is not an error. It silently resolves to the hex fallback, which
 * is the DARK value, so the chrome keeps painting and stops following the theme. That is the same
 * shape of silence, one indirection along, and these are the assertions that see it.
 */
import "./with-dom.js";

import { describe, expect, test } from "bun:test";
import { themeTokens } from "@jxsuite/ui";
import { join } from "node:path";
import { stripComments, stripCssComments, stripDocProse } from "../scripts/check-styles";
import { documentText } from "./surface-files";

const tokensCss = await Bun.file(join(import.meta.dir, "..", "styles", "tokens.css")).text();

/** Every alias in `tokens.css`, as `--studio-name` → the `--jx-*` token it defers to. */
function aliases(): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, studio, kit] of tokensCss.matchAll(
    /(--[a-z0-9-]+):\s*var\(\s*(--jx-[a-z0-9-]+)\s*[,)]/g,
  )) {
    // Both groups are mandatory in the pattern, so a match always carries them.
    if (studio !== undefined && kit !== undefined) {
      found.set(studio, kit);
    }
  }
  return found;
}

/** The kit tokens whose value is a `light-dark()` pair rather than one colour. */
function isThemed(token: string | undefined): boolean {
  if (token === undefined) {
    return false;
  }
  return String(themeTokens[token] ?? "").startsWith("light-dark(");
}

const ALIASES = aliases();

describe("every alias names a token the kit declares", () => {
  /* The negative control: a table that parsed to nothing would pass every assertion below it, and
     the whole file would be green over a stylesheet it never read. */
  test("the stylesheet parses to a real table", () => {
    expect(ALIASES.size).toBeGreaterThan(15);
    expect(ALIASES.get("--bg")).toBe("--jx-bg");
  });

  for (const [studio, kit] of ALIASES) {
    test(`${studio} defers to ${kit}`, () => {
      expect(Object.hasOwn(themeTokens, kit), `${kit} is not declared by the kit's theme`).toBe(
        true,
      );
    });
  }
});

describe("the colours among them follow the theme", () => {
  /**
   * The seven the chrome is drawn out of. A single-valued kit token behind one of these is the
   * defect this file is for: the light theme would paint the dark value and no test of the stamp,
   * the setting or the stylesheet would notice, because every one of them still works.
   */
  const CHROME_COLOURS = [
    "--bg",
    "--bg-panel",
    "--bg-input",
    "--border",
    "--fg",
    "--fg-dim",
    "--accent",
  ];

  for (const studio of CHROME_COLOURS) {
    test(`${studio} resolves to a light-dark() pair`, () => {
      const kit = ALIASES.get(studio);
      expect(kit, `${studio} is not an alias in tokens.css`).toBeDefined();
      expect(isThemed(kit), `${kit} is one colour, so ${studio} cannot move`).toBe(true);
    });
  }

  test("at least one alias is deliberately NOT themed, so the rule above is a choice", () => {
    /* `--accent-fg` is white on both themes because it is the text on a saturated accent fill, and
       `--font-mono` is a font stack. If every token were a pair this test would be the one saying
       so; it fails if somebody makes the list above universal by making everything a pair. */
    expect(isThemed(ALIASES.get("--font-mono"))).toBe(false);
  });
});

const ROOT = join(import.meta.dir, "..");

/** The sans and mono stacks the kit declares, with the whitespace squashed. */
function kitStack(token: "--jx-font-mono" | "--jx-font-sans"): string {
  return String(themeTokens[token]).replaceAll(/\s+/g, " ").trim();
}

/** The generic families whose appearance outside a `var()` means a stack is spelled out. */
const GENERIC_FAMILY =
  /\b(?:serif|sans-serif|monospace|system-ui|ui-monospace|ui-sans-serif|ui-serif|cursive|fantasy)\b/;

/** The files that may spell a stack out, each with the reason it may. */
const FONT_STACK_ALLOWANCES = new Map<string, string>([
  ["src/canvas/iframe-render.ts", "draws inside the canvas frame, which has no kit tokens"],
  [
    "src/surfaces/media-library.jxn",
    "its specimen falls back from the inspected font to the platform's",
  ],
  [
    "src/surfaces/media-pane.jxn",
    "its specimen falls back from the inspected font to the platform's",
  ],
]);

/** Remove every `var(…)` group, nested ones included. */
function withoutVars(value: string): string {
  let out = value;
  for (;;) {
    const next = out.replaceAll(/var\((?:[^()]|\([^()]*\))*\)/g, "");
    if (next === out) {
      return out;
    }
    out = next;
  }
}

/**
 * Each `font-family`, `fontFamily` or `font` declaration in `text` whose string value still names a
 * generic family once its `var()` groups are gone. Comments and prose are blanked first. A custom
 * property (`--font-mono:`) is no `font` declaration, and an object or array value is not a
 * string.
 */
function fontStackFindings(rel: string, text: string): string[] {
  const blanked = rel.endsWith(".css")
    ? stripCssComments(text)
    : rel.endsWith(".json")
      ? stripDocProse(text)
      : stripComments(text);
  const found: string[] = [];
  const declaration =
    /(?<![-\w])["']?(?:font-family|fontFamily|font)["']?\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`|([^;}\n"'`{[\s][^;}\n]*))/g;
  for (const match of blanked.matchAll(declaration)) {
    const value = match[1] ?? match[2] ?? match[3] ?? match[4] ?? "";
    if (GENERIC_FAMILY.test(withoutVars(value))) {
      found.push(`${rel}: ${value.trim()}`);
    }
  }
  return found;
}

/** Every file of Studio's own styles, relative to the package. */
async function styleSources(): Promise<string[]> {
  const files: string[] = [];
  for (const pattern of ["styles/*.css", "styles/*.jxn", "src/**/*.ts", "src/surfaces/**/*.jxn"]) {
    for await (const file of new Bun.Glob(pattern).scan({ cwd: ROOT })) {
      files.push(file);
    }
  }
  return files.toSorted();
}

/** A source as the scanner reads it: a document as JSON, anything else as written. */
async function sourceText(rel: string): Promise<string> {
  const path = join(ROOT, rel);
  return rel.endsWith(".jxn") ? documentText(path) : Bun.file(path).text();
}

describe("Studio's faces are the kit's", () => {
  test("each font fallback in tokens.css is the kit's stack verbatim", () => {
    const sans = /(?:^|[\s;{])font-family:\s*var\(--jx-font-sans,([^;]*)\);/.exec(tokensCss);
    const mono = /--font-mono:\s*var\(--jx-font-mono,([^;]*)\);/.exec(tokensCss);
    expect(sans, "the root rule's font-family is not var(--jx-font-sans, …)").not.toBeNull();
    expect(mono, "--font-mono is not var(--jx-font-mono, …)").not.toBeNull();
    const sansFallback = sans![1]!.replaceAll(/\s+/g, " ").trim();
    const monoFallback = mono![1]!.replaceAll(/\s+/g, " ").trim();
    expect(sansFallback).toBe(kitStack("--jx-font-sans"));
    expect(monoFallback).toBe(kitStack("--jx-font-mono"));
  });

  test("the face Studio ships is the one the kit's mono stack names first", () => {
    const shipped = new Set(
      [...tokensCss.matchAll(/@font-face\s*{[^}]*?font-family:\s*([^;}]+)/g)].map((m) =>
        m[1]!.replaceAll(/["']/g, "").trim(),
      ),
    );
    const first = kitStack("--jx-font-mono").split(",")[0]!.replaceAll(/["']/g, "").trim();
    expect([...shipped]).toEqual([first]);
  });

  test("no font declaration in Studio's own styles names a family outside a var()", async () => {
    const findings: string[] = [];
    for (const rel of await styleSources()) {
      if (!FONT_STACK_ALLOWANCES.has(rel)) {
        const text = await sourceText(rel);
        findings.push(...fontStackFindings(rel, text));
      }
    }
    expect(findings, findings.join("\n")).toEqual([]);
  });

  test("every font-stack allowance still spells a stack out", async () => {
    for (const [rel, reason] of FONT_STACK_ALLOWANCES) {
      const findings = fontStackFindings(rel, await sourceText(rel));
      expect(
        findings.length,
        `${rel} (${reason}) spells no stack out; drop the allowance`,
      ).toBeGreaterThan(0);
    }
  });

  test("the scanner reads each declaration shape", () => {
    const flagged = [
      "a{font:10px/1.4 sans-serif;color:#fff}",
      "const o = { fontFamily: \"'A', monospace\" };",
      '{ "font-family": "system-ui, sans-serif" }',
    ];
    for (const text of flagged) {
      expect(fontStackFindings("x.ts", text), text).toHaveLength(1);
    }
    const clean = [
      "a{font-family:var(--font-mono, monospace)}",
      "a{font: 11px/1.6 var(--font-mono, monospace)}",
      '{ "--font-mono": "\'A\', monospace" }',
      "const o = { font: { value: \"'Georgia', serif\" } };",
      '@font-face { font-family: "JetBrains Mono"; }',
    ];
    for (const text of clean) {
      expect(fontStackFindings("x.ts", text), text).toEqual([]);
    }
  });
});
