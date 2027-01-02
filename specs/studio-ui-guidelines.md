# Jx Studio UI/UX Interface Guidelines

**Version:** 0.9.30-draft\
**Status:** Partial\
**Updated:** 2026-12-22\
**Applies to:** `packages/studio/`

---

## 1. Design System Foundation

> **Status: Implemented.** The kit's theme is adopted at boot and Studio's token names alias it (§1.1); every surface is a Jx document over the kit (§9.3), and Adobe Spectrum is removed from the package (§6.1).

Jx Studio's chrome is built from **the Jx UI kit** (`@jxsuite/ui`, [`ui.md`](./ui.md)): interface elements authored as Jx documents and interpreted by the runtime, with one theme of design tokens and one icon set. `registerKit()` (`src/ui/kit.ts`) defines every element and adopts the theme before the shell mounts, and a surface is a Jx document mounted by an adapter (§9.3). The canvas renders content via the Jx runtime on a light background in **both** chrome themes — a document is a document, and does not follow the chrome.

**Adobe Spectrum Web Components are removed, and the removal is enforced rather than merely done.** They drew every Studio surface until the kit replaced them, registered beside it through `src/ui/spectrum.ts` while the migration ran and painting one palette with it through a brand fragment re-valued from the kit's ramp. Both files are gone, with the 36 dependency entries behind them. `scripts/check-styles.ts` bans an `sp-` tag and a `--spectrum-*` token across everything that ships — `styles/*.css`, `src/**/*.css`, `src/**/*.ts` and `src/surfaces/**/*.json` — with an allow-list that is empty on purpose (`tests/` is outside it deliberately, because the assertions there read `querySelector("sp-underlay")` and expect null, which is the ban working), and `.oxlintrc.json` refuses the module specifier — because the failure that matters is not the import that will not resolve, it is somebody reinstalling one package to reach one control and the family following it back in through its own dependencies. Neither ban reads a comment or a `$description`: the migration record is the most valuable thing in those files, and a rule that made them coy would delete more than it protected. What remains of the coexistence rule is the half that is still about design: a surface is a Jx document over the kit, never a mix of substrates, and `scripts/check-surface-purity.ts` refuses one.

The chrome ships two themes, dark (the default the app boots in) and light, chosen in Preferences → Appearance. The kit declares every colour token as a `light-dark()` pair on `:root`, and the shell stamps `data-theme` on `<html>` to force one (`applyChromeTheme()`, `src/shell.ts`). **That stamp is now the only channel, and the removal of the second one is the point.** There were two: this attribute, and a `color` attribute on the `sp-theme` element the frame was wrapped in — so a theme could half-apply. `<sp-theme>` adopted the colour fragment registered under the name it was given and adopted none at all for a name it did not know, so `color="light"` was a valid attribute over an empty palette: every Spectrum colour went undefined, Studio's semantic layer fell through to its dark hex fallbacks, and Light shipped as a setting that moved the backdrop and nothing else. **A theme named in `CHROME_THEMES` must still have a rule of its own in the kit's theme block**, because the failure survived its mechanism: a `data-theme` value the kit declares no `color-scheme` for inherits `light dark` and lets the OS choose. `tests/chrome-theme.test.ts` counts what each declared theme actually gets and pins an undeclared name as the negative control.

**This reverses a recorded decision.** The shell redesign that preceded the kit held that Studio "does not need a design system — it has a good one", and that adding a second is how the first one died. It was right about enforcement and wrong about ownership: a design system this application does not author cannot be edited on its own canvas, and the self-hosting principle (`studio.md` §2) was not true of a chrome whose components were someone else's classes. What that redesign got right still binds — no string DSL for `when`, no floating docks by default, the horizontal tab strip stays, no recursive pane tree, the stylebook wire format does not change (and `CANVAS_MODES` changed once since, losing Preview when the editing canvas came to draw resolved data, `studio.md` §4.2), no autosave — and the enforcement it built (`check-styles.ts`, one overlay contract, the region grammar) is what the migration is held to.

### 1.1 Theme Tokens

> **Status: Implemented.** The token table, accent tints included, is gated against `styles/tokens.css` by `guidelineTokenFindings()` in `packages/studio/scripts/check-styles.ts`, and the three generated stylesheets are held to their sources by `bun run styles:check` in `packages/studio`.

Use CSS custom properties from `:root` — never hardcode color values.

> The **Fallback** column is checked against `styles/tokens.css` by `packages/studio/scripts/check-styles.ts`, and the check is why the values below are right. Seven of them had been wrong for months — this table named `#1e1e1e` for `--bg` where the app had shipped `#111111` since the brand ramp landed — so anyone designing against the documented palette was designing against one that no longer existed. A correction without a gate only resets the clock.
>
> Every token below is an **alias of a kit token** (`ui.md` §4): `--bg: var(--jx-bg, #111114)`, declared on `:root` where the kit's own declarations are in scope. The declaration is the contract and the fallback is merely checkable. The fallbacks are the dark values because dark is what the app boots in; the kit token is a `light-dark()` pair, so under `data-theme="light"` the same alias resolves to the kit's light value (`packages/ui/project.json`, `ui.md` §4.2) with nothing in `tokens.css` branching on the theme. A token that has to be spelled twice, once per theme, belongs in the kit's `project.json` instead.
>
> **`styles/tokens.css` is a BUILD OUTPUT.** Its source is `styles/tokens.json`, a Jx style block like any surface's, and `scripts/build-styles.ts` writes the stylesheet from it: `bun run styles:check` is the gate and `bun run styles:sync` is the fixer, the same pair `schema:verify` and `schema:sync` are for the committed schemas. Never hand-edit the CSS; the fix belongs in the JSON. `SHEETS` in that script is the one list of generated stylesheets (`tokens.css`, `shell-frame.css`, `forced-colors.css`), and each is in `.oxfmtrc.json`'s ignore list so the generator is its only author. The other five sheets `index.html` links (`STUDIO_STYLESHEETS`, `src/hosting/layout.ts`: `shell.css`, `canvas.css`, `panels.css`, `inspector.css`, `overlays.css`) are hand-written shared chrome that `check-styles.ts` reads and that shrinks as the surfaces owning its rules take them.
>
> **It stays a linked stylesheet, and that is the design rather than an exception to it.** Every declaration in it is PRE-PAINT — the kit's own theme is adopted from JavaScript at boot, so these hex fallbacks are what paints the shell before that lands, and the `@font-face` rules are what keep the first frame out of a fallback face. Moving them into the adopted sheet would delete the thing they exist to be. So the SOURCE moves into the schema and the artifact stays a `<link>`, which is the only arrangement that is both. `styles/shell-frame.css` is generated too, from `styles/shell-frame.json`: the `#app` grid, the cells every surface mounts into, the resize handles and edges, the collapsed-dock variants and the four overlay layers. It stays a linked stylesheet for the reason the token layer does — the frame is what the first paint lays out — and it is emitted UNSCOPED because its cells are addressed by id rather than styled by a document: `store.ts`'s `initShellRefs` adopts five of them and the overlay API renders into four more, so those ids are a contract. The frame's MARKUP is `src/surfaces/shell.json`, mounted by `src/surfaces/shell.ts` — the frame is a Jx document, which is what makes the shell openable in its own editor. **`mountShellTree()` is therefore asynchronous and every caller must await it**: `store.ts`'s `initShellRefs` reads five of these cells with `querySelector` on the line after the mount and `ui/panel-resize.ts` reads three more, so a mount that has not settled hands each of them a null — silently, because a null host is only noticed by whatever renders into it later. The runtime renders one microtask after insertion and waits for the kit to be defined first, so there is no synchronous spelling to fall back on. The four overlay LAYERS stay a lit template: they belong to `ui/layers.ts` rather than to the frame, and they move when that module does.
>
> `styles/forced-colors.css` is generated the same way, from `styles/forced-colors.json`, and its rules are emitted UNSCOPED — a `.pane-tab` key under `:root` would resolve to `:root.pane-tab` and match nothing, because a class key compounds onto its scope — so each selector still reaches what it always did, and the sheet is still linked last so it wins a specificity tie without `!important`. Each of its rules carries the sentence that was written beside it as a `$description` (`spec.md` §9.2): the reasoning in the stylesheets being replaced is the most valuable thing in them, and a migration that moved the declarations and dropped it would be a loss no gate could see.
>
> **A converted surface takes its rules with it, and the About dialog is the pattern.** Its style block is the document's own, keyed on `part` — not a stylesheet, and not the generated kind either, because a surface's look belongs to the surface. Four things that conversion settles for the ones after it. A rule the kit already draws is DELETED rather than moved: `.about-modal` positioned a fixed box, drew its panel and scrolled its body, and `jx-dialog` is all three, so two rules went and none replaced them. A token that resolved only inside `<sp-theme>` had to be re-pointed at the studio layer — the links read `--spectrum-accent-color-1000` with a hex fallback, and a document mounted in the dialog layer would have taken the fallback every time. A class the surface shared with a lit module is that module's problem now, named for what it is there rather than borrowed: `.about-muted` became `.settings-muted` in the dependencies editor, which the orphan rule caught the moment About stopped defining it. And an exported closer usually dies with the conversion, because the platform's `<dialog>` answers Escape and the kit draws the button — `reachability.test.ts` is what says so.
>
> **Await the element, not just the mount.** `mountSurface` resolving means the DOCUMENT rendered; the element's own template is one `connectedCallback` later. `showModal` in between finds no `<dialog>` to open, and every assertion about content passes against a dialog nobody can see — happy-dom renders it just as willingly. `whenReady` from `surfaces/dialog.ts` is the one answer for a `jx-dialog`.
>
> **Each of Studio's animations lives in the surface document that plays it.** There are three: `jx-signals-pulse` in `src/surfaces/panel-signals.json`, for a pending value while a refresh is in flight, and `jx-ai-cursor` and `jx-ai-typing` in `src/surfaces/ai-chat.json`, for the streaming cursor and the typing dots. Each sits beside the one rule that plays it and is switched off under `prefers-reduced-motion: reduce` in the same style block, and a new one belongs in its surface's style block rather than in `styles/`. The spinner's `jx-spin` is the kit's, declared by `jx-spinner`, and reduced motion slows it rather than stopping it (`ui.md` §5.2). The runtime writes a document's `@keyframes` once for the whole page (`spec.md` §9.6), so a name is document-global, and CSS keeps the LAST definition of a name while ignoring every earlier one with no parse error either way. `check-styles.ts` therefore fails when a name is defined twice across `styles/*.css` and `src/surfaces/**/*.json`, and names both sites; the kit's documents are outside that scan.
>
> **`styles/spectrum.css` is gone, and where its declarations went is the substance of the deletion rather than a footnote.** It held everything declared ON the `sp-theme` element, where Spectrum's own ramp was in scope and `:root` was not. The box is `#shell-root` in `shell-frame.json` — a plain div the mount owns, kept because `mountResizeEdges()` puts its own container on the body one line earlier and a clear-and-eject aimed at the body would take the four resize edges with it. The typography is four declarations on `:root` in `tokens.json`: the sans stack is the kit's, and 12px is `--jx-text-md`, which is what `--spectrum-font-size-75` resolved to. `--case-c` and `--slot-c` are aliases in the same idiom as `--switch-c`, at exactly the values `panel-outline.json` had already written down as their fallbacks. Four `--canvas-*` steps are mixed from the `black` and `white` KEYWORDS and deliberately do not follow the theme, because they colour surfaces that render as a light DOCUMENT in both chromes; seven more steps were declared beside them and no rule in the package ever read one, so those did not move. Nor did the four `--data-*` syntax colours, for the reason `panel-data.json` states outright: nothing read them either. `check-styles.ts` fails on a `--spectrum-*` name in any stylesheet, generated or hand-written.

| Token         | Purpose                           | Fallback                                                                   |
| ------------- | --------------------------------- | -------------------------------------------------------------------------- |
| `--bg`        | App background                    | `#111114`                                                                  |
| `--bg-panel`  | Panel background                  | `#17171b`                                                                  |
| `--bg-input`  | Input field background            | `#1d1d22`                                                                  |
| `--border`    | Borders and separators            | `#2f2f36`                                                                  |
| `--fg`        | Primary text                      | `#eeeef2`                                                                  |
| `--fg-dim`    | Secondary text (labels, hints)    | `#a2a2af`                                                                  |
| `--accent`    | Interactive elements, focus rings | `#3b82f6`                                                                  |
| `--accent-fg` | Text on accent backgrounds        | `#ffffff`                                                                  |
| `--danger`    | Destructive actions, errors       | `#e86460`                                                                  |
| `--success`   | Positive states                   | `#4fb27a`                                                                  |
| `--warning`   | Caution states                    | `#e5ae4a`                                                                  |
| `--radius`    | Standard border radius            | `var(--jx-radius-sm, 4px)`                                                 |
| `--hover-bg`  | Hover overlay                     | `var(--jx-hover-bg, color-mix(in oklab, var(--fg) 6%, transparent))`       |
| `--accent-8`  | Accent tint, 8%                   | `var(--jx-accent-8, color-mix(in oklab, var(--accent) 8%, transparent))`   |
| `--accent-10` | Accent tint, 10%                  | `var(--jx-accent-10, color-mix(in oklab, var(--accent) 10%, transparent))` |
| `--accent-15` | Accent tint, 15%                  | `var(--jx-accent-15, color-mix(in oklab, var(--accent) 15%, transparent))` |
| `--accent-20` | Accent tint, 20%                  | `var(--jx-accent-20, color-mix(in oklab, var(--accent) 20%, transparent))` |
| `--accent-50` | Accent tint, 50%                  | `var(--jx-accent-50, color-mix(in oklab, var(--accent) 50%, transparent))` |

**Semantic tokens** for domain-specific highlighting:

| Token        | Purpose                                       |
| ------------ | --------------------------------------------- |
| `--tag`      | Element tag names (`#8fb5fb`)                 |
| `--signal`   | State signals (`#f2cc7c`)                     |
| `--handler`  | Functions/handlers (`#c8a2e0`)                |
| `--map`      | Repeaters (`#8b83e6`)                         |
| `--switch-c` | Switch conditionals (uses `--danger`)         |
| `--case-c`   | Case badges in the outline (uses `--accent`)  |
| `--slot-c`   | Slot badges in the outline (uses `--success`) |

---

## 2. Typography

### 2.1 Font Stacks

> **Status: Implemented.** The chrome draws the kit's two font tokens, JetBrains Mono ships with Studio, and the canvas draws the document's own faces.

The stacks are the kit's `--jx-font-sans` and `--jx-font-mono` (`ui.md` §4.3), declared once in `packages/ui/project.json`. This section says which surface draws which, and repeats neither.

| Context            | Draws                                                                                                              | Face                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| UI chrome          | `--jx-font-sans`, set on the root by `styles/tokens.json` and declared by the kit's elements on the text they draw | Inter where the machine has it installed, else the platform's system face                                                             |
| Code / identifiers | `--font-mono`, Studio's alias of `--jx-font-mono`                                                                  | JetBrains Mono, which ships with Studio                                                                                               |
| Canvas             | The document's own `font-family`                                                                                   | What the page declares. Studio sets none, so a page that declares none draws in the browser's default face, as it will when published |

- **JetBrains Mono ships; Inter does not.** `styles/tokens.json` declares three `@font-face` weights (400, 500 and 700) over the woff2 files in `fonts/`, so a code view draws JetBrains Mono whatever the machine has installed (`font-display: swap` paints the fallback only until it loads). Inter is named first and drawn where the machine has it.
- **Each fallback is the kit's own stack.** The `var()` fallback in the root rule's `font-family` and in `--font-mono` is the kit token's value verbatim, so whatever paints before the kit's theme is adopted (§1.1) is the face the theme will draw.
- **Monaco is given the stack as a string.** Monaco measures glyphs from the family its options name and cannot resolve a `var()`, so every Monaco editor is created with `MONACO_FONT_FAMILY` (`src/shell.ts`), the kit's mono stack read from `@jxsuite/ui/theme`, for the reason `monacoTheme()` exists beside it.
- **Outside a `var()` fallback, only the canvas frame spells a stack out.** The frame carries nothing of Studio's cascade, because anything declared there is a stylesheet the published page does not have, so the placeholders, badges and stylebook scaffolding Studio injects into it (`src/canvas/iframe-render.ts`) name their stacks directly. Everywhere else a family is a token: `tests/kit-tokens.test.ts` refuses a font declaration in Studio's own styles that names a family outside a `var()`, with that file and the Media view's font specimen (`src/surfaces/media-pane.json`, `src/surfaces/media-library.json`) as its only allowances.
- **There is no content-mode face.** A format-backed document (`documentMode` `content`, `studio.md` §4.2) renders like any other, in the faces its layout and project declare.

### 2.2 Type Scale

The scale is the kit's `--jx-text-xs`/`sm`/`md`/`lg`, at 11, 11, 12 and 14px, each with its `--jx-leading-*` step (`ui.md` §4.3). Nothing in the chrome draws under 11px, and `check-styles.ts` refuses a literal that would. Studio stamps no `data-density`, so the chrome draws the kit's default density, and `--jx-text-md` is the 12px base (`ui.md` §4.2).

| Size     | Token                             | Usage                                                                                                                                                       |
| -------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **14px** | `--jx-text-lg`                    | Headlines and headline values: a dialog's headline, the welcome screen's subtitle, the palette's input, the current branch                                  |
| **12px** | `--jx-text-md`                    | Base body text (`:root`), the kit controls' own text, accordion headers                                                                                     |
| **11px** | `--jx-text-xs` and `--jx-text-sm` | Row labels (`[part="row-label"]`), form labels (`jx-field`) and badges (`xs`); breadcrumbs (the jump bar), a field's help line and the data explorer (`sm`) |

In Studio, form labels draw 11px: the Inspector's style row labels (`[part="row-label"]`) use `--jx-text-xs`, and the Signals panel's `jx-field` rows override the kit's rule to `--jx-text-xs` (`[part="field"]` in `packages/studio/src/surfaces/panel-signals.json`). The kit's own `jx-field` rule, `packages/ui/components/jx-field.json`, still sets form labels to 12px; that is a known difference, and the kit rule is not changed here. Accordion headers draw the kit's 12px, because `jx-accordion-item` owns that size. A panel whose own text runs a step smaller sizes its section headers in its own style block (§5.2), as the Signals panel's category headers do at 11px.

**Line height:** 1.5 on `:root`, the chrome's only body line height. A kit element draws its own `--jx-leading-*` step.

### 2.3 Label Conventions

> **Status: Implemented.** Every label Studio generates from a key goes through `packages/studio/src/utils/labels.ts`, and a test holds every literal field label to Title Case.

- **Title Case** for all form labels, generated or written by hand: "Font Family", "Default", "Description", "Base Width" — not "fontFamily", "default", "desc". A label phrased as a question stays a sentence.
- A label from a key is generated, never hand-cased: `keyToLabel()` (`src/utils/labels.ts`) splits camelCase, kebab-case and snake_case into words and capitalises each, and `propLabel()` lets metadata name the label first (a `$label` in the Inspector's `data/*-meta.json`, then a JSON Schema `title`). The Inspector's rows, the schema builder and `$defs` editor, the frontmatter fields, every schema-driven form, a settings section without a title and a content collection's grid columns use them; a sentence that names the field uses `keyToPhrase()` ("Add trusted origins").
- Abbreviations stay uppercase: a run of capitals is one word ("imageURL" → "Image URL"), and a whole word in `LABEL_ABBREVIATIONS` is uppercased ("url" → "URL", "aria-label" → "ARIA Label", "ids" → "IDs").
- An attribute whose name HTML runs together names its words in its `$label`: "tabindex" → "Tab Index", "maxlength" → "Max Length".
- Framework-internal keys are displayed as friendly names from `FRAMEWORK_KEY_LABELS`: `$src` → "Source", `$prototype` → "Prototype", `$export` → "Export".

---

## 3. Layout

### 3.1 Application Grid

> **Status: Implemented.** The grid is `#app` in `packages/studio/styles/shell-frame.json` (generated into `shell-frame.css`), its cells are `src/surfaces/shell.json`, and the dock record, its first-run sizes and its projection onto the grid are `src/shell.ts` (`DOCK_DEFAULTS`, `applyDockLayout()`, `persistDocks()`). The per-workspace frame ships as `WORKSPACE_PRESETS` in `src/shell.ts`, applied on every workspace entry (`studio.md` §22.3): the rail is taken out of the grid by the `data-rail-hidden` attribute on `#app` (`RAIL_HIDDEN_ATTR`), every pane's tab strip by `data-tabs-hidden` in the three workspaces that draw none (`TAB_STRIP_HIDDEN_ATTR`), and the Navigator and Inspector by `data-nav-hidden` and `data-insp-hidden`, stamped from `shell.frameHidden` by `applyDockLayout()` and leaving the dock record alone (`isDockOpen()` is the one reader of whether a dock is drawn). The Inspector's strip is the three tabs drawn here (`studio.md` §6), and Content's Navigator is the Collections panel (`panels/collections-panel.ts`, `studio.md` §22.5).

```
┌────────────────────────────────────────────────────────────────┐
│ Command Bar: workspaces, language, primary cluster, settings   │  36px
├──────┬───────────┬───────────────────────────────┬─────────────┤
│ Rail │ Navigator │ Pane grid, a cell per pane    │ Inspector   │
│      │ dock      │ ┌───────────────────────────┐ │ dock        │
│      │           │ │ Tab strip                 │ │             │
│      │           │ │ Jump bar                  │ │ Page ·      │  1fr
│      │           │ │ Context bar               │ │ Element ·   │
│      │           │ │ Stage                     │ │ Assistant   │
│      │           │ └───────────────────────────┘ │             │
│      │           ├───────────────────────────────┤             │
│      │           │ Bottom dock (starts closed)   │             │  220px
├──────┴───────────┴───────────────────────────────┴─────────────┤
│ Status bar                                                     │  24px
└────────────────────────────────────────────────────────────────┘
  56px     240px                  1fr                   280px
```

- **Tracks.** `#app` is `grid-template-rows: 36px minmax(min(160px, 40%), 1fr) minmax(0, var(--dock-h-bottom)) 24px` by `grid-template-columns: [rail] 56px [nav] minmax(0, var(--panel-w-left)) [pane] minmax(min(240px, 45%), 1fr) [insp] minmax(0, var(--panel-w-right))`: in a small window the docks give way first, and the panes keep a floor. The columns are named, so a dock or a pane cell is placed by name (`grid-column: pane`) rather than by counting.
- **Command Bar:** 36px, the full width. It carries the workspace switcher (`studio.md` §22.2) and, on a multilingual project, the working language after it (`studio.md` §20.6). Its controls draw `md` (24px), the kit's full control height and the WCAG 2.2 SC 2.5.8 target in the box itself, rather than `sm`, whose 20px box reaches 24px only through an invisible hit area: they are the buttons a reader presses all day, and the bar's 36px holds them with room to spare. The window controls are the exception and keep `sm`, because they draw the host platform's own look. `tests/commandbar-targets.test.ts` holds both.
- **Rail:** 56px, rows 2 and 3. Every button is a `stacked` `jx-action-button` (`ui.md` §5.1) printing its title under its icon, and the column is 56px to hold that label. Its panels are `studio.md` §5.1's, and it is drawn in the Design workspace only.
- **Navigator and Inspector docks:** rows 2 and 3, `--panel-w-left` and `--panel-w-right`.
- **Pane grid:** row 2 of the pane column, one cell per pane, at most two (`studio.md` §18.1). Each cell holds its own pane's tab strip, jump bar, context bar and stage (`studio.md` §18.3); no strip is an application row. The strip is drawn in Design and Content only: Media, Styles and Publish take it out of every cell and lead the context bar with a Back control instead (`studio.md` §22.1, §22.3). In Content, Media and Publish the stage may be the workspace's own surface rather than a canvas.
- **Bottom dock:** row 3 of the pane column only, `--dock-h-bottom`. It sits under the panes, so opening it never narrows a side dock (`studio.md` §16.3).
- **No Assistant column.** The Assistant is the Inspector dock's third tab (`studio.md` §3.1, §6): showing it costs no width, and there is no `--panel-w-chat`.
- **Status bar:** 24px, the full width, `role="status"` + `aria-live="polite"`. It carries ambient state only (`studio.md` §16.2); an outcome is announced through §13.1a's regions and never written here. Its centre field is the jump bar's breadcrumb trail, whose slot sets `aria-live="off"` so a selection change is not read aloud. Its far-right field is the focused pane's zoom (`studio.md` §4.3, §16.2): a Fit select, −, a slider, + and the percentage, which also sets `aria-live="off"` and is absent where the pane has nothing to zoom.
- **Sizes.** First-run sizes are 240px, 280px and 220px (`DOCK_DEFAULTS`), and a double-click or Enter on a dock's handle restores its own. `applyDockLayout()` writes each size as an inline custom property on `document.documentElement`, and each variable also carries a declared fallback (`styles/tokens.json` for the widths, `styles/shell-frame.json` for the height).
- **Handles.** Each dock's resize handle is a `jx-split` (`ui.md` §5.5), a separator the keyboard can move. The side handles span rows 2 and 3; the Bottom dock's lies along its top edge.
- **Collapse.** A collapsed dock sets its size variable to `0px` and `display: none`s its region and its handle. The side docks start open and the Bottom dock starts collapsed. Each dock's size and collapsed flag round-trip through one `localStorage` record in both directions (a remembered "open" must reopen a default-closed dock), and the record describes the window rather than a project, so it survives a project switch. A window too narrow for both side docks draws only one of them and leaves the record alone (`studio.md` §3.1).

**A workspace chooses which docks are drawn; it never adds a track.** The frame is the same grid in every workspace (`studio.md` §22.3): Design draws the rail, Navigator and Inspector; Content draws the Navigator, and the Inspector only while an entry is written on the canvas; Styles draws the Navigator and Inspector; Media and Publish draw neither, because their home surfaces lay out their own columns inside the pane. A dock a workspace hides is hidden by an attribute on `#app` that zeroes its variable, the same mechanism as an author's collapse, but it leaves the record alone, so the dock returns at the size and in the state the author left it. A new track would mean new region ids, a new handle and a new field in the dock record; a workspace that needs a layout the four columns cannot give draws it inside its own surface.

### 3.2 Panel Structure

> **Status: Implemented.** The three anatomies ship as `packages/studio/src/surfaces/inspector-dock.json`, `bottom-dock.json` and `navigator-dock.json`, with their adapters `src/panels/right-panel.ts`, `bottom-dock.ts` and `left-panel.ts`. The Inspector's strip is Page · Element · Assistant, with Element's sub-switch a single-select `jx-action-group` inside its panel (`studio.md` §6), and the Navigator's panel is chosen by the workspace's frame outside Design (`applyFrame()` in `src/shell.ts`, `studio.md` §22.3).

The three docks have three anatomies, because each switches its contents a different way. Each document draws the dock's chrome and leaves the body an empty island its adapter fills (§9.4).

1. **Inspector dock:** a header naming the tab and what it is pointed at (`studio.md` §6), a `jx-tabs` strip of its three tabs (Page · Element · Assistant), and one `jx-tab-panel` per tab. The Element tab's body opens with its own sub-switch, Content · Style · Logic, which is a control inside a tab's body and not a second strip (§12.2). The header and the strip stay put and only the selected panel scrolls, except the Assistant's, whose chat owns its scrolling.
2. **Bottom dock:** no header. One strip holds the dock's `jx-tabs` (`studio.md` §16.3) and the button that closes the dock, over one `jx-tab-panel` that draws the selected tab's body. The strip stays put and the panel scrolls.
3. **Navigator dock:** no tab strip. Its panel is chosen by the rail in the Design workspace (`studio.md` §5.1) and by the workspace's frame in every other (`studio.md` §22.3). It draws one body, for the panel showing, under a header naming the panel and its containment level (`studio.md` §13.2); the header is left out only when the remembered panel names nothing the current context admits. The body is keyed on the panel, so switching panels replaces it rather than reusing it.

The two headers draw alike: the name in small uppercase, then a dimmed second field after a `·`. Inside a body, content is accordion sections (§5) or a flat list, depending on what the panel shows.

---

## 4. Form Patterns

### 4.1 Standard Form Row (Vertical Stacked)

The canonical form layout. Labels sit above full-width inputs.

A row is a document's markup, not a template's. The Style tab, the Content tab and the Page panel each draw it and key their own `style` block on its parts, because a document emits no class (`ui.md` §3.1).

```json
{
  "tagName": "div",
  "attributes": {
    "part": "row",
    "data-prop": "${$map.item.prop}",
    "data-child": "${$map.item.child ? 'true' : null}"
  },
  "children": [
    {
      "tagName": "div",
      "attributes": { "part": "row-label" },
      "children": [
        {
          "tagName": "span",
          "attributes": { "part": "row-name" },
          "textContent": "${$map.item.label}"
        }
      ]
    },
    {
      "tagName": "jx-textfield",
      "$props": {
        "size": "sm",
        "label": { "$ref": "$map/item/label" },
        "value": { "$ref": "$map/item/value" }
      }
    }
  ]
}
```

**CSS** (each rule is a `& [part="…"]` key in the surface's own `style` object):

```css
[part="row"] {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  padding: 2px 0;
  min-width: 0;
}
[part="row"][data-child="true"] {
  padding-left: var(--jx-space-5);
}
[part="row-label"] {
  display: flex;
  align-items: center;
  gap: var(--jx-space-2);
  font-size: var(--jx-text-xs);
  color: var(--jx-fg-dim);
}
[part="row-name"] {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

**Rules:**

- Always use `size="sm"` on a kit input that takes a size.
- The row's visible name is its `[part="row-name"]`, inside `[part="row-label"]` after the provenance chip (§4.2). The control's accessible name is the kit field's own `label`. Never a bare `<label>` element.
- Inputs take the full width of the row through its `align-items: stretch`; a child needs no width of its own. A field wrapped in a `display: contents` slot is still the row's flex item.
- A nested row carries `data-child="true"` and indents 16px (`--jx-space-5`).
- A surface that hosts `jx-color-field` scopes the row rule to its own rows, because the kit is light DOM and that element draws a `[part="row"]` of its own that a bare descendant selector would restyle. The Style tab keys it on `[part="rows"] > [part="row"]`. A row drawn inside a `display: contents` slot is a grandchild in the DOM, so the selector names the slot, as the Content tab's `[part="row-slot"] > [part="row"]` does.
- The Style tab adds two row states of its own: `data-warning="true"` colours the label `--jx-warning` when a set value's `$show` condition fails, and `data-span="2"` spans both columns of the Size section's grid.

### 4.2 Provenance Chip

Every field label carries one provenance chip (`studio.md` §6.7), drawn in the row's `[part="row-label"]` before its name. `packages/studio/src/panels/provenance.ts` owns the words: which state a value is in, what the chip reads (`provenanceText`), what its tooltip says (`provenanceTitle`), and how a section tallies its rows (`countProvenance`, `provenanceSummaryText`, `provenanceMarks`). The Style tab, the Content tab and the SEO dialog draw the chip from those words, each in its own document. The Page panel draws only its `set` state, titled "Clear" and the field's name.

```json
{
  "tagName": "span",
  "attributes": { "part": "chip-slot", "role": "none" },
  "style": { "display": "contents" },
  "$switch": { "$ref": "$map/item/chip" },
  "cases": {
    "button": {
      "tagName": "button",
      "attributes": {
        "part": "chip",
        "type": "button",
        "data-state": "${$map.item.chipState}",
        "title": "${$map.item.chipTitle}"
      },
      "textContent": "${$map.item.chipText}"
    },
    "text": {
      "tagName": "span",
      "attributes": {
        "part": "chip",
        "data-state": "${$map.item.chipState}",
        "title": "${$map.item.chipTitle}"
      },
      "textContent": "${$map.item.chipText}"
    }
  }
}
```

**CSS:**

```css
[part="chip-slot"] > [part="chip"] {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  font-size: var(--jx-text-xs);
  /* and a button reset: margin, padding, border and background none; colour and font inherit */
}
[part="chip-slot"] > button[part="chip"] {
  cursor: pointer;
}
[part="chip-slot"] > button[part="chip"]:focus-visible {
  outline: var(--jx-focus-ring);
  outline-offset: 1px;
}
[part="chip-slot"] > [part="chip"][data-state="set"] {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--jx-accent);
}
[part="chip-slot"] > button[part="chip"][data-state="set"]:hover {
  background: var(--jx-danger);
}
[part="chip-slot"] > [part="chip"][data-state="inherited"],
[part="chip-slot"] > [part="chip"][data-state="bound"],
[part="chip-slot"] > [part="chip"][data-state="mixed"] {
  max-width: 16ch;
  overflow: hidden;
  padding: 0 var(--jx-space-2);
  border: 1px solid currentcolor;
  border-radius: var(--jx-radius-sm);
  line-height: 14px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
[part="chip-slot"] > [part="chip"][data-state="inherited"] {
  color: var(--jx-warning);
}
[part="chip-slot"] > [part="chip"][data-state="bound"] {
  color: var(--jx-handler);
}
[part="chip-slot"] > [part="chip"][data-state="mixed"] {
  color: var(--jx-fg-muted);
}
[part="dots"] {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
[part="dot"] {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--jx-fg-muted);
  /* and the same button reset as the chip, border none included */
}
[part="dot"][data-state="set"] {
  background: var(--jx-accent);
}
[part="dot"][data-state="inherited"] {
  background: var(--jx-warning);
}
[part="dot"][data-state="bound"] {
  background: var(--jx-handler);
}
@media (forced-colors: active) {
  [part="chip-slot"] > [part="chip"][data-state="set"],
  [part="dot"] {
    border: 1px solid CanvasText;
  }
}
```

- The chip is `[part="chip"]` in a `[part="chip-slot"]`, and carries its state in `data-state`: `set`, `inherited`, `bound` or `mixed`. `default` draws no chip: the document never makes the node, so absence is the ghost state.
- It is a `button` when it acts (clear, jump to the donor, open the source), and the surface's `onclick` calls its host function with the row's key. Otherwise it is inert: a `span`, or the kit's `jx-dot` for a bare disc, as the SEO dialog draws its set chip.
- A collapsible section's heading (the Style and Content tabs') draws the tally as `[part="dots"]` in the accordion item's `heading` slot: one inert 7px `[part="dot"]` per state present in the section, titled with `provenanceSummaryText`'s sentence ("3 set here · 2 inherited"), and hidden when nothing is. The Style tab draws its `set` mark instead as a `button[part="dot"]` in the `actions` slot, which clears the section. The Content tab's stays inert with the rest, because a click on the heading already toggles it.
- In forced colours the set disc and every heading dot keep a 1px `CanvasText` border, because their whole meaning is their fill.

**The accent disc is the chip's "set here" state, not a separate affordance.** A field label carries exactly one chip, in five states (`studio.md` §6.7): accent for set-here and clickable to clear; amber for inherited, **naming the donor** and clickable to jump there; violet for bound, naming the signal; neutral for mixed, counting the selected elements that disagree; and nothing at all for default, because absence is the ghost state and an explicit "not set" badge on every unset row is noise on the majority of rows.

Three rules follow, and they are what stop the chip becoming decoration:

- **An inherited chip that does not name its donor is a bug.** "Inherited" alone is what an input placeholder already said, and a placeholder is visually identical to the CSS initial value.
- **A collapsed section header carries the same states as a tally**, which is why there is no separate "show only the properties that are set" toggle.
- **Where a value differs across a multiple selection the chip reads Mixed**, and the row must not offer a plain clear affordance as though the selection agreed.

### 4.3 Input Components

> **Status: Implemented.** Every row is drawn by the surfaces: the colour field and the field-plus-menu hybrid in `packages/studio/src/surfaces/style-panel.json` and `properties-panel.json`, and the multiline text field in `properties-panel.json`, `logic-panel.json`, `panel-signals.json`, `schema-form.json`, `settings-head.json`, `git-panel.json` and `dialog.json`, among others.

The catalogue is `ui.md` §5; this is which of it answers which question in a form row. Every row is a kit element or a composition of kit elements. The mapping from the Spectrum-era table was not a rename: its hybrid row had no kit counterpart and is composed instead, and its multi-line row, a styled native `textarea`, is the kit text field's `multiline` branch.

| Component                          | When to Use                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `jx-textfield`                     | Free-text string values                                                                                                               |
| `jx-number-field`                  | Numeric values with optional min/max/step                                                                                             |
| `jx-select`                        | Fixed option sets (enums)                                                                                                             |
| `jx-checkbox`                      | Boolean toggles                                                                                                                       |
| `jx-switch`                        | On/off feature toggles                                                                                                                |
| `jx-action-group` (toggle buttons) | Small mutually-exclusive mode sets in bar chrome (e.g. the Auto/Light/Dark color-scheme preview)                                      |
| `jx-color-field`                   | A colour, with its area, its sliders and the project's named swatches (`ui.md` §5.6)                                                  |
| a field beside a `jx-menu` trigger | Hybrid: fixed options with a styled preview and a free-text fallback                                                                  |
| `jx-textfield` with `multiline`    | Multi-line text. Code, JSON and expressions add `mono`; `rows` sets the height, and with `grows` the text sets it, never below `rows` |

The hybrid row is the one worth reading twice. It was `jx-value-selector`, a `LitElement` over `sp-picker`/`sp-textfield` that snapped to an option or accepted free text, and it is not a kit element — it is a field and a menu, composed by the two surfaces that wanted it. §6.2 records why that was a deletion rather than a port.

**One form row reaches past the kit.** A design token's value in Project Settings › CSS Variables is a `jx-textfield` with a native colour well beside it (`surfaces/settings-css-vars.json`), not a `jx-color-field`. A token's value is typed CSS and may be any colour the cascade accepts: an alias `var()`, an `hsl()`, a `color-mix()` or a keyword. `jx-color-field` commits only a typed hex, `rgb()` or `oklch()` it can decompose (`ui.md` §5.6). The text field holds the value, and the well is a quick pick that writes an opaque hex.

**The table is for form rows.** A field that is part of another control belongs to its surface: a listbox overlay's filter (the command palette, the slash menu, the formula palette), a tree row's inline rename, a data grid's cell editor and a file picker are native controls. So is the Assistant's composer (`surfaces/ai-chat.json`), a `textarea` because it needs a height ceiling the kit field has no token for.

### 4.4 Debounce Pattern

> **Status: Implemented.** `packages/studio/src/ui/timing.ts` (`INPUT_DEBOUNCE`, `CODE_DEBOUNCE`), `src/ui/field-input.ts` (the draft layer, `fieldCommits`), `src/store.ts` (`debouncedStyleCommit`); `packages/studio/tests/timing.test.ts`, `tests/field-input.test.ts`.

**A text field that writes as it is typed writes twice.** Each keystroke re-arms that field's timer, and the value is written when typing pauses, so the canvas follows the typing. `change` (leaving the field, Enter, its clear button) cancels the pending write and writes at once, so nothing waits on a timer the reader has left. A write per keystroke is the defect this prevents: each one is a transaction, a canvas patch and an undo entry (§9.1, §9.2).

**The delay is an intent, named once in `packages/studio/src/ui/timing.ts`.** No surface declares its own number, and `packages/studio/tests/timing.test.ts` refuses one.

| Intent | Constant         | Delay | For                                                                                                                 |
| ------ | ---------------- | ----- | ------------------------------------------------------------------------------------------------------------------- |
| Text   | `INPUT_DEBOUNCE` | 400ms | prose, attribute and style values (a class name included), a `${…}` template, a media path, a table cell            |
| Code   | `CODE_DEBOUNCE`  | 500ms | text that is parsed or is source: JSON, a `$compute` expression, a function or handler body, a script or style body |

Code waits longer because half-typed code is usually invalid, and writing it spends a parse on a state the reader is about to leave.

**A field that does not write as it is typed writes on `change` alone**, with no timer. A field whose half-typed value means nothing must be one (a rename, a key, an event name, a URL); elsewhere it is the surface's call, and the Data panel's text rows and Project Settings rows make it.

**Where the text lives meanwhile.** A kit field holds its own text, and a binding skips a write equal to what the element holds, so a pause write never resets the field. The Content tab also keeps half-typed text in the draft layer (`src/ui/field-input.ts`), keyed to the node (`studio.md` §6.1), and clears it on the `change` write; it changes where the text is held, not when it is written. A custom attribute's name and value cells are one write, so `change` in either re-arms the pause and the pair lands together.

A document binds both events, and the module side keeps one timer per field key:

```json
{
  "tagName": "jx-textfield",
  "$props": { "value": { "$ref": "$map/item/value" } },
  "oninput": {
    "$prototype": "Function",
    "body": [
      {
        "operator": "call",
        "target": { "$ref": "#/state/edit" },
        "value": [{ "$ref": "$map/item/key" }, { "$ref": "event#/target/value" }]
      }
    ]
  },
  "onchange": {
    "$prototype": "Function",
    "body": [
      {
        "operator": "call",
        "target": { "$ref": "#/state/commit" },
        "value": [{ "$ref": "$map/item/key" }, { "$ref": "event#/target/value" }]
      }
    ]
  }
}
```

```typescript
const typing = fieldCommits();
const actions = {
  edit: (key: string, value: string) => typing.edit(key, value, (v) => write(key, v)),
  commit: (key: string, value: string) => typing.commit(key, value, (v) => write(key, v)),
};
```

**Not form writes.** Other delays pace other things and keep their own names beside the code they pace: the canvas caret's typing-pause commit (§8.3), a Monaco buffer's commit (`studio.md` §4.2, §16.3), an expression's live value on the canvas, a preview publish, and the collaboration mirror.

### 4.5 Event Conventions

| Event      | Meaning                                                     | Timing                                                                                                           |
| ---------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `oninput`  | The text is changing (a keystroke)                          | The pause of §4.4, or no write when the field only feeds a local draft: a filter, an add form, a dialog's answer |
| `onchange` | The value is settled: blur, Enter, a pick, the clear button | Immediate; cancels a pending `oninput` write                                                                     |

A picker (`jx-select`, a menu) binds `onchange` only. A text field (`jx-textfield`, single-line or `multiline`) binds both, or `onchange` alone when it does not write as it is typed (§4.4).

### 4.6 A Row Wraps; It Never Overflows

Every form in the Inspector, and every row in any dock, renders at a width the author chooses: the docks differ widely in size, and the Navigator can be dragged down to 160px. A field that leaves the panel is not a cosmetic problem: the control is unreachable, and the author's only recourse is to widen a dock they may not have room to widen.

- **A row is a wrapping flex row**, and the wrap threshold is a `flex-basis`, never a fixed width. The same markup is then one line where there is room and a stack where there is not, without a second template or a media query.
- **`min-width: 0` on every flex child in the chain.** A flex item refuses to shrink below its min-content by default, and a field with a `size` and a placeholder has a min-content width of its own before it starts negotiating — one operand row of a mode picker, a type picker and a field therefore demands ~360px in a 280px dock and simply overflows. This one declaration is the difference. It mattered most when a Spectrum field was 192px wide by token (`--spectrum-field-width`) whatever the dock; the kit's fields size to their container, so the rule is now a guard rather than a daily fight.
- **A row's leading icon belongs to its text.** When a row opens with an icon or icon button that labels the text beside it (Source Control's Refresh beside the sync status, the branch icon beside the branch name), put the two in one group with `min-width: 0` and let the row wrap between that group and the control that answers it. Wrapping then moves a whole control to a line of its own; it never leaves the icon alone on a line above its text. When the trailing control should fill a line once it wraps, give the group a large grow ratio against it (`flex: 999 1 auto` on the group, `flex: 1 1 auto` on the control) instead of a fixed or percentage width.
- **A `flex` shorthand belongs in a row.** `[part="row"]` (§4.1) is `flex-direction: column`, so `flex: 1` on one of its children is permission to grow TALL, not wide — which is how a text field came to render 128px high beside a picker in the Logic tab. A child of a `[part="row"]` is already full width through the row's `align-items: stretch`; spend a basis only inside a container that is genuinely a row.
- **Long values ellipsize or wrap.** A `$ref` path, a formula and a component name are all author-supplied and unbounded; none of them may set the width of the form that contains them. A labelled button's nowrap label is a floor too: a surface whose buttons can meet a narrow dock lets their labels wrap, and a tab strip that must not scroll gives its tabs `min-width: 0` so their labels ellipsize.

The rule is checkable without a browser — assert the structure that produces the layout, not computed pixels, which happy-dom does not lay out — but the judgement is not. A change here is looked at in a real browser at the narrowest dock the app allows and at a wide one.

---

## 5. Accordion Sections

### 5.1 Structure

Use the kit's `jx-accordion` for collapsible sections in all panels (`ui.md` §5.4).

```json
{
  "tagName": "jx-accordion",
  "multiple": true,
  "children": [
    {
      "tagName": "jx-accordion-item",
      "label": "Section Title",
      "children": ["…"]
    }
  ]
}
```

### 5.2 Styling

A section's look is the kit's, and a surface adjusts it from its own `style` block, keyed on `part`. `jx-accordion` draws one 1px `--jx-border` hairline between visible sections and none above the first (`ui.md` §5.4), as the `border-block-start` of each later section, and no Studio panel removes it. `jx-accordion-item` draws its header and its body at `--jx-text-md`. A panel whose own text runs a step smaller re-sizes its sections from its own block: the Signals panel re-declares `--jx-text-md` as `--jx-text-sm` on its `[part="category"]` sections, header and body alike, and the document header sets only its Raw head tags' `[part="summary"]` to `--jx-text-sm`.

A surface's rule is a descendant selector under the surface's own scope, so a rule keyed on one of the item's part names (`heading`, `details`, `summary`, `marker`, `marker-icon`, `label`, `actions`, `body`) reaches that part of every section the surface draws. The document header's rule means to. A surface part that shares one of those names restyles the headers beside it whether it means to or not, which is why the Signals panel qualifies its entry preview's rules with the preview's own tag, `span[part="summary"]`.

### 5.3 State Tracking

A section's open state belongs to Studio's session: never to the document, never to the element. Every `jx-accordion-item` a surface draws binds `open` to a value its projection supplies. It hands the element's re-announced `toggle` (`ui.md` §5.4), whose `detail` is the new open state, to a host setter. The setter takes that state, with the section's key where one setter serves several sections:

```json
{
  "tagName": "jx-accordion-item",
  "attributes": { "part": "section", "data-section": "${$map.item.key}" },
  "$props": { "label": { "$ref": "$map/item/label" }, "open": { "$ref": "$map/item/open" } },
  "ontoggle": {
    "$prototype": "Function",
    "body": [
      {
        "operator": "call",
        "target": { "$ref": "#/state/setSection" },
        "value": [{ "$ref": "$map/item/key" }, { "$ref": "event#/detail" }]
      }
    ]
  }
}
```

**The setter writes a state; it never flips one.** A flip means something only against whatever state the section happened to be in. A section that opens itself when it has something in it (a Style tab section with a value set, an attribute section with an attribute set) makes the same flip an open on one document and a close on the next. That is why `inspector.setSection` takes `{ section, open }` and replaced `inspector.toggleSection`, and why no surface names a section setter `toggle…`. A command that opens or closes a section calls the setter the accordion calls, so the two cannot disagree about what open means.

The setter writes to the store for what the section describes:

| Sections                                                       | Store                                                                              | Scope                                                                                                                                  |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Inspector, Style tab                                           | `tab.session.ui.styleSections`                                                     | per tab                                                                                                                                |
| Inspector, Content and Logic tabs, and the Layout Element card | `tab.session.ui.inspectorSections`, the key space `inspector.setSection` addresses | per tab                                                                                                                                |
| Navigator, Data panel categories                               | `tab.session.ui.dataCategories`                                                    | per tab                                                                                                                                |
| Navigator, Insert palette                                      | `view.elementsCollapsed` (`src/view.ts`)                                           | per window, because it lists what can be inserted rather than a document's own entries, under the same section keys for every document |

A section over a document keeps its state on that document's tab: a document gets its own sections back when it is focused again, and closing the tab discards them. Opening a section is not an edit. So the state is never written to the document, never dirties the tab, never enters its history and never reaches a collaborator. Nor is it held in a module-level variable, which outlives the tab it describes and is shared by every document, or on the object a projection is built from, which the next paint replaces. A missing key is the surface's own default, and only the surface knows it. The Style tab opens a section that has a value until the reader closes it (`autoOpenSections` tells "never decided" from "closed" by `undefined` against `false`). The Content tab opens an attribute section whose attribute is set, and Usage never opens itself. A transient dialog's disclosure (the dynamic tag dialog's Advanced section) is the dialog's own and has no session to belong to.

`inspector.setSection` addresses the fixed sections the Content and Logic tabs draw (`INSPECTOR_SECTION_KEYS`) and any section already recorded for the tab. `packages/studio/tests/section-open-state.test.ts` holds every `jx-accordion-item` in `src/surfaces/*.json` to the binding above.

---

## 6. Component Inventory

### 6.1 The Element Set

> **Status: Implemented.** One element family: the Jx UI kit, catalogued in `ui.md` §5.

Studio's chrome is drawn by `@jxsuite/ui` and nothing else. `registerKit()` (`src/ui/kit.ts`) defines every element from the component documents the bundle carries and adopts the kit's theme, once, with no network — and there is no second registry beside it.

This section used to be an INVENTORY: the 62 rows of `src/ui/spectrum.ts`, grouped by kind, with the note that it "shrinks as each surface moves". It reached zero. The file, the 36 `@spectrum-web-components` dependency entries behind it (50 resolved, and `colorjs.io`, `@lit-labs/virtualizer` and `lit` itself came out with them), the brand fragment that held the two families to one palette and `styles/spectrum.css` are all deleted, and the shipped `studio.js` fell 4140570 → 2640946 bytes with them, a third of the bundle.

**What replaced the inventory is a ban, and that is the deliberate part.** A list of what is in use is only ever true on the day it is written — this one claimed 58 `sp-icon-*` components when the registry held 16. Three rules answer instead, each mechanical:

- `scripts/check-styles.ts` fails on an `sp-` tag or a `--spectrum-*` token anywhere in the package, with an allow-list that is empty on purpose. Neither name fails loudly on its own: an `sp-` tag parses as an `HTMLUnknownElement` that paints nothing and swallows every event, and a `--spectrum-*` read silently takes its hex fallback and stops following the theme.
- `.oxlintrc.json` refuses the module specifier, which is the door the family would come back through — one package reinstalled for one control brings the rest in as its own dependencies.
- `scripts/check-icons.ts` fails on a `"tagName": "jx-*"` in a surface document that `KIT_TAGS` does not contain, which is the same silent-empty-box failure asked of the substrate that exists.

### 6.2 Custom Components

> **Status: Implemented.** **Studio owns no custom elements.** Every element the chrome uses is a kit element — a Jx custom element in light DOM with `part` attributes as its only style hooks (`ui.md` §3.2) — and a surface is a document, not a class. `static styles` stays unused in Studio for the reason it always was: the design system is one cascade — now the kit's layer, with Studio's own unlayered rules above it.

Studio defines zero custom elements. There is no `LitElement` subclass and no `customElements.define()` call anywhere in `packages/studio/src`, no decorators anywhere in the package, and `lit` itself is no longer a dependency — only `lit-html`, for the handful of imperative render roots §9.3 names. The assertion that used to hold this line was `tests/spectrum-registry.test.ts`, checking that the Spectrum manifest carried no `jx-` tag; the manifest is gone, and what holds it now is `scripts/check-surface-purity.ts` (a kit tag may not appear in a lit template) together with the typecheck having no `LitElement` to extend.

Two `LitElement`s used to live here and each was deleted rather than ported, because in both cases the class was the thing standing in for an element the kit did not have yet:

- `jx-color-popover` (`src/ui/color-selector.ts`) — a colour area, its sliders and its swatches, kept in sync by hand. `ui.md` §5.6 landed the family, so the Inspector's Style and Content tabs each draw a `jx-color-field` in their own document. What survives in that module is `colorTokens()`, a projection of the colours the project has named, which is a question about the document rather than a control.
- `jx-value-selector` (`src/ui/value-selector.ts`) — a dual-mode picker/combobox that snapped to an option or accepted free text. Both callers were converted away from it before it was deleted: the Style tab's unit row is `style-panel.json`'s `group` widget (a field beside a button that opens the kit menu), and the Logic tab's event name is the kit's menu plus the prompt dialog Studio already has. No template wrote the tag by the time it was deleted.

A surface's local state does not earn a class. It belongs to the module that renders the surface, and the surface itself is a document; a class earns its keep only when a genuinely new ELEMENT is needed, and a new element belongs in the kit (`ui.md` §5), not here.

---

## 7. Spacing System

Studio's spacing is the kit's space scale: `--jx-space-1` to `--jx-space-7`, 2, 4, 8, 12, 16, 24 and 32px (`ui.md` §4.3). Studio declares no spacing token of its own, and no density re-declares the scale, so every value below holds at every density.

**A step is written as its token.** A new gap, padding or margin that lands on a step spells it `var(--jx-space-3)`, not `8px`; an existing literal equal to a step draws the same value and is not an error. **A value between two steps stays a literal, and the scale does not grow to meet it.** 6px is the one such value Studio uses as rhythm: the gap between the items of an inline run and the block padding of a dock header. 10px pads a few cards and pills, and 1px, 3px and 5px correct for a border or centre a glyph inside a chip; each belongs to the element it corrects. Spacing is not policed: `packages/studio/scripts/check-styles.ts` nudges a font size or a radius toward its token and leaves gaps, padding and margins alone on purpose, because the scale is coarse and a dense editor draws structural pixels.

**A kit element's own spacing is the kit's.** A toolbar's gap, an action group's gap and an accordion item's body padding are drawn by the element (`ui.md` §5). A surface adds to them in its own `style` block and does not restate them.

| Context      | Step                                                  | Where                                                                                                      |
| ------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Form row     | `--jx-space-1` (2px)                                  | Between a row's label and its control, and above and below each row (§4.1)                                 |
| Row label    | `--jx-space-2` (4px)                                  | Between the provenance chip and the row's name (§4.1, §4.2)                                                |
| Child indent | `--jx-space-5` (16px)                                 | A nested row's inline start (§4.1)                                                                         |
| Section body | `--jx-space-2` (4px)                                  | Inside a section, which `jx-accordion-item` pads itself (§5.1)                                             |
| Strip        | `--jx-space-2` block, `--jx-space-3` inline (4px 8px) | A toolbar or filter bar above a panel's list                                                               |
| Panel body   | `--jx-space-2` or `--jx-space-3` (4px or 8px)         | A panel body that pads at all; a list whose rows pad themselves does not                                   |
| Dock header  | 6px block, `--jx-space-3` inline                      | The Navigator's and the Inspector's header rows                                                            |
| Inline run   | 6px                                                   | Between the items of a run: the shell toolbar, a section band's icon and title, a field and its Add button |
| Canvas       | `--jx-space-6` (24px)                                 | Between the canvas's artboards                                                                             |

---

## 8. Interactive Patterns

### 8.1 Selection

> **Status: Implemented.** Selection as a list, the anchor and the primary, Shift-range and Ctrl/Cmd toggle, one transaction per batch, and the highlight boxes below ship (`packages/studio/src/tabs/selection.ts`, `src/canvas/iframe-host.ts`, `src/canvas/iframe-overlay.ts`, `styles/canvas.css`).

A canvas click does two things at once: it places the text caret at the clicked character and selects that block. There is no separate gesture for "select" versus "edit".

- Canvas click resolves the target through its stamped `data-jx-path`
- Selection path format: `["children", 0, "children", 2]`
- Selection highlight: a 2px solid `--accent` border around the primary. A stylebook specimen and a layout element also carry a label just above the box's top edge (`.overlay-label`) naming the tag or the layout file
- Co-selection highlight: a 1px solid `--accent` border around each other member of a multi-selection. A selection of one draws none
- Hover highlight: a 1px dashed `--accent-50` border, never drawn over the primary
- A block may also be selected WITHOUT a caret (from the layers panel, or by a structural edit moving the selection); surfaces that act on a text range must handle that state

**A highlight is a box on the host's overlay layer, never a style on the author's element.** The frame is the document and the host does not reach into it, so each box is a positioned element over the iframe, placed from the rect the frame measures and posts back (`src/canvas/iframe-overlay.ts`, `styles/canvas.css`). The boxes draw borders, which Studio's `box-sizing: border-box` keeps inside the node's rect, so a node flush with the frame's edge is not clipped by the layer's `overflow: hidden`. The three differ in width or line style, not in colour alone, so they stay apart for a reader who cannot tell the colours apart, and in forced colours, where every border takes one system colour: the primary is thick and solid, a co-selected member thin and solid, and hover dashed. A collaborator's selection is the one box drawn differently: a 1.5px outline in that peer's colour, offset 1px outside the rect and tagged with their name, so it rings the local boxes rather than covering them.

**Selection is a list.** `session.selection` is a `JxPath[]`; `[]` means nothing is selected and the root path is `[[]]`. The first entry is the range anchor, the last is the **primary**, and every surface that addresses one node resolves it through a single shared function so that a one-element selection is indistinguishable from the single-path field it replaced.

- **Shift extends from the anchor; Ctrl/Cmd accumulates.** A range is authored in the **Outline**, because a list of rows is where "everything between these two" has an unambiguous meaning. Accumulate works wherever an element can be clicked — the Outline and the **canvas** both toggle a node into the set. A marquee is a third gesture and is deliberately absent: a half-built marquee in the canvas hit test is worse than none.
- **A command that cannot express itself over several targets stays single-target and says so.** "Move six nodes up one slot" has no answer when they are not siblings; those verbs act on the primary rather than guessing.
- **A structural command over a selection is one transaction**, so the batch is one undo step, and it must not be able to leave the document partly mutated and unrecorded — an edit the author can see but cannot undo or save is worse than a refused edit.

### 8.2 Drag and Drop

> **Status: Implemented.** Every drag-and-drop source Studio has is tabled under Moving without dragging with its route without one.

Uses `@atlaskit/pragmatic-drag-and-drop` for layer reordering, canvas element manipulation, statement reorder in the logic editor, Files-tree moves, the tab strip (reorder, and a move between panes) and the pane grid's right-edge drop zone (creating a second pane). A data grid's column drag is Tabulator's own (`movableColumns`), not a pragmatic source.

- **Drag indicator**: `data-dragging` on the row, chip or card being carried (opacity 0.4). It is an attribute and never an element prop (`ui.md` §5.5), styled by the element or surface (`jx-tree-item`, `surfaces/tab-strip.json`, `surfaces/statements.json`) and set only while a drag is live, by the island itself or from the flow's own drag state
- **Drop target**: `data-drop` on what a drop lands in or beside (a tree row's accent wash and dashed outline, a tab chip's inset accent edge, a statement card's accent border above or below)
- **Drop line**: the 2px accent bar between elements on the canvas
- On the CANVAS, a drag may be initiated only from the block action bar's drag handle. Pressing and dragging within text selects text — the canvas is a writing surface first

#### Moving without dragging (WCAG 2.2 SC 2.5.7)

> **Status: Implemented.**

**Every move a drag performs is also reachable without one.** SC 2.5.7 asks that any function operated by a dragging movement have a single-pointer alternative, and the alternative for moving a node is the pair the editor already had: **cut** the node, select the destination, **paste**. Both are commands that run through the same document mutation the drag does, and both report through `notify`, so a screen-reader user is told the move happened. Cut has a chord, an element-menu row and a palette row; Paste has a chord and a palette row (`edit.paste` declares no menu, because its level is `document`, which the element menu does not admit).

Deliberately **not** an APG keyboard-drag mode. Building a grab/move/drop state machine would add a mode with its own keys, its own escape semantics and its own announcements — a second way to do something the editor can already do, and one more thing to keep correct. The cheaper answer is to say plainly that cut and paste ARE the alternative, and to make sure they announce.

| Drag source                                        | Route without a drag                                                                                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An Outline row or canvas block, anywhere           | Cut, then Paste                                                                                                                                                                 |
| An Outline row or canvas block, among its siblings | Move Up / Move Down on the block bar and the Outline row, and Move Into Previous / Move Out of Parent on the row (the block bar's buttons claim no chord, so each is one click) |
| An Insert card                                     | A click inserts at the selection                                                                                                                                                |
| A Files-tree row onto a folder                     | Cut, then Paste on the row's menu, or `⌘X` then `⌘V` on a focused row                                                                                                           |
| A tab along its strip                              | Move Tab Left / Move Tab Right (`⌘⇧PgUp` / `⌘⇧PgDn`)                                                                                                                            |
| A tab onto the other pane or the grid's edge       | Split Right, Open to the Side                                                                                                                                                   |
| A statement card                                   | Move up / Move down on the card                                                                                                                                                 |
| A grid column header                               | Move left / right beside the column in the View panel's Columns list                                                                                                            |
| A desktop file onto a folder                       | Upload Files… on the folder's menu                                                                                                                                              |
| A desktop file onto the canvas                     | Upload on the image's media field in the Inspector, which adds the file and assigns it, on a selected image or one inserted from Insert                                         |

Each route reports through `notify`, the move verbs under one key per surface (`tab-move`, `statement-move`, `grid-column-move`) so a run of moves replaces its toast, and a paste exactly as the drag-move it stands for. A Files-tree cut moves nothing until the paste, fades its row, is forgotten on Escape, a second cut, or a rename, conversion, delete or move of the entry, and is offered as a paste only where a drop would be accepted. The tree answers the chords itself because `studio.md` §13.3's `dock` scope spans every dock.

**Moving a tab between panes has two non-drag equivalents.** **Split Right** (`pane.splitRight`, `⌘\`) moves the focused pane's active tab to a new pane at the grid's right edge — the keyboard form of dragging a tab onto that edge — and a file row's **Open to the Side** (`document.openToSide`) is the Files tree's own route to the same `receivingPane` a cross-pane drag resolves through.

#### External (OS) file drags

Files dragged in from the desktop are NOT pragmatic sources — they arrive as native `dragover`/ `drop` events and need their own handlers. Every such handler opens by testing `dataTransfer.types.includes("Files")`, so an in-app pragmatic drag falls straight through.

- `dropEffect` is `"copy"` (never `"move"` — the file stays where it was)
- A handler that accepts the drag MUST `preventDefault()` on `dragover`, or the browser shows the "not allowed" cursor and swallows the drop
- Directory rows reuse the tree's own drop highlight, which is `data-drop` on the `jx-tree-item` and `data-drop` on the `jx-tree` — attributes the ELEMENT styles and deliberately does not BIND, because a prop mirroring one would be a second writer that a repaint clears mid-drag (`ui.md` §5.5). Two classes stood here before the kit did, and a state a handler adds and forgets to take off is exactly the stale affordance a cancelled drag used to leave on screen
- Row handlers `stopPropagation()`, so a drop on a row never also fires the container's handler
- On the CANVAS exactly one affordance draws at a time: `.canvas-replace-target` (a solid accent box over the image the drop would replace) or the usual `.canvas-drop-indicator` (where a new element would be inserted). They answer different questions; both at once would be ambiguous
- A drop inside the canvas is `preventDefault()`ed in the capture phase before the contenteditable root sees it, so the browser never inserts its own `blob:` image alongside the real mutation

### 8.3 The Canvas Caret

> **Status: Implemented.** The single `contenteditable` root, the caret landing at the click, `contenteditable="false"` component islands, `data-jx-active-block` and `beforeinput`-only structural interception ship (`packages/studio/src/canvas/iframe-editable-root.ts`, `src/editor/inline-edit.ts`), and Escape at the editing host commits the caret's block, dismisses the caret and leaves that block selected (`src/canvas/iframe-inline-edit.ts` reports it, and `src/canvas/iframe-host.ts` selects it).

The canvas render container is a single `contenteditable`; individual blocks are not toggled in and out of it. A caret inside a block IS the edit — there is no session to enter, and no modal state.

- The caret lands where the author clicked, never at the end of the block
- A secondary press places no caret. A right-click outside the block being edited selects the element for its menu without starting an edit, and leaves any edit in progress; inside that block it keeps the browser's press, whose caret the native spelling and edit menu reads. A caret placed by the press activated the block, and the edit start ran ahead of the menu: the menu was held back by hundreds of milliseconds and the block stayed in edit mode after it closed
- Motion, selection and IME are the browser's; the studio intercepts only structural intent
- Component instances are `contenteditable="false"` islands the caret treats as atomic
- The active block carries `data-jx-active-block` for affordances (the empty-block slash hint)
- Blur does NOT end anything: the parent's toolbar takes focus on every click, and the caret must survive that
- Escape dismisses the caret and leaves its block selected, the state §8.1 calls selected without a caret; text is committed, not discarded. Three owners come first: an open slash menu, which Escape closes while the caret stays; an IME composition, whose Escape is the input method's; and a prop-bound session, where Escape is a real cancel that restores the prop's text (`studio.md` §8.2.6).

### 8.4 Menus

> **Status: Implemented.** Every menu in Studio is a `jx-menu` — a native `popover` panel, its rows `jx-menu-item`s and its submenus child menus in the same hierarchy (`ui.md` §5.1, §6). The **element context menu is the first surface built this way**: `src/surfaces/menu.json` is the document, `src/surfaces/menu.ts` the adapter that projects a placement's records into rows and mounts the document into a `getLayerSlot("popover", "context")` slot, so the region is `overlay.menu:context` and `layers.ts` remains the only overlay API. The kit owns the keyboard contract, light dismissal and Escape through the platform's popover; the adapter owns nothing but the projection, the origin and what runs on `select`, and binds no document listener but one record of which pointers are held: **a menu asked for while a button is down is shown when it is released.** A right-click on Linux and macOS fires `contextmenu` on the press, and the HTML light-dismiss algorithm hides every `auto` popover on the `pointerup` that follows it outside the panel, before any listener can cancel it; Chromium 156 exempts a secondary button and the Chromium in Electron 43 does not, so in the desktop app every right-click menu outside the canvas flashed and closed. Waiting for the release is Windows' own timing, where `contextmenu` fires on it. A right-click on the canvas needs no wait, because its release lands in the iframe's document. The panel is placed by explicit viewport coordinates and clamped after a frame until CSS anchor positioning lands. The **Command Bar's ⚙ Settings menu is the second**, through the same surface: its rows are the projection `panels/settings-menu.ts` builds, a row that takes a `section` argument carries its sections as `children`, and the surface renders them as a child `jx-menu` in the row's `submenu` slot — so a parent row runs its own command and owns a submenu because the element works that way, not because this file hand-rolls a second popover around it. The scope is reactive: a section registering while the menu is up reaches it through `setRows()`, and the keyed rows keep their nodes and the caret. The menu hangs below the gear, right-aligned to it, and grows downward; the window's floor is the one every submenu keeps above. The **Files tree's per-row menu is the third**, and it is what settles the mixed case: the tree's own verbs — Open, New File…, Upload Files…, Rename…, Delete — are rows with a `run` of their own, and the declared `context/file` records sit between them, so one list carries both without a second answer to "what can this row do". The hand-written clamp went with the `sp-popover` it replaces: a `ref` that measured the panel a frame after it opened and pushed it back inside the viewport, which the kit now does for every menu. The **tab strip's two are the last to arrive**: the overflow list and the `context/tab` menu, each a projection this strip hands over rather than a panel it draws, which is why the strip's own chrome being a document (§9.3) never made its menus one — a list of commands is a surface of its own rather than part of the strip. Two things went with them that the kit already owned: the clamp, again, and the `Math.min(clientX, innerWidth - 4)` guess that stood in for it; and the `context/tab` menu's stated boolean, which had to be a sentence in a row's description line because `sp-menu` reassigned every item's role one frame after connect whenever the menu declared no `selects`, and `selects` would have made all six rows checkboxes. `jx-menu-item` derives `role` and `aria-checked` from `checked`, so a row that names a state is a real `menuitemcheckbox` and the five that name none stay plain. That was the last one, and there is no lit popover left in the package: `surfaces/menu.ts` is the one way a menu opens. Nothing below about triggers, placements, the chord, or the submenu rule changes with the element.

Rendered as a `jx-menu` in a popover layer slot, opened through `openMenu()` (§8.7). There are two triggers, and they are different contracts:

- **Right-click**, in the canvas or on a row. The menu appears at the pointer (`origin`) and is clamped into the viewport.
- **A menu button** — a control that opens a menu instead of running a command. It carries `aria-haspopup="menu"` and a live `aria-expanded`, and it prints no chord of its own, because the chords belong to the rows. The Command Bar's ⚙ **Settings** is the worked example. A caller that names the `opener` and no coordinates gets the menu hung below it by the platform's anchor positioning (ui.md §5.1), with the opener's box as the fallback coordinates; a caller that names an `origin` or a `place` meant that position, and a `floor` keeps the stack on its coordinates.

**A menu's rows come from a placement** (§12.1), never from an array beside the trigger (§12.5). Dividers fall where the record's `group` changes — or, where a placement admits two levels, where the **level** changes, which is the same boundary the Navigator rail draws between its own groups.

**A menu that picks one of several draws radio rows.** Where the rows are exclusive answers to one question (the tab strip's hidden tabs, a Value source or Event name picker, a jump bar segment's siblings, a Style row's keyword or unit list), each row is `radio` as well as `checked`, so it is a `menuitemradio` and the answer in force is ticked (`ui.md` §5.1). A row that states a fact of its own stays a checkbox: the tab menu's Set Draft, the selector list's declared rules.

#### Submenus

A row may own a submenu. It is a second popover, and the levels form a stack:

- One submenu open at a time. Opening another, or entering a sibling row, closes the first.
- `ArrowRight` opens and moves in; `ArrowLeft` closes and returns focus to the parent row.
- `Escape` closes **one level** — the submenu if one is open, the whole menu otherwise. `Tab` dismisses everything.
- **Outside-click dismissal is one handler for the whole stack.** Per-popover dismissal treats a click in the submenu as outside the root, and removing the root's node means the submenu row's own `click` never arrives — so following a section silently does nothing.
- A submenu row is named by the **argument value** it passes, not by a reworded command title. That is state, so it does not violate §12.3.

> **A parent row that owns a submenu still runs its own command.** This is a deliberate deviation from the WAI-ARIA APG menu pattern, which gives such a row no action of its own, and it is why these menus are hand-rolled: Spectrum's stock `slot="submenu"` enforces the APG reading outright — `Menu.handlePointerBasedSelection` bails on `hasSubmenu` so the parent emits no `change`, and `MenuItem.handleSubmenuChange` reports the **parent's** value to the outer menu, which would break the deep link as well. Nothing is unreachable: Enter runs the row, ArrowRight reaches every child, `aria-haspopup` announces the popup, and every child has a second door of its own. Recorded again in §14.

### 8.5 Slash Menu

Block insertion menu triggered by typing `/` at a block start or after whitespace. Positioned absolutely below the cursor. Filtered by typing after the slash.

### 8.6 Floating Action Bar

Fixed-position toolbar that follows the selected element:

- Shows element tag name, drag handle, and context actions
- ONE shape: the bar does not rearrange itself when the author starts typing. Controls that cannot act are disabled, not removed — a toolbar whose buttons move under the cursor is worse than one with a greyed button
- **A fact about the selection is drawn only where it is true.** The Bound pills, the row stepper and the case picker (`studio.md` §4.4) are not verbs that can or cannot act: each names something the selected block has, and a pill for a property that is not bound would name nothing. They are absent rather than disabled, and they stand after every verb, so nothing before them moves when they come and go
- **It steps aside when the author leaves the canvas.** A pointerdown in parent chrome outside the canvas hides the bar; a selection change or a pointerdown back in the canvas brings it back. The bar is `position: fixed` and clamped into the window, so a bar that outlived the author's attention sat over the pane context bar, the Inspector and the docks — chrome the author was reaching for. Hiding it never clears the SELECTION: the Inspector's whole job is editing what is selected
- Auto-hides when no selection
- Z-index: 100
- Shadow: standard elevation shadow

### 8.7 Dialogs and Overlay Layers

> **Status: Implemented.** The three flows — `showConfirmDialog`, `showSaveDiscardDialog` and `showPromptDialog` — are on the native substrate: one document, `src/surfaces/dialog.json`, over the kit's `jx-dialog`, mounted by `src/surfaces/dialog.ts` into the dialog layer and opened with `showModal()`, so the platform owns inertness, focus restoration and Escape, and the flows keep only their state machines (which answer resolves what, when a prompt's value is refused). A prompt's format choice is `jx-select part="choice"` (`ui.md` §5.1), and the projection it takes carries no `selected` at all: the flow names the chosen row's VALUE beside the list, once, and the element's sidecar keeps the control on it. The `selected` attribute it replaced was right up to the reader's first pick and wrong after it, because the pick sets the option's dirtiness flag and the attribute stops moving selectedness from that moment — and the `value` property binding beside it needed the caller to defer its write a microtask so the option it named would exist. Neither ordering is a caller's problem now. A choice's rows are its `options`; a `dividerBefore` on one of them still draws nothing, because a delimiter in that element belongs to a GROUP and carries a heading. **`openModal` is gone**, with `ModalOptions` and the hand-rolled Tab trap: every persistent modal is a `jx-dialog` surface document mounted into the modal layer (`surfaces/progress-modal.ts`, `surfaces/publish.ts`), so `showModal()` supplies modality, focus containment, focus restoration and Escape, and the helper was deleted when its last caller was converted rather than parked. **`showDialog` is gone**, with the slot helper under it — the `role`/`aria-modal` stamp, the accessible name scraped off a wrapper's `headline` after render, the deferred focus move, the focus restore and the Escape-to-`close` translation. Every line of that existed because a bespoke body is arbitrary markup rather than a dialog element, and the platform's `<dialog>` supplies all of it. Its last caller was Open Project's _New Window / This Window / Cancel_ question, which was never bespoke — a headline, a sentence and three answers is `surfaces/dialog.json` — so `editor/shortcuts.ts` calls `openDialogSurface` and the helper was deleted rather than parked (§12.5). A body genuinely richer than a sentence is an ISLAND: `message` still takes a lit template and the flow renders it into the document's `[part="island"]` (§9.4). **`renderPopover` is gone too**, and for the same reason `openModal` was: `surfaces/menu.ts` is the one way a popover opens, so when the tab strip's overflow list and `context/tab` menu became projections handed to it (§8.4) the helper had no caller left, and a lit popover kept alive for a menu that no longer wants one is a second answer to a settled question. Anchored panels are `getLayerSlot("popover", id)` plus a mounted document; the rAF-armed outside-click listener it carried is the platform's light dismissal now. The contract below stays as stated. `packages/studio/src/ui/layers.ts` keeps every export named below; its internals are native `<dialog>` and `popover` (`ui.md` §6). `isModalOpen()` reads `dialog[open]` in attribute form, because a test DOM never matches `:modal`.

Studio renders every transient surface into one of four fixed, full-viewport hosts declared by `overlayLayers()` in `packages/studio/src/shell/tree.ts` — `#layer-popover`, `#layer-modal`, `#layer-dialog` and `#layer-toast` — bound once at boot by `initLayers()`. A popover opened from a control inside an open `jx-dialog` is the one exception: `getLayerSlot("popover", id, { opener })` and `openPopoverSurface` mount it in that dialog's `[part="overlay-slot"]`, because a modal makes everything outside its own subtree inert (`ui.md` §6). Each host is `pointer-events: none`; individual slots re-enable pointer events, so the layers never swallow canvas input.

`packages/studio/src/ui/layers.ts` is the only sanctioned way to open one:

| Helper                  | Resolves                          | Use for                                          |
| ----------------------- | --------------------------------- | ------------------------------------------------ |
| `showConfirmDialog`     | `boolean`                         | Confirm / cancel, `destructive: true` for danger |
| `showSaveDiscardDialog` | `"save" \| "discard" \| "cancel"` | Unsaved-work decisions                           |
| `showPromptDialog`      | `string \| null` (trimmed)        | Single-value text entry                          |

**Native browser dialogs are not permitted.** `window.prompt()`, `window.confirm()`, and `window.alert()` are unstyled, untranslatable, block the entire renderer, and are unavailable in sandboxed contexts. The `no-alert` lint rule (oxlint `restriction` category, enabled repo-wide in `.oxlintrc.json`) enforces this; suppressing it requires justification in the change set.

`showPromptDialog(headline, opts)` is the replacement for `window.prompt()`:

- `value` pre-fills the field; `select` controls what is highlighted on focus — `"all"`, `"stem"` (everything before the last dot, so renaming a file keeps its extension), or `"none"`.
- `validate(value, chosen)` returns `""` for valid input, or a message. A non-empty message renders as the field's own error text (`jx-textfield`'s `[part="error"]`, §13.2), marks the field `invalid`, and blocks confirmation without closing the dialog. The default rejects blank input.
- `message` renders explanatory copy above the field; `placeholder` (a string, or a function read on every render), `confirmLabel`, and `cancelLabel` name the dialog's answers and are drawn by `jx-dialog`.
- Confirming resolves the **trimmed** value; cancel, close, and dismissal all resolve `null`.
- <kbd>Enter</kbd> in the field confirms. The field takes focus on open, once — re-renders triggered by validation must not steal the caret back.
- `choice` adds a picker ABOVE the field whose selection the dialog **owns** — its value reaches `validate` as the second argument, and picking a row re-runs it. Owning it is the point: `check` and the in-place re-render are private to the helper, so a caller-built control could change the selection but could never make the field's refusal catch up with it. The New File format picker is exactly that case — switching from Markdown to JSON changes whether the typed name is already taken, with no keystroke to notice.
  - `options` is a **function**, read on every render. A snapshot taken when the options object was built freezes a list the project may still be loading.
  - A pick always re-renders, unlike a keystroke, which re-renders only when the error string changed: a pick can alter the placeholder, the selected row and the composed value with the error text unchanged.
  - A pick REFRESHES an error already on screen and never mints the first one. A dialog that opens on a valid prefill must not paint a complaint under a field nobody has touched; the confirm still refuses, because it validates unconditionally.
  - The field stays in ONE position in every mode. A conditional branch builds a new element, re-fires the field ref, hits the focus latch and strands the caret mid-name.
  - The choice carries no focusing ref, and <kbd>Enter</kbd> stays bound to the field. This was a Spectrum constraint before it was a design one: `sp-picker` did not stop Enter propagating, so a wrapper-level handler would confirm the dialog out from under an open menu, and it did stop Escape, so an Escape closing the menu never reached the dialog. `jx-select` is a native `<select>`, whose popup the platform owns, and the rule survives because the reason under it does: a key that means something to an open list must not also mean something to the dialog behind it.

**Modal surfaces own the keyboard, and the element owns it now.** The layer stack used to: `showDialog` was a thin wrapper over one internal slot helper so that no lit body could ship without focus handling, and the three bullets below are what that helper did. Every one of them is the platform's on a `jx-dialog` opened with `showModal()` — inertness, focus containment, the initial focus and the restore — so the helper went with its last caller and none of it is reimplemented anywhere. The bullets are kept as the CONTRACT a modal surface must meet, not as a description of code.

- On open the surface moves focus into itself — the first enabled focusable in the body, else the dialog's own cancel button (the footer is drawn cancel → secondary → confirm, so the first button is the least destructive landing spot), else the dialog itself, so a body of static content (a progress spinner) still receives keys. A body that already claimed focus keeps it: `showPromptDialog`'s field, and a sheet with a section list claims the item for the section it OPENED on rather than the first one. Preferences opens on any of its four, and taking the platform's default left the ring on Appearance while `aria-current` and the selected fill were elsewhere — two rows reading as active at once, with the keyboard on the wrong one.
- On close the slot hands focus back to whatever held it before the surface opened.
- <kbd>Escape</kbd> arrives as the platform's `cancel` on the dialog element, and each flow's own handler decides what "dismissed" resolves to. Nothing translates a key into a synthetic event on the way, and no slot runs a keydown listener that a body's own keys have to get past.

**Nothing in Studio traps <kbd>Tab</kbd> any more.** The slot helper used to, for `openModal` alone, and the trap was deleted with it: a persistent modal is a `jx-dialog` surface opened with `showModal()`, and a modal `<dialog>` makes the rest of the page inert by itself — the containment is the platform's, not a light-DOM cycle's. `showDialog` never trapped either, for a reason that outlived it: its action buttons lived in a Spectrum shadow root a light-DOM cycle cannot enumerate, so a trap would have stranded the caret on the body and never reached Cancel. The kit's elements render into light DOM and there is no shadow root left to be stranded outside, but nothing reintroduces the trap: what answers for a screen reader is the dialog element's own `aria-modal`, which constrains the virtual cursor a trap could never reach.

A persistent modal is therefore a surface document, and the contract it once got from the helper it now gets from the element: the accessible name is the dialog's headline, the `role`/`aria-modal` pair is `jx-dialog`'s own (a body must not declare a second one, which would nest a dialog inside a dialog), focus goes back to the opener on close, and <kbd>Escape</kbd> arrives as the platform's `cancel` for the flow to answer. A flow that must not vanish mid-flight answers it with something other than a close — `surfaces/progress-modal.json` maps Escape onto _run in the background_, which stops the blocking rather than the work.

`isModalOpen()` reports whether a surface with an underlay is up — an open `dialog` in either the dialog or the modal layer. It read `jx-dialog[data-open], sp-dialog-wrapper[open], sp-underlay[open]`, and the two Spectrum halves were kept deliberately while Spectrum was registered, on the argument that the question is about the live DOM and it cost nothing to keep answering for an element a surface could still put in a layer. **Removal inverts that argument rather than merely retiring it**: `sp-underlay` is no longer an element anybody can construct, so it parses as an `HTMLUnknownElement` that paints nothing and blocks nothing, and a match on it would be a FALSE positive — the shortcuts would stand down for a scrim that is not there, and ⌘S would stop working under a stray tag. `dialog[open]` replaces both, and it is the substrate rather than a second vocabulary. It is derived from the live DOM, not a registration counter, so the rule is simply _whatever blocks the mouse blocks the keyboard_: the shortcut dispatcher stands down through the command context's `modal.open` stack (`packages/studio/src/commands/context.ts`), and `panels/block-action-bar.ts` returns early while it is true. Without that gate, <kbd>Delete</kbd>, <kbd>Enter</kbd>, ⌘S, ⌘W and ⌘Z keep driving the document behind a surface the author cannot even click on.

### 8.8 Text Selection

**Studio's chrome is not text.** `styles/tokens.json` sets `user-select: none` once, on the root (emitted on `:root` in the generated `styles/tokens.css`), and every surface inherits it, so a drag across the window highlights no label, button or heading. The policy is the app's rather than the kit's: the kit theme (`packages/ui/project.json`) is installed by every page that uses the kit, and a site's own text must stay selectable.

**A modal dialog restates it.** Chromium's UA sheet gives a modal dialog (`:modal`) `user-select: text`, and Blink inherits that into every node inside it. Every Studio modal is a `jx-dialog` opened with `showModal()` (§8.7), so `styles/tokens.json` also carries `:root dialog { user-select: none }`; an author rule beats the UA one at any specificity.

**A surface opts back in only on a named content part**, from its own surface document: `userSelect: "text"`, or `"all"` for a token that is only useful whole. The set is the dialog message `[part="message"]` and the island's own prose (`surfaces/dialog.json`, §8.7), the GitHub device code (`surfaces/github-auth.json`, `all`), About's values and package rows (`meta-value` and `package-row` in `surfaces/about.json`, the version, build date, commit and resolved `@jxsuite/*` numbers a bug report is pasted from, which no copy action offers), the Assistant's transcript bodies (`user-body`, `md`, `streaming` and `import-log` in `surfaces/ai-chat.json`), the captured logs in Problems (`detail`) and Activity (`log`), and the boot refusal's diagnostics (`detail` and `facts` in `surfaces/boot-failure.json`, the launcher's verbatim error and the facts a support thread asks for, on the one screen where nothing else can be reached to read them from).

**The test is content against interface, not the absence of a Copy button.** `boot-failure` offers both, and they are not the same affordance: the button takes the whole report, selection takes the one stack line being quoted in a thread. What the policy is against is the opposite case, a part that is furniture, where a stray drag selects the interface and reads as a defect.

**An opt-in names a part, never a mount point.** `user-select` inherits, so a rule on a box that hosts other documents reopens selection inside all of them. `[part="island"]` is both the message's richer form and where the Open Grid picker and Push Schema mount whole surfaces, so the opt-in there names the text-level children a lit body writes (`> p`, `> span`, `> strong`, `> em`, `> code`) rather than the box: a mounted document roots a `div`, so its headings, rows and buttons stay unselectable like the rest of the interface.

**Editable controls, Monaco and the canvas need no rule.** Chromium keeps an input, a textarea (readonly included) and a `contenteditable` selectable under an inherited `none`; Monaco runs its own selection model; and the canvas is a separate document that never links `tokens.css`, so the author's text and inline editing keep their selection.

`packages/studio/tests/selection-policy.test.ts` holds every `user-select` other than `none` in a surface or stylesheet source to that list exactly, so a new selectable region is a reviewed, one-line change there.

---

## 9. State Management

### 9.1 Transactions

> **Status: Implemented.** `packages/studio/src/tabs/transact.ts`; `packages/studio/tests/transact.test.ts`, `tests/transact-batch.test.ts`, `tests/transact-history.test.ts`, `tests/document-writers.test.ts`.

**A tab's document is written only inside a transaction.** `transactDoc(tab, fn)` runs `fn` against the live document while a recorder listens. The `mutate*` helpers are how a transaction records what it writes: they write nested keys and splice children in place, and record a forward and inverse op pair for each change. A transaction may also assign keys directly; nothing is recorded then, so its history entry holds the whole document (§9.2). When `fn` returns, the transaction replaces the document's root reference, pushes one history entry unless nothing changed (§9.2), marks the tab dirty and tells the collaboration bridge. The nested objects stay shared, because the writes already changed them. The fresh root is what the canvas and the panels follow, and what the assistant's undo witness reads (§12.4).

- **All of it or none of it.** A mutation that throws is rolled back from the inverses it recorded (document, frontmatter, selection, dirty flag), and the error is rethrown.
- **A transaction can be refused.** `transactDoc` returns `false` when there is no tab or a gate refuses it (the collaboration freeze, `collab.md` §4). The document is then exactly as it was, and a caller that settles a buffer or reports success checks the answer.
- **The Code view commits a transaction too.** Its debounced commit replaces the document's keys with the parsed text's, in the text's key order, through `mutateReplaceDocument`, so a hand edit is one entry like any other.
- **Writing outside a transaction is the defect.** A mutator called outside one changes the tree with nothing recorded and no new root, so undo, the collaboration bridge and every effect that follows the root miss it. `tests/document-writers.test.ts` refuses a root or frontmatter assignment anywhere but `src/tabs/transact.ts`.
- **A reload is not an edit.** When the file under a tab with no collaboration session changes (another program, the assistant's file write, a grid save, a rename's reference rewrite), `reloadDocument` replaces the document and re-bases the tab's history on it, as opening the file does. `project.json` adopted from the assistant's write is replaced in a transaction that pushes no entry and then re-based the same way (`rebaseHistory`). The entries before a reload describe a tree that is gone.

```ts
import { mutateUpdateStyle, transactDoc } from "../tabs/transact";

// Correct: one transaction; the mutator writes in place and records its inverse.
const applied = transactDoc(tab, (t) => mutateUpdateStyle(t, path, prop, value));
if (!applied) {
  // Refused: the document is exactly as it was.
}

// Wrong: no history entry, no dirty mark, and the canvas, which follows the root, never redraws.
tab.doc.document.children[0].style.color = "red";
```

### 9.2 History

> **Status: Implemented.** `packages/studio/src/tabs/transact.ts`; `packages/studio/tests/transact-history.test.ts`, `tests/transact-batch.test.ts`, `tests/transact-gaps.test.ts`, `tests/transact-seams.test.ts`, `tests/collab-undo.test.ts`.

- One linear stack per tab, at most 100 entries. Past the cap the oldest entry is dropped, and the entry that becomes the oldest is made a checkpoint first, so every state still in the stack can be rebuilt.
- An **entry** records one transaction: its forward and inverse ops, its frontmatter changes, and the selection before and after it. `undo(tab)` replays the inverses and restores the selection before; `redo(tab)` replays the forwards. A replay the gate refuses (§9.1) moves nothing. A transaction that changed nothing, because every op wrote back the value it found, pushes no entry.
- A **checkpoint** is an entry that also holds the whole document: the tab's first entry, every 20th, and one whose transaction recorded no ops. A state between checkpoints is rebuilt from the nearest one before it and the forward ops after it.
- A structural command over a selection is one transaction, and so one entry (`studio.md` §6.7). Successive transactions that pass the same `coalesceKey` fold into one entry, whose inverse still restores the state before the first of them.
- A **batch** is one actor's run of writes (an assistant turn) through a lane, `openBatchLane(owner)` (`ai.md` §3.3). The transactions of the lane's owner join one segment per tab, and the segment becomes one entry on that tab, tagged with the actor and the turn, pushed when the lane is flushed or closed, or when anyone else writes the tab. Only the batch's own tabs are held: an edit to another tab meanwhile is that tab's own entry. A segment that wrote nothing pushes no entry.
- A tab attached to a collaboration session hands undo and redo to the session's undo manager, which tracks only local-origin edits (`collab.md` §3). `project.json` never has one (`studio.md` §17.1).
- `undo(tab)`, `redo(tab)`, `canUndo(tab)` and `canRedo(tab)` live in `src/tabs/transact.ts`.

**History covers project documents too.** `project.json` is a Tab (`studio.md` §17), so a settings mistake is undone with the same chord as a document mistake. This is not a convenience: it is the precondition for making configuration non-modal at all. A surface that can change the file defining the project, with no undo behind it, is more dangerous the easier it is to reach — so recoverability lands before, not after.

A batch of related edits is **one** entry, and a failed write leaves no entry at all: the document, its frontmatter, the selection and the dirty flag are all restored. A change the author can see but cannot undo or save is worse than a refused change.

### 9.3 Render Orchestration

> **Status: Implemented.** Every surface is a document over reactive state, and `store.ts` keeps no renderer registry: a surface repaints because a value its own effect read has changed, and nothing repaints by name.

**Every surface is `src/surfaces/*.json` — the directory is the list, and this section deliberately does not repeat it.** It named each one inline while there were eight; there are 88, and a hand-kept second copy of a list the filesystem already holds is the same defect §12 forbids for actions. What is normative is the SHAPE below, not the membership. A surface is a Jx document under `src/surfaces/`, mounted by an adapter through `mountSurface()` (`src/ui/surface.ts`, over `embedding.md` §2): the adapter builds a scope of host records — reactive state, computed projections of command records, plain functions — and the document projects them. One runtime effect per bound property replaces a repaint of the whole surface, which is also what retires `panel-scheduler.ts`'s focus guard with the last lit panel: nothing repaints a control the reader is typing into. `services/surface-registry.ts` records every mount by the elements it used and the document it came from, so a redefinition or a saved edit can re-mount exactly the roots it touches. What lit still renders is named and bounded **by a gate rather than by this sentence**: `scripts/check-lit-conventions.ts`'s `LIT_TEMPLATE_AUTHORS` carries every module that may still write a template, each with the reason it cannot be a document, and the list only ratchets down — a module that starts drawing has to argue for an entry, and one that stops must leave. It named four when this was written: Tabulator's cell editors, the Activity panel's two seam containers, the frame's overlay layer hosts, and one rich confirm body §9.4 sanctions as an island. This paragraph used to enumerate them in prose and cite a map that did not hold the list, which is how the claim went stale without anything noticing.

**Studio edits its own chrome, and the registry is what makes a save visible.** `packages/studio/project.json` and `packages/ui/project.json` are Jx projects, so a surface document and a kit component are files Studio opens like any other. `services/live-surfaces.ts` is the lane behind a save: keyed on the saved PATH joined to the open project's root — `packages/studio/src/surfaces/<name>.json` re-registers the surface and re-mounts every root of that name over the host scope it already had; `packages/ui/components/<tag>.json` redefines the element through the runtime (embedding.md §7) and re-mounts every root whose render instantiated it — and inert for any other path, which is what keeps every other project's saves, and the shipped app, away from it. The document that re-mounts is the one the tab just wrote, handed over by `files/file-ops.ts`'s save listener; nothing reads the chrome back from disk, and nothing watches the filesystem, so an edit made outside Studio still arrives on the next reload. A surface file no adapter mounts and a component whose `tagName` disagrees with its file are refused with a problem rather than applied under either spelling. A saved component reaches the canvas frames too: `canvas-render.ts`'s `redefineElementOnCanvases` posts the `redefineElement` frame message to every live frame with the FILE's URL under the project as its base — the frame draws a project's elements from the project's own files, so a sibling `$ref` in the definition must resolve to the project's copy — and then renders every pane, because a frame's instances keep the definition they rendered until something renders them again (embedding.md §7). The frame can hold the definition because it answers `jx-ui:` behaviour specifiers from the loaders `iframe-entry.ts` registers at boot (`@jxsuite/ui/loaders`, one chunk per module on first use; ui.md §10). Measured in Chrome with the button stylebook page live in a second pane: `jx-button saved and re-mounted in 7 places and on 2 canvases`, and every button in both frames drew the saved change.

**A surface on the canvas resolves with its specimen.** The lane above makes a save visible in the running shell; opening the surface as a document is the other half, and a surface declares no state, so on the canvas it had nothing to read. `studio.md` §4.6 is the contract: a `<name>.specimen.ts` beside the surface supplies the scope the adapter would, typed against the adapter's own scope interface; the frame defines the kit from the bundle and folds the chrome's tokens into the site sheet for that render; and the document is recognised by the project's `url` and its path under `src/surfaces/`, not by the suffix match the save lane uses, because a copy of the project (the screenshot lane's) is still Studio while its path is not `packages/studio/…`. The adapters are untouched: `mountSurface`, the surface registry and the save lane neither read nor write a specimen.

**A controlled input is authoritative only while the scope value moves.** A document binds a field's `value` to a scope path, and the runtime re-runs that binding only when what it reads CHANGES. An adapter that rewrites what the reader typed — consuming a prefix, normalising a value, trimming an edge — must therefore make the rewrite something the binding can see: when the raw field text and the value the adapter settled on have parted, announce the raw text on the scope first, so the projection that follows is a change rather than a no-op. `panels/quick-search.ts` does exactly that for a bare mode prefix, where the character moves into the chip and leaves the query exactly what it already was; without the bounce the field keeps the prefix the state discarded and the next keystroke is parsed as a prefixed one all over again. Writing the element's `value` directly is not the alternative — [`ui.md`](./ui.md) §2 rule 5 forbids a surface touching the DOM beyond focus, measurement and the popover and modal calls — and the bounce costs no extra paint, because the runtime skips a write equal to the live element.

**There is no root render, and no central dispatcher.** The description this section used to carry — an `update()` that selectively re-renders three regions — has not matched the code for some time. What actually runs is a set of independent pairs, each a module-scope `effectScope` holding one `effect()` that reads its own dependency list and writes into its own host: most mount a surface document and update its projection, and the few that still draw with lit call `litRender()` into their own host.

**A surface repaints only because a value its own effect read has changed.** `store.ts` exports no render function and no name-keyed registry, so no caller names a surface to repaint it. A module that loads data asynchronously (a directory listing, a media walk, a live preview, the recent-projects list, a setting) owns a reactive value its surface reads — a `shallowRef`, or a revision its owner bumps and the surface's effect tracks — and the loader's callers do nothing further. A surface that follows geometry rather than state (the block action bar over a panned or zoomed stage) subscribes to the geometry. A panel that draws something outside the document declares what its effect must read as the `track` of its record (`panels/panel-registry.ts`). Every surface added since the registry went (statusbar, toolbar, activity bar, tab strip, jump bar, pane context, pane grid, bottom dock, the assistant, settings, library) is driven by its own effect alone.

Two schedulers sit between an effect and its `litRender`, and each exists for a reason worth knowing before adding a third:

- `panels/overlays.ts` coalesces on a microtask.
- `panels/ai-panel.ts` runs its own frame loop and deliberately BYPASSES the focus guard, so a streaming reply repaints while the composer is focused.

Re-render granularity is therefore per-surface, not per-app. Below that, per-pane canvas state lives on the pane's `CanvasSurface`, and below THAT an edit usually causes no render at all — the canvas patcher classifies the operation and posts it to the iframe instead (`studio.md` §4).

Module-local state that no surface reads (a timer, a pending write) may stay a plain variable. State a surface reads is reactive, by the rule above, and a section's open state lives where §5.3 says.

### 9.4 Template Conventions

> **Status: Implemented.**

The template is the only writer of what it renders. Both halves of that have been broken in shipped code, so both are gated by `packages/studio/scripts/check-lit-conventions.ts`, which carries a ratcheting backlog per rule and fails both ways — a new occurrence fails, and an entry left behind after its site is fixed fails too.

| Convention                                             | Instead of                                        |
| ------------------------------------------------------ | ------------------------------------------------- |
| `createRef()` + `ref()` for a node this module renders | `querySelector` at call time                      |
| `@event=` on a node this module renders                | `addEventListener` after render                   |
| `classMap({ … })`                                      | a class attribute built by string concatenation   |
| `styleMap({ … })`, with **hyphenated** keys            | a `style` attribute built by string concatenation |
| `repeat(items, keyFn, tpl)` for a keyed collection     | `.map()` where children hold state or reorder     |
| `.value=${live(v)}` on a self-mutating control         | `value=${v}`                                      |
| `guard([id], …)` around a third-party mount            | relying on the template shape staying the same    |

**A control that owns its own state binds it as a live property.** `<input>`, `<select>`, `<textarea>` and `<details>` all move `value` / `checked` / `open` themselves when the reader touches them, and none of them reflects that back to the attribute. So an attribute binding is committed once and then dirty-checked away on exactly the render that needed to correct it — the control keeps a value the document does not have, silently. `live()` compares against the live property instead. The rule was written for Spectrum's self-mutating set and the tag list is the NATIVE one now: nothing about the hazard was Spectrum's, it is why lit ships `live()` at all, and `grid/cell-editors.ts` still renders three of these from a template — the one module left that does. Re-aiming it turned up two unguarded bindings there on the first run, and both were given `live()` rather than a debt entry, because the pill editor calls its own `doRender()` on every Enter and so has a real re-render path through it. It deliberately does not cover the kit's controls — those are only ever written by a Jx document, which `check-surface-purity.ts` enforces, and a document's binding is not dirty-checked against what lit last committed.

**A module holds its own nodes.** A node found by selector is real only until the next render replaces it, and with a second pane open the query can return the other pane's copy. `ref()` is how you get a handle; `src/panels/target-line.ts` states the rule at its definition site. This does not object to imperative USE — measuring, scrolling into view, moving focus — only to re-finding the node each time instead of holding it.

**Hyphenated `styleMap` keys are load-bearing.** `check-styles.ts` finds `font-size:` and `border-radius:` textually, so `styleMap({ fontSize: "12px" })` is invisible to the token nudge while `styleMap({ "font-size": "12px" })` is not. Converting a literal class name to a computed one has the mirror effect on the orphan rule.

**The gate reads a surface's `style` object too, and it had to before the surfaces arrived rather than after.** A surface is a Jx document, so its declarations live in JSON rather than in a stylesheet — and the walk was `styles/*.css`, `src/**/*.css` and `src/**/*.ts`, none of which is that. Every surface converted from lit would have taken its colours out of a file the gate reads and put them in one it does not, so the raw-hex rule and the token nudge would have stopped watching Studio one surface at a time, in silence, with the gate still reporting success. `scanJsonStyle` reads only STYLE VALUES — a hex in a `textContent` or a `$description` is content or commentary, and a gate that flagged those is a gate somebody switches off — and it accepts both spellings, so `"fontSize"` is no more invisible than `"font-size"`. `surfaceClasses` holds a class a document names to the same orphan rule, and `scripts/check-surface-purity.ts` refuses one outside the platform contracts `ui.md` §3.1 allows, which is how the rule that a document styles through `part` rather than through a class stays enforced rather than remembered.

**Where the rules stop.** `src/canvas/**` is imperative by design, not by neglect: the patcher exists so that nothing re-renders on an edit, the overlay places boxes per pointer-move against measured geometry, and the iframe modules run in a realm lit does not reach. Those modules are named in the gate's `EXCLUDED` map with the reason, so the exemption is a statement rather than a gap.

**LitElement adoption is deferred, deliberately.** Four reasons, recorded so the question restarts from them: shadow DOM is already excluded (§6.2), which removes most of what the component model buys; `@vue/reactivity` owns the update model and is version-pinned to `@jxsuite/runtime`, so `@lit/context` would sit beside it rather than replace it; `probe.idle()` — the predicate that replaced 115 sleeps, and the foundation of the screenshot lane — would gain a second settling condition it cannot see in every element's `updateComplete`; and every defect found in the last audit of the template layer was fixed by a binding, a key or a ref.

**Document conventions.**

> **Status: Implemented.** These bind every surface (§9.3), and each is checked where a check can reach it: `scripts/check-surface-purity.ts` for the substrate rules, `scripts/check-styles.ts` for a document's `style` object and for the Spectrum ban, `scripts/check-icons.ts` for a `tagName` the kit will not define.

- A host function in handler position is named by `$ref` and receives `(scope, event)`; one that takes arguments is called through `$expression` `call`, positionally (`embedding.md` §4).
- A key is a `$switch` on `event#/key` in a structured body; a focus move is the one thing a kit behaviour sidecar is for.
- Every host array a document renders is a keyed `$map` (`spec.md` §10.4), so a registry tick never rebuilds a row the reader is on.
- `data-jx-region` is written in the document's `attributes` or stamped by the adapter; `data-prop` stays on a field row.
- No `body` strings, and no `$prototype: "Request"` in a surface: its skip flag is process-global, and data arrives through host callables over the PAL.
- An island — Monaco, a drag handle, a measured window — attaches through `onNodeCreated`; the document renders its host node and nothing else.
- No kit tag in a lit template, and no lit import in an adapter: a surface is one substrate or the other. (`check-surface-purity.ts` also refused an `sp-*` tag in a document; that half is `check-styles.ts`'s package-wide ban now — §6.1.)
- A surface ships `<name>.specimen.ts` beside it (`studio.md` §4.6): its scope is typed against the adapter's exported scope interface, it imports a value from `../reactivity` and `./specimen` and from nothing else (`check-surface-purity.ts`: its chunk runs in the canvas frame, where there is no shell), and every function it offers is reached through the rendered surface by its `drive`. A colour in one is a row's value, so `check-styles.ts` reads a `.specimen.ts` as data.
- `live()` has no counterpart here. A document's bindings skip an equal write, so a control the reader touched is never reset by a re-run that resolved to the value it already holds.

---

## 10. Conventions Checklist

> **Status: Partial.** Most items hold, many behind a gate (`check-surface-purity.ts`, `check-styles.ts`, `check-lit-conventions.ts`). Two inherit a section's open item. The two command-rendering items, a surface's actions arriving as a projection that prints title, chord and `requires`, and a control rendered from its command record rather than a hand-maintained list, inherit §12.3's: the rail prints no chord, and the tab-strip and Files-tree menus carry none.

When building new UI in Studio, verify:

- [ ] A new surface is a Jx document mounted through `mountSurface()` (§9.3) — never a new lit template; no kit tag inside a lit template and no lit import in an adapter (`scripts/check-surface-purity.ts`)
- [ ] A surface's actions arrive as a projection of command records in its scope (§12) and the document prints title, chord and `requires` exactly as given
- [ ] An inspector row is a `jx-field` inside the tab's own document — `.style-row` and `.field-row` are gone with `ui/field-row.ts`, and so is `renderProvenanceChip`: the chip is each document's `[part="chip"]`, drawn from `panels/provenance.ts`'s words
- [ ] Labels are Title Case, and are the field element's own label rather than a sibling of the control
- [ ] Inputs use `size="sm"` and take full container width
- [ ] Text inputs are debounced (400ms standard)
- [ ] Pickers commit on `@change` without debounce
- [ ] Collapsible sections use `jx-accordion` / `jx-accordion-item` (§5.1)
- [ ] Colors reference CSS custom properties, not hex values
- [ ] State mutations are immutable (produce new objects)
- [ ] A new ELEMENT belongs in the kit (`ui.md` §5), not in Studio — `packages/studio/src` defines none, and there is no `LitElement` left to extend (§6.2). The kit's own elements render into light DOM (`ui.md` §3.2), which is what keeps `styles/*.css` able to reach them.
- [ ] A surface's own refusal is `failure` (a dialog or panel banner), `section-error` (a settings section) or another name the kit does not use, never `error`: the kit's fields draw a permanent, empty `[part="error"]` in the same light-DOM tree, and a surface rule on that name restyles every field's error sentence inside it (`packages/studio/tests/surface-part-names.test.ts` enforces it, deriving the reserved names from the kit's `aria-live` nodes)
- [ ] A surface MOUNTED in another one qualifies any part name its host also writes rules for, and a host writes a rule that cannot reach its guest — a child of a box the host draws, or an attribute only the host's node carries. An island is a box in the host's own light DOM, so `[part="failure"]` in `new-project.json` reached the managed-connect refusal mounted inside it (now `connect-failure`), and Preferences' Keyboard-row and section-heading rules reached the credentials form's key field and title. The same test holds each island host against the documents it hosts
- [ ] A control that moves its own state binds it as `.value=${live(v)}` / `.checked=` / `.open=` — never as a plain attribute (§9.4; an attribute binding is dirty-checked away on the render that needed it)
- [ ] A node this module renders is held with `ref()`, not re-found with `querySelector` (§9.4)
- [ ] A list whose children hold state or can reorder uses `repeat()` with a real key — a canvas iframe, a `details` the reader opened, or a field mid-edit is not index-addressable (§9.4)
- [ ] A container handed to a third-party widget (Monaco, Tabulator) is `guard()`ed on the identity it belongs to, so no repaint can take it back (§9.4)
- [ ] Event handlers call `e.stopPropagation()` when a wrapper re-emits an inner control's event under the same name
- [ ] Text entry and confirmation go through `ui/layers.ts` (§8.7) — never `prompt()`, `confirm()`, or `alert()`
- [ ] A dialog's answers are named in the surface's projection — `confirmLabel`, `cancelLabel`, `secondaryLabel` (§8.7) — never drawn as buttons the flow places itself
- [ ] Every class emitted from TypeScript has a rule in `styles/*.css` — no `style=` attribute doing a stylesheet's job (`scripts/check-styles.ts` fails on orphans, and on allow-list entries that have since been styled)
- [ ] A control carries ONE accessible name. `title` and `aria-label` with the same string make screen readers announce it twice — pick the one the component actually uses
- [ ] A control that cannot act renders **disabled with the reason in its tooltip**, never absent — a form's Save/Cancel pair is not such a control: it is the pending edit's own affordance, drawn while the drafts differ from what is stored and absent at rest (`studio.md` §15 rule 3)
- [ ] `outline: none` is scoped to `:focus:not(:focus-visible)` and paired with a `:focus-visible` ring — suppressing the ring on plain `:focus` makes the control untraversable by keyboard
- [ ] An empty region says its piece through `EmptyStateSpec` (§11) — mounted by `surfaces/empty-state.ts`, or drawn by the surface's own `[part="empty"]` block — never a bare container, never a hand-written block, never a noun phrase like "No state defined"
- [ ] A control that invokes an action renders it from its command record (§12): the record's title as the accessible name, its chord formatted by the one formatter, its `requires` as the disabled tooltip — never a hand-maintained `{ label, action }` list
- [ ] A control that opens a MENU carries `aria-haspopup="menu"` and a live `aria-expanded`, prints no chord of its own, and draws its rows from a placement (§8.4, §12.1, §12.5)
- [ ] Chrome text inherits `user-select: none` from the root (§8.8). A part whose text the reader must copy, and that offers no other way to copy it, opts back in with `userSelect: "text"` on that part alone and joins the list in `tests/selection-policy.test.ts`; a new surface does not restate `none`, which the handful of per-surface rules that predate the root policy do redundantly

---

## 11. Empty States and Copy

> **Status: Implemented.** `EmptyStateSpec`, its two renderers and the shared verbs ship (`packages/studio/src/panels/empty-state.ts`, `src/surfaces/empty-state.ts`, `empty-state.json`). `packages/studio/tests/empty-state-copy.test.ts` holds every document's empty blocks to the first rule and every control they disable to a reason; copy a module writes is held by that module's own tests.

Every region of the shell that can be empty says its piece through **one** vocabulary — `EmptyStateSpec` in `src/panels/empty-state.ts`, which owns the copy rules below and nothing about how they look. A region with no object to show never paints a bare container, and it never re-decides the rules per panel.

There are two renderers of that one spec, and they draw the same shape: `src/surfaces/empty-state.json`, mounted by `surfaces/empty-state.ts` for a region that is still a lit render root, and the `[part="empty"]` block a converted surface draws inside its own document. `renderEmptyState()` — the lit template that was the single renderer — is gone with its last caller; a lit region gets the document as a NODE it interpolates (`emptyState(host, spec)`), because a document clears the host it is given and lit renders beside foreign nodes, so the two cannot share a container.

### 11.1 The three copy rules

1. **One sentence saying what the region is _for_** — never what is absent. "No state defined" is a dead end; "Data this page can read, compute or fetch lives here" tells the reader what the region would contain and why they might want one. The sentence is `spec.message`; an optional second sentence (`spec.detail`) says where the content comes from.

2. **The action that fills it, as a real button that does the thing.** `spec.actions` are `{ label, run }` records rendered as `jx-button size="sm"`s. An action that runs a command is built from its record by `commandEmptyAction()`: its title is the label, its chord and its `requires` are the button's tooltip (§12.3), it runs through `runReported` (§12.4), and while the record's `when` fails there is no button. There is no `icon` field: it was typed `TemplateResult` and every value passed to it was an `sp-icon-*`, which is a Spectrum element smuggled through a shared vocabulary into surfaces that have no other Spectrum in them, and it went with its last caller. The label is imperative and names the outcome — "Add a value", not "Go to the Data panel". The single exception is a `compact:true` state sitting directly above its own add form: there, the form _is_ the action, and a button duplicating it would be a second definition site for one capability.

3. **One shared verb across equivalent surfaces.** Everything that needs a canvas selection says `clickAnythingTo(outcome)` — "Click anything on the canvas to ⟨style it / edit its content / wire it up⟩". Everything that needs an open document offers `openPageAction()`. Three panels that all want the same thing must not read as three different requirements.

`staleSelectionMessage()` is the fourth case, and it is the shape every "it's gone" message takes: name what disappeared, then hand back the shared verb — "That element is no longer on the page. Click anything on the canvas to pick another one." A Navigator panel, a settings section or a formula a region was addressed at, gone since, says the same two things.

**A result is not an empty region.** A list a filter or search emptied (which offers the way to clear it), a load in progress, a failure, a remote listing that came back empty, a verdict ("Nothing needs fixing.") and a derived pane's reason for drawing nothing report what happened in their own words, and the rules above do not bind them. An inline list inside a populated panel (a settings page's languages, a document's raw head tags) is an empty region in §11.2's inline form, and they do.

### 11.2 Structure and styling

| Element                | `part`          | Notes                                                                                                                    |
| ---------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Container              | `empty`         | `data-compact` marks the inline variant                                                                                  |
| Inline (in-panel) form | `empty`         | tighter, left-aligned; sits inside an otherwise full panel                                                               |
| Sentence               | `empty-message` | required                                                                                                                 |
| Second sentence        | `empty-detail`  | optional; an empty string is no detail, not a blank line                                                                 |
| Action row             | `empty-actions` | omitted entirely when there are no actions                                                                               |
| Action                 | `empty-action`  | `jx-button size="sm"`; `hint` carries its chord, or while disabled its `requires`, in the shapes `commandTooltip` builds |

The vocabulary is `part`, not class: an empty state emits no class at all, and its rules live in the style block of whichever document draws it. The table is `empty-state.json`'s markup. A document that draws its own block keeps `part="empty"` on the container (a `*-empty` part for a list inside a larger block), puts the sentence first, and binds `hint` on any control it disables; its children may carry names of its own.

### 11.3 Jargon

The empty state is where a new author meets the vocabulary, so it uses the plain word, with the Jx term in apposition at most once: "Data this page can read (its **state**)". A panel title may be a term of art; the sentence beneath it may not be a second one.

---

## 12. Command and Menu Rendering Rules

Every capability Studio has is a **command record** (`specs/studio.md` §13). This section governs how those records are _rendered_: where a record may appear, how many may appear at once, and what every appearance must print.

### 12.1 The level × placement matrix

> **Status: Implemented.** The matrix ships as `PLACEMENT_MATRIX` and `PANEL_PLACEMENT_MATRIX` (`packages/studio/src/commands/levels.ts`), checked by `scripts/check-command-levels.ts` and by `registerPanel()`, and every command placement but `never` is read by the surface `packages/studio/tests/placement-renderers.test.ts` names for it. The pane menu projects `context/pane` through each record's `paneRows` (`src/panels/pane-context.ts`).

`level` states what a command acts on; a **placement** is a surface it declares itself into via `menus`. Each placement admits a fixed set of levels. This table is the normative copy; `packages/studio/src/commands/levels.ts` (`PLACEMENT_MATRIX`) mirrors it, and `scripts/check-command-levels.ts` validates every registered command's `menus` against it in CI.

| Placement             | Admits levels                             | Why                                                                                                                                                           |
| --------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `commandbar/primary`  | application, project, document            | document only for Save / Undo / Redo / Open in Browser, by frequency; project only for Pull Updates, drawn while behind; ≤5 total                             |
| `commandbar/overflow` | application, project, document            | never selection — the Command Bar is not a selection surface                                                                                                  |
| `context/element`     | selection                                 | the element menu, opened on a canvas element or an outline row, acts on a selection                                                                           |
| `context/file`        | project                                   | a file row addresses the project's file set                                                                                                                   |
| `context/tab`         | document                                  | a tab addresses one document                                                                                                                                  |
| `context/pane`        | document                                  | a pane hosts one document; each record answers for the pane whose menu draws it, never for the focus                                                          |
| `blockbar`            | selection                                 | the floating bar owns selection-scoped verbs                                                                                                                  |
| `blockbar/format`     | selection                                 | the bar's inline-format cluster — a range inside the selection is the selection                                                                               |
| `outline/row`         | selection                                 | row actions act on the row's node                                                                                                                             |
| `outline/toolbar`     | document                                  | the Outline's action bar acts on the open document's tree: Expand All, Collapse All                                                                           |
| `settings/menu`       | application, project                      | the Command Bar's gear menu — the settings family; a menu prints each row's own name, chord and gate, so it may host two levels as `commandbar/overflow` does |
| `palette`             | application, project, document, selection | the level-agnostic surface; it groups its rows by level                                                                                                       |
| `never`               | application, project, document, selection | keyboard- and API-only; there is no rendered surface to be misplaced in                                                                                       |

`blockbar/format` is one surface with two budgets, and that is why it is a row rather than a note. The bar's verb cluster is capped at five (`CHROME_BUDGET.commandbarPrimary`'s sibling), and the inline-format vocabulary is eight — Bold, Italic, Underline, Strikethrough, Superscript, Subscript, Code, Link — so sharing one cap would have pushed Bold behind a `⋮`. Same level, same region, separate budget: a row is how the table gives one surface two budgets.

`settings/menu` is the second row admitting more than one level, and the reason is the same one `commandbar/overflow` has: a **menu** prints each row's own name, chord and gate beside it, so nothing about a row's level has to be inferred from where the control sits. A **pinned slot** cannot do that — it has room for one thing and must lie about the rest by omission, which is why the rail's foot held only application-level Preferences for a release while project configuration lived elsewhere. The levels are still separated, in two places: the row admits exactly application and project, and the menu draws a divider where the level changes. The rail's **pinned** groups stay single-level, in `PANEL_PLACEMENT_MATRIX` — a panel is filed by what it writes, and there is no menu to say so for it.

Panel placements — the two Navigator rail groups (project above, document below), the Navigator dock body, the Bottom dock (project and document, with the panel header stating which) and the Inspector dock (document and selection: its Page tab is the open document's, its Element tab the selection's, `studio.md` §6) — belong to the same matrix. They admit **Panel** records rather than commands, and they are `PANEL_PLACEMENT_MATRIX` in `levels.ts`, checked by `registerPanel()` at registration.

Three rules follow from the table and are not negotiable in review:

- **A record with no `menus` defaults to `["palette"]`**, which admits every level. A command has to opt _in_ to a region before it can be misplaced.
- **Mixed regions are mixed in the table, never by prose exemption.** The rail is two single-level panel placements, not one "mixed" region.
- **A region that genuinely needs a second level gets a new row**, with its reason in the `note` field — not a comment excusing one command.

**A placement is read by the surface it names, and declared only by a record that surface can draw.** A renderer draws every member or skips one it cannot complete; a record no surface can complete declares `never`, as `pane.compareWith` does, because its required `path` is a free string no surface can supply. A per-pane surface reads membership with `registry.declaredIn(placement)` and asks each record's `paneRows(paneId)`, so a pane's menu says the same thing wherever the keyboard is.

**The status bar is not a placement.** It reports ambient state in three fields ordered by the level of the state each item reports (`studio.md` §16.2), and an item that can act names the command that shows or changes that state, whatever that command's level (`studio.md` §16.3 fixes the problems door as an application verb). The item's text is the state and its tooltip prints the command's title, chord and `requires`, so the text renames nothing (§12.3) and the item is a door to one record rather than §12.5's second list. No record declares itself into the bar, because what the bar shows is decided by state. Its zoom field is the same: the zoom verbs declare `palette` and the field runs them by id.

**The outline's menu is the element menu.** Right-clicking an outline row opens `context/element`, as on the canvas; a second placement with the same members would be a second list that drifts the day one record forgets it.

The check validates placement only. Whether a panel _reads_ state above its level is a separate defect with a separate rule: a record declared `level:"project"` may not source its state from `activeTab`, or its badge disappears when the last tab closes.

### 12.2 The chrome budget

> **Status: Implemented.** The caps ship in `packages/studio/src/commands/budget.ts`, checked by `scripts/check-chrome-budget.ts` and, for the assistant, by `tests/ai-command-tools.test.ts`. A crowded Command Bar draws its primary commands as icons alone before it yields whole commands to the Studio menu (`src/surfaces/commandbar.ts`, `tests/commandbar.test.ts`).

Chrome is earned by frequency and capped by a build check (`scripts/check-chrome-budget.ts`, thresholds in `src/commands/budget.ts`):

| Cap                                                                                   | Limit |
| ------------------------------------------------------------------------------------- | ----- |
| Commands declaring `menus: ["commandbar/primary"]`                                    | 5     |
| Tabs in any one dock or rail group                                                    | 4     |
| Assistant tools in the richest state — hand rows plus every record declaring `aiTool` | 30    |

**What counts as a dock tab.** A tab is counted where the dock declares it: a tab's body may hold its own sub-switch (the Inspector's Element tab over Content, Style and Logic, `studio.md` §6) without that switch's views becoming tabs of the dock, because the dock's strip is what the reader scans and the sub-switch is read only after choosing the tab. The Command Bar's workspace switcher (`studio.md` §22.2) is a placement and not a dock: it is a fixed list of the window's tasks, declared once in code rather than contributed, so it is capped by being closed, not by this table, and it adds no `commandbar/primary` command. A switcher that grew a sixth tab would be a new workspace, which is a spec change rather than a budget one.

Raising a cap is a design decision and happens in `budget.ts`, in one place, deliberately. The assistant's cap is chrome for a model: every advertised tool costs attention, and a naive projection of every declaration would have taken the list from 22 to 67. It is asserted in `packages/studio/tests/ai-command-tools.test.ts` rather than by the bare-Bun budget script, because the hand table lives in a module that imports the store; the number lives in `budget.ts` either way.

**Retiring a control costs three things**: (a) a discoverable command name, (b) a bindable chord, and usually (c) a status-bar or context-menu residue. Retiring without all three is deletion, not consolidation. Moving a command to `commandbar/overflow` satisfies (a) and (c) for free — it keeps its name, its chord and its palette row.

Stripping labels is **not** a way to stay under the cap. The cap is what keeps the labelled bar fitting an ordinary window; a narrow window drawing icons alone is the fit's first answer to a window, never a licence for a sixth command. And a breakpoint is not the fit: a container query that hid every button's text below a fixed width hid it on a bar with room to spare, because what else the bar holds differs by project and platform.

**A crowded bar gives up its words, then whole commands.** When the Command Bar is narrower than what it holds, the Command Center pill shrinks first, to a floor (`PILL_FLOOR`). Past that, every primary command is drawn as its icon alone: the words leave the box together, never from some buttons and not others, and each button keeps them as its accessible name and its tooltip, which still prints the chord or the reason it is off. A command with no icon keeps its words. Only while the icons still do not fit does the cluster give up whole commands, a `group` at a time, the last group first, and the Studio menu draws each one above its own rows, divided from them, with the name, chord and `requires` the button printed; only once the cluster is empty does the pill go below its floor. The bar widens in the reverse order: yielded commands come back as icons first, and the words return once every command and all its words fit. The record's `menus` do not change: the menu is where the placement is drawn while the bar has no room, and it admits every level `commandbar/primary` does (§12.1). A command, or the words, comes back once the bar has room for it and a margin, so the cluster does not flicker at the boundary. The fit is measured (`fitPrimary` in `src/surfaces/commandbar.ts`) rather than a breakpoint, because what else the bar holds (saved layouts, the presence cluster, the window controls) differs by project and platform. The last step is the workspace tabs: once no primary command is left in the bar and it still holds more than it can, each tab is drawn as its icon, keeping its accessible name and tooltip, and the tabs take their words back before any command that gave way returns. A command drawn for the first time since, for a document just opened, stays beside the icon tabs while it fits. The pill is the only cluster that shrinks, the primary cluster and then the workspace tabs the only ones that drop their words, and the presence cluster, the dock toggles and the window controls never yield.

### 12.3 Every invoking surface prints the name and the chord

> **Status: Partial.** The Command Bar, the palette, the element menu and the block bar print title, chord and `requires` through `formatBinding` (`packages/studio/src/surfaces/commandbar.ts`, `src/panels/quick-search.ts`, `src/surfaces/menu.ts`). Rail buttons print no chord although `panel.focus.*` binds one (`src/surfaces/rail.ts`); the tab-strip and Files-tree menus build their rows with no `chord`, and `src/files/files.ts` hard-codes `destructive: false`; and the Bottom dock's close button carries its own label, prints no ⌘J, and calls the dock setter rather than `view.setBottomDock` (`src/surfaces/bottom-dock.json`, `src/panels/bottom-dock.ts`).

Wherever a command is rendered — Command Bar button, palette row, context-menu item, block-action button, rail entry — the surface prints:

| What                | From                     | Rule                                                                      |
| ------------------- | ------------------------ | ------------------------------------------------------------------------- |
| The name            | `Command.title`          | the accessible name, even when the control shows only an icon             |
| The chord           | `keymap.formatBinding()` | platform-formatted by ONE function — never a hardcoded `⌘P` in a template |
| The disabled reason | `Command.requires`       | the tooltip on a disabled control, the grey subtitle on a palette row     |

Consequences:

- **No unlabelled icon** without its command title as accessible name and its binding in the tooltip.
- **No context-menu row without its chord** when the command has one.
- **No surface renames a command.** A placement chooses _whether_ to show a record; it never chooses what it is called, when it is available, or what it does.
- **A control that cannot act renders disabled with `requires` in its tooltip**, never absent (§10) — and the palette shows unavailable commands greyed with the same sentence rather than hiding them, because "why can't I" is the question a palette is uniquely good at answering.
- **`destructive: true` derives the danger styling**, and `group` derives menu ordering (`"1_clipboard"`, `"3_structure"`, `"9_danger"`); neither is re-decided per menu.
- **A row that owns a submenu still runs its own command.** The submenu is opened by hover, ArrowRight or the chevron — never by activating the row, which would leave the parent's own verb with no surface at all (§8.4).
- **A submenu row prints no chord.** The chord belongs to the command, and the parent already prints it; repeating it on every child would teach that each child has one of its own.

### 12.4 One surface, one availability rule

> **Status: Implemented.** The assistant projection and its undo witness, `coerceArgs` and `runReported` ship (`packages/studio/src/services/ai-command-tools.ts`, `src/commands/registry.ts`, `src/commands/run-reported.ts`), the six family fixes recorded below hold, and every surface runs a command through `runReported` or `runActiveReported`: the sweep in `tests/run-reported.test.ts` allows a bare `registry.run` only in the helper and in the callers that hand the refusal to its reader.

**Every command in a family that acts on the same state declares the SAME precondition.** A family is defined by what its `run` WRITES, not by its id namespace: five zoom verbs over one pan-zoom surface, three publish verbs over one deploy provider, twenty-one element verbs over one document tree.

Six families disagreed with themselves, and in every one the loose member was the one that wrote:

| Family             | The disagreement                                                                        | What the loose member did                                     |
| ------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `git.*`            | `createGithubRepository` had no `enablement`; `push` required a repo                    | Created a repository on GitHub, then failed to add the remote |
| `publish.*`        | The host-capability term appeared in one record of three                                | Pushed the branch, then failed to reach Cloudflare            |
| Element tree       | Delete/Duplicate required a canvas editor; the movers and the menu's writes did not     | Spliced elements into `project.json` from the Outline         |
| Dock tab selectors | `panel.focus.*` composed the panel's own `when`; the enum setters did not               | Persisted a tab whose panel is registered `when: () => false` |
| Inspector tabs     | `view.setRightTab` required a document; the `inspector.focus.*` chords required nothing | Reported success, moved focus, did not switch the tab         |
| `collab.*`         | Four required a document path; `showStatus` required only a tab                         | Reported on a session that cannot exist                       |

Two rules over one surface is not caution. The strict member's refusal is evidence that the state is unsafe to write, and the loose member writes it anyway — so the disagreement converts a refusal that protects into a refusal that merely annoys, while the damage goes through the other door.

**The agent counts as a surface, and its tool IS the command.** A record that declares `aiTool` is projected to the assistant by `services/ai-command-tools.ts`, a view over the window's registry: the tool's `execute` is `registry.run(id, args)`, its `parameters` is the record's own `args` object, its description is the record's, and it is advertised exactly while the record's own `when` / `enablement` holds — the same closures the palette evaluates, module-state included. A selection-level verb composes through `selection.setPaths` with `paths` REQUIRED, because the model addresses nodes by path and "act on whatever is selected" would be a verb over state it cannot observe. There is no registration step between the declaration and the tool, so there is nothing to omit; what cannot be honoured is refused at registration (`studio.md` §13.1). The refusal the model reads is the person's own sentence: `CommandUnavailableError` from the gate, or the `RangeError` the schema coercion or the `run` body throws.

The model reads `report`, a projection of post-run state written beside `run` — one sentence over the same reads the UI makes, optionally structured `data` (a findings list) and the `wrote` paths — and the ledger reads `undo`: `"document"` files the active document, `"project"` files `project.json`, `"none"` files whatever `wrote` names and is held to naming it. A record with `undo: "document"` is also held to having WRITTEN: `transactDoc` replaces the document's root reference on every applied transaction, so an unchanged reference after `run` answers "changed nothing" rather than success. That witness is why a tier alone was not enough. Before the projection, `delete_node` was declared on `selection.delete` and the model received `remove_node`, a hand-written tool whose guard stopped at the document root — weaker than `structurallyEditable`, so a repeater template was removable by the agent and not by the person — and which reported a removal the collab freeze had refused as a success. The first fix was a `document-tree` tier reading the registry's `editor.kind`; the second predicate went with the hand tool. The seven hand tree writers that remain (`set_property`, `set_style`, `set_text`, `add_child`, `move_node`, `add_state`, `update_state`) stay in that tier because each addresses a node by PATH with no command twin — the person writes these through the Inspector, which is not a command surface — and `packages/studio/tests/ai-hand-writers.test.ts` is the closed table that says so, one reason per file. They are the portable producers of `@jxsuite/ai/jx-tools` (ai.md §3.9), registered by `ai-tools.ts` over the Studio document host, so a tree tool still writes only through a transaction on the active tab.

**Not every record projects, and the four rules that decide it** are what keep the prompt from growing by forty-seven tools:

1. **Chrome and navigation.** A verb whose whole effect is what the person is looking at — opening a surface, arranging panes, a listing filter — is not a tool. The model has `open_document` and `read_file` for the file itself.
2. **`run` waits on a person.** A dialog, a prompt, a confirm. The loop does not count it as interactive, the turn hangs on the author, and a cancel returns nothing a report could describe. `selection.repeat`, `i18n.createTranslation`, `grid.saveView`, `redirects.import`, `file.convertFormat`, `publish.setUp`, `project.new` and `project.addRepository` are that set, and the test holds it closed. `file.new` is the other answer to the same rule: given a name it creates without a dialog, and without one it opens the dialog and returns at once, so its `run` never waits on a person and it projects as `add_new`.
3. **Outside the tree, irreversible, and the model has no read to judge by.** The `git.*` family and `publish.deploy`: the model cannot read the working tree's status or the remote, so it cannot judge what a commit, a push or a discard would carry. Committing is Publish's primary button and not a record, so the family holds no commit.
4. **Redundant with a tool it already has.** `selection.setPaths` is the bridge's own selector step; a second selection tool would be prompt cost with no second job.

Three review rules follow for a record that does project:

- **A projected `run` refuses by THROWING.** A `notify.error` plus `return` is a refusal only the person can read; `i18n.addLocale` used to toast a malformed tag and now throws the `RangeError` the model reads.
- **A projected `run` may not await a dialog** — rule 2, applied to a record that already projects.
- **A projected record's `args` getters and `report` may close over module state, never over injected deps.** The view reads the LIVE record, so this is hygiene rather than correctness, and it stays because `appCommandSet()`'s no-op instances are what the tests read.

Reads are not affected by the surface rule: it is about writing.

Corollaries:

- **An `enablement` never restates its own `when`.** The same rule written twice is two places to drift, and the drift is invisible because both spellings look deliberate.
- **A `requires` sentence names the gate it actually has.** `canvas.setFit` said "an open document" while refusing for the MODE, which sends the reader to open a document they already have open; `selection.delete` said "not the document root" for a gate that also refuses a repeater's template and a switch case, and now names all three.
- **When a precondition depends on an ARGUMENT, refuse the argument.** `enablement` cannot see one. The SHAPE is the schema's: `registry.run` coerces every received record against `args` through `coerceArgs`, for every caller, before `run` is entered, so a value outside a `derivedEnumProperty` or a key the schema does not declare is refused with the sentence the palette's choice list implied. What the schema cannot say — a breakpoint the document defines, a path that addresses a node, a preset the document cannot support — the `run` body refuses itself with a `RangeError` naming the value, the shape `pane.derive` uses. Both refusals are SYNCHRONOUS out of `registry.run`, so a surface does not call it bare: a click, chord or notice action runs through `commands/run-reported.ts`'s `runReported`, which catches the throw and the later rejection alike and files the sentence in Problems under the surface's name — the one place a refusal is read, whichever surface it came from. A crash out of a `run` body (anything but the two refusal shapes) is filed the same way and ALSO reaches the console with its stack, because a refusal is a whole sentence and a bug is not. The sweep in `tests/run-reported.test.ts` holds the tree to that spelling, and names the only callers that may run a record bare: the helper itself, `services/automation.ts` and `services/ai-command-tools.ts`, which hand the refusal to the script or the model that reads it, and the two workspace aliases (`publish.open`, `styles.open`), which reject with it to whoever ran the alias.

### 12.5 A second list of actions is a defect

> **Status: Implemented.** The tab strip, the outline, the block bar and the Command Bar draw from placements, and the Publish workspace's source-control controls and the welcome screen's Start list draw from command records and run them through the registry (`packages/studio/src/publish/publish-workspace.ts` over `src/publish/source-control.ts`, `src/surfaces/welcome.ts`, `src/commands/projection.ts`): Initialize Repository, Create GitHub Repository, Push, Pull Updates, Check for Updates, Stage, Unstage, Discard Changes, Switch Branch, Create Branch and Clone are `git.*` records, each control prints its record's title and `requires` sentence, and no surface calls past a record's refusal. The Packages table's Remove runs the function `packages.remove` runs (`src/settings/dependencies-editor.ts`). Committing is not a record: Publish's primary button owns it (`publishChanges`), because a commit is the first half of Publish live and Send for review.

If a surface maintains its own array of `{ label, action }` records for capabilities that already exist, that array is the bug — not a shortcut around one. The symptom is always the same: two surfaces disagree about one capability. `Cmd+W` refusing to close the last tab while the tab strip's `×` closed it happily is the canonical example, and it is exactly what one record with one chord and one `run` makes impossible.

## 13. Notification Tiers

The normative contract is `specs/studio.md` §16. This section governs how those records are _rendered_ — what each tier looks like, and the rules a reviewer applies when someone proposes a fourth one.

### 13.1 Choosing a tier

The question is never "how bad is this?" — it is **what does the reader have to do?**

| The reader…                         | Tier    | Because                                                 |
| ----------------------------------- | ------- | ------------------------------------------------------- |
| needs to know, and can carry on     | toast   | it retires itself; nothing is owed                      |
| must fix something before moving on | Problem | it must outlive the frame the reader was not looking at |
| typed a value the app cannot accept | inline  | the value is on screen; nothing else is the right place |

Severity picks the default tier and the call site overrides it. Severity is not the tier: a warning that must be fixed is a Problem, and an error the user cannot act on is a toast with a `detail`.

### 13.1a Every record is announced

> **Status: Implemented.**

**One live region, called from `notify()` itself.** WCAG 2.2 SC 4.1.3 asks that a status message be programmatically determinable without receiving focus, and this app had one region — on the _toast_ host. Since `error` defaults to the **Problem** tier, that meant **a failure reached no live region at all**: the app posted "Save failed", rendered it in a panel, and a screen-reader user was told nothing.

A region inside the Problems panel would not have fixed it either. The panel lives in the Bottom dock, and a region inside a hidden tab announces nothing — so the announcer belongs to no surface. It is called where the record is created, which makes "posted" and "announced" the same event and gives any future host the behaviour without having to remember.

Two regions, because politeness is not a style choice: an error is `assertive` and interrupts, everything else is `polite` and waits. The attribute is read when a region is created rather than when its text changes, so one region cannot serve both. The text is cleared and re-set on a later turn, because a live region announces a _change_ — without that, a second identical failure would be silent, which is the failure a reader would be least able to explain.

The message carries its `source` when it has one: a listener has none of the visual grouping the panel's own column gives everyone else.

### 13.2 Rendering rules

> **Status: Implemented.**

- **Four toasts at most, newest at the bottom.** Beyond that the oldest retires early — a stack that grows without bound is a wall, and a wall is not read.
- **Success and info rest for 4s, warnings and errors for 8s.** A reader who has to decide gets twice as long as a reader who is being told.
- **One line of text, one glyph.** A toast is a sentence, not an illustration; anything longer belongs in `detail`, which is a Problem's second line.
- **The recovery button prints the command's own title.** Never a bespoke verb — the button and the palette row must be the same words, because they are the same command.
- **A Problem row states its source and its path**, and clicking it goes there. A Problem nobody can navigate from is a log line with better typography.
- **An inline error is said after its control, politely, from a region that was there before it.** It is the sentence refusing a value the reader entered (§13.1). A kit field draws its own: `jx-textfield`, `jx-select` and `jx-combobox` keep a permanent polite `[part="error"]` that the control names in `aria-describedby` (`ui.md` §5.1 and §5.3). A line a surface draws is the same kind of region: always mounted, `role="status"`, and taken out of flow while it is empty, never `display: none`, which would take the region out of the accessibility tree. It must exist before the refusal because a live region announces a change to itself, and a node inserted with its text already in it is announced reliably only as an alert. It is polite because the reader is already at the control: a verdict that changes while they type must not cut off the echo of what they typed, and `assertive` belongs to §13.1a's records, which arrive wherever the reader is not. A list whose rows share one refusal states it once: the Keyboard sheet's refused chord is one line above its commands, not a region in every row.
- **An error takes precedence over a warning on the same row.** `jx-field` gives `invalid` the label when a row carries both (`ui.md` §5.3).

### 13.3 The rules that keep this from becoming a fourth surface

> **Status: Partial.** Rules 1, 2 and 4 hold (`packages/studio/src/services/notify.ts`, `src/services/announce.ts`, `src/ui/layers.ts`). Rule 3 does not for a failed `project.json` write from Settings: `commitProjectConfig` (`src/tabs/project-config.ts`) files an error Problem, which is announced assertively, and the section that asked for the write draws the same failure again in a live region, a `role="alert"` line in Locales, CSS Variables, Deploy, Extensions, Overview and Contexts, or Overview's field `error` region, so a screen reader hears it twice.

1.  **The status bar never carries an outcome.** It is ambient state. This is the single rule that the 78-call-site predecessor broke, and every regression here starts by breaking it again.
2.  **A modal is not a notification.** Blocking is reserved for an operation that cannot proceed while the author edits — in practice, dependency installation — and even then it offers to run in the background. Everything else reports and gets out of the way.
3.  **Nothing is announced twice.** An operation with an Activity entry does not also toast its completion; a failure raises exactly one Problem, deduped by `key`.
4.  **Timed surfaces declare themselves to `probe.idle()`.** A toast settling in is not idle; a toast at rest is. Without the second half of that sentence a screenshot run would wait forever on a toast that is deliberately being held open.

---

## 15. Documentation Screenshots

> **Status: Implemented.**

Every picture in `/docs` is captured by `scripts/screenshots/`, never taken by hand. The contract governing what a shot may say lives in `scripts/screenshots/README.md`; this section records the one thing that is a **standards** decision rather than a policy one.

**The pipeline drives the browser over [WebDriver BiDi](https://www.w3.org/TR/webdriver-bidi/), not CDP.** CDP is Chrome's own protocol and no standard describes it. Everything the pipeline asks of a browser — viewport, media features, init scripts, navigation, evaluation, frame enumeration, screenshots — is in BiDi, and the captured bytes are identical under both: the same shot captured over each protocol, with everything else held equal, hashes the same. That equality was the acceptance criterion, and it is what makes the switch a change of protocol rather than a change of pictures.

**One thing did have to change, and it is the kind of difference worth writing down.** The pipeline parked the pointer at `(-1, -1)` between shots so that nothing matched `:hover`. CDP accepted off-canvas coordinates; **BiDi does not** — `input.performActions` refuses a move beyond the viewport, and every shot failed the moment the pipeline spoke the standard's protocol. The pointer now parks at the viewport's bottom-right corner, which has the property the negative coordinates were chosen for and is a position the standard allows. A vendor protocol's tolerance is not a contract; this is what depending on one looks like when you stop.

`JX_SHOTS_PROTOCOL=cdp` falls back, so a BiDi regression in a Chromium release costs one environment variable rather than a revert.

## 14. Standards Alignment

External standards this specification binds itself to. Vocabulary and cell grammar: [`standards.md`](./standards.md). The Jx UI kit is a library rather than a standard, and its own alignment table is [`ui.md`](./ui.md) §11; §6 records that it is the only element family Studio has. Adobe Spectrum Web Components was the other one, and this row used to say so.

| Standard                                                                          | Class       | Binds            | Evidence                                                                                                                                                                                                                                              | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------- | ----------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [WAI-ARIA](https://www.w3.org/TR/wai-aria-1.2/)                                   | **Subset**  | §6, §8, §12      | packages/studio/src/files/files.ts, packages/studio/src/panels/layers-panel.ts, packages/studio/src/editor/context-menu.ts, packages/studio/src/panels/settings-menu.ts, packages/studio/src/panels/quick-search.ts, packages/studio/src/ui/layers.ts | `gap:apg-coverage` The tree, menu, toolbar and radiogroup patterns are implemented with their full state and keyboard contracts, and two more now are: the **combobox** (Quick Access carries `aria-controls`, `aria-activedescendant` and an `aria-expanded` that is false when nothing matched — it was the literal string `true`) and the **dialog** (`role`, `aria-modal` and a name off the wrapper's headline). Every tab strip in the shell carries real `tablist`/`tab`/`tabpanel` semantics (`jx-tabs`), the PANE strip included. **Both trees are `jx-tree` now**, which is the same correction one level down: the Outline and the Files tree each wrote out `role="tree"`, `role="treeitem"`, `aria-level`, `aria-posinset`, `aria-setsize`, a roving `tabindex` and their own arrow-key cases, and nothing held the two copies in agreement — ← climbed to a parent in one and only closed a directory in the other, Home and End existed in one and not the other, and neither had typeahead. The element owns all of it and both trees gained the half they were missing; what the panels keep is the half a windowed tree cannot delegate, because the DOM holds a slice: the counts describe the full set, a caret move past the drawn rows comes back as `move`, and ← climbs to the parent the ROW MODEL recorded rather than to the nearest painted row at a shallower level. It was the last one out, because a Studio tab chip carries a pin toggle, an origin marker and a draft pill and `jx-tab` accepted no slotted content; the gap was one `<slot>` in the kit's element rather than a missing keyboard contract, and closing it took three (`ui.md` §5.4, slots `icon`, `status` and `actions`). The chip keeps all three marks and is a `tab` inside a `tablist`: one stop in the tab order with a roving caret inside it, arrows with wrap, Home and End, and **Delete closing a document** — a path the `×` had never had, and the reason this gap was worth closing in the element rather than around it. The Tabulator data grid is virtualized — hand-authoring `role="grid"` over rows that do not exist in the DOM would make it worse, not better. One deviation from the menu pattern is deliberate and is recorded in §8.4: the Command Bar's Settings menu gives a row that owns a submenu **an action of its own**, which the APG does not describe. It is the requirement rather than an oversight — the heading opens the surface and the submenu deep-links a section — and it is why these menus were hand-rolled before the kit had one: Spectrum's stock `slot="submenu"` forbade it outright. Nothing is unreachable: Enter runs the row, ArrowRight reaches every child, `aria-haspopup` announces the popup, and every child has a second door. |
| [Accessible Name and Description Computation](https://www.w3.org/TR/accname-1.2/) | **Adopted** | §10              | packages/studio/src/panels/problems-panel.ts                                                                                                                                                                                                          | §10's rule that a control carries exactly one accessible name — `title` and `aria-label` with the same string announce it twice — is this algorithm's precedence order restated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [WCAG 2.2](https://www.w3.org/TR/WCAG22/)                                         | **Subset**  | §1.1, §8.2, §8.7 | packages/studio/src/services/announce.ts, packages/studio/styles/forced-colors.css, packages/studio/scripts/check-styles.ts, packages/studio/tests/announce.test.ts, packages/studio/tests/file-move.test.ts                                          | `gap:wcag-conformance` No level is claimed, and conformance is not tested end to end — that needs a browser. Four criteria are met deliberately and checked: **SC 4.1.3** (Status Messages) — one live region, called from `notify()` itself, so a failure that lands in the Problems panel is still announced; **SC 2.5.7** (Dragging Movements): every drag-and-drop move has a route without one, tabled in §8.2 (cut and paste for elements and files, move verbs for elements, statements, tabs and grid columns, Split Right for a tab's pane); **SC 1.4.3/1.4.11** (Contrast) — a required-pairs table gated in `check-styles.ts`, with one entry on the debt list; **SC 1.4.1** — a `forced-colors` block redraws the selection and focus affordances Windows High Contrast deletes with `box-shadow`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [ATAG 2.0](https://www.w3.org/TR/ATAG20/)                                         | **Subset**  | §8, §13.1a       | packages/studio/src/services/announce.ts, packages/studio/src/services/a11y-report.ts                                                                                                                                                                 | Part A — the tool's own accessibility — is answered by §13.1a's live region and §8.2's keyboard alternative to every drag. Part B is `studio.md` §16.6: a check over the author's document, filing a Problem per finding with its WCAG criterion. Neither part claims a conformance level, which needs a browser.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [WebDriver BiDi](https://www.w3.org/TR/webdriver-bidi/)                           | **Adopted** | §15              | scripts/screenshots/lib/browser.ts, scripts/screenshots/lib/browser.test.ts, scripts/screenshots/lib/shot.ts                                                                                                                                          | The documentation screenshot pipeline drives Chromium over the W3C protocol rather than CDP. Verified by capturing the same shot over each with everything else held equal and hashing the results: byte-identical. The one behavioural difference — BiDi refuses a pointer move outside the viewport, where CDP allowed `(-1, -1)` — is fixed in the pipeline rather than worked around, and §15 records it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## Changelog

- **0.9.30-draft** (2026-12-22) — §11 is implemented: every empty region says what it is for, a result is distinguished from an empty region, an empty-state action that runs a command takes its title, chord and requires from the record, and a disabled action carries its reason as the button's hint; §10's and §12.4's markers drop what this closes.
- **0.9.29-draft** (2026-12-22) — §12.2: a crowded Command Bar draws every primary command as its icon alone, keeping its name and tooltip, and only when the icons still do not fit gives up whole commands, last group first, to the top of the Studio menu with their names and chords.
- **0.9.28-draft** (2026-12-22) — §13.2 an inline error is said from a polite live region that exists before the refusal, the kit field's own or a line the surface keeps mounted, an error wins a row's label over a warning, and the repeat counter is gone; §8.7 names the prompt's error region, its four layer hosts and the modal keyboard stand-down.
- **0.9.27-draft** (2026-12-22) — §12.1: the pane menu draws every context/pane record through a per-pane answer, the block bar's format cluster reads its placement, and the status bar and outline rows leave the matrix because the bar reports state and the outline's menu is the element menu.
- **0.9.26-draft** (2026-12-22) — §4.1 and §4.2 name the form row and the provenance chip by the parts the surfaces draw (row, row-label, row-name, chip-slot, chip with its data-state, dots and dot); the Content tab's section headings tally every chip state as the Style tab's do, and the chip keeps a border in forced colours.
- **0.9.25-draft** (2026-12-22) — §12.5: the Publish workspace's source-control controls and the welcome screen's Start list draw every control from its command record, §12.3 and §12.4 no longer name the Source Control panel, and §12.4 keeps the git family, commit included, out of the assistant's tools.
- **0.9.24-draft** (2026-12-22) — §12.5: the records the Publish workspace draws are Pull Updates and Check for Updates, with no Fetch.
- **0.9.23-draft** (2026-12-17) — Every drag-and-drop move has a route without one: Cut and Paste move a Files-tree entry, Move Tab Left and Right reorder a strip, statement cards and a grid's column list gain Move up and Move down, and the drag indicators are named as the data-dragging and data-drop attributes the elements style.
- **0.9.22-draft** (2026-12-15) — Label Conventions (§2.3) is implemented: one helper generates every label from a key, keeps abbreviations uppercase and names framework keys, schema-driven forms and content grid columns use it, and a test holds hand-written field labels to Title Case.
- **0.9.21-draft** (2026-12-15) — §8.3 Escape at the canvas editing host commits the block's text, dismisses the caret and leaves that block selected; an open slash menu, an IME composition and a prop-bound session keep their own Escape.
- **0.9.20-draft** (2026-12-15) — §9.3 is Implemented: store.ts keeps no renderer registry, and a surface repaints only because a value its own effect read has changed.
- **0.9.19-draft** (2026-12-15) — Font Stacks names the kit token each surface draws instead of copying stacks, says JetBrains Mono ships and Inter is drawn where installed, gives the canvas the document's own faces, and drops the content-mode Georgia face that never shipped.
- **0.9.18-draft** (2026-12-11) — §12.1: commandbar/primary admits project, for Pull Updates.
- **0.9.17-draft** (2026-12-11) — §8.7 a popover opened from a control inside an open jx-dialog renders in that dialog's overlay slot rather than the popover layer.
- **0.9.16-draft** (2026-12-10) — §3.1: the rail, the tab strips and a side dock a workspace hides are #app attributes (data-rail-hidden, data-tabs-hidden, data-nav-hidden, data-insp-hidden), not classes; the dock record is still left alone.
- **0.9.15-draft** (2026-12-10) — §9.4 names check-surface-purity as the gate that refuses a class in a surface document outside a platform contract.
- **0.9.14-draft** (2026-12-10) — §3.1 the Command Bar carries the working language after the workspace switcher on a multilingual project.
- **0.9.13-draft** (2026-12-04) — §2.2 re-bases the type table on the 11px floor: 14px headlines, 12px for the base and accordion headers, 11px for small text, for the Inspector's style row labels (`[part="row-label"]`, `--jx-text-xs`) and for form labels in Signals (`[part="field"]` overrides the kit's `jx-field` rule, which still says 12px, a known difference); the 10px and 9px rows and the content-mode line height are gone.
- **0.9.12-draft** (2026-12-04) — §3.1 and §3.2: each workspace's frame hides docks by an #app class without touching the dock record, and the Inspector dock is three tabs with the Element tab's sub-switch inside its body.
- **0.9.11-draft** (2026-12-04) — §4.4 states the form text-field pattern as it ships: a write when typing pauses and an immediate write on change, the text and code delays named once in the timing module, change-only fields and the draft layer; §4.5 states the two events as a document binds them.
- **0.9.10-draft** (2026-12-04) — §8.4 a menu that picks one of several draws radio rows, and a row stating a fact of its own stays a checkbox.
- **0.9.9-draft** (2026-12-04) — §12.4 is Implemented: every surface that still ran a command bare now runs it through runReported, so a refusal from the canvas, the context menu, the context bar, the Inspector, Search appearance and Publish lands in Problems under that surface's name, and the bare-run ratchet is gone.
- **0.9.8-draft** (2026-12-04) — Theme Tokens describes the pipeline that ships: build-styles.ts behind styles:check and styles:sync generates three of the eight stylesheets, the accent tints alias the kit's oklab mixes as gated rows of the token table, Studio's own animations live in the surface documents that play them, and the table gate refuses a documented token tokens.css does not declare.
- **0.9.7-draft** (2026-12-04) — §5.3 specifies section open state as one binding, the accordion's toggle detail handed to a setter that writes the new state, and names where each surface keeps it: per tab in the tab's session, per window for the Insert palette, never in the document; §5.1's example drops the open binding §5.3 now gives.
- **0.9.6-draft** (2026-12-04) — §4.3 answers multi-line text with the kit's multiline text field, scopes the input table to form rows, and records the CSS Variables colour well as the one form row that reaches past the kit and why; §4.5 names the kit field only.
- **0.9.5-draft** (2026-12-04) — §8.1: the canvas highlights are stated as drawn, borders on boxes over the frame and never styles on the author's element: a 2px solid accent border on the primary, a 1px solid accent border on each other member of a multi-selection, a 1px dashed half-strength accent hover border never drawn over the primary, and a collaborator's selection as an outline in their colour outside the node.
- **0.9.4-draft** (2026-12-04) — §5.2 states the accordion look the kit draws, a hairline between visible sections and header text at the medium type step, and that a surface's part-keyed rule reaches the item's own parts; §5.1's example drops a size the container does not observe.
- **0.9.3-draft** (2026-12-04) — §9.1 and §9.2 state the transaction and history contract: a tab's document is written only inside transactDoc, mutators record forward and inverse ops with periodic checkpoints, the Code view commits as an entry, a reload re-bases the history, a write that changes nothing adds no entry, and a batch holds only its own tab and only when it wrote.
- **0.9.2-draft** (2026-12-04) — §7 states Studio's spacing as the kit's space scale: a step is written as its token, a value between steps stays a literal and is not policed, 6px is named as the one off-scale step drawn as rhythm, and the table gives the step each recurring context draws.
- **0.9.1-draft** (2026-11-15) — §9.3 and §9.4: a surface ships a specimen beside it, typed against its adapter's scope, importing nothing of the shell; the canvas recognises a surface by the project's url and its path, not by the save lane's suffix.
- **0.9.0-draft** (2026-11-13) — §1 and §2.1: CANVAS_MODES loses preview, so the canvas modes are design, edit, stylebook and git-diff.
- **0.8.36-draft** (2026-11-13) — The floating action bar draws a fact about the selection (a Bound pill, the row stepper, the case picker) only where it is true, after every verb (§8.6).
- **0.8.35-draft** (2026-11-11) — §3.1 The status bar's far-right field is the focused pane's zoom; §12.1 new statusbar/zoom placement admitting the document level, so the status bar is four single-level placements.
- **0.8.34-draft** (2026-11-11) — 12.1 adds the outline/toolbar placement, document level, for the Outline's Expand All and Collapse All action bar.
- **0.8.33-draft** (2026-11-11) — §3.1 the Command Bar's controls draw md (24px); the window controls keep sm.
- **0.8.32-draft** (2026-11-11) — §2.2 the chrome draws no text under 11px, and check-styles.ts refuses a smaller literal.
- **0.8.31-draft** (2026-10-29) — A right-click on the canvas places no caret outside the block being edited, so it selects without starting an edit.
- **0.8.30-draft** (2026-10-29) — A menu asked for while a pointer button is held is shown when it is released, so a right-click menu is not light-dismissed by its own release.
- **0.8.29-draft** (2026-10-27) — §12.4 the hand tree writers are the @jxsuite/ai/jx-tools producers over the Studio document host.
- **0.8.28-draft** (2026-10-21) — The block action bar's step-aside rule no longer names the removed Document Header card, and §4.4's debounce status no longer cites its deleted panel module.
- **0.8.27-draft** (2026-10-21) — §12.5 names what is left of the second action list now that Source Control is the Publish workspace and its no-repository bypass is gone, and §12.3 finds the renamed Create GitHub repository button in Publish › Review changes.
- **0.8.26-draft** (2026-10-21) — §8.4 and §12.1 name the Command Bar's ⚙ Settings menu, which moved off the rail's foot.
- **0.8.25-draft** (2026-10-21) — The waits-on-a-person set loses content.newEntry and library.newEntry, and file.new is named as the record that projects by never awaiting its dialog.
- **0.8.24-draft** (2026-10-21) — §3.1: the pane's tab strip is drawn in Design and Content only, taken out of every cell by the tabs-hidden class in Media, Styles and Publish, whose context bar leads with a Back control instead.
- **0.8.23-draft** (2026-10-21) — The Inspector dock admits document-level tabs beside selection ones, and its Element tab's sub-switch ships as a control inside the tab's body; §3.1 states which parts of the per-workspace frame ship.
- **0.8.22-draft** (2026-10-21) — §3.1 draws the shell grid as it ships and the docks each workspace hides by an #app class, §3.2 gives each of the three docks its own anatomy with a three-tab Inspector, and §12.2 states that a tab's sub-switch and the workspace switcher are not dock tabs.
- **0.8.21-draft** (2026-10-16) — §4.4 status note: seo-modal and settings-head now share HEAD_EDIT_DEBOUNCE (300ms) from ui/timing.ts instead of each keeping a local EDIT_DEBOUNCE_MS; the delay is unchanged.
- **0.8.20-draft** (2026-10-06) — §3.1 The status bar's centre field is the breadcrumb trail, silenced in the live region; the 10px breadcrumb exception is gone (crumbs inherit the status bar's 11px).
- **0.8.19-draft** (2026-09-29) — §9.3 is Partial: the name-to-callback renderer registry in store.ts, and the callers that repaint it by name, have not yet retired in favour of effects over reactive state.
- **0.8.18-draft** (2026-09-29) — §13.3 is marked Partial: a failed project.json write from Settings is announced twice, once by its Problem and again by the section's own live region.
- **0.8.17-draft** (2026-09-29) — §9.4, §11, §12 and §13 carry their status markers in the canonical blockquote form, so §12 and §13 now read as Partial and §9.4 and §11 as Implemented on every page derived from the specs.
- **0.8.16-draft** (2026-09-29) — §1 names the shell redesign that preceded the kit instead of an unnamed plan.
- **0.8.15-draft** (2026-09-29) — Census against the code: the stale Partial markers on §8, §12 and §13 are closed, §11 and the non-drag subsection of §8.2 are corrected from Implemented to Partial, and twenty-five sections gain leading Partial markers where the text diverges from what ships or a part is unbuilt.
- **0.8.14-draft** (2026-09-29) — §4.6 binds every dock's rows, including the Navigator's; a row's leading icon and its text form one group so the icon is never orphaned.
- **0.8.13-draft** (2026-09-29) — §10: a form's commit pair is drawn only while there is something to commit.
- **0.8.12-draft** (2026-09-29) — §8.8: chrome text is not selectable; the root sets user-select none, a modal dialog restates it against the UA :modal rule, and only named content parts opt back in.
- **0.8.11-draft** (2026-09-29) — §8.8: the boot refusal's diagnostics are selectable, and the criterion is content against interface rather than the absence of a Copy button.
- **0.8.10-draft** (2026-09-29) — §8.7: a sheet with a section list claims initial focus for the section it opened on, not the platform's first focusable.
- **0.8.9-draft** (2026-09-29) — §10: a surface names its own refusal failure or section-error, never error, because the kit's fields keep a permanent [part=error] in the same light-DOM tree.
- **0.8.8-draft** (2026-09-18) — The tab strip and the pane grid's right-edge zone are pragmatic drag targets too; Split Right and Open to the Side are their non-drag equivalents.
- **0.8.7-draft** (2026-09-14) — §12.4 a surface runs a command through runReported, which files a synchronous refusal and a later rejection alike in Problems under the surface's name, and a crash also reaches the console.
- **0.8.6-draft** (2026-09-13) — §12.4 the agent's tool IS the command: the projection contract, the four deletion rules and the three review rules; the argument corollary names the schema coercion; §12.2 gains the assistant tool cap.
- **0.8.5-draft** (2026-09-11) — §8.4: a menu opened from a named opener with no coordinates is hung below it by anchor positioning; origin, place and floor keep their coordinates.
- **0.8.4-draft** (2026-09-11) — §9.3: a saved kit component reaches every live canvas frame at the file's URL under the project and renders every pane; measured in Chrome.
- **0.8.3-draft** (2026-09-11) — §9.3 records the live chrome lane: a saved surface or kit component re-mounts the roots it draws in the shell, keyed on the path under packages/studio or packages/ui, and names the canvas half that waits on the frame seeding the kit's modules.
- **0.8.2-draft** (2026-09-10) — Both Studio trees are jx-tree: the role, the counts, the roving tab stop and the arrow keys are the element's, and the two hand-written copies of that contract are gone; §8.2's drop highlight is named as the element's data-drop.
- **0.8.1-draft** (2026-09-10) — The bound on surviving lit templates is a gate (LIT_TEMPLATE_AUTHORS) rather than prose (§9.3).
- **0.8.0-draft** (2026-09-10) — Adobe Spectrum is removed: one element family, styles/spectrum.css re-homed into the token source, and the inventory in 6.1 replaced by a ban with an empty allow-list.
- **0.7.0-draft** (2026-09-10) — Studio owns no custom elements: §6.2 graduates as the last LitElement (jx-value-selector) is deleted with its two retired callers, and the checklist item that governed them names the kit instead.
- **0.6.1-draft** (2026-09-10) — showDialog and its slot helper are gone: Open Project's three-way question was never bespoke and calls openDialogSurface, so the last lit dialog body converted; the empty-state pattern is one spec with two renderers and no class of its own; the inspector row vocabulary drops .style-row/.field-row with ui/field-row.ts.
- **0.6.0-draft** (2026-09-10) — renderPopover is gone: the tab strip's overflow list and context/tab menu are projections handed to the kit menu, which leaves the lit popover helper with no caller and takes its row out of the layers API table.
- **0.5.1-draft** (2026-09-10) — The pane tab strip is a Jx document over jx-tabs; every strip in the shell now carries real tab semantics (gap:apg-coverage).
- **0.5.0-draft** (2026-09-10) — openModal and the hand-rolled Tab trap are deleted with their last caller; a persistent modal is a jx-dialog surface document (§8.7).
- **0.4.21-draft** (2026-09-10) — The dock tab strips carry real tab semantics; the pane strip waits on a slot in jx-tab (gap:apg-coverage).
- **0.4.20-draft** (2026-09-10) — The Files tree's per-row menu is the kit menu: the tree's own verbs and the declared context/file records in one list, and the hand-written viewport clamp gone with the sp-popover.
- **0.4.19-draft** (2026-09-09) — The migrated-surface list is the src/surfaces directory rather than an enumeration in the prose (§9.3).
- **0.4.18-draft** (2026-09-09) — the About dialog is a document: the pattern a converted surface follows, and the readiness trap it hit.
- **0.4.17-draft** (2026-09-09) — the shell frame is a Jx document, and mounting it is asynchronous because initShellRefs reads its cells on the next line.
- **0.4.16-draft** (2026-09-09) — the shell frame's stylesheet is generated from a style block; its markup waits because initShellRefs reads the hosts synchronously.
- **0.4.15-draft** (2026-09-09) — forced-colors.css is generated from a style block with its reasoning intact; the keyframes stay put and gain the duplicate-name gate.
- **0.4.14-draft** (2026-09-09) — tokens.css is a build output generated from tokens.json, and stays a linked stylesheet because everything in it is pre-paint.
- **0.4.13-draft** (2026-09-09) — the styling gate reads a surface document's style object and the classes it names, so a converted surface cannot leave the rules behind.
- **0.4.12-draft** (2026-09-08) — the prompt's format choice is jx-select, and its projection names the chosen value rather than marking a row.
- **0.4.11-draft** (2026-09-08) — the prompt's format select is a named defect rather than a pending promise: jx-select has landed and that control carries both spellings ui.md forbids.
- **0.4.10-draft** (2026-09-02) — A surface that rewrites what the reader typed must make the rewrite visible to the binding.
- **0.4.9-draft** (2026-09-02) — The command palette is a Jx document projected by panels/quick-search.ts (§9.3).
- **0.4.8-draft** (2026-09-02) — The toast stack is a Jx document projected by ui/layers.ts (§9.3).
- **0.4.7-draft** (2026-09-02) — The confirm, save-or-discard and prompt dialogs are a Jx document over jx-dialog, opened modally on the native substrate (§8.7, §9.3).
- **0.4.6-draft** (2026-09-02) — The Command Bar is a Jx document: surfaces/commandbar.json over the registry's projections, with the Studio menu on the menu surface (§9.3).
- **0.4.5-draft** (2026-09-02) — The Start pane is a surface: the first whole pane as a document (§9.3).
- **0.4.4-draft** (2026-09-02) — The status bar is a surface: three projected fields, buttons where an item names a command (§9.3).
- **0.4.3-draft** (2026-09-02) — The Navigator rail is a surface: stacked jx-action-buttons held by the shell, the gear a menu button, panel icons as kit glyph names (§9.3).
- **0.4.2-draft** (2026-09-02) — The rail's Settings menu is the second surface on the menu document: sections as a child jx-menu, live rows through a reactive scope, the rail's bottom as the stack's floor (§8.4, §9.3).
- **0.4.1-draft** (2026-09-02) — The element context menu is the first surface built as a Jx document: surfaces/menu.json over a jx-menu, mounted through a popover layer slot (§8.4, §9.3).
- **0.4.0-draft** (2026-09-02) — The chrome moves to the Jx UI kit: §1 foundation and the recorded reversal, §1.1 aliases of kit tokens, §6 target, §8.4 and §8.7 native overlays, §9.3 surfaces as documents, §9.4 document conventions, §10 checklist.
- **0.3.16** (2026-08-27) — showPromptDialog carries an optional choice control beside its field.
- **0.3.15** (2026-08-26) — §8.4 becomes Menus: menu-button triggers, submenus and the APG deviation; §12.1 gains the settings/menu placement.
- **0.3.14** (2026-08-22) — Template conventions (9.4) and the gate behind them; render orchestration described as it is; custom components corrected to the two that exist.
- **0.3.13** (2026-08-21) — Chrome ships two themes; a theme in CHROME_THEMES must have its Spectrum colour fragment registered, and the semantic token table documents the dark fallbacks with the light ramp resolved from the brand fragment.
- **0.3.12** (2026-08-16) — §15 the documentation screenshot pipeline drives Chromium over WebDriver BiDi rather than CDP — byte-identical captures, and the one behavioural difference (a pointer move outside the viewport) fixed rather than worked around.
- **0.3.11** (2026-08-16) — §14 ATAG is Subset: Part A is §13.1a and §8.2, Part B is studio.md §16.6.
- **0.3.10** (2026-08-16) — §1.1 the token table's fallbacks are corrected and gated against tokens.css; §8.2 cut/paste is the stated alternative to every drag (SC 2.5.7); §13.1a one live region, called from notify() itself, so a failure that lands in the Problems panel is announced.
- **0.3.9** (2026-08-15) — Add §14 Standards Alignment; §8 marked Partial — drag and drop has no non-dragging alternative (WCAG 2.2 SC 2.5.7).
- **0.3.8** (2026-08-13) — A row wraps and never overflows (§4.6); the floating bar's visibility rule.
- **0.3.7** (2026-08-12) — blockbar/format joins the level × placement matrix, with its own chrome budget.
- **0.3.6** (2026-08-10) — §12.4 the agent counts as a surface — an assistant tool that writes what a command writes binds to the command's rule by reading the same CommandContext, not by recomputing it; the element-tree writers move to a document-tree tier gated on the registry's own editor.kind.
- **0.3.5** (2026-08-10) — §12 a command family over one surface declares ONE availability rule — six families disagreed with themselves, and in each the loose member was the one that wrote: git.createGithubRepository created a remote repository where its disabled peer git.push would not, publish.deploy pushed on a host with no Cloudflare API, the Outline's movers and the element menu's mutating rows spliced elements into project.json where Delete was correctly refused, view.setActivity persisted a gated-off panel, and the inspector.focus chords half-applied.
- **0.3.4** (2026-08-05) — §9.2 history covers project documents — a settings mistake undoes like a document mistake, and a failed write leaves no entry.
- **0.3.3** (2026-08-05) — §8.1 corrects where accumulate is authored — the canvas toggles a node into the selection too; only the marquee is absent.
- **0.3.2** (2026-08-04) — §4.2 the set dot is the provenance chip's set-here state, in four states with the donor named; §8.1 selection is a list, with the anchor/primary rule and the one-transaction requirement.
- **0.3.1** (2026-08-04) — §13 Notification Tiers — choosing a tier by the action required, the rendering rules, and the four rules that keep feedback from becoming a fourth surface.
- **0.3.0** (2026-08-02) — Empty States and Copy (§11); Command and Menu Rendering Rules incl. the level × placement matrix (§12).
- **0.2.3** (2026-08-02) — One teaching empty-state pattern (new §11); focus-visible rings replace bare outline:none; settings writes surface failure at the control.
- **0.2.2** (2026-08-02) — openModal shares showDialog's focus machinery: role/label at the wrapper, focus trap, focus restore, centralised Escape (§8.7).
- **0.2.1** (2026-07-28) — Drag-and-drop conventions for external OS file drags (§8.2): copy dropEffect, the Files-type guard, tree highlights, and the canvas replace-vs-insert affordance.
- **0.2.0** (2026-07-26) — Canvas caret replaces the inline-edit session (§8.3); click selects and places the caret (§8.1); canvas drags start only from the bar handle (§8.2); single-shape action bar (§8.6).
- **0.1.8** (2026-07-26) — Modal surfaces own the keyboard: showDialog focus handoff, Escape dismissal, and the isModalOpen() shortcut gate (§8.7).
- **0.1.7** (2026-07-26) — Dialogs and overlay layers (§8.7): the ui/layers.ts contract, showPromptDialog as the replacement for window.prompt(), and a ban on native browser dialogs.
- **0.1.6** (2026-07-22) — Proper spec versioning (`05c12d47`).
- **0.1.5** (2026-07-22) — Machine-readable spec status vocabulary + generated status page (`dd415a70`).
- **0.1.4** (2026-07-17) — Color-scheme canvas preview — Auto/Light/Dark tab-bar control (`d6376318`).
- **0.1.3** (2026-06-01) — Convert to typescript (`b8b7bff1`).
- **0.1.2** (2026-04-22) — External web component support (`f34c6889`).
- **0.1.1** (2026-04-22) — Init new site (`f1e9c2f4`).
- **0.1.0** (2026-04-18) — Ui guidelines (`4a1a0fb2`).
