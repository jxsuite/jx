<p align="center">
  <img src="branding/jx_flattened.svg" alt="Jx" width="80" height="80">
</p>

<h1 align="center">The whole web platform in one visual builder</h1>

<p align="center">
  Jx brings HTML, CSS, state, browser APIs and server functions into one syntax. Design on a canvas, write code, or ask an agent to build a website or a full application, saved as plain files in your own git repository.
</p>

<p align="center">
  <a href="https://jxsuite.com/download"><b>Download Studio</b></a> &middot;
  <a href="https://jxsuite.com">Website</a> &middot;
  <a href="https://jxsuite.com/docs/start">Docs</a> &middot;
  <a href="https://jxsuite.com/templates">Starters</a> &middot;
  <a href="https://github.com/jxsuite/jx/discussions">Discussions</a>
</p>

<p align="center">
  <a href="https://github.com/jxsuite/jx/actions/workflows/test.yml"><img src="https://github.com/jxsuite/jx/actions/workflows/test.yml/badge.svg?branch=main" alt="Test status"></a>
  <a href="https://www.npmjs.com/package/@jxsuite/compiler"><img src="https://img.shields.io/npm/v/%40jxsuite%2Fcompiler" alt="npm version of @jxsuite/compiler"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://jxsuite.com/studio"><img src="https://jxsuite.com/content/docs/images/hero.png" alt="Jx Studio editing a real estate home page: the outline, the live canvas and the element inspector" width="900"></a>
</p>

## Get started

**With Jx Studio**, the visual editor: [download it](https://jxsuite.com/download) for macOS, Windows or Linux. It is free, works on a folder on your machine, and never asks for an account.

**From a terminal**, with [Bun](https://bun.sh):

```bash
bun create @jxsuite my-app
cd my-app
bun install
bun run dev
```

Both work on the same files, so you can move between them. There is also [Jx Cloud](https://jxsuite.com/cloud), the same editor hosted in a browser tab, on a paid subscription with a free trial.

## Why Jx

- **The open web, without a wrapper.** Elements, attributes, events and CSS keep the names the standards give them, and functions are ordinary JavaScript or TypeScript. If a browser can do it, a Jx document can use it.
- **Front end and back end in one format.** [Accounts](extensions/auth), [databases](extensions/connector), [payments](extensions/commerce), [email](extensions/email), [search](extensions/search) and your own server functions are declared the same way as a button. The build writes one server for Cloudflare, Node or Bun.
- **Shared by people, tools and models.** The canvas, your code editor and an AI assistant all edit the same documents, checked against the same JSON Schema.
- **Fast by default.** Pages arrive as finished HTML, and interactive parts run as native custom elements. A page that needs no JavaScript ships none.
- **A folder you own.** Everything is a plain file in git, so every change is a diff you can review and every publish is a commit.

## What a document looks like

This is a complete component that searches GitHub as you type:

```kdl
$id RepoSearch

// HTML, CSS, state and fetch in one document.
repo-search {
    state {
        query "web components"
        results $prototype=Request debounce=300 {
            url "https://api.github.com/search/repositories"
            urlParams q="${state.query}" per_page=5
        }
        repos "${state.results?.items ?? []}"
        (fn)search event "state.query = event.target.value"
    }

    style display=grid gap="1rem" {
        "a:hover" color=rebeccapurple
    }

    input type=search aria-label=Search .value="${state.query}" oninput=(ref)"#/state/search"
    ul {
        $array items=(ref)"#/state/repos" {
            li {
                a href="${item.html_url}" "${item.full_name}"
            }
        }
    }
}
```

It compiles to a standard custom element. This is [Jx Notation](https://jxsuite.com/docs/framework/concepts/jxn-files), and the same document can also be written as JSON. The [framework guide](https://jxsuite.com/docs/framework) covers the rest.

## Start from a finished design

<table>
  <tr>
    <td width="50%"><a href="https://jxsuite.com/templates"><img src="sites/jxsuite.com/public/starters/restaurant.jpg" alt="Restaurant starter home page"></a></td>
    <td width="50%"><a href="https://jxsuite.com/templates"><img src="sites/jxsuite.com/public/starters/portfolio.jpg" alt="Portfolio starter home page"></a></td>
  </tr>
  <tr>
    <td width="50%"><a href="https://jxsuite.com/templates"><img src="sites/jxsuite.com/public/starters/saas.jpg" alt="Software product starter home page"></a></td>
    <td width="50%"><a href="https://jxsuite.com/templates"><img src="sites/jxsuite.com/public/starters/museum.jpg" alt="Museum starter home page"></a></td>
  </tr>
</table>

Pick one of the [13 starters](https://jxsuite.com/templates) in Studio, or name it: `bun create @jxsuite my-app --template restaurant`.

## Built for agents

- **`jx schema`** writes self-contained JSON Schemas for your project, so generated files can be checked offline.
- **`jx validate`** then passes or fails the whole project, which makes it a usable CI gate.
- **Studio's assistant** makes the same edits a person does, so its work lands in your undo history and your git diff. You connect the AI provider.
- **[`/jx`](.claude/commands/jx.md)** is a ready-made authoring command for coding agents, and `bun create @jxsuite my-app --yes` scaffolds without prompts.

## What you can build

Marketing sites, stores, dashboards, internal tools, member areas and whole products. Jx prerenders the shell of every page at build time, then loads whatever belongs to one visitor live, from your tables and server functions. The [comparison page](https://jxsuite.com/compare) sets it beside other tools.

Jx is young and under active development. The [specs](specs) are pre-1.0, may still change, and mark which parts are not built yet.

## Community and contributing

- **Questions and ideas:** [GitHub Discussions](https://github.com/jxsuite/jx/discussions).
- **Bugs:** [GitHub issues](https://github.com/jxsuite/jx/issues).
- **Security reports:** privately, as [SECURITY.md](.github/SECURITY.md) describes.
- **Accounts and billing** for Jx Cloud: [support@jxsuite.com](mailto:support@jxsuite.com).

[CONTRIBUTING.md](CONTRIBUTING.md) covers setup, where to start, and the free month of Jx Cloud you get when your code is merged. The code is in [`packages/`](packages) and [`extensions/`](extensions), and each has an index of what is inside.

## License

[MIT](LICENSE). Copyright (c) 2026 Avunu LLC and Jx Suite contributors. Jx is maintained by [Avunu LLC](https://jxsuite.com/support).
