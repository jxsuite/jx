---
title: "Components"
description: "How Jx components work: self-describing JSON, state management, a component's own script, custom elements, and the shadow-DOM opt-in."
spec:
  - spec.md#16.1 # root-level handlers and attributes are the host's
  - spec.md#16.6
  - spec.md#16.9
  - spec.md#16.4
  - spec.md#16.10 # an upgrade replaces the prerendered nodes
  - spec.md#16.11 # form association
code:
  - packages/compiler/src/shadow.ts
  - packages/runtime/src/css.ts
  - packages/runtime/src/form-association.ts
  - packages/compiler/src/targets/compile-element.ts
  - packages/runtime/src/runtime.ts
---

# Components

> **Studio writes this format for you.** This page documents the underlying JSON, which is useful when you want to hand-edit a file, review a diff, or understand what the visual tools produce.

A Jx component is a single `.json` file. All state, computed values, and functions are declared in `state`. A component that needs a module of its own carries it too, so a component never needs a second file.

## A component is one file

```json
{
  "$id": "Counter",
  "state": {
    "count": 0,
    "increment": {
      "$prototype": "Function",
      "body": "state.count++"
    }
  },
  "tagName": "my-counter",
  "children": [
    { "tagName": "span", "textContent": "${state.count}" },
    { "tagName": "button", "textContent": "+", "onclick": { "$ref": "#/state/increment" } }
  ]
}
```

## The four shapes of a state entry

Every entry in `state` is one of four shapes, and you can tell which by looking at it. Nothing declares the shape; the entry's own structure decides.

### Shape 1: a naked value

A JSON scalar, array, or plain object with no reserved keys:

```json
{ "state": { "count": 0, "name": "World", "tags": [] } }
```

### Shape 2: a typed value

An object with a `default` property and optional `type`:

```json
{
  "state": {
    "count": {
      "type": { "$ref": "#/$defs/Count" },
      "default": 0,
      "description": "Current counter value"
    }
  }
}
```

A typed value can limit itself to a fixed set of values with JSON Schema's `enum`. On a component, that set is what the setting offers: Studio draws it as a dropdown on every instance.

```json
{
  "state": {
    "align": { "type": "string", "enum": ["start", "center", "end"], "default": "start" }
  }
}
```

### Shape 3: a computed template string

A string containing `${}` syntax:

```json
{
  "state": {
    "fullName": "${state.firstName} ${state.lastName}",
    "isEmpty": "${state.items.length === 0}"
  }
}
```

A string that is one `${}` from end to end keeps the expression's own value, so `isEmpty` is a real boolean; any text around it makes the value a string. See [State](/docs/framework/concepts/state#shape-3-computed-templates).

### Shape 4: a prototype (`$prototype`)

An object with `$prototype` for functions and data sources:

```json
{
  "state": {
    "increment": {
      "$prototype": "Function",
      "body": "state.count++"
    },
    "userData": {
      "$prototype": "Request",
      "url": "/api/users/",
      "method": "GET"
    }
  }
}
```

## A component's script

When functions grow complex, or need an `import`, write them as a module the component carries with it and name it with `$src: "#client"`:

```json
{
  "tagName": "my-counter",
  "state": {
    "count": 0,
    "increment": { "$prototype": "Function", "$src": "#client" },
    "decrement": { "$prototype": "Function", "$src": "#client" }
  },
  "children": [
    {
      "tagName": "script",
      "attributes": { "type": "module" },
      "textContent": "export function increment(state) {\n  state.count++;\n}\n\nexport function decrement(state) {\n  state.count = Math.max(0, state.count - 1);\n}\n"
    }
  ]
}
```

The first parameter is always `state`, the component's reactive scope. `this` is never used.

The module script is TypeScript, and the component is still one file. It is never drawn as an element: `jx build` bundles it per component and writes no `<script>` for it, and Studio's canvas and Live Preview import it in the browser. In a [`.jxn` component](/docs/framework/concepts/jxn-files#a-documents-script) the module is plain multi-line text with no escaping. A module several components share is a `.js` or `.ts` file, named by its path in `$src`. See [Functions and modules](/docs/framework/concepts/functions#modules).

## Custom elements

A component whose `tagName` contains a hyphen is a custom element:

```json
{
  "tagName": "user-card",
  "state": {
    "username": "Guest",
    "status": "offline"
  },
  "children": [{ "tagName": "h3", "textContent": "${state.username}" }]
}
```

Custom elements render to the **light DOM**. Nothing attaches a shadow root, so scoping is done with selectors instead: a component's own rules are prefixed with its tag name, and a nested element with its own `style` gets a generated `.<tagName>-<n>` class.

```css
sty-card {
  color: red;
}
sty-card .inner {
  color: blue;
}
```

:::doc-note
This cuts both ways. Your page CSS **can** reach into a component and restyle it, which is handy when you want it and the reason a stray global rule can change a component you didn't touch. There is no encapsulation boundary to stop either one.
:::

**Handlers written at the root listen on the element itself.** An `onclick`, `onkeydown` or `ontoggle` beside `tagName` attaches to the host, with the component's own `state` and the host as `event.currentTarget`. That is where a component's contract belongs: a row's activation or a panel's keyboard handling arrives at the element, not at a wrapper it had to render to hear it.

**Attributes written at the root are written on the element itself.** An `attributes` block beside `tagName` sets them on the host when it connects, and a `${}` template or a `$ref` there follows the component's state. Use it for what the element is to the page around it, such as a `role`, an `aria-label` built from a prop, or a `data-variant` the component's own style selects with `&[data-variant="accent"]`. A value that resolves to `null` removes the attribute. Where an instance writes the same attribute, the component's value wins. A built page writes these on the prerendered element too, so the styles apply before any script runs.

```json
{
  "tagName": "menu-row",
  "state": {
    "value": "",
    "activate": {
      "$prototype": "Function",
      "body": [
        { "stopPropagation": true },
        { "dispatchEvent": "select", "detail": { "$ref": "#/state/value" }, "bubbles": true }
      ]
    }
  },
  "onclick": { "$ref": "#/state/activate" },
  "children": [{ "tagName": "slot" }]
}
```

### What a built page shows before the script runs

On a built site every instance of a component is already in the page's HTML: its text, the rows of its lists, the case its `$switch` starts on, and the starting value of any state a handler changes. A crawler, and a reader whose JavaScript has not loaded yet, sees the component as it first appears.

When the component's module loads, the element draws itself again and takes over. The two renders are the same markup, and the swap happens in one step, so nothing moves on screen. The elements themselves are new, though, so anything a visitor did to the first ones in that short window does not carry over: focus, text typed into a field, the scroll position of an inner panel, a `<details>` opened or closed, a playing video. Children you placed inside the component are the exception. They are moved into the new render, not rebuilt.

A component with nothing that can change (no handler, no function or request in its `state`, no `$switch`, and no list over anything but a literal array) is plain HTML and loads no module at all.

### Lifecycle hooks

A component can run code at three moments by declaring a function under a reserved name in its `state`:

| Entry       | Receives        | Runs                                                       |
| ----------- | --------------- | ---------------------------------------------------------- |
| `onMount`   | `(state, host)` | Once, after the element is first inserted and has rendered |
| `onUnmount` | `(state)`       | Each time the element is removed from the document         |
| `onAdopted` | `(state)`       | When the element is moved into another document            |

`onMount` is handed the element itself as its second argument, which is what a behavior that measures, focuses or observes its own element needs. It runs once per element: moving the element, or removing it and putting it back, does not run it again, while `onUnmount` runs on every removal. Hooks behave the same in Studio and in a built site.

```json
{
  "tagName": "auto-focus",
  "state": {
    "onMount": {
      "$prototype": "Function",
      "parameters": ["state", "host"],
      "body": "host.querySelector('input')?.focus()"
    }
  },
  "children": [{ "tagName": "input" }]
}
```

## Opting into a shadow root

If you want that boundary, ask for it per component:

```json
{
  "tagName": "sd-card",
  "$shadow": "open",
  "style": { "border": "1px solid", "& .inner": { "color": "blue" } },
  "children": [
    { "tagName": "div", "className": "inner", "children": ["hello"] },
    { "tagName": "slot" }
  ]
}
```

Or for the whole project, with `"defaults": { "shadow": "open" }` in the project file. A component's own `$shadow` always wins, including `"$shadow": false`, which is how you keep one component in the light DOM when everything else moved.

The build emits a **declarative shadow root**, so the component paints correctly before any JavaScript runs:

```html
<sd-card>
  <template shadowrootmode="open">
    <link rel="stylesheet" href="/components/sd-card.css" />
    <div class="inner">hello</div>
    <slot></slot>
  </template>
  <p>your slotted content, out here where the slot can project it</p>
</sd-card>
```

The live preview (Open in Browser) renders it into a shadow root too. The Studio canvas keeps every component in the light DOM, so you can select and edit inside it.

### What changes

|                             | Light DOM (default)                     | `$shadow`                                  |
| --------------------------- | --------------------------------------- | ------------------------------------------ |
| Page CSS reaches in         | yes                                     | no                                         |
| `<slot>`                    | emulated: children are moved into place | real slot distribution                     |
| Your styles are scoped by   | the tag name                            | `:host`                                    |
| Stylesheet lives in         | the page `<head>`                       | the shadow root                            |
| Forced light or dark scheme | followed                                | not seen: the visitor's OS setting applies |

**Slots are the difference that matters.** The light-DOM emulation _moves_ your children into the component's rendered tree. A real slot leaves them where they are and projects them, so they stay your page's children, your page's CSS still styles them, and the component reaches them with `::slotted()`.

:::doc-tip
Write `:host` in your styles either way. In a shadow component it stays `:host`, and a state like `:hover` or `.wide` is written `:host(:hover)` for you; in a light one, the build and Studio turn `:host` into the component itself, and `:host(.wide)` into `sd-card.wide`. That means the same style object works in both modes, so flipping `$shadow` doesn't silently break your CSS.
:::

`closed` works too, and means what the standard says: nothing outside can reach the root, not even your own scripts via `element.shadowRoot`. Use it when you mean it.

## Form controls

A component that holds a value can take part in a `<form>` the way a native control does. Declare `"formAssociated": true` on it:

```json
{
  "tagName": "star-rating",
  "$shadow": "open",
  "formAssociated": true,
  "formValue": { "$ref": "#/state/value" },
  "state": { "value": "3", "required": false, "disabled": false },
  "children": [
    { "tagName": "input", "attributes": { "type": "number" }, "value": { "$ref": "#/state/value" } }
  ]
}
```

The state keys are HTML's own names for a control's state, and each one is optional:

| The form                                       | Your component                                                                                              |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| is submitted                                   | `formValue` is sent under the element's `name` attribute. `null` sends nothing.                             |
| is validated                                   | With `required` true and an empty `value` (or `checked` false), the element is `:invalid` and blocks submit |
| is reset                                       | `value` and `checked` return to what the element started with                                               |
| sits in a disabled `<fieldset>`                | `disabled` becomes true, and goes back when the fieldset is enabled                                         |
| has a `<label for>` pointing at your component | Clicking the label focuses the first `input`, `textarea` or `select` inside, which is named by the label    |

:::doc-warning
Leave `formValue` out when the component is in the light DOM and renders a native control that carries the `name` itself. That inner control is already inside the form and submits on its own, so a `formValue` would send the value twice. A shadow-root component needs `formValue`, because nothing inside a shadow root reaches the form.
:::

A browser without `ElementInternals` ignores the declaration: the component renders and works as before, it just is not wired to the form.

## Props and encapsulation

Props are passed via `$props` on an instance node, which is the only mechanism for crossing component boundaries. List the component's file in `$elements` and instantiate it by the `tagName` that file declares (`my-card` here):

```json
{
  "$elements": [{ "$ref": "./card.json" }],
  "children": [
    {
      "tagName": "my-card",
      "$props": {
        "title": "Static string",
        "count": { "$ref": "#/state/count" }
      }
    }
  ]
}
```

Signal scope is bounded at the component level. No implicit scope leaking. A project's formulas are functions rather than signals, so a component can call them without being passed anything: see [Project formulas](/docs/framework/concepts/props-and-scope#project-formulas).

In a `.jxn` document, `tsc` checks each prop against the component's `state`: a name the component does not declare, or a value its entry cannot hold, is an error at the prop. See [Component props](/docs/framework/concepts/type-checking#component-props).

An instance can sit inside another component's own `children` as well as on a page or in a slot, and the build expands it at every level, props resolved against the enclosing component's state. See [Components inside components](/docs/framework/build#components-inside-components) for what the compiler writes and the one shape it refuses (a component that renders itself with the same props).

The live runtime refuses that shape too, with the same words. A component that instantiates its own tag inside its own `children`, forwarding the same props, is stopped at the level where the props repeat: that instance stays an empty element, the console reports `Component <my-card> renders itself: my-card → my-card …`, and the rest of the page, its siblings and every other `<my-card>` included, renders as usual. The refused element also dispatches a bubbling `jx-error` event (an `ErrorEvent`, with the diagnostic as its `error` and `message`), so a page can listen for the refusal where a console line is out of reach. A component that renders itself with props that change at each level (a tree node) is allowed up to 32 levels deep in the runtime as in the build; past that it is reported the same way, with the chain it walked. Slot content does not count: `<my-card><my-card></my-card></my-card>` written on a page is two instances, not a component rendering itself. One shape only the runtime can meet, a component whose `onMount` or a later state change flips a `$switch` into its own tag again, is ended by the same 32-level cap rather than by the cycle check, because at that point the runtime cannot tell a component looping from a user opening one more level of a tree.

## When a component cannot render yet

A component whose render throws with the values it was given (a card that formats an empty `date` with `Intl/formatDate`, say) is reported the same way: `Jx: <my-card> was not rendered:` in the console and a `jx-error` event from the element, with the rest of the page drawn around it. In the live runtime that is not final. A prop bound to data that arrives later, such as a collection the page loads after its first render, reaches the component after it connected, so when one of the component's props changes the runtime draws it again, and its `onMount` runs once a render succeeds. The same error is reported once, not on every attempt.

`onMount` receives the component's state and the element, and runs with the element as `this`, as a built site runs it. A prop named like a property every element has, such as `title` or `lang`, reaches the component from a parent's `$props` even when it changes after the component connected.

A component can be moved. Appending an instance to another parent, or removing it and inserting it again, keeps its state, what it drew and the children slotted into it. On a built site its effects stop while it is out of the document and start again when it returns, so `onUnmount` and `onMount` run around the move and a `Request` entry fetches again.
