---
title: "Features of Jx Studio and the Jx framework"
$head:
  - tagName: meta
    attributes:
      name: description
      content: "Design pages, write content, add interactivity, accounts, data and payments, and publish. Jx saves all of it as plain files you keep."
  - tagName: meta
    attributes:
      property: og:title
      content: "Features of Jx Studio and the Jx framework"
  - tagName: meta
    attributes:
      property: og:description
      content: "Design, content, interactivity, accounts, data, payments and publishing, all saved as plain files."
  - tagName: meta
    attributes:
      property: og:type
      content: website
$elements:
  - $ref: ../components/cta-button.json
  - $ref: ../components/page-hero.json
  - $ref: ../components/site-section.json
  - $ref: ../components/fact-item.json
  - $ref: ../components/text-link.json
  - $ref: ../components/site-close.json
---

:::page-hero{props.heading="Features of Jx Studio and the framework" props.lead="Studio is where you design, write, add behavior, connect data and publish. Underneath, the Jx framework gives you the whole web platform in one syntax."}
::cta-button{props.href="https://studio.jxsuite.com/" props.label="Start a free trial" props.variant="primary"}

::cta-button{props.href="/download" props.label="Download Studio" props.variant="secondary"}
:::

:::::site-section{id="design" props.ground="alt" props.heading="Design on a live canvas" props.lead="The canvas renders the real page, so there is no preview mode to switch to."}
:::div{style.borderRadius="var(--radius-lg)" style.overflow="hidden" style.border="1px solid var(--color-border)" style.backgroundColor="var(--color-inverse-bg)"}
::img{style.display="block" style.width="100%" style.height="auto" style.aspectRatio="16 / 7" style.objectFit="cover" style.objectPosition="top" sizes="(max-width: 1380px) 92vw, 1280px" src="/content/docs/images/mode-design.png" width="3840" height="2000" alt="Jx Studio's design view with one component at several screen widths" loading="lazy" decoding="async"}
:::

::::div{style.display="grid" style.gridTemplateColumns="repeat(4, 1fr)" style.gap="2rem" style.--lg.gridTemplateColumns="1fr 1fr" style.--sm.gridTemplateColumns="1fr" style.marginTop="2.5rem"}
::fact-item{props.title="Edit text in place" props.text="Click any text on the page and type."}

::fact-item{props.title="Full style control" props.text="Spacing, type, color and layout, with hover states and design tokens."}

::fact-item{props.title="Every screen width" props.text="Check and adjust the layout at phone and tablet widths."}

::fact-item{props.title="Logic in panels" props.text="Clicks, forms and data are wired up in structured panels."}

::::
:::::

:::::site-section{id="content" props.heading="Content lives in files" props.lead="Pages and posts are plain files in a folder, so there is no content database to run and no admin panel to secure."}
::::div{style.display="grid" style.gridTemplateColumns="5fr 7fr" style.gap="clamp(2rem, 4vw, 4rem)" style.alignItems="start" style.--lg.gridTemplateColumns="1fr"}
:::div{style.display="flex" style.flexDirection="column" style.gap="1.75rem"}
::fact-item{props.title="Markdown with rich blocks" props.text="Components sit inside Markdown as directives, and the file stays readable."}

::fact-item{props.title="Collections with a schema" props.text="A content type says what every post must have before it counts as one."}

::fact-item{props.title="Addresses follow folders" props.text="A page's URL is where you put its file."}

::fact-item{props.title="History for every change" props.text="Git records each edit, and any version can come back."}

:::

:::div{style.minWidth="0"}
```text
my-site/
├── pages/
│   ├── index.md
│   ├── about.jxn
│   └── blog/
│       └── [slug].jxn
├── content/
│   └── posts/
│       ├── hello-world.md
│       └── launch-day.md
├── components/
│   ├── hero.jxn
│   └── card.jxn
├── layouts/
│   └── base.jxn
└── project.jxn
```
:::
::::
:::::

:::::site-section{id="interactivity" props.ground="alt" props.heading="Anything a browser can do" props.lead="Add a toggle, a live search, an editor or a whole application screen. Jx sends the browser only the parts that move."}
::::div{style.display="grid" style.gridTemplateColumns="repeat(4, 1fr)" style.gap="2rem" style.--lg.gridTemplateColumns="1fr 1fr" style.--sm.gridTemplateColumns="1fr"}
::fact-item{props.title="Your own code" props.text="Functions are ordinary JavaScript or TypeScript, with every browser API and npm package open to them."}

::fact-item{props.title="Standard custom elements" props.text="A component compiles to the browser's own custom element."}

::fact-item{props.title="Published reactivity" props.text="State is made reactive by the @vue/reactivity package, unmodified."}

::fact-item{props.title="Built-in pieces" props.text="Fetch data and handle forms by declaring them in the document."}

::::
:::::

:::::site-section{id="accounts" props.heading="Accounts, data and payments" props.lead="Turn on the extensions you need and the build writes one small server beside the pages. Keys and queries stay on the server."}
::::div{style.display="grid" style.gridTemplateColumns="repeat(4, 1fr)" style.gap="2rem" style.--lg.gridTemplateColumns="1fr 1fr" style.--sm.gridTemplateColumns="1fr"}
::fact-item{props.title="Sign-in" props.text="Email and password or social sign-in, through Better Auth."}

::fact-item{props.title="Per-table rules" props.text="Each table is public, authenticated, owner-only or limited by role."}

::fact-item{props.title="Three databases" props.text="Connect Cloudflare D1, Supabase or SQLite."}

::fact-item{props.title="Server functions" props.text="A function marked for the server runs there, so secrets never reach the browser."}

::fact-item{props.title="Payments" props.text="Checkout through Stripe, Square, PayPal or Authorize.Net, priced on the server."}

::fact-item{props.title="Email" props.text="Send mail from a form through Cloudflare Email Sending."}

::fact-item{props.title="Search and feeds" props.text="Full-text search and Atom or JSON feeds, built from your content."}

::fact-item{props.title="Your own extensions" props.text="Add formats, data providers and server mounts through the hooks the first-party ones use."}

::::
:::::

:::::site-section{id="publishing" props.ground="alt" props.heading="One command to publish" props.lead="The build writes every page as finished HTML, images sized for each screen, a sitemap, your redirects, and the server if the project has one."}
::::div{style.display="grid" style.gridTemplateColumns="repeat(4, 1fr)" style.gap="2rem" style.--lg.gridTemplateColumns="1fr 1fr" style.--sm.gridTemplateColumns="1fr"}
::fact-item{props.title="Any host for pages" props.text="GitHub Pages, Cloudflare, Vercel or your own server."}

::fact-item{props.title="Images in modern formats" props.text="The build writes AVIF with a JPEG fallback, at the widths each screen needs."}

::fact-item{props.title="Server adapters" props.text="Cloudflare Workers, Cloudflare Pages, Node and Bun, for projects with a server."}

::fact-item{props.title="No server until you add one" props.text="Without accounts, data or server functions there is nothing running to patch."}

::::

:::div{style.display="flex" style.flexWrap="wrap" style.gap="0.5rem 2rem" style.marginTop="1.5rem"}
::text-link{props.href="/compare" props.label="Compare Jx with other tools"}

::text-link{props.href="/framework" props.label="Read the framework guide"}
:::
:::::

::site-close{props.heading="Jx Cloud is free for 30 days" props.text="Open Studio in a browser tab and build a page. The desktop app is free, and both open the same project."}
