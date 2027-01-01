---
title: "Expressions"
description: "Declarative $expression trees in Jx: the blessed operator set, aggregates, conditionals, named formulas, and where expressions may appear."
spec:
  - spec.md#19
  - spec.md#19.4c # named formulas, call, calling one from a template, the packaged formulas
code:
  - packages/runtime/src/expression.ts
  - packages/schema/src/expressions.ts
  - packages/schema/src/dynamic-tag.ts
  - packages/schema/src/tag-expressions.ts
---

# Expressions

> **Studio writes this format for you.** The **fx** mode on value fields and the formula editor ([Formulas and expressions](/docs/studio/logic/formulas)) generate everything below, and this page documents the JSON if you want to hand-edit a file, review a diff, or understand what the chips represent.

An `$expression` is a computation or state change written as JSON structure instead of JavaScript source. One operator is applied to a `target`, optionally with a `value`. Because the whole thing is data, schema tooling can validate it, Studio can render it as editable chips, and the compiler can analyze it without parsing code.

The smallest complete expression is a dark-mode toggle handler:

```json
{
  "$expression": {
    "operator": "=",
    "target": { "$ref": "#/state/darkMode" },
    "value": { "operator": "!", "target": { "$ref": "#/state/darkMode" } }
  }
}
```

Expressions sit on the middle rung of the escalation ladder. Prefer the least powerful form that does the job:

| Rung                     | Power   | Use when                                  |
| ------------------------ | ------- | ----------------------------------------- |
| `$ref` binding           | Lowest  | Reading a state value                     |
| `${}` template           | Low     | Single-use computed read                  |
| `$expression`            | Mid     | Declarative computation or state mutation |
| `$prototype: "Function"` | Highest | Logic not expressible as structure        |

## Expression nodes

Every node has the same three fields:

| Field      | Required          | Description                                                             |
| ---------- | ----------------- | ----------------------------------------------------------------------- |
| `operator` | Yes               | A token from the blessed set (see below)                                |
| `target`   | Yes               | The operand the operator acts on: a `$ref`, a literal, or a nested node |
| `value`    | By operator arity | The right-hand operand: a `$ref`, a literal, an array, or a nested node |

Nodes nest: a `target` or `value` may itself be a node, with no inner `$expression` wrapper, which appears only at the state entry or handler boundary. `counter = counter + 1` becomes:

```json
{
  "$expression": {
    "operator": "=",
    "target": { "$ref": "#/state/counter" },
    "value": { "operator": "+", "target": { "$ref": "#/state/counter" }, "value": 1 }
  }
}
```

Operands resolve exactly like any [`$ref`](/docs/framework/concepts/references). State paths are always explicit JSON Pointers (`#/state/counter`), never raw `state.counter` strings, and `$map/` paths resolve through iteration context as elsewhere.

## Pure and mutating operators

Every operator is one of two modes, and the mode is never declared; it follows from the operator:

- **Pure** operators compute and return a value, mutating nothing: unary (`!`, `-`), arithmetic, comparison, logical, conditionals, aggregates, and the method operators below. A pure expression used as a state entry is a computed value, read via `$ref` or `${}` like any other.
- **Mutating** operators write to their `target` and return nothing: assignment (`=`, `+=`, `-=`, `*=`, `/=`) and the array-mutation methods (`push`, `pop`, `shift`, `unshift`, `splice`). A mutating expression is a handler, bound to events.

```json
{ "operator": "push", "target": { "$ref": "#/state/cart" }, "value": { "$ref": "$map/item" } }
```

```json
{
  "operator": "splice",
  "target": { "$ref": "#/state/cart" },
  "value": [{ "$ref": "$map/index" }, 1]
}
```

`push`/`unshift` take a single `value`; `splice` takes an argument array (`[start, deleteCount, ...items]`); `pop`/`shift` take none. The full operator set is closed and enumerated in the [operator reference](/docs/framework/reference/operators). Anything outside it fails `jx build` and `jx validate`, and logic that needs more escalates to a [function body](/docs/framework/concepts/functions).

## Aggregates

`reduce`, `map`, and `filter` are pure operators over an array `target`. Their `value` is a per-item expression evaluated once per element, with the same `$map/` context that [mapped lists](/docs/framework/concepts/lists) use:

| Reference                   | Bound during aggregation        |
| --------------------------- | ------------------------------- |
| `{ "$ref": "$map/item" }`   | The current array element       |
| `{ "$ref": "$map/index" }`  | The current zero-based index    |
| `{ "$ref": "$reduce/acc" }` | The accumulator (`reduce` only) |

A cart total, `acc + item.price * item.qty`, seeded by `initial`:

```json
{
  "operator": "reduce",
  "target": { "$ref": "#/state/cart" },
  "initial": 0,
  "value": {
    "operator": "+",
    "target": { "$ref": "$reduce/acc" },
    "value": {
      "operator": "*",
      "target": { "$ref": "$map/item/price" },
      "value": { "$ref": "$map/item/qty" }
    }
  }
}
```

`reduce` requires `initial`; `map` and `filter` must not declare it. Aggregates compose by nesting, so a `filter` node can be the `target` of a `reduce`.

## Conditionals

`?:` selects between two results. Its fields follow the ECMAScript conditional: `target` is the test, `value` the result when true, `initial` the result when false. All three are required. Else-if chains nest another `?:` in `initial`.

```json
{
  "operator": "?:",
  "target": { "operator": ">", "target": { "$ref": "#/state/cart/length" }, "value": 10 },
  "value": "Cart full",
  "initial": "Keep shopping"
}
```

`switch` is value-keyed selection, mirroring element-level [`$switch`](/docs/framework/concepts/switching): `target` is the discriminant, `cases` maps its **string form** to results, `default` is optional.

```json
{
  "operator": "switch",
  "target": { "$ref": "#/state/status" },
  "cases": { "loading": "Please wait…", "error": { "$ref": "#/state/errorMessage" } },
  "default": { "$ref": "#/state/data/title" }
}
```

For fallbacks, prefer `??` (nullish coalescing) over `||` when `0`, `""`, or `false` are legitimate values, because it substitutes only for `null` and `undefined`.

## Pure method operators

Genuine `String.prototype`, `Array.prototype`, and `Number.prototype` methods are operators too, with the receiver in `target` and arguments in `value` (a bare scalar, or an array for multiple). Only **pure** methods qualify; where the original mutates, the ES2023 change-by-copy name stands in (`toSorted`, not `sort`).

```json
{ "operator": "toUpperCase", "target": { "$ref": "#/state/name" } }
```

```json
{ "operator": "padStart", "target": { "$ref": "#/state/code" }, "value": [6, "0"] }
```

Evaluation is null-safe: a missing receiver yields `undefined` rather than throwing. The full method table is in the [operator reference](/docs/framework/reference/operators).

## Named formulas and `call`

A pure expression entry with `parameters` is a **named formula**: a reusable computation instead of a computed value. Inside its body, parameters resolve through the `$args/` scheme:

```json
{
  "lineTotal": {
    "parameters": [
      { "name": "price", "type": { "text": "number" } },
      { "name": "qty", "type": { "text": "number" }, "default": 1 }
    ],
    "$expression": {
      "operator": "*",
      "target": { "$ref": "$args/price" },
      "value": { "$ref": "$args/qty" }
    }
  }
}
```

The `call` operator invokes it: `target` is the callee pointer, `value` the positional argument list, ordered by the declared `parameters` (omitted arguments take their `default`):

```json
{
  "operator": "call",
  "target": { "$ref": "#/state/lineTotal" },
  "value": [{ "$ref": "$map/item/price" }, { "$ref": "$map/item/qty" }]
}
```

A callee may also be a pure standard-library global through `window#/`, gated by a closed allowlist (`Math.*`, `JSON.*`, `Object.keys`/`values`/`entries`/`fromEntries`, `Number.*`, `Array.from`/`isArray`/`of`, `parseFloat`, `structuredClone`, …). Impure platform functions (`fetch`, `alert`, `Math.random`, `Date.now`) are deliberately absent; side effects belong to [Function entries](/docs/framework/concepts/functions).

```json
{
  "operator": "call",
  "target": { "$ref": "window#/Math/max" },
  "value": [{ "$ref": "#/state/a" }, { "$ref": "#/state/b" }, 0]
}
```

Formulas declared in the project file `state` are available on every page. The pure ones that read no project data are also available inside every component of the project (see [Project formulas](/docs/framework/concepts/props-and-scope#project-formulas)). A catalog of ready-made composite formulas ships with Studio's palette. See the [formula catalog](/docs/framework/reference/formulas).

A formula may not call itself, directly or through other formulas. The build fails and names the chain (`subtotal → lineTotal → subtotal`), and `jx validate` reports the same chain. A chain the build cannot see, such as a formula handed to another as an argument and called there, stops with an error after 64 nested calls. Inside a formula, `$args/` also resolves within `reduce`, `map` and `filter`.

### Calling a formula from a template

A named formula is an ordinary function of state, so a template string calls it directly, with any further arguments written as literals:

```json
{
  "tagName": "time",
  "textContent": "${state.formatDate($map.item.data.date, {\"dateStyle\":\"long\"})}"
}
```

`formatDate` here is one of the catalog's formulas, copied into the page's `state`. It formats in the page's own language, and it returns an empty string for a missing date where `Intl/formatDate` alone would throw. `formatNumber`, `relativeTime`, `notEmpty`, `orBlank` and `escapeHtml` are its companions for printing a stored value.

Declaring a formula costs a page nothing. A pure named formula is a function, not state, so `jx build` resolves each call where it resolves the template and then drops the formula. A page whose only state is a formula still builds as plain HTML (see [How compilation works](/docs/framework/build#static-detection)). The formula ships to the browser only when something left for the browser still calls it.

### A parameter's type can describe its input

A parameter's `type` is display text (`{ "text": "number" }`), a JSON Schema, or both in one object. The text is what a reader sees; the schema is what a tool builds an input from. This is how `formatDate` declares its options:

```json
{
  "name": "options",
  "optional": true,
  "type": {
    "text": "Intl.DateTimeFormatOptions",
    "type": "object",
    "properties": {
      "dateStyle": { "enum": ["full", "long", "medium", "short"] },
      "timeStyle": { "enum": ["full", "long", "medium", "short"] }
    }
  }
}
```

Neither half changes how the formula evaluates.

## Structured tags

A `${…}` in a template string is JavaScript, and it stays JavaScript. Most bindings are far simpler than that, though: a value read from a path, perhaps passed through a formula, perhaps with a fallback, perhaps one of several values tried in turn. `@jxsuite/schema/dynamic-tag` reads exactly that subset, so a tool can show a binding as fields and write it back unchanged:

```text
tag     := "!"{0,2} source ( op source )* ( op literal )?
source  := pipe | "(" tag ")"
op      := "??" | "||"
pipe    := "state." ident "(" pipe ( "," literal )* ")" | path
path    := root ( "." ident | "?." ident | "[" key "]" | "?.[" key "]" )*
root    := "state" | "item" | "index" | "$map" | "$page" | "$site"
key     := string | number
literal := a JSON value | a single-quoted string
```

| Expression                                                        | Read as                                     |
| ----------------------------------------------------------------- | ------------------------------------------- |
| `$map.item.data.title ?? ''`                                      | The row's title, or nothing                 |
| `state.entry.data.seo?.image?.alt ?? ''`                          | A path with optional steps and a fallback   |
| `state.formatDate($map.item.data.date, {"dateStyle":"long"})`     | A path through a formula, with an argument  |
| `!state.entry.data.premium`                                       | A path, negated                             |
| `state.entry.data.seo?.title \|\| state.entry.data.title \|\| ''` | Two paths tried in turn, then a fallback    |
| `(item.image ?? '') \|\| '/x.jpg'`                                | A tag in parentheses, with its own fallback |
| `state.price * 1.2`                                               | Not a tag: arithmetic                       |
| `state.a ? state.b : ''`                                          | Not a tag: a ternary                        |

The functions are `parseDynamicTag(expr)`, which takes the text inside one `${…}` and returns the tag or `null`; `printDynamicTag(tag)`; `dynamicTagLabel(tag)`, a readable name from the last meaningful path segment (`featuredImage` is "Featured image", and so is `featuredImage.src`, because `src`, `url` and `value` say how a value is held and not what it is); `dynamicTagPipes(tag)`, every value a tag reads in order; and `templateSegments(template)`, which splits a whole template string into literal text, tags and custom expressions.

Three rules make it safe to build an editor on:

- **Nothing is guessed.** An expression outside the grammar is `null`, never a near match. Show it as custom code and keep it as written.
- **One tag uses one operator.** JavaScript refuses `??` beside `||` unless one of them is in parentheses, so a chain is all `??` or all `||`, and a tag in parentheses is how the two are combined.
- **A literal keeps its text.** `''` stays `''` and an options object keeps its spacing, because a literal is printed from the text it was read from.
- **White space is tolerated in four places and written one way.** The reader accepts it around the tag, around an operator, around the commas between arguments and inside the parentheses. The printer writes none around the tag or inside the parentheses, one space on each side of the operator, and a comma and a space between arguments. So print a tag only when you changed it: `templateSegments` hands back each tag's verbatim source for the ones you did not.

## Reading the event

Handlers receive the DOM event, and the `event#/` reference scheme reads it without escalating to code. It resolves only inside an expression used as an event handler:

```json
{
  "tagName": "input",
  "oninput": {
    "$expression": {
      "operator": "=",
      "target": { "$ref": "#/state/name" },
      "value": { "$ref": "event#/target/value" }
    }
  }
}
```

## Where expressions appear

An `$expression` is valid in three positions:

1. **As a `state` entry**, a named, reusable operation. A pure entry is a computed value; a mutating entry is a handler you bind with `"onclick": { "$ref": "#/state/toggleTheme" }`, exactly like a Function entry.
2. **Inline as an event handler value** on any element, in place of a `$ref` to a function.
3. **As an element's `tagName`**, described in [Choosing an element's tag](#choosing-an-elements-tag) below.

Prefer the named form when reused; the inline form for single-use handlers.

## Choosing an element's tag

Sometimes one element should be a link when it has somewhere to go and a plain box when it doesn't, wrapping the same content either way. Write the choice in `tagName`:

```json
{
  "tagName": {
    "$expression": {
      "operator": "?:",
      "target": { "$ref": "#/state/href" },
      "value": "a",
      "initial": "div"
    }
  },
  "attributes": { "href": "${state.href}" },
  "children": ["…your content, written once…"]
}
```

Use `switch` when there are more than two, and give it a `default`, because an element with no tag can't exist:

```json
{
  "tagName": {
    "$expression": {
      "operator": "switch",
      "target": { "$ref": "#/state/level" },
      "cases": { "1": "h1", "2": "h2", "3": "h3" },
      "default": "p"
    }
  }
}
```

Three rules make this different from every other formula:

- **Every branch is a tag name, not a formula.** You choose _between_ tags; you don't compute one. That's what lets Studio tell you at authoring time that `"A LINK"` isn't a tag, instead of the page breaking in a browser.
- **The tag is decided once, when the element is created**, and isn't re-read afterwards. Changing it later would mean throwing the element away and building a new one, taking your content's focus, typed-in values and scroll position with it. If a tag needs to change in response to something, that's a `$switch`, which swaps content rather than the element itself.
- **`jx validate` warns when the same file writes the value the choice reads**, for example a button that sets `href`, because the element would keep the tag it was created with. Studio shows the same warning in Problems when you save. The check follows derived values back to what they read, and it cannot see changes made by a sidecar script.

:::doc-note
A component's own `tagName`, the name at the top of the file, is always a plain name, as is a `$head` entry's. Those become a custom element's registered name and a tag in the page head, which can't vary per instance.
:::

:::doc-warning
**A built page does not allow a chosen tag yet.** `jx build` stops with an error when a page that needs JavaScript has one. Move the element into a component, or give it a literal `tagName`.
:::

## How it works

An expression lowers to the same target a `body` string would, but the function is constructed from the node tree and never parsed from a string, so no `eval` or `new Function` is involved. A mutating expression becomes a handler over the reactive `state` proxy (`(state, event) => { state.darkMode = !state.darkMode; }`); a pure expression becomes a `computed()`, recomputing whenever the state it reads changes. See [Reactivity](/docs/framework/concepts/reactivity).

References inside a node resolve in a fixed order:

```text
1. $map/       — iteration context
2. $reduce/acc — fold accumulator (reduce only)
3. $args/      — named-formula parameters
4. event#/     — handler event context
5. #/state/    — current component scope
6. parent#/    — explicitly passed props
7. window#/    — global window properties
8. document#/  — global document properties
```

In production, `?:` and `switch` evaluate only the taken branch. In Studio's editor the interpreter runs with a trace that evaluates every branch, which is how each chip carries a live value badge.

## Rules

- The operator set is **closed**. `jx build` and `jx validate` refuse an unknown operator; escalate to a Function `body` instead.
- A mutating node may only be a handler's top step or a statement in a structured body. Nested as an operand, as a named formula's top step or inside a tag choice, it fails the build.
- Nested nodes take no `$expression` wrapper; it appears only at the entry or handler boundary.
- State operands are explicit `$ref` pointers, never raw `state.x` strings.
- `reduce` requires `initial`; `map` and `filter` must not declare it. `?:` requires `target`, `value`, and `initial`.
- `switch` matches on the discriminant's string form, because JSON keys are strings.
- `event#/` resolves only in handler position. A computed entry, a named formula, a structured body with `parameters`, a lifecycle hook (`onMount`, `onUnmount`, `onAdopted`) and a tag choice run with no event, so reading `event#/` in one fails the build.
- `call` targets a named formula or a blessed global. A formula that reaches itself is a build error, and any chain deeper than 64 calls stops with an error.

## Related

- [Operator reference](/docs/framework/reference/operators): every blessed token
- [Formula catalog](/docs/framework/reference/formulas): composite formulas in Studio's palette
- [Statements](/docs/framework/concepts/statements): multi-step bodies built from expression nodes
- [Functions and modules](/docs/framework/concepts/functions): the escape hatch to real JavaScript
- [Reactivity](/docs/framework/concepts/reactivity): how computed values track their inputs
- [Formulas and expressions in Studio](/docs/studio/logic/formulas): the visual editor for all of this
