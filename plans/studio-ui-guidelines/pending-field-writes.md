---
status: stub
disposition: implement
claims: []
requires: []
size: M
---

# A write still pending when the author undoes, redoes or chords to another tab lands in the moment it was typed in

## Context

An enabling plan: it claims nothing. It was written for the transaction contract (`specs/studio-ui-guidelines.md` §9.1 and §9.2, now Implemented), which landed without requiring it.

`specs/studio-ui-guidelines.md` §4.4 says a text field writes when typing pauses and again on `change`, and promises nothing about a write still waiting when the author presses ⌘Z or changes tab by chord (`document.nextTab`, which need not blur the field). In that moment the timer fires, or leaving the field writes, and re-applies the typing: after ⌘Z it discards the redo entry, and across a chord tab switch it lands in the other document, because the writers resolve their target when the write fires, not when it was typed (`writeProperty` and `commitStyle` read `activeTab.value`; the signals panel reads its plans at fire time; the schema form calls its latest `onChange`; `debouncedStyleCommit`'s timers are never dropped).

The design this plan would carry: one registry of every pending field write in `packages/studio/src/ui/field-input.ts` (the draft layer's timers, each `fieldCommits()` instance, `debouncedStyleCommit`'s map, and the head, SEO, schema-form and signals maps folded onto `fieldCommits()`), with `undoDocument` / `redoDocument` (`src/editor/shortcuts.ts`) and tab activation flushing it first, so ⌘Z takes back the burst just typed and nothing lands in a document it was not typed into. The Logic tab (`panels/events-panel.ts`) and the expression editor (`ui/expression-editor.ts`) already drop their pending edits when the element or tab they were typed against changes; settings-head flushes on a structural change and on dispose.
