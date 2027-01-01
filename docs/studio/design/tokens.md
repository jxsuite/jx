---
title: "Design tokens"
description: "Design tokens in Jx Studio: define colors, fonts, and sizes once for the whole site and reuse them from every picker."
spec:
  - studio.md#7.1
  - studio.md#7.3
code:
  - packages/studio/src/style/variables-view.ts
  - packages/studio/src/surfaces/styles-variables.ts
  - packages/studio/src/surfaces/settings-css-vars.ts
  - packages/studio/src/settings/css-vars-editor.ts
  - packages/studio/src/style/project-styles.ts
  - packages/studio/src/style/token-ref.ts
  - packages/studio/src/style/live-preview.ts
  - packages/studio/src/ui/color-selector.ts
  - packages/studio/src/services/token-lint.ts
  - packages/studio/src/panels/styles-panel.ts
  - packages/studio/src/surfaces/styles-panel.ts
  - packages/studio/src/style/variables-focus.ts
---

# Design tokens

A design token is a named value: **Primary Blue** instead of `#3b82f6`, **Body Serif** instead of a font list. Define it once for the site and reference it everywhere; change it once and everywhere updates. Tokens are what keep a growing site on one palette instead of thirty slightly different blues.

![The Variables view in the Styles workspace, listing the site's CSS custom properties by group](https://jxsuite.com/content/docs/images/css-variables.png)

## Define tokens

Tokens are your site's CSS custom properties: the `--` keys of the `style` block in your project file (`project.jxn` or `project.json`). You edit them in the **Variables** view of the **Styles** workspace, which is where the workspace opens: click **Styles** in the Command Bar (:kbd[⌘4], or **Go to Styles** from :kbd[⌘K]). In [Project settings](/docs/studio/projects/settings), the **Moved** footnote's **Colors and fonts** button opens the same view.

The **Styles** panel beside it lists every token the project defines, by its name and grouped as the view groups them, with a count on each group and a swatch on each color. Click a token to jump to it (a color is chosen and its details shown, any other token's row has its value ready to edit), or a group to jump to that group. **Add variable** jumps to the add row, so a new token is named and stored the same way as one added in the view. From the **Elements** view, any of these switches you back to Variables first. See **[Project Styles](/docs/studio/design/stylebook#the-styles-panel)**.

:::doc-note
A change in the Variables view is saved to the project file as you make it, so there is nothing to save afterwards. Because tokens and element defaults live in the same file, the write also saves any element default from the **Elements** view that was still waiting for **Save**, and the view says so at its top. Undo is the exception: :kbd[⌘Z] takes a change back in the open file, which then shows its unsaved dot until you **Save** (:kbd[⌘S]).
:::

Tokens are grouped by what they name:

- **Colors**: a grid of swatches, each with the token's name as CSS spells it (`--color-accent`) and its value. Click a swatch to choose it, and its details appear beside the grid: a color field to change it, how it reads against your page (its contrast with the page's background, such as "6.9:1 on --color-paper, passes AA", or with the page's text color when you chose the background; a see-through color gets no rating), the rules in your project styles that use it, and its values in other contexts. Edits appear on the canvas immediately.
- **Fonts**: each font renders a preview sentence in its own face below the row.
- **Sizes & Spacing**: widths, gaps, and radii.
- **Other**: anything that doesn't fit the groups above. It appears only once something lands in it.

To add a token, type a friendly name and a value in the group's empty row and click **Add**, or press :kbd[Enter] in either field. Studio derives the stored variable name from the group and your name, so "Primary Blue" in Colors becomes `--color-primary-blue`. Accented letters and other alphabets are kept, so "Café" becomes `--color-café`. Adding never overwrites: if the project already has that variable, or the name has no letter or number in it, a message under the name field says so and nothing changes. The trash button removes a token; anything still referencing it falls back to nothing, so remove with care.

A token can be built from another one: give it the value `var(--color-brand)` and the row grows a chip naming `--color-brand`, with the color that reference ends up at. Studio follows the chain to its end, so an alias of an alias still shows a color rather than more syntax.

:::doc-tip
A value that could not be written to the project file is raised on **[Problems](/docs/studio/interface/problems-and-progress)** rather than quietly dropped. While the project file is open in the Styles workspace, each token change is a step in its history, so :kbd[⌘Z] there takes it back.
:::

## One token, several values

A token can hold a different value in any rendering context the project declares, like a color that darkens in the dark scheme or spacing that tightens on phones:

- Every color token carries a row per declared **[color scheme](/docs/framework/concepts/color-schemes)** in its details, whether or not it has a value there, because "what is this color in dark mode" is a question a palette is always answering. Leave the row empty to inherit the base value.
- Once a scheme is declared, a switch beside the **Colors** heading (**Base**, **Dark** and any other scheme) shows every swatch in that scheme, and the color field then edits the chosen color's value in it. Contrast is measured in the scheme you are looking at.
- Any token can be given a value in any other declared context from the **Add override…** picker under its row (in a color's details): a breakpoint, a scheme, or a feature query. The picker offers only the contexts that token has no row for yet.
- Clearing an override's field removes it, and the token goes back to inheriting its base value.

Contexts are declared in one place, **Project settings › Advanced › Contexts**, described in **[Breakpoints](/docs/studio/design/breakpoints)**. The **Manage contexts…** button at the top of the Variables view opens Project settings on that section, and a project with no color scheme yet gets the same button under the Colors group.

## Use tokens while styling

Tokens surface right inside the [Style inspector](/docs/studio/design/style-inspector)'s controls:

- The **color picker** lists your color tokens under its sliders, each by the name you gave it. Pick one and the field holds the reference, `var(--color-primary-blue)`, with that swatch marked as the chosen one and the swatch beside the value showing the token's color.
- The **font family** box lists your font tokens first, each previewed in its own face. Picking one of the ready-made presets creates a matching font token in your project's site-wide style and saves it, so every page can use it, even from your first font choice.
- Any field accepts a token typed directly as `var(--color-primary-blue)`, useful for the occasional property without a picker.

A field holding a token reference is _following_ the token: edit the token in the Variables view and every element using it updates. The edit lands in place on every live canvas, the page you had open and the **[Project Styles](/docs/studio/design/stylebook)** catalog alike, so tuning a token shows the design changing rather than describing it.

In **[Project Styles](/docs/studio/design/stylebook)**, a value that arrives from your project's site-wide style rather than from the open file wears an inherited chip reading **from site tokens**, so an element default that comes with the project is never mistaken for one written in this file.

Studio also nudges toward tokens in the other direction: when its AI assistant writes styles, hard-coded values that duplicate an existing token are flagged with the token to use instead.

:::doc-note
Tokens are CSS custom properties in your project's site-wide `style` (in the project file), inherited by every page and component. A per-context value is stored beside the token in an `@` block named for that context. The format is described in **[Styling](/docs/framework/concepts/styling)**.
:::

## Next

- Pair tokens with element defaults in **[Project Styles](/docs/studio/design/stylebook)**.
- Make size tokens shift per screen with **[Breakpoints](/docs/studio/design/breakpoints)**.
