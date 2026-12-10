---
status: ready
disposition: implement
claims:
  - spec.md#5.3
requires: []
workspaces:
  - packages/runtime
  - packages/compiler
  - packages/studio
  - packages/ui
  - examples
  - sites
  - specs
  - docs
size: L
---

# A template string is text in every position, and a typed property value comes from a JSON pointer binding

## Context

`specs/spec.md` §5.3 now carries a leading Partial marker (line 272):

> **Status: Partial.** The rule under Shape 3 that a single expression keeps its own type is the current behaviour, and it is superseded. The planned rule: a template string is text in every position, and a typed property value is a JSON pointer binding (`{ "$ref": "#/state/…" }`, §7.1), not a `${…}` template. An attribute whose value is absent keeps its removal rule (§8.3); how that case reads under the new rule is settled before the change lands. Until then the runtime, the build-time scope and the compiler still read one whole `${…}` as its expression's value.

The rule it supersedes is the Shape 3 bullet at line 380, "A single expression keeps its own type". A template that is exactly one `${…}` gives the expression's value (`"${state.items.length === 0}"` is `false`, `"${state.icons[state.name]}"` is `undefined`), and any text around it makes a string. §8.3 depends on that: a whole-value template on an attribute yields a boolean that `booleanAttrValue` writes as presence or enumerated, and a `null` removes the attribute.

The rule was written before the JSON pointer concept was settled. The decision is that a typed value comes from a pointer binding, `{ "$ref": … }`, and that a template string is text. Under the current rule one spelling means two things: `"${state.count}"` is a number and `"${state.count}%"` is a string, so a reader cannot tell a property's type from its spelling. A `$ref` names the value it reads.

**What the code does today** (read at `origin/main`, 89bb6754b):

- `packages/runtime/src/runtime.ts`: `isSingleExpression` (line 1542), which reads `templateExpressions` (`packages/schema/src/guards.ts:363`). `evaluateValueTemplate` (1568) serves Shape 3 state entries (1210), attribute bindings (`applyAttributes` at 3676; its `bindTemplate` at 3707 removes an attribute when the value is `null` or `undefined`), text children (`renderTemplatedChild` at 2426 and 7024) and form values (`resolveFormValue`, around 5378). `evaluateTemplateValue` (1603) is exported, and Studio's canvas calls it (`packages/studio/src/canvas/iframe-entry.ts:546`, `iframe-tags.ts:20`).
- `packages/compiler/src/shared.ts`: `templateValueSource` (1754) and `evaluateStaticTemplate` (1763) both branch on `isSingleExpression`, which is imported from the runtime (line 33) and re-exported (line 119). `packages/compiler/src/site/site-build.ts` runs the same test in `evaluateMapTemplate` (2946 to 2951).
- Targets: `packages/compiler/src/targets/compile-client.ts:283` and `compile-element.ts:857` call `templateValueSource`.
- Tests that pin the rule: `packages/runtime/tests/runtime.test.ts` (171, and 467 to 470), `packages/runtime/tests/evaluate-template-value.test.ts`, `packages/compiler/tests/compile-client.test.ts` (834 to 836), `compile-element.test.ts` (177 to 180), `runtime-parity.test.ts` (30 to 34, the "intentional divergences" block), `prerender-runtime-state.test.ts`, `prerender-eligibility.test.ts` (216).
- The user docs state the same rule: `docs/framework/concepts/elements.md:115` says a template whose single expression yields `null` removes the attribute.

**What is missing.** The spec does not yet say what a typed value looks like where a whole-value template is used today: a computed-children splice (§8.4), a boolean attribute's removal (§8.3), and an expression that is more than one read (a conditional, a fallback, a comparison). The pointer grammar reads a value and computes nothing (§7.1), so those cases need a named state entry.

**Scope.** The census figure this plan starts from is about 641 whole-value template uses in about 122 documents, mostly in Studio surfaces (`packages/studio/src/surfaces`), the UI kit (`packages/ui/components`), `examples/` and `sites/`. A raw grep over those trees finds far more lines (1551 in the surfaces alone), because it also matches TypeScript string literals that are not Jx templates. Slice TV1.1 replaces the grep figure with a parser-based count before any file is edited.

### Census (TV1.1)

Counted by `JSON.parse` over every git-tracked `.json` and `.jxn` file, 910 files after excluding `*.schema.json`, `node_modules` and `dist`. A use is a string value that is exactly one `${…}`, checked with `templateExpressions` (`packages/schema/src/guards.ts`) so that the one expression spans the whole string. Not counted: 837 whole templates in text positions, under `textContent` or `innerHTML` or as text children (strings in a `children` array), because the flip does not change them.

Positions: a state entry sits under a `state` key; a `$props` value sits under `$props`; a child is a whole template that is the `children` value itself; an attribute sits under `attributes` or has an HTML attribute name (`data-*` and `aria-*` included, with `hidden` and `open` counted by name); a property is any other element key, style values such as `fontWeight` included.

| Package | Documents | State entry | Attribute | Property | Child | $props | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| packages/studio | 90 | 2 | 757 | 13 | 0 | 81 | 853 |
| packages/ui | 49 | 27 | 342 | 21 | 0 | 17 | 407 |
| sites | 12 | 2 | 25 | 30 | 1 | 0 | 58 |
| examples | 6 | 2 | 6 | 16 | 1 | 0 | 25 |
| **Total** | **157** | **33** | **1130** | **80** | **2** | **98** | **1343** |

By property name, the 25 largest and the rest grouped:

| Property | State entry | Attribute | Property | Child | $props | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `title` | 2 | 111 | 0 | 0 | 0 | 113 |
| `label` | 0 | 17 | 0 | 0 | 56 | 73 |
| `aria-label` | 0 | 58 | 0 | 0 | 0 | 58 |
| `hidden` | 0 | 45 | 0 | 0 | 0 | 45 |
| `value` | 0 | 32 | 0 | 0 | 11 | 43 |
| `id` | 0 | 30 | 0 | 0 | 0 | 30 |
| `data-prop` | 0 | 27 | 0 | 0 | 0 | 27 |
| `data-jx-region` | 0 | 26 | 0 | 0 | 0 | 26 |
| `src` | 0 | 26 | 0 | 0 | 0 | 26 |
| `data-state` | 0 | 25 | 0 | 0 | 0 | 25 |
| `aria-current` | 0 | 21 | 0 | 0 | 0 | 21 |
| `data-field` | 0 | 21 | 0 | 0 | 0 | 21 |
| `data-path` | 0 | 21 | 0 | 0 | 0 | 21 |
| `aria-labelledby` | 0 | 18 | 0 | 0 | 0 | 18 |
| `data-value` | 0 | 17 | 0 | 0 | 0 | 17 |
| `tabindex` | 0 | 15 | 0 | 0 | 2 | 17 |
| `href` | 0 | 15 | 0 | 0 | 0 | 15 |
| `selected` | 0 | 14 | 0 | 0 | 1 | 15 |
| `data-kind` | 0 | 14 | 0 | 0 | 0 | 14 |
| `aria-expanded` | 0 | 12 | 0 | 0 | 0 | 12 |
| `data-size` | 0 | 12 | 0 | 0 | 0 | 12 |
| `aria-describedby` | 0 | 11 | 0 | 0 | 0 | 11 |
| `checked` | 0 | 1 | 0 | 0 | 10 | 11 |
| `color` | 0 | 0 | 10 | 0 | 1 | 11 |
| `data-disabled` | 0 | 11 | 0 | 0 | 0 | 11 |
| 313 other names | 31 | 530 | 70 | 2 | 17 | 650 |

The parser count is 1,343 uses in 157 documents, all in these four packages. It does not reproduce the figure of about 641 uses in about 122 documents, and the method behind that figure is not recorded. Three facts bound the gap. The four trees named under Scope (`examples/`, `sites/`, `packages/ui/components`, `packages/studio/src/surfaces`) hold 1,309 uses in 148 documents, and the other 34 sit in `packages/ui/stylebook` (29) and `packages/studio/tests` (5). Dropping the `aria-*` and `data-*` names from those four trees leaves 625 uses in 121 documents, the nearest subset found, which is a coincidence check and not a reconciliation. And the walk is not complete: the 257 `.jxn` files are KDL, so `JSON.parse` rejects every one of them, 209 of them contain `${`, and three sit in the four trees (`examples/project.jxn`, `sites/jxsuite.com/project.jxn`, `sites/test-blank/project.jxn`). The `.ts` specimens named in Implementation step 1 are outside this walk. From TV2 on, the parser count above is the census figure, and the grep estimate is superseded.

A style value is a text position under the Decided rule, so a whole-value template in a `style` object keeps its template and does not move to a pointer. The 17 style-value uses found in `examples/` (for example `${state.task.done ? 'line-through' : 'none'}` in `components/task-item.json`) stay templates, and they are not deferred to a compiler change. TV2.1 is done for `examples/` except the computed child in `examples/pages/advanced/markdown-blog.json`, which waits for TV3.2; its `sites/` half is still open, so the TV2.1 row stays open.

## Outcome

§5.3 becomes Implemented. The leading marker flips to `> **Status: Implemented.**`, and the Shape 3 bullet is rewritten to the pointer rule. Shapes 1, 2, 4 and 5 keep their text. The spec sections that depend on the old rule (§6.1 to §6.5, §8.3, §8.4) change in the same release, as listed under Specs & docs.

## Decisions

- **Decided:** a template string is text in every position it can stand in: a state entry, an element property, an attribute, a style value, a text child. A `${…}` is interpolated into a string, so a property written `"${state.count}"` holds the count as text. In a text position the DOM does not change, because a text node holds the same characters either way.
- **Decided:** a typed property value comes from a pointer binding, `{ "$ref": … }`. Inside a repeater row the pointer is `{ "$ref": "$map/item/…" }`, the spelling §7.2 documents and `canonicalMapRef` accepts. A `$ref` keeps the type of the value it reads, as it already does for attributes and properties (§6.5, §8.3).
- **Decided:** a conditional, a fallback or a comparison is never written inline in a pointer. It is a named state entry (a Shape 5 `$expression` using `?:`, `??` or a binary operator, §19.4 and §19.4b; or a Shape 4 Function when it needs a body), and the binding points at that entry. A pointer reads a value and computes nothing (§7.1), and an expression node is not a position an attribute value can hold.
- **Decided:** the migration lands before the rule flips. A `${…}` that is one read becomes a `$ref` with the same value under the current rule, so the uses can move while the runtime still reads templates the old way. The flip comes in a later change, once the census shows no whole-value template left in a typed position. The two rules disagree on the same document, so the flip is not put behind a flag.
- **Decided:** A `null` or `undefined` value removes the attribute, because under the text rule a template never yields `null`, so a `$ref` inside `attributes` is the only route to an absent attribute.
- **Decided:** It is a build error; `jx build` and `jx validate` report it and name the pointer form, because a warning would let the wrong element ship.

## Implementation

Each step lists the existing functions it touches so a reviewer can check the change against them.

1. **Census (TV1.1).** Walk every document in `examples/`, `sites/` and the Studio surfaces (`.json` documents, and the `.ts` specimens that build one), and count the string values that are exactly one `${…}`. Group the counts by package, by property and by position (text, attribute, property, state entry, child). Reconcile the total to the census figure, and record the table in Context before any file changes.
2. **Migration (TV2.1 to TV2.3).** Convert each use to its pointer form, by package. Every conversion keeps the current output, so these slices land before the rule flips:
   - `"${state.x}"` becomes `{ "$ref": "#/state/x" }`.
   - `"${$map.item.x}"` becomes `{ "$ref": "$map/item/x" }`. Raw grep counts for the four trees: `label` 142, `key` 96, `title` 54, `name` 53.
   - `"${state.x || null}"` on an attribute, removed when empty, becomes a named `?:` entry over `#/state/x` with `null` as `initial`, referenced by `$ref`.
   - `"${state.disabled ? '' : null}"` on a presence attribute becomes a named `?:` entry with `""` as `value` and `null` as `initial`.
   - `"${state.a === state.b}"` and other comparisons become a named Shape 5 entry, referenced by `$ref`.
   - A text position (`textContent`, a text child, a mixed template such as `"${state.count} items"`) keeps its template, because the flip does not change its output. Only typed positions move.
   - Per package: `examples/` (8 documents, 36 raw lines) goes first, because readers copy from it. `sites/` (24 documents, 122 raw lines, including `sites/jxsuite.com`) follows. `packages/ui/components` (41 files, 408 raw lines) carries the kit's removal idioms; the migration needs no sign-off, only the flip does. `packages/studio/src/surfaces` (103 files, 1551 raw lines, including TypeScript literals) is the largest share. A surface is a Jx document mounted by `mountSurface()`, so its `.json` changes, and the tests that compare its render change with it.
3. **Runtime flip (TV3.1).** In `packages/runtime/src/runtime.ts`, a template string always goes through `evaluateTemplate` and yields text. `evaluateValueTemplate` (1568) is removed, and its callers move: the Shape 3 state computed (1210) becomes text, the attribute writer (3707) reads `$ref` only, and `resolveFormValue` (around 5378) reads the pointer. The attribute `write` in `applyAttributes` (3676) keeps `null` and `undefined` removal for `$ref` values bound under `attributes` (open item 1). `evaluateTemplateValue` (1603) changes meaning for Studio's canvas, which reads a template's live value for editor tooling; the canvas either reads the pointer's value or takes the text. `isSingleExpression` (1542) survives only where the boolean build error (open item 2) and the children splice need it, and is removed otherwise.
4. **Build time and targets (TV3.1).** In `packages/compiler/src/shared.ts`, `templateValueSource` (1754) always emits a template literal, and `evaluateStaticTemplate` (1763) always returns the interpolated string, so `runtime-parity.test.ts`'s divergence block becomes an agreement block. `evaluateMapTemplate` in `packages/compiler/src/site/site-build.ts` (2946) follows the same rule, and its children splice keeps the whole-value rule until TV3.2. `compile-client.ts:283` and `compile-element.ts:857` change with `templateValueSource`. The re-export at `shared.ts:119` goes once nothing imports it.
5. **Boolean build error (TV3.1, open item 2).** The compiler's document walk reports a whole-value template on a property or attribute whose type is boolean, and `jx build` and `jx validate` both report it, naming the pointer form. Detection reuses `isSingleExpression` and `templateExpressions` (`packages/schema/src/guards.ts`), which stay.
6. **Attribute removal and computed children (TV3.2).** Settle open item 1 in the attribute writer, and give §8.4 its pointer form: the build's template pass accepts a `$ref` as the whole `children` value, and a `$ref` that resolves to an array is spliced in. The spec does not allow a `$ref` as a child member today, so §8.4 gains that form in the same release.

## Tests

- **Runtime.** Rewrite `runtime.test.ts` 467 to 470 ("a single expression keeps its own type") to the text rule, and add pointer cases: a `$ref` to a boolean in an attribute writes presence; a `$ref` to `null` in `attributes` removes the attribute; a `$ref` to `null` on `hidden` writes nothing. Rewrite `evaluate-template-value.test.ts`. The brace-counting cases at `runtime.test.ts` 171 stay with the scan, which the build error still uses.
- **Compiler.** `compile-client.test.ts` 834 to 836 and `compile-element.test.ts` 177 to 180 flip to text. `runtime-parity.test.ts` becomes an agreement test for `${state.n}`. `prerender-runtime-state.test.ts` and `prerender-eligibility.test.ts` (216) keep their runtime-only and missing-scope cases.
- **Build error.** A new test for each boolean case the build error covers, asserting that the message names the pointer form.
- **Migration parity.** For every migrated document, the DOM rendered from the template and from the pointer is equal in happy-dom. This is the proof for the behaviour-preserving slices, and it runs over the census table.
- **Studio and UI kit.** `packages/studio/tests` (`canvas-render.test.ts` and the surface render tests) and `packages/ui/tests` (31 files that load kit documents) run against the migrated documents.
- **Coverage.** Every touched workspace keeps its `coverageThreshold`, and raises it where its worst file rises. Branches removed with `evaluateValueTemplate` go with their tests, so no threshold is lowered.

## Specs & docs

- **`specs/spec.md` §5.3, in place.** The leading marker flips to `> **Status: Implemented.**`. The Shape 3 bullet (line 380, now marked as superseded) is rewritten to the pointer rule. The Shape 3 Implemented marker (line 382) is rewritten to name the functions that exist after the flip. No heading is renumbered.
- **§6.1 to §6.5.** The examples that write a typed value as a template (`"hidden": "${state.items.length === 0}"`, §6.1) become pointers to a named entry. The §6.5 table's "Inline computed binding used in exactly one place" row becomes text-only, and "Prefer `${}` for single-use reactive bindings" is reversed.
- **§8.3.** The boolean paragraph (line 746) and the removal paragraph (line 757) are rewritten to the outcome of open item 1, and the `aria-haspopup` example becomes a named entry.
- **§8.4.** Computed children take the pointer form, and the splice rule is restated (TV3.2).
- **The fragment.** Each substantive spec change is recorded with `bun run spec:change spec.md minor -m "<what changed>"`. This change's fragment records the marker and this plan, and it is minor because it adds a documented, planned rule. The implementing change records its own fragment; `minor` follows the program's table for an `implement` (`plans/README.md`, release levels), and its changelog sentence names the author-visible change, that a whole-value template no longer keeps its type.
- **User docs.** `docs/framework/concepts/elements.md` (line 115, the null removal sentence and the single-expression text) and every page `bun run docs:sync` names change in the same change set. `docs/framework/concepts/functions.md` cites §5.3 and is checked by `bun run docs:check`.
- **Audit record.** `plans/spec/README.md` keeps its §5.1 to §5.3 line. It verifies the code for Shapes 1 to 3, which still ships until the flip, and the implementing change rewrites the line.
- **Landing.** The pull request that closes the last slice deletes this file and removes it from every `requires` (there are none).

## Acceptance

- `bun scripts/docs/check-plans.ts` passes with this plan claiming `spec.md#5.3`, the only open item in §5.3.
- `bun run docs:status` passes, and the §5.3 leading marker is the open item the plan claims.
- The census table is in Context, and its total is the census figure, about 641 uses in about 122 documents, with any difference explained.
- After TV2.1 to TV2.3, the migration parity test renders every migrated document identically under the template and under the pointer.
- After TV3.1, a parser-based scan finds no whole-value template in a typed position across `examples/`, `sites/`, `packages/studio/src/surfaces` and `packages/ui/components`, and a whole-value template on a boolean is a build error in test.
- After TV4.1, the §5.3 marker reads Implemented, and `bun run docs:check`, `bun run docs:status`, `bun run docs:spec-release`, `bun run docs:prose`, `bun run docs:section-refs` and `bun scripts/docs/check-plans.ts` all pass with this file deleted.
- Both open items have recorded sign-off before any slice in TV3 starts.

## Slices

| Slice | Scope                                                                                                             | Claims      | State |
| ----- | ----------------------------------------------------------------------------------------------------------------- | ----------- | ----- |
| TV1.1 | Census: parser-based count by package, property and position, reconciled to the census figure; table into Context | spec.md#5.3 | done  |
| TV2.1 | Migrate `examples/` and `sites/` to pointer forms (behaviour-preserving)                                          | spec.md#5.3 | open  |
| TV2.2 | Migrate `packages/ui/components` and its tests (behaviour-preserving)                                             | spec.md#5.3 | open  |
| TV2.3 | Migrate `packages/studio/src/surfaces` and its tests (behaviour-preserving)                                       | spec.md#5.3 | open  |
| TV3.1 | Runtime and compiler flip to the text rule; boolean build error (open item 2)                                     | spec.md#5.3 | open  |
| TV3.2 | Attribute removal (open item 1); §8.4 computed-children pointer form                                              | spec.md#5.3 | open  |
| TV4.1 | Marker to Implemented; Shape 3 rewritten; §6 and §8 text; user docs; fragment; this plan deleted                  | spec.md#5.3 | open  |
