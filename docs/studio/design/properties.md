---
title: "Content tab"
description: "The Inspector's Content tab in Jx Studio: edit an element's tag, attributes, text, and component settings, and see where each value came from."
code:
  - packages/studio/src/panels/properties-panel.ts
  - packages/studio/src/panels/provenance.ts
  - packages/studio/src/utils/prop-source.ts
  - packages/studio/src/ui/dynamic-slot.ts
  - packages/studio/src/ui/state-pointer.ts
  - packages/studio/src/ui/value-source.ts
---

# Content tab

The Inspector has three tabs (**Page · Element · Assistant**), and Content is the first of the Element tab's three views (**Content · Style · Logic**), :kbd[⌘⇧2]. Selecting an element switches the Inspector from Page to Element on its own. It edits what the selected element _is_ and _says_: its kind, its attributes, its text, and, for component instances, their settings. Select an element on the canvas or in [Outline](/docs/studio/design/layers), then click **Content** at the top of the Inspector.

Each tab renders under a header naming the tab and what it is pointed at: the selected element, or the document when nothing is selected. With no file open the tab offers **Open a page…**; with a file open and nothing selected it asks you to click anything on the canvas. **Style** and **Logic** ask for the same thing in the same words, so the whole Inspector reads as one requirement rather than three. The tab you were last on comes back with the file, because the choice is remembered per document.

![The Content tab for a selected link showing the Element and Link sections](https://jxsuite.com/content/docs/images/properties-panel.png)

## The Element section

Every element starts with the same basics:

- **Tag**: the element's type. Change it to turn a `div` into a `section`, a `p` into an `h2`. Like other fields, it carries a **value-source** chip: switch it from **Fixed value** to **Formula** and the element becomes an `a` when it has somewhere to go and a `div` when it doesn't, wrapping the same content either way. You build that formula in the same operator editor you use everywhere else, with one difference: a tag has to be a name the page can be built from before it runs, so the editor offers only the two operators that choose between names, `?:` and `switch`, and no formula catalog. There is no _Mixed text_ option here either, because a tag is a name and not something you assemble from other text. The tag is settled when the element is created; see [Choosing an element's tag](/docs/framework/concepts/expressions#choosing-an-elements-tag).
- **ID** and **Class**: the element's identifier and CSS classes. **Class** carries a value source chip, so it can come from a signal or a template.
- **Text Content**: the element's text, shown when it has no child elements. Inside a repeater it can also draw an item's body instead, and then reads **Content**. See **[Show an item's body](/docs/studio/design/repeaters#show-an-items-body)**.
- **Hidden**: a checkbox that removes the element from the rendered page without deleting it. Bind it to a signal to hide the element only while that signal is true.

## Where a value came from

Every row's label carries a **provenance chip** that answers one question before you type: where does the value in this box come from? It has four states.

- **Set here**: an accent dot. This element carries the value itself; click the dot to clear it.
- **Inherited**: amber, and it names its donor. A component prop left alone on the instance reads _from the component default_, and clicking it opens the component that defines it.
- **Default**: nothing at all. An unset row with nothing behind it draws no chip, because a badge on every empty row is noise.
- **Bound**: violet, naming the signal, the value inside it such as `nav › data › sections`, or the formula the value comes from. Click it to open that entry in the [Data panel](/docs/studio/logic/data), with its row already expanded. A binding whose entry this page no longer defines still names it, but does not offer the jump.

A collapsed section's heading carries the same states as a tally: one dot for each state present inside it, and hovering reads them out, as in **2 set here · 1 bound**. The dots only report; click the heading to open the section.

:::doc-tip
The same four states appear on the [Style tab](/docs/studio/design/style-inspector) and on the [Logic tab](/docs/studio/logic/events), read against those tabs' own cascades. One vocabulary, three surfaces.
:::

## Attribute sections

Below the basics, Studio shows only the attributes that apply to the selected element's type, grouped into sections: **Identity**, **Link**, **Media**, **Form**, **Table**, and **Accessibility**. An image gets its source, alt text, and loading behavior; a form input gets its name, placeholder, and validation attributes; a plain `div` gets almost none of these. The image source field has **Upload** and **Browse** buttons beside it, so you can add a new picture to the project or pick one you already have without leaving the tab ([Media](/docs/studio/projects/media)). Sections that already have values open automatically.

Links get special treatment. On an `a` element, the **Link** row pairs a kind picker (**Internal Page**, **External URL**, **Anchor**, **Email**, **Phone**) with the matching input; choosing **Internal Page** lists your site's pages so you pick a destination instead of typing a path. The **Open in** attribute becomes a dropdown of the standard targets. Both carry the **value source** chip described under [Make any value dynamic](#make-any-value-dynamic), so a link can come from a signal or be built from a template such as `/blog/${state.slug}`. While it is bound the kind picker steps aside, and choosing **Fixed value** again brings it back with the link you had.

Buttons and inputs get an **Interactive** section holding the two [popover](/docs/framework/concepts/overlays) invoker attributes. **Opens Popover** is a picker over the popovers this document declares, not a text field, and it takes a value source like any other row. An id that names nothing does nothing, an id that names the wrong panel is worse, and neither says anything when you get it wrong. A popover declared in another file is not in the list, so the picker keeps whatever value is already there and offers **Type an id…** for the rest. **Action** chooses `toggle`, `show` or `hide`.

`popover` itself is a global attribute and lives in **Identity**, beside `hidden`. Its value is one of `auto`, `manual` or `hint`. `auto` is the one you almost always want, and the only one that closes on Escape and on a click outside. Whether the popover is currently _open on the canvas_ is a view control, not a value in the file: see [The canvas](/docs/studio/interface/canvas).

Anything not covered lives in the **Custom** section: click **+ Add attribute** and type the attribute's name. It starts with the value `true`; edit the value inline, or remove it with the **Remove** button at the end of its row. A custom attribute bound to data is drawn like any other bound attribute: its chip names the state entry it reads, and its value source picker changes or removes the binding.

## Make any value dynamic

Beside the label of every bindable row sits a **value source** chip naming, in plain words, how that value is produced. Click it and a picker opens listing the sources this row accepts, all at once, so any one of them is a single action away. Across Studio the whole vocabulary is four names:

- **Fixed value**: a value you type here, the same every time.
- **From data…**: the current value of a signal, or of a value inside it, picked from a list.
- **Mixed text**: your words with placeholders that fill in from your data. The row shows each placeholder as a tag with its name and current value. Click one to change what it reads, its format or its fallback, or click **Edit as text** to type around them. See **[Dynamic tags](/docs/studio/editing/dynamic-tags)**.
- **Formula**: computed from other values, built up operator by operator.

Those four names are the same everywhere a value can be produced from something else: the Content tab, the [Style tab](/docs/studio/design/style-inspector), the [Logic tab](/docs/studio/logic/events) and the operands inside a formula all say them the same way. Which of them a given row offers follows what the document format accepts in that position: an attribute, a component setting or the text content take **Fixed value**, **From data…** or **Mixed text**. A row with only one possible source shows its name and nothing to click.

Studio remembers what you had at each source for the rest of the session, so switching away and back restores your value rather than resetting it, and typing a `${` into a fixed value doesn't swap the widget out from under your cursor. **From data…** is dropped from the picker when the document has nothing to point at yet; the signals it offers come from the document's state, so declare them first in the **[Data panel](/docs/studio/logic/data)**. Once the canvas has rendered, the list also offers the values inside each signal, labelled by their path, and a name containing a slash is written for you in the form the document needs. Inside a **[repeating list](/docs/studio/design/repeaters)** it also offers the current item and its fields.

## Component settings

When the selection is a component instance, a **Component Settings** section lists the options the component exposes (see **[Working with components](/docs/studio/design/components)**). Each one gets a control matched to its type: a checkbox for on/off options, a number field, a dropdown for a fixed set of choices (the **Options** the component lists for that setting in its [Data panel](/docs/studio/logic/data)), a media picker for images, a color control for colors, with your project's color tokens in its picker and a swatch that shows a picked token's color. Its value source chip switches the prop between a fixed value, a signal, and mixed text; its provenance chip says whether the value is set on this instance or still the component's own default. **→ Edit definition** opens the component itself, and a **Usage** section beneath counts and lists the other files that place it. A component with no options declared yet says so instead of showing an empty section, and a tag the project's library doesn't know says that instead. When you have the component's **own definition** open instead, the section is titled **Component Defaults** and edits what the component ships: the fallback each setting takes when a page doesn't supply one. Same controls, different question: on an instance you're overriding, in the definition you're deciding what there is to override.

A setting shows the value the instance really has, wherever the file keeps it. Most instances keep their settings in `$props`, but a page written by hand or by an agent often uses the attribute shorthand instead, `"attributes": { "props.tag": "Intro" }`, and Component Settings reads that too. So does an attribute named like a built-in element property (such as `title` or `role`), a setting written straight on the instance (`"tag": "Intro"` beside `tagName`), and a built page's `data-jx-props` payload. When the file holds a setting in more than one of these, the row shows the one the page draws. When the value lives anywhere but `$props`, hovering the provenance dot says where, for example _Set by the props.tag attribute_. An attribute that only shares a setting's name, such as `ribbon`, never reaches the component, so it stays under **Custom** and the setting reads from `$props`. Text you type into a component on the canvas is saved to the same place the row reads from (see [Text inside components](/docs/studio/editing/writing#text-inside-components)).

Editing a setting changes it where it lives. Typing new text into a `props.*` setting keeps it in that attribute, even if you empty the field first: an emptied field holds empty text, and the provenance dot clears the setting and removes the attribute. A value that place can't carry moves the setting into `$props` and removes it from where it was in the same step, so one undo puts both back. The shorthand holds plain text only, so a binding from **From data…** or **Mixed text**, a checked box, or a number picked from a list moves. So does a binding on a setting held in an attribute such as `title`, because the component reads that attribute once, when it first appears, and would never see the data change. After any edit the setting lives in one place, and clearing it removes every copy, so an old value can't come back. A `props.*` attribute that delivers a setting is not listed under **Custom**; one that names no setting the component declares still is, so nothing on the element is hidden.

An on/off setting written as the text `"false"` shows unchecked. Unchecking one that the component turns on by default writes `false` rather than clearing it, since clearing would turn it straight back on. A component from an npm package works the way HTML does instead: an on/off attribute is on whenever it's present, and unchecking removes it.

## Several elements at once

In [Outline](/docs/studio/design/layers), shift-click a row to extend a range and :kbd[⌘]-click (:kbd[Ctrl] on Windows and Linux) to add one element at a time.

The **attribute** rows then edit the whole selection: typing into one writes the same value to every selected element as **one** undoable step. Where the selected elements disagree about an attribute, its chip reads **Mixed** and names how many are involved, rather than showing one element's value as though it spoke for the rest. Typing sets them all; clicking the chip clears them all.

The **Element** section and **Component Settings** stay pointed at the _primary_, the last element you added to the selection.

## What lives elsewhere

- **A page's layout, title, and SEO fields** are on the Inspector's **Page** tab, covered in **[Page settings and frontmatter](/docs/studio/editing/frontmatter)**.
- **Repeaters, conditions, events**, and a custom element's observed attributes and CSS interface are on the **[Logic tab](/docs/studio/logic/events)**, because wiring a condition and wiring a click handler are the same job. Select a repeating list and Content says so rather than drawing an empty accordion: its items, filter, sort and template are all wiring, so the tab offers an **Open Logic** button instead.
- **Breakpoints and color schemes** are defined once, for the whole project, in _Project Settings > Contexts_. See **[Breakpoints](/docs/studio/design/breakpoints)**. Choosing which one to work in is the pane context bar's job, so adding a breakpoint never costs you your element selection.

## Layout elements

A page's **[layout](/docs/studio/projects/pages-layouts-components)** puts its own content around yours: a header, a footer, a `<noscript>`. Those regions render dimmed and carry a `LAYOUT · layouts/base.json` chip, so it's clear at a glance which parts aren't coming from the page you're on, and clicking one selects it: the tab shows a read-only **Layout Element** section with the element's tag, its classes, and the layout file it comes from. (The containers that merely _wrap_ your page content stay ordinary, or the whole document would dim.)

Layout content is not editable from the page that uses it, because one page must not silently rewrite the header of every other. **Open Layout →** opens the layout file in a pane beside the page, with that same element already selected, and from there it's ordinary editable content.

:::doc-note
Every field writes a key on the selected element in the open file: attributes into `attributes`, component props into `$props`. The file format is described in **[Components](/docs/framework/concepts/components)**.
:::

## Next

- Style the same selection in the **[Style inspector](/docs/studio/design/style-inspector)**.
- Give it behavior in the **[Logic tab](/docs/studio/logic/events)**.
- Bind attributes and props to real data in **[Logic](/docs/studio/logic)**.
