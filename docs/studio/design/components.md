---
title: "Working with components"
description: "Turn a selection into a reusable component in Jx Studio, wire its props, add slots, preview it with test values, and run it in your browser."
code:
  - packages/studio/src/editor/convert-to-component.ts
  - packages/studio/src/create/element-name.ts
  - packages/studio/src/component-props.ts
  - packages/studio/src/panels/pane-context.ts
  - packages/studio/src/surfaces/pane-context.ts
  - packages/studio/src/panels/properties-panel.ts
  - packages/studio/src/panels/provenance.ts
  - packages/studio/src/editor/insert-component.ts
  - packages/studio/src/utils/prop-choices.ts
  - packages/studio/src/panels/site-panel.ts
  - packages/server/src/preview-harness.ts
  - packages/studio/src/services/live-components.ts
---

# Working with components

A component is a piece of design you build once and use everywhere: a card, a header, a pricing row. Each use is an _instance_; edit the component and every instance follows. This page covers the component workflows on the Design canvas; the bigger picture of what belongs in a component lives in **[Pages, layouts, components](/docs/studio/projects/pages-layouts-components)**.

## Convert a selection into a component

The natural way to make a component is to design it in place first, then promote it:

1. Build the element on the canvas: structure, styles, content.
2. Right-click it (on the canvas or in [Outline](/docs/studio/design/layers)) and choose **Convert to Component**.
3. Give it a tag name (lowercase, with a hyphen, like `pricing-card`) and click **Convert**. Studio suggests one from the element, checks the name as you type against the rule the browser itself applies to custom element names, and won't let you collide with an existing component.

![The Convert to Component dialog with a tag name filled in](https://jxsuite.com/content/docs/images/convert-to-component.png)

Studio saves the component as its own file in the project's `components/` folder, with your element wrapped inside the new component element exactly as you built it (same tag, id, styles and children), swaps your selection for an instance of it, and adds it to the [Insert palette](/docs/studio/design/elements) and the **Components** section of the [Site panel](/docs/studio/interface#the-site-panel). Drop more instances anywhere from there. If the component's slots need attention, Studio files it on **[Problems](/docs/studio/interface/problems-and-progress)** naming the component file, so it stays listed until you fix it.

A value the element shows from the page's state becomes a prop of the component, with the page's value passed into the instance. An element is not converted when it uses something a component cannot see: a function, a computed value, a data source, a private entry, a repeating list's item, project or page information, or page state inside an event handler. Studio says which.

**Add new** does the same from the other direction: press :kbd[⌘N] (:kbd[⌘⌥N] in a browser), choose **Component**, type a name such as `Pricing card`, and pick **Start from: Current selection**. The tag is derived from the name (`pricing-card`; a one-word name like `Hero` becomes `site-hero`), and the selection is converted exactly as above. **Blank** starts an empty component instead, and **Copy of…** starts from an existing one. See **[Pages, layouts, and components](/docs/studio/projects/pages-layouts-components#create-one)**.

To open a component from an instance, right-click the instance and choose **Edit Component**, or click **→ Edit definition** under **Component Settings** on the Content tab.

## Edit a component and every instance follows

Save a component and every open canvas redraws its instances with the new version at once: pages, layouts, and the specimens in the [Stylebook](/docs/studio/design/stylebook). Its card in the **Components** section redraws too. The same happens when the file changes outside Studio, for example from another editor, a `git pull` or an assistant, unless you have the component open with unsaved changes. In that case your open copy wins, and saving it updates the canvases. On the desktop app and the development server, the Library's previews of the pages that use a changed component are drawn again too.

## Props: the component's options

Props are the knobs an instance can turn: the card's title, its image, whether it's featured. A component's props come from its state: every plain value you declare in the component's **Data** panel becomes a prop, with that value as its default. See **[Logic](/docs/studio/logic)** for declaring state.

On an instance, the [Content tab](/docs/studio/design/properties) shows a **Component Settings** section with a fitting control per prop (checkbox, number field, dropdown, media or color picker). It shows each setting wherever the instance keeps it, in `$props` or in the `props.*` attribute shorthand, and edits it there (see [Component settings](/docs/studio/design/properties#component-settings)). A prop whose state entry lists **Options** (its `enum`) is a dropdown of exactly those values, whatever its type, and an npm package's prop is one when its manifest types it as a union of literals such as `'sm' | 'lg'`. A value an instance holds that is no longer an option stays listed, marked _not an option_, until you pick another. Each prop can also be _bound_: click the **value source** chip beside its label and pick **From data…** for a signal, or **Mixed text** for a value that mixes text and data, so the instance follows live data instead of a fixed setting. Inside a **[repeater](/docs/studio/design/repeaters)**, **From data…** also lists the current item's fields, so each card can read its own `item.data.title`. It is the same three-rung choice, spelled the same way, that every other bindable row in Studio offers. See **[Formulas and expressions](/docs/studio/logic/formulas)**.

With the component's own definition open, the same section becomes **Component Defaults**: the values here are the ones the component ships, so a page that sets nothing gets these. There's no _from the component_ badge and no **→ Edit definition** link, because you're already there.

Each prop row also says where its value came from, in the same four-state chip the [Style tab](/docs/studio/design/style-inspector) uses. It is the same question asked of a second cascade:

- A prop you have filled in on this instance carries an accent **set here** dot; click it to clear the prop and hand it back to the component.
- A prop you have left alone, where the component declares a default, reads _from the component default_ in amber. Its tooltip states the default, and clicking it opens the component that defines it, so you can read the default rather than guess at it.
- A prop that is bound reads in violet, naming the signal it follows (or _a template_ / _a formula_ when it follows one of those).
- A prop with no value and no declared default draws nothing at all, because a badge on every empty row is noise.

**→ Edit definition** at the foot of the section opens the component. Below it, a **Usage** section counts the other places the project places this component (_Used on 2 pages and 1 other file_, or _Not used yet_) and lists those files; click one to open it. When the count cannot be taken the heading reads **Usage · unknown** and says so, with a **Retry**: "we could not check" and "nothing uses this" are answers you must never confuse.

## Slots: openings for content

By default an instance renders exactly what the component defines. A **slot** is a deliberate opening. Add a `slot` element inside the component definition, and whatever an instance holds as children flows into that opening. Give slots names to offer several openings (a card with an icon slot and a body slot). In [Outline](/docs/studio/design/layers), slots show a **▣** badge; hover it for the slot's name. Layouts distribute page content the same way.

## Try test values

A component file open on its own renders with its defaults, but defaults are often empty. Open the context bar's **resolving with** popover and you get one field per prop, stacked; type a value to see the component render with it, live on the canvas at every breakpoint. Numbers, `true`/`false`, and lists in JSON form are understood as such; anything else counts as text. Each field sets the same value the **Data** panel's **On canvas** field sets for that prop, so the two always agree, and both run one command, `canvas.setStateValue`, so a script or the assistant can set a value by name.

Test values are never saved into the component, and clearing a field returns the prop to its default. **Open in Browser** runs the component on a page of its own with the test values you set, where its handlers run for real; see **[Editors and views](/docs/studio/interface/modes#open-in-browser)**.

A component's other states work the same way. A menu that opens on a click is only ever drawn closed on the editing canvas, because nothing you click there runs. Open the **Data** panel, expand the value that holds the state, and set it in the **On canvas** field to draw the component that way. It is not saved either. See **[Set a value for the canvas](/docs/studio/logic/data#set-a-value-for-the-canvas)**.

## Run a component in your browser

The canvas shows you a component. To use one, with its buttons, forms and scripts doing what they will do on a real page, press **Open in Browser** (:kbd[⇧⌘O] on macOS, :kbd[Ctrl+Shift+O] on Windows/Linux) while the component's file is the open document. Your browser opens the component on its own, on a page that holds nothing else. That page still has your site's styles, fonts and `<head>`, and the same site data a real page gets, so the component looks and behaves the way it will once it's placed. It has no layout around it.

Your test values come along. Whatever you set in the **resolving with** popover is what the component opens with, and the page keeps them when it reloads. Keep editing and it reloads as you type, unsaved changes included, in the same tab every time. A changed test value is the one thing that waits for you: press **Open in Browser** again and the same tab takes the new values, or goes back to the defaults if you cleared them.

Test values only apply to a tab that Studio opened. The address in that tab carries a key belonging to this preview session, so you can reload it or copy it into another browser while the preview is running. Once Studio closes, or if someone types an address of their own, the component opens with its defaults and a line above it says the test values were not applied.

A component opens even when some of its props have no value yet. It renders with its defaults, and a line above it names the props that have neither a default nor a test value, so an empty-looking component tells you why. Two things are left out on purpose, and the page says so when it happens: a test value written as an expression (text containing `${`), because a web address carries plain values only, and a set of values too large to fit in an address.

A **layout** opens the same way. Open the layout's file, press **Open in Browser**, and you get the layout wrapped around a labeled placeholder for each slot it has, with its navigation and links working.

:::doc-note
This needs the desktop app or the dev server, which serve your project live. A component written in a format other than `.json` or `.jxn` can't be opened on its own, and the page that opens says so.
:::

:::doc-note
A component is a plain file (`components/pricing-card.jxn`, in [Jx Notation](/docs/framework/concepts/jxn-files)), and converting also records a reference to it in the page's `$elements` list. The format is described in **[Components](/docs/framework/concepts/components)**.
:::

## Next

- Repeat a component once per item of a list with **[Repeaters](/docs/studio/design/repeaters)**.
- Insert instances from the **[Insert palette](/docs/studio/design/elements)**, the Site panel's **Components** cards, or the **Components** heading of the slash menu and the canvas **+**. However you insert one, Studio adds the component to the page's imports in the same step, so the page always resolves the element it shows.
