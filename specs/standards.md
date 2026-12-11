# Jx Standards Alignment Specification

## Which External Standards Jx Adopts, and How That Is Recorded

**Version:** 0.1.23\
**Status:** Implemented\
**Updated:** 2026-12-04\
**License:** MIT

---

## 1. Overview

> **Status: Implemented.** The parser, the gate and the generated page ship (`scripts/docs/lib/standards.ts`, `scripts/docs/check-standards.ts`, `docs/extending/reference/standards.md`), and **every spec with numbered headings carries its table** — both ratchets in the checker (`UNCITED`, `EXEMPT_UNNUMBERED`) are empty, so a new spec with no table fails on its first pull request. The gaps this registry tracks are listed by tier on the generated page, and a standard no section owns yet is a row in the backlog (§11).

Jx builds on external standards, and until now it said so only in prose — unevenly, without citations, and with no way for a machine to tell a genuine conformance claim from a borrowed name. This specification defines how that is recorded instead: **each spec carries a numbered `## N. Standards Alignment` section holding one table**, and every row states what Jx does about one standard, which section of that spec it binds, and what backs the claim.

Two properties follow, and they are the point:

- **A citation cannot rot.** A bound section that stops existing, an evidence path that is deleted, or a URL that drifts from the catalog all fail `bun run docs:standards` in the pull request that caused them.
- **A gap is addressable.** A standard Jx intends to adopt and has not is a `Pending` row carrying a `gap:` identifier, which the generated reference page lists by tier — and the tier is derived from the bound section's own `> **Status:**` marker, so "is it built" still has exactly one source of truth.

The specs own the tables. Nothing generates them, and nothing else is authoritative.

## 2. Scope

### 2.1 Recognized issuing bodies

> **Status: Implemented.** `ORGS` in `scripts/docs/lib/standards.ts` is these eight bodies and `Other`, and `bun run docs:standards` refuses a catalog entry filed under anything else (`catalog-org-unknown`) or an `Other` entry whose URL is on a listed body's domain (`catalog-org-mismatch`).

A row may cite a published standard from IETF, W3C, WHATWG, the Unicode Consortium, Ecma International, IANA (its registries), ISO, or JSON Schema, or a **community specification** (§2.2), which the catalog files under `Other`. The issuing body is not a column: it is a property of the standard rather than of the binding, so it is recorded once in the catalog (§5.1) and rendered on the generated page.

### 2.2 What is not a standard

> **Status: Implemented.** Every community specification a spec cites is a catalog entry under `Other`, held to §5.2's `Other` form, and the exclusions below are prose in the specs that make them.

A **community specification** is citable. It is a document published at a stable address that defines a format or protocol precisely enough for an independent implementation to be checked against it; it names the edition a claim is made against, by a version number or by a "current" address the document itself maintains; and it is maintained outside the bodies in §2.1. The test is the document, not its maintainer: GFM is GitHub's, and it is a versioned specification written for other implementations. Its canonical URL is the address of the document that defines it (§5.2), not the site of a tool that merely implements it.

A library, a framework convention, or a de-facto vendor format is **not** citable, however widely adopted. Those belong in ordinary spec prose. None has a document of that kind: a library's behaviour is its code, a convention has no text of its own, and a vendor's wire format is documented as its own service's interface and changes when the service does, so nothing fixes what a conformance claim would be checked against.

Citable is not cited. A spec cites what it binds itself to: a standard whose text decides what a Jx document, a Jx output or a Jx host does. A specification only a library's own modules exchange, such as the mdast tree `remark` hands the parser, or one Jx may adopt later, is described in prose.

This rule resolves three entries that sat in `spec.md` §18's alignment tables before this specification existed:

- **`@vue/reactivity`** is a library. §18 already said so ("a library, not a web standard"); it now says so in prose instead of in the table.
- **The CSS `@custom-media` convention** is a syntax borrowed from an unshipped Media Queries Level 5 feature that Jx resolves itself. The convention is prose; a `Borrowed` row against Media Queries Level 5 is the citable form.
- **The OpenAI chat-completions wire format** (`ai.md` §2) is a vendor de-facto format: one service's interface, documented by that service and changed when it changes. It is described in that spec's prose and appears in no row at all.

`Rejected` is **not** the class for these. It is for a real standard, from a recognized body or a community specification, that was considered and declined, so that a deliberate decision reads as a decision rather than as an oversight. A thing that was never citable cannot be rejected.

## 3. The Conformance Vocabulary

Six classes. Four are **cited** — present-tense claims about the code as it stands, which therefore owe committed evidence. Two are **uncited** — a forward claim and a negative one, which cannot have evidence and owe prose instead.

| Class       | Means                                                               | Evidence      | Note     |
| ----------- | ------------------------------------------------------------------- | ------------- | -------- |
| `Adopted`   | Implemented as specified; conformance claimed without qualification | **required**  | optional |
| `Subset`    | Everything implemented conforms; part of the standard is absent     | **required**  | required |
| `Divergent` | Conformance claimed **with** enumerated deviations                  | **required**  | required |
| `Borrowed`  | The name or shape is taken; **conformance is not claimed**          | **required**  | required |
| `Pending`   | Intended, not built — a promise                                     | **forbidden** | required |
| `Rejected`  | Considered and declined                                             | **forbidden** | required |

### 3.1 `Adopted`

Jx implements the standard as written, and a reader may rely on conformance without reading further. The evidence is what makes that safe to say.

### 3.2 `Subset`

Every part Jx implements is conformant; some part of the standard is not implemented at all. The note names what is absent. This is distinct from `Divergent`: a subset never behaves differently from the standard, it merely does less.

A `Subset` **may** open its note with a `` `gap:<slug>` `` id, because the part it omits is a real, trackable absence — the row then appears in the gap list beside the `Pending` ones. It is optional rather than required: some subsets are permanent and deliberate, and inventing a gap id for one would promise work nobody intends to do.

### 3.3 `Divergent`

Jx implements the standard and deliberately behaves differently in enumerated ways. The note lists each deviation. Silence here is the failure mode this class exists to prevent.

### 3.4 `Borrowed`

Jx takes a standard's **name or syntactic shape** and gives it different semantics. **Conformance is not claimed**, and the note states what the semantics actually are. `spec.md` §18's original "borrowed shape, Jx-specific semantics" distinction is exactly this class.

### 3.5 `Pending`

A standard Jx intends to adopt and has not. The note opens with a `` `gap:<slug>` `` code span, and the slug is unique across the repository, so a gap can be named in an issue, a commit message, or a link to the generated page. Because a promise is a statement about unbuilt work, at least one section the row binds must carry a `> **Status:**` marker that is not `Implemented` (§7.3).

### 3.6 `Rejected`

A standard that was considered and declined. The note opens with `because:` and states either the alternative Jx uses instead or the constraint that makes adoption wrong here. A reason shorter than 24 characters fails the gate (`rejection-missing`); whether a longer one is evasive is for review to judge by §8.

## 4. The Standards Alignment Section

### 4.1 Placement and numbering

The section is **numbered**, sits before any `## Appendix` heading so the numbered sections stay contiguous, and always precedes the `## Changelog` heading.

It must never be an appendix. Unnumbered headings are invisible to `scripts/docs/check-doc-refs.ts` and `scripts/docs/lib/spec-status.ts` alike: an unnumbered section is not an anchor, so no docs page can reference it, and it never reaches the implementation-status page. A `> **Status:**` marker under an unnumbered heading at the level of the numbered sections is credited to none of them, which `bun run docs:status` reports as a bad form. The gate reports the unnumbered heading by name (`section-unnumbered`).

The section itself carries **no** `> **Status:**` marker. A registry is not a feature; its state is the union of its rows.

The heading is matched **tolerantly**, and that is a deliberate correction rather than laxity. A round trip through a visual Markdown editor rewrites `## 18.` as `## 18\.`, escaping a line that would otherwise re-parse as an ordered-list item; it renders identically and it once made `spec.md`'s entire section unfindable, so its twelve rows stopped being validated with no symptom beyond a single `section-missing`. A parser that cannot find a section silently stops checking it, which is the worst failure mode a gate has — so the pattern accepts the escape and reports it separately as `heading-escaped`. The escape is worth reporting because the same round trip flattens `[<id>](<url>)` cells to bare text and `**Adopted**` to plain, and _those_ losses are unrecoverable. `bun run docs:markdown` fails on the escape anywhere in the repository and `bun run format:md` removes it.

### 4.2 Column contract

Five columns, in this order and with exactly these headings:

```markdown
| Standard | Class | Binds | Evidence | Note |
| -------- | ----- | ----- | -------- | ---- |
```

| Column     | Carries                                           |
| ---------- | ------------------------------------------------- |
| `Standard` | the identifier and its canonical URL              |
| `Class`    | the conformance class from §3                     |
| `Binds`    | the section or sections of **this** spec it binds |
| `Evidence` | committed proof, or the empty sentinel            |
| `Note`     | the honesty column                                |

### 4.3 Cell grammar

- **Standard** — `[<id>](<url>)`, a real markdown link so it is clickable in the spec. The identifier follows §5.3; the URL must equal the catalog's URL for that identifier, which is what stops a spec quietly citing a different document than the catalog vouches for.
- **Class** — bold, e.g. `**Adopted**`. Bold is not decoration: `docs:status` already rejects an unbolded table cell reading "Planned", so an unbolded class cell would be reported by the wrong checker with a message about an unrelated subsystem. Bolding every class cell keeps the two parsers from disagreeing about the same line.
- **Binds** — one or more `§<anchor>` references separated by `, `, each resolving to a numbered heading in the same spec.
- **Evidence** — one or more repository paths separated by `, `, or a `specs/<file>#<anchor>` reference, or the empty sentinel `—`. A path must exist and must be a file; a directory is too vague to be evidence.
- **Note** — free prose, or `—`. It may not contain a literal `|`: reword rather than escape.

### 4.4 Worked examples

One row per class:

```markdown
| Standard                                                                                  | Class         | Binds | Evidence                           | Note                                                                                                                                                     |
| ----------------------------------------------------------------------------------------- | ------------- | ----- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [JSON Schema 2020-12](https://json-schema.org/draft/2020-12/schema)                       | **Adopted**   | §3.2  | packages/schema/src/schema.ts      | —                                                                                                                                                        |
| [RFC 4180](https://www.rfc-editor.org/rfc/rfc4180)                                        | **Subset**    | §4    | extensions/parser/src/csv.ts       | Quoted fields and CRLF records only; no dialect negotiation and no header-less mode.                                                                     |
| [ECMA-262](https://ecma-international.org/publications-and-standards/standards/ecma-262/) | **Divergent** | §19   | packages/runtime/src/expression.ts | Operator punctuators and arity are ECMAScript's; evaluation is total, with no exceptions.                                                                |
| [RFC 6901](https://www.rfc-editor.org/rfc/rfc6901)                                        | **Borrowed**  | §7    | packages/runtime/src/runtime.ts    | Shape only. A `$ref` binds live state rather than substituting a schema; `~0`/`~1` escapes are unimplemented and `.` is a separator.                     |
| [Media Queries 5](https://www.w3.org/TR/mediaqueries-5/)                                  | **Pending**   | §5    | —                                  | `gap:example-only` The worked examples use a reserved slug: a real id here would be a second, unreachable definition of a gap that is tracked elsewhere. |
| [RFC 7386](https://www.rfc-editor.org/rfc/rfc7386)                                        | **Rejected**  | §20   | —                                  | because: JSON Merge Patch cannot express positional array edits, and statement lists need splices; Jx defines an explicit statement grammar instead.     |
```

Tables inside fenced blocks — including the two above — are skipped by the parser, so a specification may show examples without registering them.

That skip is why the example rows above can be freely wrong about the code. It is **not** why their gap slug is `gap:example-only`: a slug is unique across the repository (§3.5), and a plausible-looking one in an example is a second definition of a gap tracked for real somewhere else — indistinguishable from the real thing to a `grep`, and to anyone auditing the gap list against the specs. `gap:example-only` is reserved for these rows and names no work.

## 5. Citation Rules

### 5.1 The standards catalog

`scripts/docs/standards.json` is a **lexicon, not a registry**: it says what an identifier _is_ — issuing body, title, canonical URL — while the specs say what Jx _does_ about it. It is what makes an offline check of a typo'd identifier possible at all, since a well-formed URL for a standard that does not exist is indistinguishable from a correct one.

It ratchets in both directions, as `scripts/docs/claims.json` does for marketing claims: an entry no spec cites fails, and an identifier no entry vouches for fails. Entries are sorted by identifier in codepoint order.

### 5.2 Canonical URL forms per body

> **Status: Implemented.** `canonicalUrlProblem` in `scripts/docs/lib/standards.ts` holds every catalog entry to its body's form below: no form admits a port, a query or a fragment, and only `Other`'s, which cannot pin a path, admits a trailing-`/` variant; §5.3's one-URL rule folds it. `bun run docs:standards` refuses an `org` that is not a row of this table (`catalog-org-unknown`) and an `Other` entry whose URL is on a listed body's domain (`catalog-org-mismatch`).

| Body        | Form                                                                                                                 |
| ----------- | -------------------------------------------------------------------------------------------------------------------- |
| IETF        | `https://www.rfc-editor.org/rfc/rfcNNNN`, or `/info/bcpNN` and `/info/stdNN`                                         |
| W3C         | `https://www.w3.org/TR/<shortname>/` — the latest-version URL, never a dated snapshot                                |
| WHATWG      | `https://<spec>.spec.whatwg.org/`                                                                                    |
| Unicode     | `https://www.unicode.org/reports/trNN/`                                                                              |
| Ecma        | `https://ecma-international.org/publications-and-standards/standards/ecma-NNN/`                                      |
| IANA        | `https://www.iana.org/assignments/<registry>`                                                                        |
| ISO         | `https://www.iso.org/standard/NNNNN.html`                                                                            |
| JSON Schema | `https://json-schema.org/draft/YYYY-MM/schema` — the draft's meta-schema URI, the value a schema's `$schema` names   |
| Other       | `https://<host>/<path>` — the specification's own URL, with no port, query or fragment, on no domain of a body above |

`Other` files a specification maintained outside the bodies above; §2.1 and §2.2 decide which may be cited. It is the one form that cannot pin a host, so it pins what RFC 3986 lets it: an absolute `https` URI with a lower-case dotted host and no port, query or fragment.

`tools.ietf.org` is retired and `datatracker.ietf.org/doc/html/rfcNNNN` is a second spelling of the same document; both are rejected with the replacement named, so the fix is mechanical. One canonical form per body is deliberate: two would mean the same RFC gets two spellings across sixteen specs and neither a reader nor a diff could tell them apart.

### 5.3 Identifier grammar

> **Status: Implemented.** `STANDARD_ID` in `scripts/docs/lib/standards.ts` accepts the forms below, and `scripts/docs/check-standards.ts` rejects a numbered identifier filed under another body (`catalog-org-mismatch`), a title-cased name filed under a body that numbers its documents (`catalog-id-unnumbered`), a number its URL does not repeat (`catalog-url-number-mismatch`), and two entries sharing a URL (`catalog-duplicate-url`).

`RFC 9110`, `BCP 47`, `STD 90`, `UAX #15`, `UTS #46`, `ECMA-402`, `ISO/IEC 8859-1`, or a title-cased name for a body that does not number its documents (`WebAuthn Level 3`, `JSON Schema 2020-12`, `Schema.org`). The identifier is what the generated page groups by, so it is stable across specs.

IETF, the Unicode Consortium, Ecma International and ISO number their documents, so an entry filed under one of them is catalogued by its number, and its URL names the same number (ISO's URL carries a catalogue number instead, so an ISO entry is exempt from that half). One document has one identifier: no two catalog entries share a URL, compared case-insensitively and without a trailing `/`.

## 6. Evidence

### 6.1 What counts as evidence

A committed repository path — a test that exercises the behaviour, the source file that implements it, or a generated artifact that demonstrates it — or a `specs/<file>#<anchor>` reference to a numbered section. A test is the strongest form, because it fails when the claim stops being true.

### 6.2 Why forward and negative claims may not carry it

`Pending` says the work is not done, and `Rejected` says it will not be. Neither can point at code that proves anything, and a path attached to either is a sign the class is wrong. The gate rejects it rather than ignoring it.

## 7. Gaps

### 7.1 Gap identifiers

A lowercase kebab-case slug, unique across every spec, written as `` `gap:<slug>` `` at the start of the note. It anchors the entry on the generated page, so a gap has a stable link.

`Pending` rows must carry one; `Subset` rows may (§3.2). `Adopted`, `Divergent`, `Borrowed` and `Rejected` rows may not — an `Adopted` has nothing missing, a `Divergent`'s deviations are deliberate, and the other two make no forward promise. A gap id on any of them is a sign the class is wrong.

### 7.2 Tiers are derived from the bound section's status

| Section `> **Status:**` | Tier    | Reading                                |
| ----------------------- | ------- | -------------------------------------- |
| `Partial`               | `Near`  | partly there; finishing is incremental |
| `Pending`               | `Next`  | committed, not started                 |
| `Future`                | `Later` | acknowledged, unscheduled              |

No priority is ever authored. A row binding several sections takes the nearest tier, and a tier moves the moment its section's marker moves.

### 7.3 One source of truth for "is it built"

The `> **Status:**` marker remains the only answer to _is this built_; a `Pending` row answers a different question, _which standard does this section owe_. The gate enforces the join in both directions, so the two cannot drift:

- A `Pending` row must bind at least one section whose explicit status is not `Implemented`.
- A cited row — `Adopted`, `Subset`, `Divergent` or `Borrowed` — may not bind a section explicitly marked `Pending` or `Future`.

`Partial` accepts a cited row, because a half-built section can still contain a conformant piece. An **unmarked** section carries no opinion in either direction, so adding this specification forces no churn on the existing marker set.

## 8. Declining a Standard

A `Rejected` row is a decision the whole repository lives with, so it is written once and applies everywhere: a standard may not be `Rejected` in one spec and cited in another.

The `because:` reason must name either the alternative Jx uses instead, or the constraint that makes adoption wrong here — not merely that it was inconvenient. "Not worth it" is not a reason; "the producer is always `JSON.stringify`, so the framing this standard fixes is already unambiguous" is.

A rejection is reversible. Reversing it means deleting the row and writing the new class with its evidence, in a pull request that says why the reasoning changed.

## 9. Gates and Generated Output

### 9.1 `bun run docs:standards`

Runs `scripts/docs/check-standards.ts` over every spec and the catalog. It stands alone rather than joining `docs:verify`, matching `docs:status` and `docs:spec-release`, so a failure names the right subsystem: a bad citation is a spec-content problem, not a generated-page drift.

### 9.2 `docs/extending/reference/standards.md`

Generated by `bun run docs:generate`, a gitignored build output the site writes before it builds and never a committed file. It carries the conformance table across all specs, the tracked gap list by tier, the declined standards with their reasons, the adoption backlog (§11), and the catalog itself — which is the page where a human can see a wrong identifier.

### 9.3 The uncited-spec ratchet

`UNCITED` in `scripts/docs/check-standards.ts` names the specs that do not yet carry a table, and `EXEMPT_UNNUMBERED` names those with no numbered headings for a `Binds` cell to reference. Both only shrink: a spec that gains a section, or gains numbered headings, must leave its list in the same pull request. When `UNCITED` is empty the requirement is universal, and a new spec with numbered headings and no table fails on its first pull request.

## 10. Standards Alignment

| Standard                                           | Class       | Binds | Evidence                                                          | Note                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------- | ----------- | ----- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [RFC 3986](https://www.rfc-editor.org/rfc/rfc3986) | **Subset**  | §5.2  | scripts/docs/lib/standards.ts, scripts/docs/lib/standards.test.ts | The canonical-URL rules admit only absolute `https` URIs with no port, no query and no fragment — a subset of the generic syntax.                                                                                                                                                                                                           |
| [BCP 14](https://www.rfc-editor.org/info/bcp14)    | **Adopted** | §12   | specs/standards.md#12                                             | The RFC 8174 boilerplate, declared once for the whole corpus. Its "and only when they appear in all capitals" clause is the operative half: these specifications are explanatory prose using "must" and "should" in their ordinary senses constantly, so the capitalized forms are rare and every one of them is a conformance requirement. |

## 11. Adoption Backlog

Standards the audit found relevant whose **owning spec section does not exist yet**. A `Pending` row must bind a section the spec admits is unbuilt (§7.3), and a feature that has not been designed has no such section — so without this table a standard identified before its feature would survive only in someone's notes.

An entry names the spec that will own it. When that section is written, the entry moves out of this table and becomes a `Pending` row bound to it; `backlog-already-cited` fails if it is left in both places.

| Standard                                                                          | Target           | Why not yet                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/)                             | `desktop.md` §10 | Passkeys need a registered relying-party id and a recovery story, neither of which is designed.                                                                                                                                                                                                                                                                                   |
| [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28)        | `ai.md`          | The assistant's tools already project to MCP's tool and result shapes (`ai.md` §3.10), but nothing serves them yet: the MCP server that would bind the protocol has no section of its own.                                                                                                                                                                                        |
| [WebAssembly Component Model](https://github.com/WebAssembly/component-model)     | `spec.md` §12.2  | A `.wasm` component as a `$src` specifier form, so logic written in any language that targets components runs unchanged on the web and in a native host. It is a proposal of the W3C WebAssembly Community Group, not a Recommendation, and no browser runs components natively: the web path today is `jco transpile`, whose browser output its maintainers call experimental.   |
| [WIT](https://github.com/WebAssembly/component-model/blob/main/design/mvp/WIT.md) | `spec.md` §12    | The form for a host API that handlers and components both call (state, events, navigation, storage), declared once and implemented by the web runtime and by a native host, each interface curated from the WebIDL of the web API it mirrors. No section defines that host API or a native profile yet, and WIT is versioned with the Component Model, which has not reached 1.0. |

Three entries this table used to carry — CSS Cascade Layers, Media Queries 5 and CSS Shadow Parts — moved to `ui.md` §11 when the UI kit gave each a section to bind: its theme sheet lives in a layer, honours the user-preference media features, and emits `part` on every internal node. The `@custom-media` caveat Media Queries 5 carried here is restated in that row. CSS Containment 3 left for a row in `spec.md` §18 bound to §9.2: a container query, named or not, is a standard at-rule the style object already carries.

## 12. Normative Keywords

> **Status: Implemented.** The convention below governs every specification in `specs/`, and `bun run docs:status` fails if a specification uses one of these keywords while this section is missing or names a different set.

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **NOT RECOMMENDED**, **MAY** and **OPTIONAL** in the Jx specifications are to be interpreted as described in BCP 14 ([RFC 2119](https://www.rfc-editor.org/rfc/rfc2119), [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174)) when, and only when, they appear in all capitals, as shown here.

The "and only when" half is what makes the rest of the corpus readable. These specifications are explanatory prose, and they use "must", "should" and "may" in their ordinary English senses on almost every page — a sentence saying the build "must" find a layout describes what happens, it does not impose a conformance requirement on an implementer. RFC 8174 exists so a document can do both, and declaring it here turns a corpus-wide informality into a deliberate distinction rather than an ambiguity a reader has to resolve sentence by sentence.

The capitalized forms are therefore **rare and load-bearing**: a reader who meets one should understand that an implementation doing otherwise is non-conformant, not merely unusual.

This section is the whole declaration. Individual specifications do not repeat the boilerplate, and a specification that uses a keyword needs no BCP 14 row of its own. Deleting this section while any specification still uses a capitalized keyword would leave those requirements undefined, which is the failure the gate exists to make loud.

## Changelog

- **0.1.23** (2026-12-04) — §5.2 and §5.3 are enforced rather than true by accident: every body's URL form is exact (WHATWG with no fragment, IANA with no trailing slash, JSON Schema as its draft meta-schema URI), Other gets a form with no port, query or fragment, an unknown org fails, a body that numbers its documents is catalogued by the number its URL names, and no two entries share a URL; a name's first word may carry a dot (Schema.org); Gitignore and IPTC Photo Metadata are filed under Other.
- **0.1.22** (2026-11-28) — §2.1 and §2.2 admit community specifications, catalogued under Other and cited only where a spec binds itself to one; CSS Containment 3 leaves the adoption backlog for a spec.md §18 row; §3.6 and §4.1 say what the gates check; every section is implemented.
- **0.1.21-draft** (2026-11-08) — The adoption backlog (§11) gains the WebAssembly Component Model, for a .wasm component as a $src specifier form in spec.md §12.2, and WIT, for a host API declared once and implemented by the web runtime and a native host.
- **0.1.20-draft** (2026-10-27) — §11 MCP 2026-07-28 joins the adoption backlog, owned by ai.md.
- **0.1.19-draft** (2026-09-29) — Census against the code: §2.1 and §2.2 marked Partial for the catalog's issuing bodies outside the recognized eight, §5.2 marked Partial for the canonical-URL patterns that admit a second spelling or skip a body entirely, and §5.3 marked Partial because nothing stops a numbering body's document from taking a title-cased identifier or two catalog entries from sharing a URL.
- **0.1.18-draft** (2026-09-14) — §9.2 the standards page is a gitignored build output the site writes before it builds, not a committed file diffed by docs:verify.
- **0.1.17-draft** (2026-09-02) — §1 no longer links the deleted adoption plan.
- **0.1.16-draft** (2026-09-02) — §11: CSS Cascade Layers, Media Queries 5 and CSS Shadow Parts moved to ui.md §11.
- **0.1.15-draft** (2026-08-17) — §4.1: the Standards Alignment heading is matched tolerantly and a visual-editor escape is reported as heading-escaped.
- **0.1.14-draft** (2026-08-16) — §11 WebDriver BiDi leaves the adoption backlog — the pipeline speaks it, and studio-ui-guidelines.md §15 owns it.
- **0.1.13-draft** (2026-08-16) — §11 RFC 8414 leaves the adoption backlog — the flow it would configure now exists, and it is recorded Rejected in desktop.md for the reason that remains.
- **0.1.12-draft** (2026-08-16) — §12 declares the BCP 14 normative keywords for the whole corpus, gated by docs:status; BCP 14 graduates off the backlog.
- **0.1.11-draft** (2026-08-16) — §4.4 worked examples use a reserved gap:example-only slug so an illustration cannot squat on a real gap id.
- **0.1.10-draft** (2026-08-16) — §1 is Implemented — both ratchets are empty; BCP 14 moves to the backlog, since no section declares the corpus's keyword convention.
- **0.1.9-draft** (2026-08-16) — Service Workers graduates to a bound row in site-architecture.md §14.6.
- **0.1.8-draft** (2026-08-16) — CSS Shadow Parts backlog entry now waits on part attributes, not on shadow roots.
- **0.1.7-draft** (2026-08-16) — Retarget the CSS Shadow Parts backlog entry at spec.md §16.6, which now owns the shadow-DOM question.
- **0.1.6-draft** (2026-08-15) — Web App Manifest, RFC 9116 and RFC 8615 graduate to bound rows in site-architecture.md §14.5.
- **0.1.5-draft** (2026-08-15) — UAX #9 and UTS #35 graduate to bound rows in site-architecture.md §13.4.
- **0.1.4-draft** (2026-08-15) — RFC 4287, JSON Feed 1.1 and RFC 5005 graduate to bound rows in site-architecture.md §6.7.
- **0.1.3-draft** (2026-08-15) — Three backlog entries graduate to bound rows in site-architecture.md §14.3 (HSTS, Referrer-Policy, Permissions-Policy).
- **0.1.2-draft** (2026-08-15) — Add §11 Adoption Backlog: standards whose owning section does not exist yet, each naming the spec that will own it.
- **0.1.1-draft** (2026-08-15) — A Subset may name a gap for the half it omits; a non-standard is prose rather than a Rejected row.
- **0.1.0-draft** (2026-08-14) — Initial specification: the conformance vocabulary, the `## N. Standards Alignment` table contract, citation and canonical-URL rules, gap tiers derived from section status, and governance for declining a standard.

---

_Jx Standards Alignment Specification v0.1.23_
