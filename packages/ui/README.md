# `@jxsuite/ui`

The Jx UI kit: interface elements authored as Jx documents, with the theme and the icons they draw on. Jx Studio's own chrome is built from it, and a site can register the same elements with `registerUi()`.

- `components/`: one document per element (`jx-icon.jxn`, and so on). Each is a custom-element definition the runtime interprets; nothing here is compiled. An element whose behaviour is only its own carries it as the document's script, and a behaviour several elements or a host share is a module under `src/behaviors/`.
- `dist/`: the optional compiled distribution, in the published package only. It is a build output (`bun run build:ui` at the repository root), never committed: every component compiled ahead of time, imported as `@jxsuite/ui/compiled`.
- `project.jxn`: the kit as a Jx project. Its `style` block is the theme: every design token on `:root`, each colour built from the ramp and paired with `light-dark()` where it differs between schemes. Open this file in Studio to edit the kit on the canvas.
- `icons/`: `list.json` names the Phosphor glyphs the kit ships; `manifest.json` is generated from it by `bun run build:icons` and committed.
- `stylebook/`: one page per element showing every variant and state.
- `src/`: `registerUi()` (registers every element from bundled documents, with no network; a bundle needs the plugin in `@jxsuite/schema/bun-plugin`), the theme builder, and the icon lookup.

Contract: [`specs/ui.md`](../../specs/ui.md). Embedding contract the kit relies on: [`specs/embedding.md`](../../specs/embedding.md).
