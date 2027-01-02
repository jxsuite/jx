---
title: "Insert palette"
description: "The Insert palette in Jx Studio: add HTML elements and your project's components from two tabs by clicking a card or dragging one onto the canvas."
spec:
  - studio.md#5.3
  - desktop.md#6.2
  - desktop.md#6.3
code:
  - packages/studio/src/panels/elements-panel.ts
  - packages/studio/src/files/component-scope.ts
  - packages/studio/src/preview-realm/ask.ts
  - packages/studio/src/panels/dnd.ts
  - packages/studio/src/editor/slotless.ts
  - packages/studio/src/surfaces/panel-elements.json
  - packages/studio/src/surfaces/panel-elements.ts
  - packages/studio/src/locale/element-names.ts
---

# Insert palette

Insert is the palette of things you can add to the page: the standard HTML building blocks on one tab and your own components on the other, laid out as cards.

![The Insert palette on its Elements tab, with the Text section open](https://jxsuite.com/content/docs/images/elements-panel.png)

## Open it

Click **Insert**, the first button in the **Document** group of the Navigator rail in the **Design** workspace. It stays open while you work: drag a card onto the canvas, and the next one is still there to drag. Two more doors:

- In the **[Outline](/docs/studio/design/layers)** panel of an empty page, click **Add an element**.
- Press :kbd[⌘K] and type `>Show Insert`.

It opens in the Navigator, under an **INSERT · document** header. Unlike the other document panels it is happy with no document open, because an element palette still means something before you have chosen where to put anything.

## What's in the palette

Two tabs run across the top of the panel:

- **Elements** holds the HTML building blocks, grouped into sections: **Text**, **Lists**, **Media**, **Layout**, **Interactive**, **Forms**, **Tables**, **Inline text** and **Advanced**. The everyday ones come first. **Inline text** (bold, italic, highlight and the like, which usually go inside a paragraph) and **Advanced** start closed; click a section's header to open or close it, and Studio remembers your choice.
- **Components** are at the top of their tab. With a file open they come in two sections: **In This Document** lists the components that file already uses or imports, and **Other Components** lists the rest of your project's, plus components from installed packages once the project or the open page enables them (see **[Dependencies](/docs/studio/projects/dependencies)**). With no file open, one **All Components** section lists them all. Switch tabs and the sections follow the file in front of you; place a component and it moves up to **In This Document**. Each card renders a live preview, drawn in Studio's separate preview frame like every other preview, so you see the real thing before you place it. A card is drawn again after you save its component, and a component the preview frame can't draw shows a box with its tag name instead. A project with no components yet says how to make one.

Each element card shows a small preview and the element's name, such as **Heading 1**, **Bulleted list** or **Image**, with its HTML tag beside it. Hover a card to read what the element is for. Names are in English for now; Studio is built to show them in your browser's language once a translation for it ships.

Elements a page's body can't hold are not offered: the document's own `html`, `head` and `body`, and the tags that belong in a page's head (`title`, `meta`, `link`, `base`, `script` and `style`). A page's title, description and other head tags are set on the Inspector's **Page** tab.

Type in the filter box under the tabs to narrow the tab you're on. An element matches by name or by tag, so `image` and `img` both find **Image**, and a section that starts closed opens to show its matches. On the Components tab the filter narrows both sections and hides one it empties. When nothing on this tab matches, the panel says so and offers **Clear the filter**, and if the other tab has matches it offers to show those too.

## Insert by click

1. On the canvas or in [Outline](/docs/studio/design/layers), select the element you want to insert into.
2. Click a card on either tab, or reach it with :kbd[Tab] and press :kbd[Enter] or :kbd[Space]. From a card, the up and down arrow keys, :kbd[Home] and :kbd[End] move through the cards in open sections. The new element lands inside the selection, after its existing children. A component card also adds the component to the page's imports, exactly as dragging it does, so the page can render it. The new instance sets none of the component's options, so it follows the component's defaults until you change one.

A block clicked while a paragraph, heading, button, label, legend, term, summary, preformatted block, link or other text-level element (a span, bold text) is selected, or something inside one, lands after it, never inside it, and anything clicked while an image or a divider is selected lands after that. So does anything clicked while a component with no [slot](/docs/studio/design/components#slots-openings-for-content) is selected, since the component would not show it. If that element is the item of a repeating list or a case of a switch, the new one lands after the whole list or switch. An element placed this way is selected, so the next one you click follows it (a container, such as a list or a `div`, takes the next one inside it). Text, headings, buttons, links and images are also selected when they land inside the selection, ready to edit. A container or component that lands there is not, so the next card goes after it and not inside it. With nothing selected, the element is added at the end of the document. With [several elements selected](/docs/studio/design/layers#select-several-at-once), it lands inside the last one you added to the selection, because inserting is a one-place verb and that is the place you pointed at most recently.

An **Image** arrives with no picture and no alt text: the canvas shows a placeholder, and **Check Accessibility** lists it as missing until you describe it. Choose the picture and write its alt text on the Inspector's **Element** tab.

## Insert by drag

For an exact placement, drag the card instead:

1. Press and drag any card toward the canvas.
2. As you move over the page, an indicator line shows where the element will land: before, after, or inside the element under the cursor.
3. Drop to insert, or press :kbd[Esc] to cancel.

A block (a component, an image, a section) dropped over a paragraph or a heading lands above or below it, never inside the sentence. Only text-level elements such as a link or bold text go inside a paragraph. Anything dropped or moved into a component with no [slot](/docs/studio/design/components#slots-openings-for-content) lands after it. A component arrives together with its import, so one :kbd[⌘Z] takes back both.

The new element arrives selected, and the Inspector switches to its **Element** tab, ready for the [Content](/docs/studio/design/properties) and [Style](/docs/studio/design/style-inspector) views. Dragging works the same in Edit and Design view. **[The canvas](/docs/studio/interface/canvas)** covers the other ways to insert: the **+** affordance between elements and the slash menu, both of which list your components under a **Components** heading after the HTML elements. The **[Site panel](/docs/studio/interface#the-site-panel)**'s component cards drag onto the canvas the same way.

:::doc-note
Inserting adds one element node to the open file. A component card adds an instance tag like `<site-card>`. The format is described in **[Components](/docs/framework/concepts/components)**. Placing a component card also imports that component into the page, unless the page already does, and one undo removes both.
:::

## Next

- Get your own cards to appear here with **[Working with components](/docs/studio/design/components)**.
- Rearrange what you inserted in the **[Outline panel](/docs/studio/design/layers)**.
