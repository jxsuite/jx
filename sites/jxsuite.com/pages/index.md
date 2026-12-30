---
title: "Jx: the whole web platform in one visual builder"
$head:
  - tagName: meta
    attributes:
      name: description
      content: Build websites, stores and full applications on a canvas, in code or with the assistant. Everything is saved as plain files in your own repository.
  - tagName: meta
    attributes:
      property: og:title
      content: "The whole web platform in one visual builder"
  - tagName: meta
    attributes:
      property: og:description
      content: Build websites, stores and full applications on a canvas, in code or with the assistant, saved as plain files you own.
  - tagName: meta
    attributes:
      property: og:type
      content: website
$elements:
  - $ref: ../components/cta-button.json
  - $ref: ../components/site-section.json
  - $ref: ../components/path-card.json
  - $ref: ../components/fact-item.json
  - $ref: ../components/jxn-sample.json
  - $ref: ../components/text-link.json
  - $ref: ../components/site-close.json
---

::::::section{style.padding="clamp(2rem, 4vw, 3.5rem) var(--gutter) clamp(2.5rem, 4vw, 4rem)" style.minHeight="calc(100svh - 4rem)" style.boxSizing="border-box" style.display="flex" style.alignItems="center"}
:::::div{style.width="100%" style.maxWidth="var(--max-width)" style.margin="0 auto" style.display="grid" style.gridTemplateColumns="5fr 7fr" style.gap="clamp(2rem, 4vw, 4rem)" style.alignItems="center" style.--lg.gridTemplateColumns="1fr"}
::::div
:::h1{style.fontSize="clamp(2.5rem, 5vw, 4.5rem)" style.fontWeight="var(--display-weight)" style.letterSpacing="-0.04em" style.lineHeight="1.02" style.margin="0" style.color="var(--color-text-primary)" style.textWrap="balance"}
The whole web platform in one visual builder
:::

:::p{style.fontSize="clamp(1.0625rem, 1.4vw, 1.25rem)" style.color="var(--color-text-secondary)" style.lineHeight="1.5" style.margin="1.5rem 0 2rem" style.maxWidth="42ch"}
Build websites, stores and full applications on a canvas, in code or with the assistant. Everything is saved as plain files in your own repository.
:::

:::div{style.display="flex" style.gap="0.75rem" style.flexWrap="wrap"}
::cta-button{props.href="https://studio.jxsuite.com/" props.label="Start a free trial" props.variant="primary"}

::cta-button{props.href="/download" props.label="Download Studio" props.variant="secondary"}
:::

:::p{style.fontSize="0.875rem" style.color="var(--color-text-muted)" style.margin="1.25rem 0 0" style.lineHeight="1.5"}
Jx Cloud is $10 a month after a 30-day free trial. The desktop app is free.
:::
::::

::::div{style.borderRadius="var(--radius-lg)" style.overflow="hidden" style.border="1px solid var(--color-border)" style.backgroundColor="var(--color-inverse-bg)"}
::img{style.display="block" style.width="100%" style.height="min(44rem, calc(100svh - 11rem))" style.minHeight="22rem" style.objectFit="cover" style.objectPosition="left top" style.--lg.height="auto" style.--lg.minHeight="0" style.--lg.aspectRatio="16 / 10" sizes="(max-width: 1024px) 92vw, 1130px" src="/content/docs/images/hero.png" width="3840" height="2400" alt="Jx Studio editing a real estate home page: the outline, the live canvas and the element inspector" loading="eager" decoding="async"}
::::
:::::
::::::

:::::site-section{id="run" props.heading="Two ways to run Studio" props.lead="The editor is the same in both, and so are the files. A project you start in one opens in the other."}
::::div{style.display="grid" style.gridTemplateColumns="1fr 1fr" style.gap="1.5rem" style.--md.gridTemplateColumns="1fr"}
::path-card{props.name="Jx Cloud" props.text="Studio in a browser tab, with nothing to install. Sign in with GitHub, open a repository, and edit it with other people at the same time." props.browser="true" props.bar="studio.jxsuite.com" props.from="GitHub repository" props.via="Jx Cloud" props.to="Cloudflare Pages" props.price="$10 a month per person, after a 30-day free trial" props.needs="A browser and a GitHub account" props.href="/cloud" props.linkLabel="See what Jx Cloud covers"}

::path-card{props.name="Jx Studio for desktop" props.text="The same editor for macOS, Windows and Linux. It works offline, on a folder on your own machine, and it never asks for an account." props.bar="Jx Studio" props.from="Folder on your disk" props.via="Jx Studio" props.to="The host you choose" props.price="Free, under the MIT license" props.needs="macOS, Windows or Linux" props.href="/download" props.linkLabel="Download Studio for your system"}
::::
:::::

:::::site-section{id="studio" props.ground="alt" props.heading="The canvas edits the real page" props.lead="Studio draws your project with the runtime that ships it, so what you arrange is what a visitor gets."}
:::div{style.borderRadius="var(--radius-lg)" style.overflow="hidden" style.border="1px solid var(--color-border)" style.backgroundColor="var(--color-inverse-bg)"}
::img{style.display="block" style.width="100%" style.height="auto" style.aspectRatio="16 / 7" style.objectFit="cover" style.objectPosition="top" sizes="(max-width: 1380px) 92vw, 1280px" src="/content/docs/images/mode-design.png" width="100%" alt="Jx Studio's design view showing one page at three screen widths with the layout inspector open" loading="lazy" decoding="async"}
:::

::::div{style.display="grid" style.gridTemplateColumns="repeat(3, 1fr)" style.gap="2rem" style.marginTop="2.5rem" style.--md.gridTemplateColumns="1fr"}
::fact-item{props.title="Design on the canvas" props.text="Click any text and type. Set spacing, type and color in the inspector, and check the layout at phone and tablet widths."}

::fact-item{props.title="Describe a change" props.text="The assistant edits the same files you do, on an AI provider you connect. On Jx Cloud that is Workers AI on your Cloudflare account."}

::fact-item{props.title="Publish with git" props.text="Every publish is a commit with your note on it, so any earlier version can come back."}
::::

:::div{style.marginTop="1.5rem"}
::text-link{props.href="/studio" props.label="See Studio's four workspaces"}
:::
:::::

:::::site-section{id="syntax" props.heading="One syntax for everything the browser does" props.lead="Structure, style, state, browser APIs and server functions live in one document. This one searches GitHub as you type."}
::::div{style.display="grid" style.gridTemplateColumns="5fr 7fr" style.gap="clamp(2rem, 4vw, 4rem)" style.alignItems="start" style.--lg.gridTemplateColumns="1fr"}
:::div{style.display="flex" style.flexDirection="column" style.gap="1.75rem"}
::fact-item{props.title="The web's own names" props.text="Elements, attributes, events and CSS properties are spelled the way the standards spell them."}

::fact-item{props.title="Ordinary TypeScript" props.text="Functions are plain JavaScript or TypeScript, so anything a browser can do is open to you."}

::fact-item{props.title="Standard output" props.text="A component compiles to a native custom element. The canvas, your editor and the assistant all edit the same file."}
:::

:::div{style.minWidth="0"}
::jxn-sample
:::
::::
:::::

:::::site-section{id="build" props.ground="alt" props.heading="What you can build" props.lead="Start with a page and keep going. Each of these is declared in the same documents, and you can combine them in one project."}
::::div{style.display="grid" style.gridTemplateColumns="repeat(4, 1fr)" style.gap="2rem" style.--lg.gridTemplateColumns="1fr 1fr" style.--sm.gridTemplateColumns="1fr"}
:::fact-item{props.title="Websites and publications" props.text="Pages, blogs and documentation from Markdown, with collections, feeds and full-text search."}
::text-link{props.href="/docs/framework/site/content-collections" props.label="Content collections"}
:::

:::fact-item{props.title="Stores" props.text="Checkout through Stripe, Square, PayPal or Authorize.Net, with every price read on the server."}
::text-link{props.href="/docs/framework/site/commerce" props.label="Taking payments"}
:::

:::fact-item{props.title="Accounts and member areas" props.text="Email and password or social sign-in, with rules for who may read and write each table."}
::text-link{props.href="/docs/studio/data/auth-and-secrets" props.label="Auth and secrets"}
:::

:::fact-item{props.title="Dashboards and internal tools" props.text="Live queries and forms over Cloudflare D1, Supabase or SQLite."}
::text-link{props.href="/docs/studio/data" props.label="Databases"}
:::

:::fact-item{props.title="Interactive tools" props.text="Calculators, configurators, editors and games, with reactive state and your own code."}
::text-link{props.href="/docs/framework/concepts/functions" props.label="Functions"}
:::

:::fact-item{props.title="Server logic and email" props.text="Functions that run on the server keep secrets out of the browser, and a form can send mail."}
::text-link{props.href="/docs/framework/concepts/timing" props.label="Browser or server"}
:::

:::fact-item{props.title="Sites in several languages" props.text="One set of pages, translated content, and the right links between the versions."}
::text-link{props.href="/docs/framework/site/i18n" props.label="Locales and languages"}
:::

:::fact-item{props.title="Component libraries" props.text="Custom elements with their own state and styles, shared across pages and projects."}
::text-link{props.href="/docs/framework/concepts/components" props.label="Components"}
:::
::::

:::p{style.margin="2.5rem 0 0" style.maxWidth="62ch" style.fontSize="1rem" style.lineHeight="1.6" style.color="var(--color-text-secondary)"}
Jx Studio is one of the applications built this way. Its own interface is written as Jx documents and drawn by the same runtime.
:::
:::::

:::::site-section{id="output" props.heading="Finished pages first, live parts after" props.lead="Jx builds the HTML ahead of time, then wakes the parts that move. Whatever belongs to one visitor loads live from your tables and server functions."}
::::div{style.display="grid" style.gridTemplateColumns="repeat(3, 1fr)" style.gap="2rem" style.--md.gridTemplateColumns="1fr"}
::fact-item{props.title="Ready before any script runs" props.text="Every page arrives as finished HTML. A page that needs no JavaScript ships none."}

::fact-item{props.title="Live where it matters" props.text="Interactive parts load their own script and nothing else, and can fetch, subscribe and update in place."}

::fact-item{props.title="One server when you want one" props.text="Accounts, data, payments and server functions compile into one small server for Cloudflare, Node or Bun."}
::::
:::::

:::::site-section{id="framework" props.ground="alt" props.heading="An open-source framework underneath" props.lead="Studio is one editor for the Jx framework. The compiler, the runtime and the command line work without it."}
::::div{style.display="grid" style.gridTemplateColumns="repeat(4, 1fr)" style.gap="2rem" style.--lg.gridTemplateColumns="1fr 1fr" style.--sm.gridTemplateColumns="1fr"}
::fact-item{props.title="MIT licensed" props.text="The framework, the extensions and the desktop app are yours to fork, host and keep."}

::fact-item{props.title="Documents you can read" props.text="Pages, styles, state and server logic are serializable documents and Markdown, checked against a JSON Schema generated from the web platform."}

::fact-item{props.title="Standard reactivity" props.text="Interactive parts are the browser's own custom elements, made reactive by the published @vue/reactivity package."}

::fact-item{props.title="Your choice of host" props.text="A project with a server builds for Cloudflare, Node or Bun. A project without one goes on any static host."}
::::

:::div{style.display="flex" style.flexWrap="wrap" style.gap="0.5rem 2rem" style.marginTop="1.5rem"}
::text-link{props.href="/framework" props.label="Read the framework guide"}

::text-link{props.href="https://github.com/jxsuite/jx" props.label="See the source on GitHub"}
:::
:::::

::site-close{props.heading="Jx Cloud is free for 30 days" props.text="Sign in with GitHub and open a starter site. The files land in your own repository, and they stay there whether or not you subscribe."}
