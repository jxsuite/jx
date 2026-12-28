---
title: "Sending email"
description: "Send email from a site through Cloudflare: declare a connection and a message as state, bind the message to a form, and the /_jx/email mount sends it."
spec:
  - extensions.md#11.2
  - extensions.md#13.3
code:
  - extensions/email/src/Email.class.jxn
  - extensions/email/src/EmailConnection.class.jxn
  - extensions/email/src/SendEmail.class.jxn
  - packages/compiler/src/site/prototype-resolver.ts
  - packages/studio/src/services/state-action.ts
---

# Sending email

A contact form that emails the site's owner needs no code of your own. The `@jxsuite/email` extension adds two state classes and a server mount: an `EmailConnection` says how the site sends, a `SendEmail` says what one message says, and the `/_jx/email` mount sends it through Cloudflare Email Sending when a visitor submits the form.

Everything a message says is fixed when the site is built. The browser sends only the form's fields, so the endpoint can't be made to send anything else to anyone else.

## Enable the extension

Add the package to the project and list it in `extensions`:

```json
{
  "extensions": ["@jxsuite/email"],
  "build": { "adapter": "cloudflare-workers" }
}
```

The mount needs a server, so set a `build.adapter`. The mount is active only once a document declares an email entry, so a site that sends no mail needs no adapter for it.

## Declare the connection

Declare the connection once, in the project file's `state`, so every page can use it:

```json
{
  "state": {
    "mail": {
      "$prototype": "EmailConnection",
      "timing": "client",
      "from": { "email": "hello@example.com", "name": "Example" }
    }
  }
}
```

A form inside a component needs its message in that component's own `state`, because a component doesn't inherit project entries. Its `connection` still names the project's. Binding the form to a message the project declares fails the build.

The sender's domain must be onboarded to Cloudflare Email Sending.

A connection sends one of two ways:

- **The `send_email` binding** (the default, `"transport": "binding"`). The build adds the binding to `wrangler.jsonc`, named by `binding` (default `EMAIL`), and the worker sends through it without an API key. This needs the `cloudflare-workers` adapter.
- **The REST API** (`"transport": "api"`), for any other adapter. Name the variables that hold the account id and an API token with Email Sending permission: `"accountIdEnv": "CF_ACCOUNT_ID"`, `"apiTokenEnv": "CF_EMAIL_TOKEN"`. Both appear in Publish › Hosting › Environment, the token as a secret. See [Environment variables and secrets](/docs/framework/site/environment).

The connection compiles to an empty value, so nothing in it reaches the browser.

## Declare a message and bind it to a form

A `SendEmail` entry is one message. Its templates read the form's fields as `${args.<field>}`, and `fields` declares which fields a request may send:

```json
{
  "state": {
    "sendLead": {
      "$prototype": "SendEmail",
      "timing": "client",
      "connection": { "$ref": "#/state/mail" },
      "to": "owner@example.com",
      "replyTo": "${args.email}",
      "subject": "New quote request from ${args.name}",
      "text": "${args.name} (${args.email}) wrote:\n\n${args.message}",
      "fields": {
        "name": { "required": true, "maxLength": 200 },
        "email": { "required": true, "format": "email" },
        "message": { "maxLength": 5000 }
      }
    }
  },
  "children": [
    {
      "tagName": "form",
      "onsubmit": { "$ref": "#/state/sendLead" },
      "children": [
        { "tagName": "input", "attributes": { "name": "name", "required": true } },
        {
          "tagName": "input",
          "attributes": { "name": "email", "type": "email", "required": true }
        },
        { "tagName": "textarea", "attributes": { "name": "message" } },
        { "tagName": "button", "textContent": "Send" }
      ]
    }
  ]
}
```

- `to`, `cc` and `bcc` take an address or a list.
- Give `text`, `html` or both. A field's value is HTML-escaped where it lands in `html`.
- A field the request sends that `fields` doesn't declare is ignored.
- A field that breaks its rule is refused with a `400` that names it.
- A value with a line break can't land in the subject, a recipient or the reply-to.

The build checks every message. A template that reads anything but a declared field fails the build, naming the entry.

## In Studio

Studio does most of this for you:

1. Declare the connection in the project file's `state`, as above, so every page shares it. A page can also declare its own: in its Data panel, choose **+ Add… › Extensions › EmailConnection** and fill in the sender.
2. Select the form on the page, open the Inspector's **Logic** tab, and click **Send email…**. Studio adds a message whose `fields` are the form's named inputs, with the rules they already state (`required`, an email input's address format, `maxlength`), and binds it to the form's `onsubmit`.
3. Fill in the recipients, subject and body right there, under the binding. The same settings are in the Data panel.
4. Save, then press **Send test** on the message in the Data panel. The dev server sends it with sample values in each field, or writes it to `.jx/outbox/` when your machine has no credentials, and Studio shows which. A message to the visitor's own address always goes to the outbox in a test.

## Show the result

When the mount answers, the form receives an event that bubbles:

- `jx-email-sent` when the message was sent. The form is reset first.
- `jx-email-failed` when it was not. `event.detail` holds `{ ok, status, error }`, where `error` is the sentence the mount answered with.

Listen for them to show a thank-you message or the error.

## Send to the visitor

A confirmation sent to the address the visitor typed reads that address from a field, `"to": "${args.email}"`. Because anyone could put any address there, such a message needs a `guard`, or the build fails:

- `"guard": { "honeypot": "website" }` names a field a person never fills (hide it with CSS). When a bot fills it, the mount answers as if it sent the message and sends nothing.
- `"guard": { "turnstile": true }` checks the request's Cloudflare Turnstile token. Add the Turnstile widget to the form, and set the `TURNSTILE_SECRET_KEY` secret.

Each worker instance also sends to one visitor-chosen address at most three times in ten minutes. A reply-to read from a field is not a recipient and needs no guard.

A message that only the site sends, such as a payment receipt, is marked `"serverOnly": true` instead. No visitor's request can send it, so it needs no guard and a page gets no handler for it. Another extension sends it: see [Send a confirmation](/docs/framework/site/commerce#send-a-confirmation).

## In development

`jx dev` serves the same mount. A connection with no binding or credentials on your machine doesn't fail. Instead, the message is written to `.jx/outbox/` as an `.eml` file, which any mail client opens. The answer is a `202` that names the file.

In Studio's canvas the form doesn't send: the message names its entry only once the page is built or served.

## Related

- [Environment variables and secrets](/docs/framework/site/environment)
- [Server mounts](/docs/extending/extensions/server)
