/**
 * The styling gate (`scripts/check-styles.ts`) — the orphan-class rule in particular.
 *
 * Everything here runs against fixtures rather than the live tree: asserting "the studio has N
 * orphans" would turn every unrelated PR red, and the live-tree assertion is `bun run lint:styles`
 * anyway. What these tests pin down is the extraction logic, which is where the false positives
 * that get a gate switched off would come from.
 */
import "./harness";
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALLOWED_ORPHANS,
  FOCUS_RING_ALLOWANCES,
  checkFocusRings,
  checkJsonFocusRings,
  collect,
  cssOfHtml,
  extractCssTemplates,
  extractDefinedClasses,
  extractEmittedClasses,
  extractRules,
  extractSelectorPreludes,
  extractStyleBlocks,
  countBareCatches,
  focusKey,
  contrastFindings,
  contrastRatio,
  guidelineTokenFindings,
  normalizeSelector,
  report,
  tokenFallbacks,
  scanBannedIdentifiers,
  scanHex,
  scanJsonStyle,
  undersizedText,
  MIN_FONT_PX,
  keyframeNames,
  jsonStyleBlocks,
  surfaceClasses,
  surfaceDefinedClasses,
  surfaceSelectedClasses,
  stackedClasses,
  SPECTRUM_ALLOWED,
  overlayOrderFindings,
  scanSpectrum,
  stripComments,
  stripCssComments,
  stripDocProse,
  stripCommentsAndStrings,
  templateLiterals,
} from "../scripts/check-styles";
import type { FocusRingAllowance, StyleCheckResult } from "../scripts/check-styles";

const names = (source: string): string[] => [...extractEmittedClasses(source).keys()].toSorted();

describe("extractEmittedClasses", () => {
  test("reads a literal class attribute, single or double quoted", () => {
    expect(names('html`<div class="row row--wide"></div>`')).toEqual(["row", "row--wide"]);
    expect(names("html`<div class='row'></div>`")).toEqual(["row"]);
  });

  test("drops a token that is partly interpolated, keeping its literal siblings", () => {
    expect(names('html`<div class="tab tab-${kind} active"></div>`')).toEqual(["active", "tab"]);
  });

  test("reads only value-position literals out of `class=${…}`", () => {
    // `"grid"` is the right-hand side of a comparison — nobody's class name.
    const src = 'html`<div class=${layout === "grid" ? "body--grid" : "body"}></div>`';
    expect(names(src)).toEqual(["body", "body--grid"]);
  });

  test("reads a literal behind && and ??", () => {
    expect(names('html`<i class=${bad && "is-error"}></i>`')).toEqual(["is-error"]);
    expect(names('html`<i class=${label ?? "untitled"}></i>`')).toEqual(["untitled"]);
  });

  test("skips a class held in a variable", () => {
    expect(names("html`<div class=${columnClass}></div>`")).toEqual([]);
  });

  test("skips an unquoted, non-interpolated attribute value", () => {
    expect(names("html`<div class=row></div>`")).toEqual([]);
  });

  test("reads classMap keys, quoted and bare", () => {
    const src = 'class=${classMap({ "layer-row": true, selected: isSelected })}';
    expect(names(src)).toEqual(["layer-row", "selected"]);
  });

  test("skips a computed classMap key", () => {
    expect(names("classMap({ [`tab-${kind}`]: true })")).toEqual([]);
  });

  test("reads classList.add and .remove arguments", () => {
    expect(names('el.classList.add("dragging", "is-ghost");')).toEqual(["dragging", "is-ghost"]);
    expect(names('el.classList.remove("drop-above", "drop-below");')).toEqual([
      "drop-above",
      "drop-below",
    ]);
  });

  test("reads only the first argument of classList.toggle", () => {
    // The second argument is the force condition — `"stale"` there is a state value, not a class.
    expect(names('el.classList.toggle("cell--stale", state === "stale");')).toEqual([
      "cell--stale",
    ]);
  });

  test("skips a classList argument held in a variable", () => {
    expect(names("el.classList.add(activeClass);")).toEqual([]);
  });

  test("reads className assignment and setAttribute", () => {
    expect(names('el.className = "jx-drag-ghost";')).toEqual(["jx-drag-ghost"]);
    expect(names('el.className += "is-open";')).toEqual(["is-open"]);
    expect(names('el.setAttribute("class", "overlay-box");')).toEqual(["overlay-box"]);
  });

  test("skips a className assigned from a variable", () => {
    expect(names("el.className = computed;")).toEqual([]);
  });

  test("keeps an escape sequence inside the value intact", () => {
    expect(names(String.raw`el.className = "a\-b";`)).toEqual([String.raw`a\-b`]);
  });

  test("records the line of the first emission and dedupes later ones", () => {
    const src = [
      "const a = 1;",
      "",
      'html`<div class="row"></div>`;',
      "",
      'html`<p class="row"></p>`;',
    ].join("\n");
    expect(extractEmittedClasses(src).get("row")).toBe(3);
  });

  test("survives an unterminated interpolation or argument list", () => {
    expect(names('html`<div class="a ${b')).toEqual(["a"]);
    expect(names('classMap({ "a-b": true')).toEqual(["a-b"]);
  });
});

describe("extractSelectorPreludes / extractDefinedClasses", () => {
  test("collects classes from nested at-rules", () => {
    const css = "@media (min-width: 40em) { .wide { gap: 4px } }";
    expect([...extractDefinedClasses(css)]).toEqual(["wide"]);
  });

  test("collects compound and combinator selectors", () => {
    const css = ".tab.active > .tab-label, .tab:hover .tab-label { color: red }";
    expect([...extractDefinedClasses(css)].toSorted()).toEqual(["active", "tab", "tab-label"]);
  });

  test("ignores dots inside declarations", () => {
    const css = ".hero { background: url(./bg.png); opacity: 0.5; transition: all .2s }";
    expect([...extractDefinedClasses(css)]).toEqual(["hero"]);
  });

  test("ignores commented-out rules", () => {
    expect([...extractDefinedClasses("/* .dead { color: red } */ .live { color: red }")]).toEqual([
      "live",
    ]);
  });

  test("drops the trailing text after the last brace", () => {
    expect(extractSelectorPreludes(".a { color: red } .b")).toEqual([".a "]);
  });
});

describe("extractStyleBlocks", () => {
  test("returns the body of every style element", () => {
    const html = '<head><style>.a{color:red}</style><style id="x">.b{color:red}</style></head>';
    expect(extractStyleBlocks(html)).toEqual([".a{color:red}", ".b{color:red}"]);
  });

  test("returns nothing for a document without styles", () => {
    expect(extractStyleBlocks("<head></head>")).toEqual([]);
  });
});

describe("cssOfHtml", () => {
  test("keeps the CSS where it was, so a finding can name the document's own line", () => {
    const html = ["<head>", "<style>", ".a { color: red }", "</style>", "</head>"].join("\n");
    const css = cssOfHtml(html);
    expect(css.split("\n")).toHaveLength(5);
    expect(extractRules(css)[0]).toMatchObject({ line: 3, selectors: [".a"] });
  });

  test("blanks markup rather than deleting it, across several blocks", () => {
    const html = '<b>x</b><style>.a{color:red}</style><i>y</i><style id="s">.b{color:red}</style>';
    const css = cssOfHtml(html);
    expect(css).not.toContain("<b>");
    expect(css).toHaveLength(html.length);
    expect(extractRules(css).flatMap((r) => r.selectors)).toEqual([".a", ".b"]);
  });

  test("a document with no styles yields no rules at all", () => {
    expect(extractRules(cssOfHtml("<head></head>"))).toEqual([]);
  });
});

// ─── The focus-ring rule ──────────────────────────────────────────────────────

describe("normalizeSelector", () => {
  test("collapses the whitespace a multi-line prelude carries", () => {
    expect(normalizeSelector("  .a\n  .b  ")).toBe(".a .b");
  });
});

describe("extractRules", () => {
  test("pairs a prelude with its declarations and its line", () => {
    const css = ["/* lead-in", "   spanning lines */", ".a,", ".b { color: red }"].join("\n");
    expect(extractRules(css)).toEqual([{ body: " color: red ", line: 3, selectors: [".a", ".b"] }]);
  });

  test("descends into at-rules and never reports one as a rule", () => {
    const rules = extractRules("@media print { .wide { gap: 4px } }");
    expect(rules.map((r) => r.selectors)).toEqual([[".wide"]]);
  });

  test("a statement at-rule does not glue itself to the next selector", () => {
    // `;` ends `@import` as surely as `}` ends a block; without that reset the prelude would read
    // `@import "x"; .a` and the rule would be discarded as an at-rule.
    expect(extractRules('@import "x";\n.a { color: red }').map((r) => r.selectors)).toEqual([
      [".a"],
    ]);
  });

  test("keeps a comma inside :not() out of the split", () => {
    expect(extractRules(".a:not(.b, .c) { color: red }")[0]?.selectors).toEqual([".a:not(.b, .c)"]);
  });

  test("ignores a commented-out rule and trailing text after the last brace", () => {
    expect(extractRules("/* .dead { outline: none } */ .live { color: red } .trailing")).toEqual([
      { body: " color: red ", line: 1, selectors: [".live"] },
    ]);
  });
});

/** A style fixture: declarations, nested rules, or a list of rules. */
type StyleFixture = string | number | StyleFixture[] | { [key: string]: StyleFixture };

describe("checkJsonFocusRings", () => {
  /** A document whose root `style` is `style`, pretty-printed so lines are meaningful. */
  const doc = (style: Record<string, StyleFixture>): string =>
    JSON.stringify({ tagName: "div", style }, null, 2);

  test("a suppression with a nested :focus-visible outline passes", () => {
    const source = doc({
      "& input": {
        outline: "none",
        ":focus-visible": { outline: "var(--jx-focus-ring)" },
      },
    });
    expect(checkJsonFocusRings("a.json", source)).toEqual([]);
  });

  test("the ampersand spelling of the restore counts", () => {
    const source = doc({
      outline: "none",
      "&:focus-visible": { outline: "2px solid red" },
    });
    expect(checkJsonFocusRings("a.json", source)).toEqual([]);
  });

  test("a suppression with no restore fails at its own line", () => {
    const source = doc({ color: "red", outline: "none" });
    const [finding] = checkJsonFocusRings("a.json", source);
    expect(finding?.file).toBe("a.json");
    expect(source.split("\n")[finding!.line - 1]).toContain('"outline"');
  });

  test("a restore that itself says none fails, and so does an empty one", () => {
    expect(
      checkJsonFocusRings(
        "a.json",
        doc({ outline: "none", ":focus-visible": { outline: "none" } }),
      ),
    ).toHaveLength(2);
    expect(
      checkJsonFocusRings("a.json", doc({ outline: "none", ":focus-visible": { color: "red" } })),
    ).toHaveLength(1);
  });

  test("a sibling :focus-visible selector restores, and so does one that moves the ring", () => {
    const sibling = doc({
      "& [part=a]": { outline: "none" },
      "& [part=a]:focus-visible": { outline: "2px solid red" },
    });
    expect(checkJsonFocusRings("a.json", sibling)).toEqual([]);
    const moved = doc({
      "& [part=a]:focus-visible": { outline: "none" },
      "& [part=a]:focus-visible > [part=b]": { outline: "2px solid red" },
    });
    expect(checkJsonFocusRings("a.json", moved)).toEqual([]);
    const lost = doc({
      "& [part=a]:focus-visible": { outline: "none" },
      "& [part=a]:focus-visible-x": { outline: "2px solid red" },
      "& [part=b]": { outline: "none" },
    });
    expect(checkJsonFocusRings("a.json", lost)).toHaveLength(2);
  });

  test("outline: 0 counts as a suppression", () => {
    expect(checkJsonFocusRings("a.json", doc({ outline: "0" }))).toHaveLength(1);
  });

  test("walks arrays, skips prose, and ignores a document with no style", () => {
    const source = JSON.stringify({
      tagName: "div",
      style: {
        "@media x": [{ outline: "none" }],
        $description: { outline: "none" },
        n: 1,
      },
    });
    expect(checkJsonFocusRings("a.json", source)).toHaveLength(1);
    expect(checkJsonFocusRings("a.json", '{"tagName":"div"}')).toEqual([]);
  });

  test("every live surface document passes", () => {
    for (const name of [
      "slash-menu",
      "palette",
      "formula-palette",
      "media-library",
      "settings-css-vars",
    ]) {
      const rel = `src/surfaces/${name}.json`;
      const source = readFileSync(join(import.meta.dir, "..", rel), "utf8");
      expect(checkJsonFocusRings(rel, source)).toEqual([]);
    }
  });
});

describe("checkFocusRings", () => {
  const allow = (over: Partial<FocusRingAllowance> = {}): FocusRingAllowance[] => [
    {
      file: "styles/a.css",
      restoredBy: ".field:focus-visible",
      selector: ".field",
      ...over,
    },
  ];
  const paired = ".field { outline: none }\n.field:focus-visible { outline: 2px solid red }";

  test("an allowed suppression whose restore is present passes, and is reported as seen", () => {
    const { findings, suppressed } = checkFocusRings("styles/a.css", paired, allow());
    expect(findings).toEqual([]);
    expect(suppressed).toEqual([focusKey("styles/a.css", ".field")]);
  });

  test("a suppression nobody allowed fails at its own line", () => {
    const { findings } = checkFocusRings("styles/a.css", `\n${paired}`, []);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ file: "styles/a.css", line: 2 });
    expect(findings[0]!.text).toContain("no allowance");
  });

  test("DELETING the restore fails the allowance — the rule a plain ban could not have", () => {
    const { findings } = checkFocusRings("styles/a.css", ".field { outline: none }", allow());
    expect(findings[0]!.text).toContain("no longer sets an outline");
  });

  test("a restore that has stopped drawing anything is no restore", () => {
    // The `:focus-visible` rule is still there and still named — it just puts nothing back, which
    // Is the same outcome as deleting it and looks, in a diff, like a tidy-up.
    const css = ".field { outline: none }\n.field:focus-visible { outline: 0 }";
    const { findings } = checkFocusRings("styles/a.css", css, allow());
    expect(findings[0]!.text).toContain("no longer sets an outline");
  });

  test("the restore must be keyboard-scoped, not merely somewhere else in the file", () => {
    const css = ".field { outline: none }\n.field:hover { outline: 2px solid red }";
    const { findings } = checkFocusRings(
      "styles/a.css",
      css,
      allow({ restoredBy: ".field:hover" }),
    );
    expect(findings[0]!.text).toContain("not a :focus-visible rule");
  });

  test("an allowance for another stylesheet does not cover this one", () => {
    const { findings } = checkFocusRings("styles/b.css", paired, allow());
    expect(findings[0]!.text).toContain("no allowance");
  });

  test("a grouped suppression is TWO suppressions, each needing its own restore", () => {
    // The shape the studio actually had: `.jx-grid-input, .jx-grid-select { outline: none }` with a
    // Restore for the picker alone, so the text cell was keyboard-focusable and showed nothing.
    const css = [
      ".one, .two { outline: none }",
      ".two:focus-visible { outline: 2px solid red }",
    ].join("\n");
    const allowances: FocusRingAllowance[] = [
      { file: "styles/a.css", restoredBy: ".one:focus-visible", selector: ".one" },
      { file: "styles/a.css", restoredBy: ".two:focus-visible", selector: ".two" },
    ];
    const { findings, suppressed } = checkFocusRings("styles/a.css", css, allowances);
    expect(suppressed).toHaveLength(2);
    expect(findings.map((f) => f.text.split(" —")[0])).toEqual([".one"]);
  });

  test("`outline: 0` is the same removal spelled shorter", () => {
    expect(checkFocusRings("styles/a.css", ".field { outline: 0 }", []).findings).toHaveLength(1);
  });

  test("!important does not smuggle a suppression past the rule", () => {
    const css = ".field { outline: none !important }";
    expect(checkFocusRings("styles/a.css", css, []).findings).toHaveLength(1);
  });

  test("outline-offset is a different property and is not read as a removal", () => {
    expect(checkFocusRings("styles/a.css", ".field { outline-offset: 0 }", []).findings).toEqual(
      [],
    );
  });

  test("whitespace in the allow-list entry is not load-bearing", () => {
    const css =
      ".wrap   .field {\n  outline: none;\n}\n.wrap .field:focus-visible { outline: 1px }";
    const allowances: FocusRingAllowance[] = [
      { file: "styles/a.css", restoredBy: ".wrap  .field:focus-visible", selector: ".wrap .field" },
    ];
    expect(checkFocusRings("styles/a.css", css, allowances).findings).toEqual([]);
  });

  test("the studio's own allow-list names a :focus-visible restore for every entry", () => {
    // Cheap, and it is the half of the entry a typo would otherwise disable silently: an entry
    // Whose `restoredBy` is not keyboard-scoped reports a DIFFERENT failure than the one meant.
    for (const allowance of FOCUS_RING_ALLOWANCES) {
      expect(allowance.restoredBy).toContain(":focus-visible");
      expect(allowance.file).toMatch(/\.css$|\.html$/);
    }
  });
});

describe("templateLiterals / extractCssTemplates", () => {
  test("collapses interpolations to a sentinel that never reads as a class token", () => {
    expect(templateLiterals("const a = `x-${y}-z`;")[0]).not.toContain("${");
  });

  test("keeps stylesheet templates and drops markup templates", () => {
    const src = [
      "const css = `.overlay-box { position: absolute; }`;",
      'const tpl = html`<div class="row">${label}</div>`;',
    ].join("\n");
    expect(extractCssTemplates(src)).toEqual([".overlay-box { position: absolute; }"]);
  });
});

describe("scanHex", () => {
  test("flags a raw hex", () => {
    const { errors } = scanHex("src/a.ts", "color: #123456;");
    expect(errors).toEqual([{ file: "src/a.ts", line: 1, text: "color: #123456;" }]);
  });

  test("allows a brand hex and a var() fallback", () => {
    expect(scanHex("src/a.ts", "color: #ff5f57;").errors).toEqual([]);
    expect(scanHex("src/a.ts", "color: var(--accent, #123456);").errors).toEqual([]);
  });

  test("a hex in a surface specimen is a fixture's value, not chrome", () => {
    const fixture = 'row("color", "Color", "color", "#1d1d22")';
    expect(scanHex("src/surfaces/style-panel.specimen.ts", fixture).errors).toEqual([]);
    expect(scanHex("src/surfaces/style-panel.ts", fixture).errors.length).toBe(1);
  });

  test("allows any hex in a colour-data file", () => {
    expect(scanHex("src/settings/css-vars-editor.ts", "#123456").errors).toEqual([]);
  });

  test("a file that stopped being one is no longer exempt — the list ratchets", () => {
    /* `src/ui/color-selector.ts` was a colour CONTROL and its hexes were user data. It is a
       projection of the project's named colours now and holds no literal at all, so its DATA_FILES
       entry went with Spectrum. An exemption for a file that no longer needs one is one nobody
       would notice going stale. */
    expect(scanHex("src/ui/color-selector.ts", "#123456").errors).toHaveLength(1);
  });

  test("warns on px literals that have an exact kit token", () => {
    const { warnings } = scanHex("src/a.ts", "font-size: 12px; border-radius: 4px;");
    expect(warnings).toHaveLength(2);
    expect(scanHex("src/a.ts", "font-size: 13px; border-radius: 7px;").warnings).toEqual([]);
  });

  test("refuses text under the kit's smallest step, and accepts the step itself", () => {
    // `ui.md` §4.3: `--jx-text-xs` is 11px, and the chrome may not draw a literal under it.
    expect(scanHex("styles/x.css", "font-size: 9px;").errors).toHaveLength(1);
    expect(scanHex("styles/x.css", "font-size: 10px;").errors[0]?.text).toContain("under 11px");
    expect(scanHex("styles/x.css", "font-size: 11px;").errors).toEqual([]);
    expect(scanHex("styles/x.css", "font-size: var(--jx-text-xs);").errors).toEqual([]);
  });
});

describe("undersizedText", () => {
  test("reads every font-size on the line, in either spelling", () => {
    expect(
      undersizedText(
        "a.json",
        3,
        '"fontSize": "9px", "font-size": "10px"',
        /"font-?[sS]ize"\s*:\s*"(\d+)px"/g,
      ),
    ).toHaveLength(2);
    expect(MIN_FONT_PX).toBe(11);
  });

  test("a surface's style block is held to the same floor", () => {
    const doc = JSON.stringify({ style: { "& [part=badge]": { fontSize: "9px" } } }, null, 2);
    expect(scanJsonStyle("src/surfaces/x.json", doc).errors).toHaveLength(1);
    const ok = JSON.stringify({ style: { "& [part=badge]": { fontSize: "var(--jx-text-xs)" } } });
    expect(scanJsonStyle("src/surfaces/x.json", ok).errors).toEqual([]);
  });
});

describe("collect", () => {
  let root: string;
  let result: StyleCheckResult;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "jx-check-styles-"));
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "styles"), { recursive: true });
    writeFileSync(
      join(root, "styles", "x.css"),
      [
        ".styled { color: red }",
        ".paired { outline: none }",
        ".paired:focus-visible { outline: 2px solid red }",
        "/* it read --spectrum-gray-300 here, which resolved only inside <sp-theme> */",
        ".tokened { color: var(--spectrum-gray-100) }",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "index.html"),
      [
        "<style>.kept { font-size: 12px } @media print { .nested { gap: 1px } }",
        ".shell-input { outline: none }</style>",
      ].join("\n"),
    );
    writeFileSync(join(root, "canvas.html"), "<style>.canvas-only { display: block }</style>");
    writeFileSync(
      join(root, "src", "a.css"),
      ".from-css { color: red }\n.bare-focus { outline: none }",
    );
    writeFileSync(
      join(root, "src", "inject.ts"),
      'const css = `.injected { position: absolute; }`;\nq("sp-textfield");\n',
    );
    /* Prose in both dialects the ban must not read: a `//` comment, a block comment, and a
       document `$description`. Each says what a value used to be, which is the migration record. */
    writeFileSync(
      join(root, "src", "prose.ts"),
      [
        "// It was an sp-picker, and --spectrum-font-size-50 was its label size.",
        "/* The sp-underlay beside it painted at z-index 1. */",
        "export const done = true;",
      ].join("\n"),
    );
    mkdirSync(join(root, "src", "surfaces"), { recursive: true });
    writeFileSync(
      join(root, "src", "surfaces", "doc.json"),
      JSON.stringify({
        $id: "Doc",
        style: {
          $description: "It read --spectrum-font-size-50, which resolved only inside <sp-theme>.",
          color: "var(--fg)",
        },
      }),
    );
    /* One animation name in two sheets. CSS keeps the LAST and ignores the first, in silence. */
    writeFileSync(
      join(root, "styles", "anim.css"),
      "@keyframes pulse { 50% { opacity: 0.4 } }\n@keyframes solo { to { opacity: 1 } }",
    );
    /* Three of the four overlay layers, and the fourth left undeclared: an unstamped layer stacks
       by document order and ties with every other, which is the defect the rule is for. */
    writeFileSync(
      join(root, "styles", "modals.css"),
      ".jx-layer--popover { z-index: 1000 }\n.jx-layer--modal { z-index: 2000 }\n" +
        ".jx-layer--dialog { z-index: 3000 }\n" +
        "@keyframes pulse { 50% { opacity: 0.9 } }",
    );
    writeFileSync(
      join(root, "src", "app.ts"),
      [
        'html`<div class="kept nested canvas-only from-css injected"></div>`;',
        'html`<div class="orphan-one"></div>`;',
        'el.className = "orphan-two";',
        'el.classList.add("monaco-hover", "codicon-close", "tabulator-cell");',
        "el.style.color = '#123456';",
        // The ban's template case, beside its selector-string and stylesheet cases elsewhere.
        "html`<sp-picker></sp-picker>`;",
      ].join("\n"),
    );
    /* A surface: a Jx document whose styling is a `style` object. Nothing else in this fixture
       reaches the rules through JSON, so each finding below is proof the walk happens at all. */
    mkdirSync(join(root, "src", "surfaces"), { recursive: true });
    writeFileSync(
      join(root, "src", "surfaces", "panel.json"),
      JSON.stringify(
        {
          tagName: "div",
          $description: "A hex here is prose, not chrome: #abcdef",
          style: {
            color: "#654321",
            fontSize: "12px",
            borderRadius: "4px",
            gap: "12px",
            background: "var(--bg, #001122)",
            "&:hover": { color: "#fedcba" },
          },
          children: [
            { tagName: "span", attributes: { class: "from-css surface-orphan" } },
            { tagName: "span", className: "computed-${state.kind}" },
            { tagName: "span", textContent: "not a colour: #ff0000" },
          ],
        },
        null,
        2,
      ),
    );
    result = await collect(root);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("reports only classes that no stylesheet defines", () => {
    expect(result.allOrphans.map((o) => o.text)).toEqual([
      "orphan-one",
      "orphan-two",
      "surface-orphan",
    ]);
  });

  test("credits definitions from index.html, canvas.html, .css files and injected CSS", () => {
    const orphaned = new Set(result.allOrphans.map((o) => o.text));
    for (const defined of ["kept", "nested", "canvas-only", "from-css", "injected"]) {
      expect(orphaned.has(defined)).toBe(false);
    }
  });

  test("no longer exempts a Spectrum class — that prefix left with the components", () => {
    /* `sp-` and `spectrum-` were two of the six VENDOR_CLASS_PREFIXES, exempting Spectrum's own
       class names from the orphan rule. They are not vendor names any more, they are banned ones,
       and an exemption whose subject is gone reads like the policy still has one. */
    expect(result.spectrum.some((f) => f.file === "src/app.ts")).toBe(true);
  });

  test("ignores vendor classes whose stylesheet is bundled, not committed", () => {
    const orphaned = new Set(result.allOrphans.map((o) => o.text));
    for (const vendor of ["monaco-hover", "codicon-close", "tabulator-cell"]) {
      expect(orphaned.has(vendor)).toBe(false);
    }
  });

  test("points each orphan at its first emission site", () => {
    expect(result.allOrphans[0]).toEqual({ file: "src/app.ts", line: 2, text: "orphan-one" });
  });

  test("still runs the hex and px rules over html and ts", () => {
    expect(result.hexErrors.map((e) => e.file)).toEqual([
      "src/app.ts",
      "src/surfaces/panel.json",
      "src/surfaces/panel.json",
    ]);
    expect(result.pxWarnings.map((w) => w.file)).toEqual([
      "index.html",
      "src/surfaces/panel.json",
      "src/surfaces/panel.json",
    ]);
  });

  test("runs both rules over a surface document's style block, and over nothing else in it", () => {
    /* The three hexes NOT reported are the whole point: a `$description`, a `textContent` and a
       `var()` fallback are prose, content and a token reference. A gate that flagged them would be
       a gate somebody switches off. */
    const hexes = result.hexErrors.filter((e) => e.file.endsWith("panel.json")).map((e) => e.text);
    expect(hexes).toEqual(['"color": "#654321",', '"color": "#fedcba"']);
    // `gap: 12px` is not reported: only font-size and border-radius have exact tokens.
    const px = result.pxWarnings.filter((w) => w.file.endsWith("panel.json")).map((w) => w.text);
    expect(px).toEqual(['"fontSize": "12px",', '"borderRadius": "4px",']);
  });

  test("an animation name defined twice is reported at BOTH sites", () => {
    /* A `@keyframes` name is document-global: CSS keeps the LAST definition and ignores every
       earlier one, with no parse error either way. Both sites are named because neither is wrong on
       its own — the reader has to choose which to delete, and naming one hides half the problem. */
    const sites = result.duplicateAnimations.filter((f) => f.text === "pulse");
    expect(sites.map((f) => f.file).toSorted()).toEqual(["styles/anim.css", "styles/modals.css"]);
  });

  test("an animation name defined once is not reported", () => {
    expect(result.duplicateAnimations.some((f) => f.text === "solo")).toBe(false);
  });

  test("a class a surface names is held to the orphan rule, and a computed one is not", () => {
    const orphaned = new Set(result.allOrphans.map((o) => o.text));
    expect(orphaned.has("surface-orphan")).toBe(true);
    // Defined in src/a.css, so naming it from a document is not an escape.
    expect(orphaned.has("from-css")).toBe(false);
    expect([...orphaned].some((name) => name.startsWith("computed-"))).toBe(false);
  });

  test("reports every allow-listed name that is no longer orphaned as stale", () => {
    // The fixture emits none of the studio's backlog, so all of it comes back stale — which is the
    // Ratchet: an entry that stops being an orphan has to be deleted from the list.
    expect(result.staleAllowed).toEqual([...ALLOWED_ORPHANS].toSorted());
  });

  test("the backlog is empty: every emitted class in the package has a rule", async () => {
    expect(ALLOWED_ORPHANS.size).toBe(0);
    const live = await collect(join(import.meta.dir, ".."));
    expect(live.orphans).toEqual([]);
    expect(live.staleAllowed).toEqual([]);
    expect(live.focusRings).toEqual([]);
  });

  test("runs the focus-ring rule over html style blocks and over .css files alike", () => {
    expect(result.focusRings.map((f) => `${f.file}:${f.line}`)).toEqual([
      "index.html:2",
      "styles/x.css:2",
      "src/a.css:2",
    ]);
  });

  test("a correctly paired suppression still needs an entry — the list is closed", () => {
    // `styles/x.css` restores its own ring properly and is reported anyway. The entry is not
    // Bookkeeping for the check's benefit: it is the record that somebody decided a control may
    // Lose its pointer ring, which is the decision worth reviewing.
    const paired = result.focusRings.find((f) => f.file === "styles/x.css")!;
    expect(paired.text).toContain("no allowance");
  });

  test("reports the overlay layer the fixture never stamped", () => {
    /* Its predecessor asserted the same guarantee against the shape Spectrum gave it: a modal card
       opened beside an `<sp-underlay>` that no rule lifted above the scrim. That element cannot be
       constructed any more, and the ban below is what keeps it that way, so the ordering itself —
       which `styles/shell-frame.json` says was made a class FOR this rule — is what is checked. */
    expect(result.overlayOrder).toHaveLength(1);
    expect(result.overlayOrder[0]!.text).toContain(".jx-layer--toast has no z-index");
  });

  test("reports every Spectrum name still written in code, whatever the file kind", () => {
    /* Three writers, three file kinds: a template tag, a selector STRING (the shape a rule that
       blanked strings would miss), and a token in a stylesheet. */
    const said = result.spectrum.map((f) => `${f.file}:${f.text}`).toSorted();
    expect(said).toContain("src/app.ts:sp-picker");
    expect(said).toContain("src/inject.ts:sp-textfield");
    expect(said).toContain("styles/x.css:--spectrum-gray-100");
  });

  test("does not read the prose the migration is written in", () => {
    /* `src/prose.ts` names three Spectrum things in comments and the surface names one in a
       `$description`. Both are the record of what a value USED to be, which is the most valuable
       thing those files carry — a ban that forced them to be coy would delete more than it kept. */
    const files = new Set(result.spectrum.map((f) => f.file));
    expect(files.has("src/prose.ts")).toBe(false);
    expect(files.has("src/surfaces/doc.json")).toBe(false);
  });

  test("reports every allowance the tree no longer needs as stale — the same ratchet", () => {
    // The fixture contains none of the studio's six suppressions, so all six come back stale.
    expect(result.staleFocusRings).toEqual(
      FOCUS_RING_ALLOWANCES.map((a) => focusKey(a.file, a.selector)).toSorted(),
    );
  });
});

describe("report", () => {
  const empty: StyleCheckResult = {
    hexErrors: [],
    pxWarnings: [],
    orphans: [],
    staleAllowed: [],
    allOrphans: [],
    banned: [],
    silentCatches: [],
    focusRings: [],
    staleFocusRings: [],
    contrast: [],
    guidelineTokens: [],
    overlayOrder: [],
    spectrum: [],
    duplicateAnimations: [],
  };
  const finding = (text: string) => ({
    file: "src/a.ts",
    line: 1,
    text,
  });
  const logs: string[] = [];
  const sink = (...args: unknown[]): void => {
    logs.push(args.join(" "));
  };
  let spies: ReturnType<typeof spyOn>[] = [];

  beforeAll(() => {
    spies = [
      spyOn(console, "log").mockImplementation(sink),
      spyOn(console, "warn").mockImplementation(sink),
      spyOn(console, "error").mockImplementation(sink),
    ];
  });

  afterEach(() => {
    logs.length = 0;
  });

  afterAll(() => {
    for (const s of spies) {
      s.mockRestore();
    }
  });

  test("passes a clean result", () => {
    expect(report(empty)).toBe(0);
    expect(logs.join("\n")).toContain("no undefined classes");
  });

  test("passes with px nudges, truncating a long list", () => {
    const pxWarnings = Array.from({ length: 25 }, (_, i) => finding(`w${i}`));
    expect(report({ ...empty, pxWarnings })).toBe(0);
    const printed = logs.join("\n");
    expect(printed).toContain("…and 5 more");
    expect(printed).toContain("25 px token nudge(s)");
  });

  test("does not truncate a short px list", () => {
    expect(report({ ...empty, pxWarnings: [finding("w")] })).toBe(0);
    expect(logs.join("\n")).not.toContain("more");
  });

  test("fails on a hard-coded colour", () => {
    expect(report({ ...empty, hexErrors: [finding("#123456")] })).toBe(1);
    expect(logs.join("\n")).toContain("hard-coded colour(s)");
  });

  test("fails on a new orphan", () => {
    expect(report({ ...empty, orphans: [finding("brand-new")] })).toBe(1);
    expect(logs.join("\n")).toContain("brand-new");
  });

  test("fails on a stale allowlist entry", () => {
    expect(report({ ...empty, staleAllowed: ["already-styled"] })).toBe(1);
    expect(logs.join("\n")).toContain("stale ALLOWED_ORPHANS");
  });

  test("fails on a banned identifier, and says what to use instead", () => {
    expect(report({ ...empty, banned: [finding("statusMessage — use notify.error")] })).toBe(1);
    const printed = logs.join("\n");
    expect(printed).toContain("may not name");
    expect(printed).toContain("notify.error");
  });

  test("fails when a file grows a bare empty catch", () => {
    expect(report({ ...empty, silentCatches: [{ allowed: 0, file: "src/a.ts", found: 2 }] })).toBe(
      1,
    );
    expect(logs.join("\n")).toContain("2 bare empty catch(es), 0 allowed");
  });

  test("fails when a budget entry is stale — the ratchet only turns one way", () => {
    expect(report({ ...empty, silentCatches: [{ allowed: 3, file: "src/a.ts", found: 1 }] })).toBe(
      1,
    );
    expect(logs.join("\n")).toContain("lower its SILENT_CATCH_BUDGET entry from 3");
  });

  test("fails on an unpaired focus-ring suppression, naming the line", () => {
    expect(report({ ...empty, focusRings: [finding(".field — no allowance")] })).toBe(1);
    const printed = logs.join("\n");
    expect(printed).toContain("focus-ring problem(s)");
    expect(printed).toContain("src/a.ts:1");
  });

  test("fails on a contrast pair below its ratio, and says how to record it as debt", () => {
    expect(report({ ...empty, contrast: [finding("--fg on --bg is 3.10:1")] })).toBe(1);
    const printed = logs.join("\n");
    expect(printed).toContain("below the contrast WCAG 2.2 asks of them");
    expect(printed).toContain("--fg on --bg is 3.10:1");
    expect(printed).toContain("CONTRAST_DEBT");
  });

  /*
   * The rule that matters more than the contrast one: a documented palette the app does not ship
   * is one nobody can design against, and the message has to say that rather than name a colour.
   */
  test("fails when the documented palette disagrees with tokens.css", () => {
    const guidelineTokens = [
      finding("--bg is documented as `#1e1e1e` but tokens.css ships #111111"),
    ];
    expect(report({ ...empty, guidelineTokens })).toBe(1);
    const printed = logs.join("\n");
    expect(printed).toContain("studio-ui-guidelines.md §1.1");
    expect(printed).toContain("designing against");
    expect(printed).toContain("#1e1e1e");
  });

  test("fails on a stale focus-ring allowance", () => {
    expect(report({ ...empty, staleFocusRings: ["styles/a.css → .gone"] })).toBe(1);
    expect(logs.join("\n")).toContain("stale FOCUS_RING_ALLOWANCES");
  });

  test("fails on a @keyframes name defined twice, naming every site and counting names once", () => {
    /* Every definition of a duplicated name arrives as its own finding, so the headline has to
       count NAMES (a set), not findings — "4 animation name(s)" for two names would send the reader
       hunting for the other two. Each site is listed as file:line so both definitions can be found. */
    const duplicateAnimations = [
      { file: "styles/anim.css", line: 3, text: "pulse" },
      { file: "styles/modals.css", line: 12, text: "pulse" },
      { file: "styles/toast.css", line: 7, text: "toast-in" },
      { file: "styles/toast.css", line: 30, text: "toast-in" },
    ];
    expect(report({ ...empty, duplicateAnimations })).toBe(1);
    const out = logs.join("\n");
    expect(out).toContain("2 animation name(s) defined more than once");
    expect(out).toContain("keeps the LAST definition");
    expect(out).toContain("styles/anim.css:3  pulse");
    expect(out).toContain("styles/modals.css:12  pulse");
    expect(out).toContain("styles/toast.css:7  toast-in");
    expect(out).toContain("styles/toast.css:30  toast-in");
  });

  test("says how many suppressions are still paired when everything is clean", () => {
    expect(report(empty)).toBe(0);
    expect(logs.join("\n")).toContain("focus-ring suppression(s) each paired");
  });
});

// ─── The silence rules ────────────────────────────────────────────────────────

describe("stripCommentsAndStrings", () => {
  test("blanks a line comment, keeping the line count", () => {
    const out = stripCommentsAndStrings("const a = 1; // statusMessage\nconst b = 2;");
    expect(out).not.toContain("statusMessage");
    expect(out.split("\n")).toHaveLength(2);
  });

  test("blanks a block comment across lines", () => {
    const out = stripCommentsAndStrings("/**\n * statusMessage was here\n */\nx();");
    expect(out).not.toContain("statusMessage");
    expect(out.split("\n")).toHaveLength(4);
  });

  test("blanks string bodies but keeps the quotes", () => {
    expect(stripCommentsAndStrings('const a = "statusMessage";')).not.toContain("statusMessage");
    expect(stripCommentsAndStrings("const a = 'x';")).toContain("'");
  });

  test("leaves code alone", () => {
    expect(stripCommentsAndStrings("statusMessage(1);")).toBe("statusMessage(1);");
  });
});

describe("scanBannedIdentifiers", () => {
  test("flags a call, naming the replacement", () => {
    const [found] = scanBannedIdentifiers("src/a.ts", 'statusMessage("hi");');
    expect(found).toMatchObject({ file: "src/a.ts", line: 1 });
    expect(found!.text).toContain("notify.success");
  });

  test("does not flag a longer identifier that merely contains it", () => {
    expect(scanBannedIdentifiers("src/a.ts", "setStatusMessageThing();")).toHaveLength(0);
  });

  test("reports the line the use is on", () => {
    const found = scanBannedIdentifiers("src/a.ts", "a();\nb();\nstatusMessage();");
    expect(found[0]!.line).toBe(3);
  });
});

describe("countBareCatches", () => {
  test("counts a catch with no body at all, bound or not", () => {
    expect(countBareCatches("try { a(); } catch {}")).toBe(1);
    expect(countBareCatches("try { a(); } catch (error) {}")).toBe(1);
  });

  test("a comment IS the answer — the rule asks which silences were chosen", () => {
    expect(countBareCatches("try { a(); } catch {\n  // intentionally ignored: no path\n}")).toBe(
      0,
    );
  });

  test("a catch that does something is not counted", () => {
    expect(countBareCatches("try { a(); } catch (error) { notify.error(String(error)); }")).toBe(0);
  });
});

describe("stackedClasses", () => {
  test("credits a positive z-index, in any rule that names the class", () => {
    expect([...stackedClasses(".a { z-index: 1000 }")]).toEqual([["a", 1000]]);
    expect([...stackedClasses(".b { position: fixed;\n  z-index: 3; }")]).toEqual([["b", 3]]);
  });

  test("z-index: auto and 0 stack nothing — they are the defect", () => {
    expect([...stackedClasses(".d { z-index: auto }\n.e { z-index: 0 }")]).toEqual([]);
  });

  test("a token reference is no longer credited — the rule compares numbers now", () => {
    /* It used to be, because the old question was only "does SOMETHING stack this". The question
       is now "is this layer above that one", which a `var()` cannot answer, and crediting it would
       let an unresolvable reference pass as an order. */
    expect([...stackedClasses(".c { z-index: var(--layer-modal) }")]).toEqual([]);
  });
});

describe("overlayOrderFindings", () => {
  const ORDER = new Map([
    ["jx-layer--popover", 1000],
    ["jx-layer--modal", 2000],
    ["jx-layer--dialog", 3000],
    ["jx-layer--toast", 4000],
  ]);

  test("the shipped order passes — the positive control", () => {
    expect(overlayOrderFindings(new Map(ORDER))).toEqual([]);
  });

  test("an undeclared layer is reported by name", () => {
    const missing = new Map(ORDER);
    missing.delete("jx-layer--dialog");
    expect(overlayOrderFindings(missing)).toHaveLength(1);
    expect(overlayOrderFindings(missing)[0]!.text).toContain("jx-layer--dialog has no z-index");
  });

  test("an equal pair is a finding — a tie is resolved silently by document order", () => {
    const tied = new Map(ORDER).set("jx-layer--toast", 3000);
    expect(overlayOrderFindings(tied)[0]!.text).toContain("not above .jx-layer--dialog");
  });

  test("a toast under its dialog is the case the layer comment exists for", () => {
    const swapped = new Map(ORDER).set("jx-layer--toast", 500);
    expect(overlayOrderFindings(swapped)).toHaveLength(1);
    expect(overlayOrderFindings(swapped)[0]!.text).toContain(".jx-layer--toast is at z-index 500");
  });
});

describe("scanSpectrum", () => {
  test("finds a tag and a token, and reports the name it found", () => {
    const found = scanSpectrum("a.ts", 'q("sp-picker");\nvar(--spectrum-gray-100)');
    expect(found.map((f) => `${f.line}:${f.text}`)).toEqual([
      "1:sp-picker",
      "2:--spectrum-gray-100",
    ]);
  });

  test("a word merely containing sp- is not a tag", () => {
    /* Word-bounded on purpose: `resp-` reads as one word, so a rule that flagged it would be turned
       off within a week. */
    expect(scanSpectrum("a.ts", "const respLess = resp-1;\nel.dataset.jxSpOpen = '';")).toEqual([]);
  });

  test("but a HYPHEN before it is a boundary, and that is the known false positive", () => {
    /* `data-jx-sp-open` would be read as the tag `sp-open`. No such name exists in the package
       today — `grep -E "[a-z0-9]-sp-[a-z]"` over `src` and `styles` returns nothing — so this is
       recorded rather than worked around: a regex that also excluded a preceding hyphen would stop
       matching `.foo sp-picker`, which is the selector shape the rule most needs to catch. If a
       `-sp-` name ever arrives, rename it or give it an entry in SPECTRUM_ALLOWED with a sentence. */
    expect(scanSpectrum("a.ts", 'el.setAttribute("data-jx-sp-open", "");')[0]?.text).toBe(
      "sp-open",
    );
  });

  test("the allow-list is empty, and that is the assertion", () => {
    expect(SPECTRUM_ALLOWED).toEqual([]);
  });
});

describe("what the ban reads", () => {
  test("stripComments blanks a comment and keeps the string beside it", () => {
    const out = stripComments('// sp-picker\nconst s = "sp-textfield";');
    expect(out).not.toContain("sp-picker");
    expect(out).toContain("sp-textfield");
  });

  test("stripComments preserves line numbers", () => {
    expect(stripComments("/* sp-a\n sp-b */\nx").split("\n")).toHaveLength(3);
  });

  test("stripCssComments blanks the note and keeps the declaration", () => {
    const out = stripCssComments("/* was --spectrum-gray-100 */\n.a { color: var(--fg) }");
    expect(out).not.toContain("--spectrum-");
    expect(out).toContain("var(--fg)");
  });

  test("stripDocProse blanks $description and $comment, and nothing else", () => {
    const json = '{"$description":"read --spectrum-font-size-50","color":"var(--spectrum-white)"}';
    const out = stripDocProse(json);
    expect(out).not.toContain("--spectrum-font-size-50");
    expect(out).toContain("--spectrum-white");
  });

  test("stripDocProse survives an escaped quote inside the prose", () => {
    const json = String.raw`{"$description":"it said \"sp-theme\" once","a":"sp-picker"}`;
    const out = stripDocProse(json);
    expect(out).toContain("sp-picker");
    expect(out).not.toContain("sp-theme");
  });
});

// ─── Contrast and the documented palette ─────────────────────────────────────

describe("contrastRatio", () => {
  test("matches the WCAG reference values", () => {
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 2);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 2);
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
    // Order does not matter — the lighter is always the numerator.
    expect(contrastRatio("#3b82f6", "#ffffff")).toBeCloseTo(contrastRatio("#ffffff", "#3b82f6"), 5);
  });

  test("expands shorthand and ignores an alpha channel", () => {
    expect(contrastRatio("#fff", "#000")).toBeCloseTo(21, 2);
    expect(contrastRatio("#ffffff80", "#000000")).toBeCloseTo(21, 2);
  });
});

describe("tokenFallbacks", () => {
  test("reads the hex fallback out of each token declaration", () => {
    const css = ":root {\n  --bg: var(--jx-bg, #111111);\n  --fg: var(--y, #E4E4E7);\n}";
    expect(tokenFallbacks(css).get("--bg")).toBe("#111111");
    // Lowercased, so a spec row and a declaration cannot differ only by case.
    expect(tokenFallbacks(css).get("--fg")).toBe("#e4e4e7");
  });

  test("a token with no hex fallback is simply absent", () => {
    expect(tokenFallbacks(":root { --hover-bg: rgba(255,255,255,0.04); }").size).toBe(0);
  });
});

describe("guidelineTokenFindings", () => {
  const css = ":root {\n  --bg: var(--jx-bg, #111111);\n  --radius: var(--r, 3px);\n}";

  test("catches a documented value the app does not ship", () => {
    /*
     * The defect this rule exists for: studio-ui-guidelines.md §1.1 named `#1e1e1e` for `--bg`
     * where the app had shipped `#111111` for months, so the documented palette was one nobody
     * could design against.
     */
    const spec = "| `--bg` | App background | `#1e1e1e` |";
    const findings = guidelineTokenFindings(spec, css);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.text).toContain("#111111");
  });

  test("accepts a correct row, and a fallback quoted without its var()", () => {
    const spec = "| `--bg` | App background | `#111111` |\n| `--radius` | Radius | `3px` |";
    expect(guidelineTokenFindings(spec, css)).toEqual([]);
  });

  /*
   * A token with no hex fallback is still checked, against the declaration OR the fallback inside
   * it — `--radius` ships `var(--r, 3px)`, so a row claiming `4px` is wrong about what a reader
   * gets even though neither side is a colour.
   */
  test("catches a non-colour row whose fallback is not what the spec documents", () => {
    const findings = guidelineTokenFindings("| `--radius` | Radius | `4px` |", css);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.text).toContain("documented as `4px`");
    expect(findings[0]!.file).toBe("specs/studio-ui-guidelines.md");
  });

  test("a documented token tokens.css does not declare is itself a finding", () => {
    const findings = guidelineTokenFindings("| `--accent-12` | Tint | `x` |", css);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.file).toBe("specs/studio-ui-guidelines.md");
    expect(findings[0]!.text).toContain("declares no such token");
  });

  test("an accent tint row is held to its whole declaration", () => {
    const tint = "var(--jx-accent-8, color-mix(in oklab, var(--accent) 8%, transparent))";
    const tintCss = `:root {\n  --accent-8: ${tint};\n}`;
    expect(guidelineTokenFindings(`| \`--accent-8\` | Tint | \`${tint}\` |`, tintCss)).toEqual([]);
    const findings = guidelineTokenFindings(
      `| \`--accent-8\` | Tint | \`${tint.replace("oklab", "srgb")}\` |`,
      tintCss,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]!.text).toContain("--accent-8");
  });

  test("a table that stopped parsing is itself the finding", () => {
    // Otherwise moving the table would silently turn the rule into a no-op that always passes.
    const findings = guidelineTokenFindings("no table here", css);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.text).toContain("zero rows");
  });
});

describe("contrastFindings", () => {
  test("reports a pair that misses its ratio, and says by how much", () => {
    const css = "sp-theme {\n  --bg: var(--x, #111111);\n  --fg: var(--y, #222222);\n}";
    const findings = contrastFindings(css);
    const bodyText = findings.find((f) => f.text.startsWith("--fg on --bg"));
    expect(bodyText?.text).toContain("4.5:1");
  });

  test("a token with no fallback is reported rather than skipped", () => {
    // A pair that cannot be checked must not look like a pair that passed.
    const findings = contrastFindings("sp-theme { --bg: var(--x, #111111); }");
    expect(findings.some((f) => f.text.includes("no hex fallback"))).toBe(true);
  });

  /*
   * The ratchet, in the direction that keeps the debt list honest: once a pair clears its ratio,
   * the entry recording that it did not is stale, and a stale entry silently exempts the pair from
   * the rule for as long as it survives.
   */
  test("a debt entry whose pair now passes is itself the finding", () => {
    const css = "sp-theme {\n  --accent-fg: var(--x, #ffffff);\n  --accent: var(--y, #000000);\n}";

    const findings = contrastFindings(css);

    const outgrown = findings.find((f) => f.text.includes("--accent-fg on --accent"));
    expect(outgrown?.text).toContain("now meets 4.5:1 (21.00)");
    expect(outgrown?.text).toContain("delete its CONTRAST_DEBT entry");
  });
});

describe("jsonStyleBlocks", () => {
  test("takes the whole block, nested selectors and at-rules with it", () => {
    const src = '{\n  "style": {\n    "color": "red",\n    "&:hover": { "color": "blue" }\n  }\n}';
    const blocks = jsonStyleBlocks(src);
    expect(blocks.length).toBe(1);
    expect(blocks[0]!.line).toBe(2);
    expect(blocks[0]!.text).toContain('"&:hover"');
    expect(blocks[0]!.text).toContain('"color": "blue"');
  });

  test("a brace inside a string closes nothing", () => {
    /* The reason this is brace-matched over the source rather than walked over `JSON.parse`: a
       finding needs its line, and a parsed object has forgotten where it came from. So the string
       tracking has to be real. */
    const src = String.raw`{ "style": { "content": "\"}\"", "color": "#123456" }, "after": 1 }`;
    const blocks = jsonStyleBlocks(src);
    expect(blocks.length).toBe(1);
    expect(blocks[0]!.text).toContain("#123456");
    expect(blocks[0]!.text).not.toContain("after");
  });

  test("finds every block in a document, not only the first", () => {
    const src = '{ "style": { "a": "1" }, "children": [{ "style": { "b": "2" } }] }';
    expect(jsonStyleBlocks(src).length).toBe(2);
  });

  test("a `style` string attribute is not a block", () => {
    expect(jsonStyleBlocks('{ "attributes": { "style": "color: red" } }')).toEqual([]);
  });
});

describe("scanJsonStyle", () => {
  const at = (src: string) => scanJsonStyle("s.json", src);

  test("reports a raw hex in a style value, at its own line", () => {
    const src = '{\n  "style": {\n    "color": "#654321"\n  }\n}';
    expect(at(src).errors).toEqual([{ file: "s.json", line: 3, text: '"color": "#654321"' }]);
  });

  test("forgives an allow-listed hex and a var() fallback", () => {
    expect(at('{ "style": { "background": "#ff5f57" } }').errors).toEqual([]);
    expect(at('{ "style": { "color": "var(--fg, #123456)" } }').errors).toEqual([]);
  });

  test("reads a style value and nothing else in the document", () => {
    const src = '{ "textContent": "#123456", "$description": "#abcdef", "style": { "gap": "0" } }';
    expect(at(src).errors).toEqual([]);
  });

  test("nudges a tokenizable font-size and border-radius, in either spelling", () => {
    expect(at('{ "style": { "fontSize": "12px" } }').warnings.length).toBe(1);
    expect(at('{ "style": { "font-size": "12px" } }').warnings.length).toBe(1);
    expect(at('{ "style": { "borderRadius": "4px" } }').warnings.length).toBe(1);
    expect(at('{ "style": { "border-radius": "4px" } }').warnings.length).toBe(1);
  });

  test("leaves a px with no exact token alone, and a non-tokenizable property alone", () => {
    expect(at('{ "style": { "fontSize": "13px" } }').warnings).toEqual([]);
    expect(at('{ "style": { "gap": "12px" } }').warnings).toEqual([]);
    expect(at('{ "style": { "width": "4px" } }').warnings).toEqual([]);
  });
});

describe("surfaceDefinedClasses", () => {
  test("reads the classes a document's own style block declares rules for", () => {
    const src = '{ "style": { "& .tabulator-cell.jx-grid-cell--dirty": { "color": "red" } } }';
    expect(surfaceDefinedClasses(src)).toEqual(["tabulator-cell", "jx-grid-cell--dirty"]);
  });

  test("ignores a declaration, which is a property rather than a selector", () => {
    expect(surfaceDefinedClasses('{ "style": { "fontSize": "12px" } }')).toEqual([]);
  });

  test("ignores a selector with no class in it", () => {
    expect(surfaceDefinedClasses('{ "style": { "&:hover": { "color": "red" } } }')).toEqual([]);
  });

  /* The case that made this exist. A document styles what its ISLAND writes, so the emission is in
     TypeScript and the definition is in the JSON beside it — and without this the orphan rule saw
     only `styles/*.css` and reported six live grid state classes as having no rule at all. */
  test("a class emitted by an island and styled by its document is not an orphan", () => {
    const doc = '{ "style": { "& .tabulator-row.jx-grid-row--stale": { "opacity": "0.5" } } }';
    expect(surfaceDefinedClasses(doc)).toContain("jx-grid-row--stale");
  });
});

describe("surfaceSelectedClasses", () => {
  test("pairs each selected class with its key's line", () => {
    const src = '{\n  "style": {\n    "& [part=\\"a\\"].is-open": { "color": "red" }\n  }\n}';
    expect(surfaceSelectedClasses(src)).toEqual([["is-open", 3]]);
  });
});

describe("surfaceClasses", () => {
  test("reads both spellings, with the line each is on", () => {
    const src = '{\n  "attributes": { "class": "row wide" },\n  "className": "tail"\n}';
    expect(surfaceClasses(src)).toEqual([
      ["row", 2],
      ["wide", 2],
      ["tail", 3],
    ]);
  });

  test("drops a computed token and keeps its literal siblings", () => {
    expect(surfaceClasses('{ "class": "tab tab-${state.kind} active" }')).toEqual([
      ["tab", 1],
      ["active", 1],
    ]);
  });

  test("finds nothing in a document that names no class, which is every one of them", () => {
    expect(surfaceClasses('{ "tagName": "div", "attributes": { "part": "row" } }')).toEqual([]);
  });
});

describe("keyframeNames", () => {
  test("reads a stylesheet's names, with the line each is on", () => {
    expect(keyframeNames("a { b: 1 }\n@keyframes pulse {\n}\n@keyframes fade-in {\n}")).toEqual([
      ["pulse", 2],
      ["fade-in", 4],
    ]);
  });

  test("reads a surface document's spelling too", () => {
    // The name is in the KEY there, exactly as the runtime's own prefix match reads it.
    expect(keyframeNames('{ "style": { "@keyframes toast-in": { "from": {} } } }')).toEqual([
      ["toast-in", 1],
    ]);
  });

  test("finds nothing where nothing is defined", () => {
    expect(keyframeNames("a { animation: pulse 1s }")).toEqual([]);
  });
});
