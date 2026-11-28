# imports.md audit

Audited against 31ae328e on 2026-09-26.

## Verified

- §1.3 (`$elements`: `{ $ref }` fetched and registered through `defineElement`, a bare string side-effect imported): packages/runtime/src/runtime.ts (`registerElements`), packages/compiler/src/site/site-build.ts, packages/runtime/tests/runtime-gaps-elements.test.ts.
- §3.1–§3.2 (runtime `$ref` registration, depth-first and skipping defined tags; bare-string `import()` that warns and does not block, rewritten to `/node_modules/` for the dev server): packages/runtime/src/runtime.ts (`registerElements`), packages/runtime/tests/runtime-gaps-elements.test.ts.
- §4.1 (`GET /__studio/components` with `dir`, jx and npm entry shapes): packages/server/src/studio-api.ts, packages/schema/src/component-meta.ts (`componentMetaFrom`), packages/server/tests/studio-api-gaps.test.ts. The route holds; that the other backends' `discoverComponents` produce no npm entries is §2's item.
- §4.4–§4.5 (`POST /__studio/packages/add` and `/remove` running `bun add` and `bun remove`, with optional `dev` and `dir`): packages/server/src/studio-api.ts, packages/server/tests/studio-api-gaps.test.ts.
- §7's two class cells (`**Adopted**` ECMA-262, `**Borrowed**` WHATWG HTML) are conformance classes and hold: packages/runtime/src/runtime.ts (dynamic `import()`), packages/compiler/src/site/site-build.ts (the project `imports` map is never serialised; the only import map emitted is the client runtime's, from packages/compiler/src/site/client-runtime.ts). The WHATWG note's "fixed two-entry object" is stale: `CLIENT_RUNTIME_MODULES` names two modules and emits up to four keys (each exact specifier plus its `lit-html/` or `@vue/reactivity/` prefix key). It is note prose rather than an open item, so no plan owns it; it is left for whichever change next edits §7's note or compiler.md §12.
- Informative: §1 (parent of §1.1–§1.4), §3 (parent of §3.1–§3.2), §4 (parent of §4.1–§4.5), §7 (Standards Alignment).

## Dispositioned without a plan

Nothing: no stale cell, roadmap or Subset gap. The whole-spec header stays `Partial` and carries no preamble marker, so it is not an item of its own.

## Spec-wide decisions

- The studio canvas's two gaps in §1.1 and §1.4 have one root cause (project-level `imports` and `$elements` are applied as though written relative to the open document) and one decision (where the rebase happens), and rebasing `$elements` is the precondition for §1.4's resolved-path dedup, so one plan owns both sections.
- The directive-name restriction in §6 was split with parser.md §7 at census; the detail phase merged the two halves into one plan, `plan:_shared/collection-directive-elements`, which claims both sections and requires `plan:imports/cem-discovery-on-every-backend` (its tag-name resolution reads that plan's `discoverNpmComponents`); the build collector it extends is imports.md §1.3's, landed.
- §2 is judged on every Studio backend, not on the dev server alone: the desktop app is the end-user path, so a feature only the dev server serves is open. That qualification lives in §2's marker alone. §5 (landed) describes the Packages panel's package sections as drawn from what §2 discovers, which is true on every backend.
- The `requires` graph inside this spec has no edge between the imports plans: `plan:imports/canvas-project-context` requires `plan:studio/canvas-injects-context` (the one `injectContext` call and the recording layout loader it fills); §1.4's build half has landed (imports.md §1.3), and a card click now imports as a drop does (imports.md §5.1, landed). `plan:imports/cem-discovery-on-every-backend`, `plan:imports/cem-route-payload` and `plan:imports/packages-route-payload` require nothing.
- Markers owned elsewhere are edited conditionally. `plan:imports/cem-discovery-on-every-backend` rewrites the "only the dev server" clause of desktop.md §6.2 only where that marker still stands; imports.md §5 and studio.md §5.4 are already clear of it.
- `packages/server/src/studio-api.ts` has three readers of a dependency's manifest, one per plan: the components scan (`plan:imports/cem-discovery-on-every-backend`, which also always deletes the local `Cem`, `CemModule` and `CemDeclaration`), the `/__studio/packages` list (`plan:imports/packages-route-payload`) and the `/__studio/cem` route (`plan:imports/cem-route-payload`, which deletes the `CemManifest` import the first plan leaves on its handler). Whichever of the three lands last deletes `PackageJson.customElements`, which then has no reader. `plan:imports/cem-route-payload` and `plan:imports/packages-route-payload` may share a pull request; neither requires the other.
- `docs/studio/projects/dependencies.md`: its stray `code:` list items are already moved into the frontmatter.
- No plan graduates imports.md unconditionally. Ten items are open across eight plans (the five here, and `plan:_shared/formats-from-extensions` §1.2, `plan:_shared/collection-directive-elements` §6; §1.3 has landed). Whichever pull request closes the last one (`bun run plans:status --spec imports` there) sets the header to `Implemented`, runs `bun run spec:bump imports.md <level> -m "…"` in place of its imports.md fragment (the level its fragment would have had: major for the §4.3 removal, minor for an implement), and deletes this directory.
