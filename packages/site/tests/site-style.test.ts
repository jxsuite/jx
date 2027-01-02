import { describe, expect, test } from "bun:test";
import { SITE_STYLE_ID, buildSiteStyleCSS } from "../src/site-style.ts";
import type { JxStyle } from "@jxsuite/schema/types";
import { isString } from "@jxsuite/schema/guards";
/* The build's emitter, read across the workspace boundary: `shared.ts` is not a package export,
   and the dependency runs the other way (the compiler depends on this package). The parity test
   below is why `scripts/ci/affected.ts` carries an inverted edge from that file to this suite. */
import { compileStyles } from "../../compiler/src/shared.ts";

const id = (v: string) => v;

// ─── buildSiteStyleCSS ──────────────────────────────────────────────────────

describe("buildSiteStyleCSS", () => {
  test("splits custom properties to :root and plain props to body", () => {
    const css = buildSiteStyleCSS({ "--brand": "#0f0", color: "red", margin: "0" }, {}, id);
    expect(css).toContain(":root { --brand: #0f0 }");
    expect(css).toContain("body { color: red; margin: 0 }");
  });

  test("a host drawing the page inside its own box names the root and body for it", () => {
    const css = buildSiteStyleCSS(
      { "--brand": "#0f0", "@--md": { "--pad": "2rem", margin: "0" }, color: "red" },
      { "--dark": "(prefers-color-scheme: dark)", "--md": "(min-width: 768px)" },
      id,
      undefined,
      { body: ":host", root: ":host" },
    );
    expect(css).toContain(":host { --brand: #0f0 }");
    expect(css).toContain(":host { color: red }");
    expect(css).toContain("@media (min-width: 768px) { :host { --pad: 2rem } }");
    expect(css).toContain(":host { color-scheme: light dark }");
    expect(css).not.toContain(":root");
    expect(css).not.toMatch(/\bbody\b/);
  });

  /* Project Styles writes an element default as `& <tag>`. Spliced onto `:root` it weighed more
     than a class, so a default beat the style set on one element (a link default hid a button's
     own text), and its breakpoint copy, left as a raw `& h1`, lost to the base rule. */
  describe("element defaults (& <tag>)", () => {
    const media = { "--dark": "(prefers-color-scheme: dark)", "--md": "(max-width: 768px)" };

    test("weigh as the element alone, so one element's own style wins", () => {
      const css = buildSiteStyleCSS(
        { "& a": { color: "red", ":hover": { color: "blue" } }, "& h1, & h2": { color: "teal" } },
        {},
        id,
      );
      expect(css).toBe("a { color: red }\na:hover { color: blue }\nh1, h2 { color: teal }");
    });

    test("a nested part stays inside its parent", () => {
      const css = buildSiteStyleCSS({ "& table": { "& th": { color: "teal" } } }, {}, id);
      expect(css).toBe("table th { color: teal }");
    });

    test("a breakpoint override uses the selector its base rule uses", () => {
      const css = buildSiteStyleCSS(
        { "& h1": { color: "red" }, "@--md": { "& h1": { color: "green" } } },
        { "--md": media["--md"] },
        id,
      );
      expect(css).toBe("h1 { color: red }\n@media (max-width: 768px) { h1 { color: green } }");
    });

    test("a color-scheme override reaches the element", () => {
      const css = buildSiteStyleCSS({ "@--dark": { "& a": { color: "white" } } }, media, id);
      expect(css).toContain(':where(:root[data-color-scheme="dark"]) a { color: white }');
      expect(css).not.toContain("&");
    });

    test("only a tag is a default: a class or a child of the root keeps its place", () => {
      const css = buildSiteStyleCSS(
        { "& .card": { color: "red" }, "&  > p": { color: "teal" } },
        {},
        id,
      );
      expect(css).toBe(":root .card { color: red }\n:root  > p { color: teal }");
    });

    test("a root state inside a breakpoint stays on the root", () => {
      const css = buildSiteStyleCSS(
        { "@--md": { "&[data-theme='light']": { color: "black" } } },
        { "--md": media["--md"] },
        id,
      );
      expect(css).toBe("@media (max-width: 768px) { :root[data-theme='light'] { color: black } }");
    });
  });

  test("applies the transpose hook to values", () => {
    const css = buildSiteStyleCSS({ minHeight: "100vh" }, {}, (v) => v.replace("vh", "cqh"));
    expect(css).toContain("body { min-height: 100cqh }");
  });

  test("resolves @--name blocks against mediaQueries, tokens on :root", () => {
    const css = buildSiteStyleCSS(
      { "--pad": "1rem", "@--md": { "--pad": "2rem", margin: "0" } },
      { "--md": "(min-width: 768px)" },
      id,
    );
    expect(css).toContain("@media (min-width: 768px) { :root { --pad: 2rem } }");
    expect(css).toContain("@media (min-width: 768px) { body { margin: 0 } }");
    expect(css.indexOf(":root { --pad: 1rem")).toBeLessThan(css.indexOf("@media"));
    expect(css).not.toContain("color-scheme");
  });

  test("a &-prefixed block is a state of the root, and reaches the sheet", () => {
    /* `&[data-theme="light"]` means `:root[data-theme="light"]` — a project forcing a scheme. It
       used to fall in with every other nested selector under "page-content styling, the resolved
       document covers those" and was dropped in SILENCE, so a site declaring a forced-theme
       override shipped a sheet without one. The class key beside it was still skipped on the same
       belief, which was never true either (#296): it is a rule of the page's stylesheet, and it is
       emitted as itself, not as a state of the root. */
    const css = buildSiteStyleCSS(
      {
        "--bg": "light-dark(#fff, #111)",
        '&[data-theme="dark"]': { colorScheme: "dark" },
        '&[data-theme="light"]': { "--bg": "#fff", colorScheme: "light" },
        ".card": { color: "red" },
        colorScheme: "light dark",
      },
      {},
      id,
    );
    expect(css).toContain(':root[data-theme="light"] { --bg: #fff; color-scheme: light }');
    expect(css).toContain(':root[data-theme="dark"] { color-scheme: dark }');
    expect(css).toContain("\n.card { color: red }");
    expect(css).not.toContain(":root .card");
  });

  /*
   * #296. A site whose typography and link styling live at project level looked right in the built
   * output and wrong in Studio: `jx build` writes `"h1, h2"` and `a` rules from `project.json#/style`
   * into every page's stylesheet, and this builder skipped every selector-keyed block that was not
   * `&` or `@`, on the stated belief that the document's own style pass covered page content. Nothing
   * else reads the project block, so the canvas simply had no such rules — headings in the fallback
   * face, links underlined — while the `:root` tokens from the same block were present, which is what
   * made the divergence hard to see from the canvas alone.
   */
  describe("selector-keyed blocks (#296)", () => {
    test("an element key is a rule of its own, unscoped", () => {
      const css = buildSiteStyleCSS(
        { fontFamily: "system-ui, sans-serif", a: { textDecoration: "none" } },
        {},
        id,
      );
      expect(css).toBe("body { font-family: system-ui, sans-serif }\na { text-decoration: none }");
      // Not `:root a`, not `body a`: the project block IS the page's stylesheet, as it is in the build.
      expect(css).not.toContain(" a {");
    });

    test("a selector list is emitted as the list it was written as", () => {
      const css = buildSiteStyleCSS(
        {
          "--font-display": "Forum, Georgia, serif",
          "h1, h2": { fontFamily: "var(--font-display)", textTransform: "uppercase" },
        },
        {},
        id,
      );
      expect(css).toBe(
        ":root { --font-display: Forum, Georgia, serif }\n" +
          "h1, h2 { font-family: var(--font-display); text-transform: uppercase }",
      );
    });

    test("a pseudo nested under an element key compounds onto every member of it", () => {
      const css = buildSiteStyleCSS(
        {
          a: { textDecoration: "none", ":hover": { textDecoration: "underline" } },
          "h1, h2": { ":first-child": { marginTop: "0" } },
        },
        {},
        id,
      );
      expect(css).toContain("a { text-decoration: none }\na:hover { text-decoration: underline }");
      // The list is split before the pseudo is spliced — `h1, h2:first-child` would style the wrong `h1`.
      expect(css).toContain("h1:first-child, h2:first-child { margin-top: 0 }");
    });

    test("a breakpoint nested under an element key resolves against the media map", () => {
      const css = buildSiteStyleCSS(
        { "h1, h2": { fontSize: "1.5rem", "@--md": { fontSize: "2rem" } } },
        { "--md": "(min-width: 768px)" },
        id,
      );
      expect(css).toBe(
        "h1, h2 { font-size: 1.5rem }\n@media (min-width: 768px) { h1, h2 { font-size: 2rem } }",
      );
    });

    test("the transposer reaches element rules too", () => {
      // The canvas rewrites viewport units to container units; a `min-height: 100vh` on `main` must not escape it.
      const css = buildSiteStyleCSS({ main: { minHeight: "100vh" } }, {}, (v) =>
        v.replace("vh", "cqh"),
      );
      expect(css).toBe("main { min-height: 100cqh }");
    });

    test("selector blocks keep authored order between themselves and follow the base rules", () => {
      /* Source order is what decides between two rules of equal specificity, so the sheet may not
         reorder what the author wrote: `a` then `&[data-theme="dark"]` then `.card` stays in that
         order, after `:root` and `body`, and before every conditional block. */
      const css = buildSiteStyleCSS(
        {
          a: { color: "blue" },
          '&[data-theme="dark"]': { "--bg": "#000" },
          ".card": { color: "red" },
          "--bg": "#fff",
          margin: "0",
          "@--md": { margin: "1rem" },
        },
        { "--md": "(min-width: 768px)" },
        id,
      );
      expect(css.split("\n")).toEqual([
        ":root { --bg: #fff }",
        "body { margin: 0 }",
        "a { color: blue }",
        ':root[data-theme="dark"] { --bg: #000 }',
        ".card { color: red }",
        "@media (min-width: 768px) { body { margin: 1rem } }",
      ]);
    });

    test("a block under a custom-property key is not a rule", () => {
      // A custom property has no block value; the compiler skips the shape, and so does this.
      expect(buildSiteStyleCSS({ "--tokens": { color: "red" } }, {}, id)).toBe("");
    });

    test("the sheet is byte-for-byte what the build writes for the same block", () => {
      /* The assertion the issue is really asking for: not that each rule is present, but that a
         host shows what `jx build` ships. `compileStyles` is the emitter the build reaches
         (`site-build.ts` → `compile()` → `projectStyle`), and its project half is held here to this
         builder's whole output for one block that exercises every shape both accept — tokens, body
         declarations, a selector list with a nested pseudo and a nested breakpoint, an element, a
         class, a scheme block with a selector sub-block, `@font-face`, `@keyframes` — under a media
         map with a scheme query.

         Two shapes used to be deliberately absent, because the compiler carried its own copy of
         the split and got them wrong: a top-level `&` key, which it passed through as a raw `&`
         selector where this builder splices `:root`, and a top-level `colorScheme`, which it routed
         to `body` where spec.md §9.5 says `:root`. `compileStyles` now CALLS this builder for its
         project half (#329), so both are in the block — and because an authored `colorScheme`
         suppresses the triplet, the triplet is compared by the sibling test below rather than
         here. This test is what keeps the delegation from being undone: a second copy of the
         split would have to reproduce every one of these bytes to stay green. */
      const style = {
        $description: "The site's tokens.",
        "--font-display": "Forum, Georgia, serif",
        "--bg": "light-dark(#fff, #111)",
        colorScheme: "light dark",
        fontFamily: "system-ui, sans-serif",
        margin: "0",
        '&[data-theme="light"]': { "--bg": "#fff", a: { color: "navy" } },
        "h1, h2": {
          $description: "Headings take the display face.",
          fontFamily: "var(--font-display)",
          textTransform: "uppercase",
          ":hover": { color: "red" },
          "@--md": { fontSize: "2rem" },
        },
        a: { textDecoration: "none" },
        ".card": { color: "red" },
        "@--dark": { "--bg": "#000", margin: "1px", ".card": { borderColor: "#333" } },
        "@font-face": { $description: "The brand face.", fontFamily: "Jx", src: "url(/a.woff2)" },
        "@keyframes toast-in": { from: { opacity: "0" }, to: { opacity: "1" } },
      };
      const media = { "--dark": "(prefers-color-scheme: dark)", "--md": "(min-width: 768px)" };
      const built = compileStyles({ tagName: "div" }, media, style);
      expect(built.startsWith("<style>\n") && built.endsWith("\n</style>")).toBe(true);
      const pageSheet = built.slice("<style>\n".length, -"\n</style>".length);
      // The build's form is the commented one, so like is compared with like.
      expect(buildSiteStyleCSS(style, media, id, undefined, undefined, { comments: true })).toBe(
        pageSheet,
      );
      expect(pageSheet).toContain("/* The site's tokens. */\n:root {");
      expect(pageSheet).toContain("/* Headings take the display face. */\nh1, h2 {");
      expect(pageSheet).toContain("/* The brand face. */\n@font-face {");
      // A host shows the same rules and none of the prose.
      expect(buildSiteStyleCSS(style, media, id)).not.toContain("/*");
      // And it is not vacuous: the rules the issue names are in both.
      expect(pageSheet).toContain(
        "\nh1, h2 { font-family: var(--font-display); text-transform: uppercase }\n",
      );
      expect(pageSheet).toContain("\na { text-decoration: none }\n");
      // And the two shapes the compiler used to get wrong are now the builder's answer in both.
      expect(pageSheet).toContain(
        ":root { --font-display: Forum, Georgia, serif; --bg: light-dark(#fff, #111); color-scheme: light dark }",
      );
      expect(pageSheet).toContain('\n:root[data-theme="light"] { --bg: #fff }\n');
      expect(pageSheet).toContain('\n:root[data-theme="light"] a { color: navy }\n');
      expect(pageSheet).not.toContain("\n&");
      expect(pageSheet).not.toContain("body { color-scheme");
    });

    test("the color-scheme triplet is byte-for-byte what the build writes, too", () => {
      /* The parity fixture authors `colorScheme`, which suppresses the triplet in both emitters,
         so this holds the other branch: a scheme query and no authored value. */
      const style = { "--bg": "light-dark(#fff, #111)", margin: "0" };
      const media = { "--dark": "(prefers-color-scheme: dark)" };
      const built = compileStyles({ tagName: "div" }, media, style);
      const pageSheet = built.slice("<style>\n".length, -"\n</style>".length);
      expect(buildSiteStyleCSS(style, media, id)).toBe(pageSheet);
      expect(pageSheet).toContain(":root { color-scheme: light dark }");
    });

    test("a build with no project block still gets the triplet from the builder", () => {
      // `compileStyles` passes `{}` for a null block, and `{}` under a scheme query is the triplet.
      const media = { "--dark": "(prefers-color-scheme: dark)" };
      const built = compileStyles({ tagName: "div" }, media, null);
      const pageSheet = built.slice("<style>\n".length, -"\n</style>".length);
      expect(buildSiteStyleCSS({}, media, id)).toBe(pageSheet);
    });
  });

  describe("$description comments (spec.md §9.2)", () => {
    const commented = (style: JxStyle, media: Record<string, string> = {}) =>
      buildSiteStyleCSS(style, media, id, undefined, undefined, { comments: true });

    test("a host sheet carries no comment", () => {
      const style = {
        $description: "the page",
        margin: "0",
        ".card": { $description: "the card", color: "red" },
      };
      expect(buildSiteStyleCSS(style, {}, id)).toBe("body { margin: 0 }\n.card { color: red }");
    });

    test("with comments, each described rule is preceded by its comment", () => {
      expect(
        commented({
          ".card": { $description: "the card", ":hover": { color: "blue" }, color: "red" },
          a: { color: "navy" },
        }),
      ).toBe(
        "/* the card */\n.card { color: red }\n.card:hover { color: blue }\na { color: navy }",
      );
    });

    test("a top-level description comments the first rule the split writes", () => {
      // `:root` when the block holds a custom property, and then `body` goes without.
      expect(commented({ $description: "why", "--bg": "#fff", margin: "0" })).toBe(
        "/* why */\n:root { --bg: #fff }\nbody { margin: 0 }",
      );
      expect(commented({ $description: "why", margin: "0" })).toBe("/* why */\nbody { margin: 0 }");
      // A block that writes neither rule has nothing to comment.
      expect(commented({ $description: "why", a: { color: "navy" } })).toBe("a { color: navy }");
    });

    test("a conditional block's description follows the same rule", () => {
      const media = { "--md": "(min-width: 768px)" };
      expect(
        commented({ "@--md": { $description: "wide", "--gap": "2rem", margin: "1px" } }, media),
      ).toBe(
        "/* wide */\n@media (min-width: 768px) { :root { --gap: 2rem } }\n" +
          "@media (min-width: 768px) { body { margin: 1px } }",
      );
      expect(commented({ "@--md": { $description: "wide", margin: "1px" } }, media)).toBe(
        "/* wide */\n@media (min-width: 768px) { body { margin: 1px } }",
      );
    });
  });

  test("a reactive project declaration is dropped without a resolver, and the resolver sees its selector", () => {
    /* A host has no scope to evaluate `${…}` against, so it drops the declaration; the compiler
       passes a recorder so the same drop is reported by the build. The selector is what the report
       names, and it is the rule the declaration WOULD have landed on, not `buildStyleRules`' own
       target — `:root` for a custom property, `body` for a plain one, the key for a selector block. */
    const style = {
      "--tint": "${state.tint}",
      color: "${state.fg}",
      ".card": { padding: "${state.pad}", margin: "0", ":hover": { color: { $ref: "#/state/h" } } },
    };
    expect(buildSiteStyleCSS(style, {}, id)).toBe(".card { margin: 0 }");

    const seen: [string, string, string | null, readonly string[]][] = [];
    const css = buildSiteStyleCSS(style, {}, id, (property, value, selector, site) => {
      seen.push([property, isString(value) ? value : value.$ref, selector, site.path]);
      return property === "--tint" ? "hotpink" : null;
    });
    expect(css).toBe(":root { --tint: hotpink }\n.card { margin: 0 }");
    expect(seen).toEqual([
      ["--tint", "${state.tint}", ":root", []],
      ["color", "${state.fg}", "body", []],
      ["padding", "${state.pad}", ".card", []],
      ["color", "#/state/h", ".card", [":hover"]],
    ]);
  });

  test("a $ref at the top level is a declaration, not a selector block", () => {
    const style = { color: { $ref: "#/state/x" }, "--tint": { $ref: "#/state/t" } };
    expect(buildSiteStyleCSS(style, {}, id)).toBe("");
    const seen: [string, string, string | null][] = [];
    buildSiteStyleCSS(style, {}, id, (property, value, selector) => {
      seen.push([property, isString(value) ? value : value.$ref, selector]);
      return null;
    });
    expect(seen).toEqual([
      ["--tint", "#/state/t", ":root"],
      ["color", "#/state/x", "body"],
    ]);
  });

  test("a $ref inside a breakpoint is a declaration too", () => {
    const style = { "@--md": { color: { $ref: "#/state/x" } } };
    const media = { "--md": "(min-width: 768px)" };
    expect(buildSiteStyleCSS(style, media, id)).toBe("");
    const seen: [string, string | null, readonly string[]][] = [];
    buildSiteStyleCSS(style, media, id, (property, _value, selector, site) => {
      seen.push([property, selector, site.path]);
      return null;
    });
    expect(seen).toEqual([["color", "body", ["@--md"]]]);
  });

  test("color-scheme lands on :root, where light-dark() can see it", () => {
    /* The one non-custom property that must not go to `body`. Every semantic token is a
       `light-dark()` pair, and `light-dark()` resolves against the element carrying
       `color-scheme` — so declared on `body` it leaves every token on `:root` resolving against
       the wrong element. It is also what made the site builder and `installTheme`, which puts the
       same authored block on `:root`, disagree about one project. */
    const css = buildSiteStyleCSS(
      { "--bg": "light-dark(#fff, #111)", colorScheme: "light dark", margin: "0" },
      {},
      id,
    );
    expect(css).toContain(":root { --bg: light-dark(#fff, #111); color-scheme: light dark }");
    expect(css).toContain("body { margin: 0 }");
    expect(css).not.toContain("body { color-scheme");
  });

  test("dual-emits scheme blocks with the §9.5 selector contract", () => {
    const css = buildSiteStyleCSS(
      { "--bg": "#fff", "@--dark": { "--bg": "#000", ".card": { borderColor: "#333" } } },
      { "--dark": "(prefers-color-scheme: dark)" },
      id,
    );
    // Pin the exact selector contract shared with the compiler/runtime emission.
    expect(css).toContain(
      "@media (prefers-color-scheme: dark) { :root:where(:not([data-color-scheme])) { --bg: #000 } }",
    );
    expect(css).toContain(':root:where([data-color-scheme="dark"]) { --bg: #000 }');
    expect(css).toContain(':where(:root[data-color-scheme="dark"]) .card { border-color: #333 }');
    expect(css).toContain(":root { color-scheme: light dark }");
  });

  test("the color-scheme hint is the compiler's triplet, and an authored colorScheme suppresses it", () => {
    /* Native widgets follow `color-scheme`, not the author's tokens, so the forced root attribute
       has to re-point it — the two per-attribute lines the build has always written and this
       builder did not, which left the canvas's Light/Dark preview driving every `light-dark()`
       token and no scrollbar. The suppression is spec.md §9.5, and it was also a cascade bug here:
       the hint was emitted unconditionally AFTER the `:root` rule carrying the author's own value,
       so `colorScheme: "light"` under a scheme query became `light dark` in every host. */
    const media = { "--dark": "(prefers-color-scheme: dark)" };
    const hinted = buildSiteStyleCSS({ "--bg": "#fff" }, media, id);
    expect(hinted.split("\n")).toEqual([
      ":root { --bg: #fff }",
      ":root { color-scheme: light dark }",
      ':root:where([data-color-scheme="light"]) { color-scheme: light }',
      ':root:where([data-color-scheme="dark"]) { color-scheme: dark }',
    ]);
    const authored = buildSiteStyleCSS({ "--bg": "#fff", colorScheme: "light" }, media, id);
    expect(authored).toBe(":root { --bg: #fff; color-scheme: light }");
  });

  test("literal @(query) blocks work, and a non-media at-rule passes through", () => {
    /* `@supports` used to be dropped here and emitted by the compiler, so a project style meant
       one thing in a host and another on the shipped page. Both go through `buildStyleRules` now. */
    const css = buildSiteStyleCSS(
      {
        "@(prefers-color-scheme: light)": { "--fg": "#111" },
        "@supports (gap: 1px)": { gap: "1" },
      },
      {},
      id,
    );
    expect(css).toContain(':root:where([data-color-scheme="light"]) { --fg: #111 }');
    expect(css).toContain("@supports (gap: 1px) { body { gap: 1 } }");
  });

  test("a declaration-body at-rule is emitted once, with no selector", () => {
    // `@font-face { … }` IS the body; splitting it across `:root` and `body` would emit it twice.
    const css = buildSiteStyleCSS(
      { "@font-face": { fontFamily: "Jx", src: "url(/a.woff2)" } },
      {},
      id,
    );
    expect(css).toBe("@font-face { font-family: Jx; src: url(/a.woff2) }");
  });

  test("a project-level @keyframes is ONE block, not one rule per stop", () => {
    /* This path decomposed an `@` block itself before the builder ever saw it, so it pushed one
       call per sub-key with the stop as the SCOPE — output that looks like valid CSS and is not:
       the last definition of a `@keyframes` name replaces every earlier one, so a site-wide
       animation kept only its final stop. */
    const css = buildSiteStyleCSS(
      { "@keyframes toast-in": { from: { opacity: "0" }, to: { opacity: "1" } } },
      {},
      id,
    );
    expect(css).toBe("@keyframes toast-in { from { opacity: 0 } to { opacity: 1 } }");
  });

  /*
   * A media TYPE is bare. `@media (print)` reads as a boolean media feature named `print`, which
   * does not exist, so the canvas silently dropped every print rule.
   */
  test("@(print) emits the bare media type", () => {
    const css = buildSiteStyleCSS({ "@(print)": { color: "#000" } }, {}, id);
    expect(css).toContain("@media print");
    expect(css).not.toContain("@media (print)");
  });

  test("declares color-scheme when the media map has a scheme query even without blocks", () => {
    const css = buildSiteStyleCSS(
      { "--bg": "#fff" },
      { "--dark": "(prefers-color-scheme: dark)" },
      id,
    );
    expect(css).toContain(":root { color-scheme: light dark }");
  });

  test("empty style with no scheme query produces no rules", () => {
    expect(buildSiteStyleCSS({}, {}, id)).toBe("");
  });

  test("exports the stable style-tag id", () => {
    expect(SITE_STYLE_ID).toBe("jx-site-style");
  });
});
