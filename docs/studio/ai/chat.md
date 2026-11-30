---
title: "The AI assistant"
description: "The assistant's chat: open it, attach context, watch edits land, answer a question it stops to ask, manage history, and review or undo what it changed."
code:
  - packages/studio/src/services/ai-ask.ts
  - packages/studio/src/services/import-run.ts
  - packages/studio/src/panels/ai-panel.ts
  - packages/studio/src/panels/ai-chat/composer.ts
  - packages/studio/src/panels/ai-chat/chat-view.ts
  - packages/studio/src/panels/ai-chat/sessions-view.ts
  - packages/studio/src/surfaces/ai-chat.ts
  - packages/studio/src/services/ai-session-store.ts
  - packages/studio/src/services/harness/approval-policy.ts
  - packages/studio/src/services/harness/interaction-store.ts
  - packages/studio/src/services/tool-outcomes.ts
  - packages/studio/src/services/import-client.ts
  - packages/studio/src/services/ai-writes.ts
  - packages/studio/src/services/project-path.ts
---

# The AI assistant

The assistant lives in the Inspector, as its last tab, after Page and Element. It survives tab switches (your draft message, scroll position, and conversation are all still there when you come back), and it works in every state of Studio, from the welcome screen to a page mid-edit. Because it shares the Inspector's width, showing it costs the canvas nothing. The tab's body is built the first time it is shown: anything directed at the assistant before that, such as a pending prompt from the New Project hand-off, waits with the panel and shows when the tab is first picked.

![A conversation with the assistant: a user message with context chips, an assistant reply with a tool chip, and the composer below](https://jxsuite.com/content/docs/images/ai-sidebar-chat.png)

## Open it

Press :kbd[⌘⇧5] (macOS) / :kbd[Ctrl+Shift+5] (Windows/Linux), or click the **Assistant** tab at the top of the Inspector. :kbd[⌘⇧A] / :kbd[Ctrl+Shift+A] does the same and puts the cursor in the message box, ready to type. That works on the welcome screen too, before any project is open. Drag the Inspector's inner edge to resize it; the width and which tab you left selected are both remembered across sessions.

If no AI provider is set up yet, the tab still opens on a chat, with one line under it (_No AI provider is connected yet_) and an **Open Preferences…** button that opens Preferences on its Assistant page. See **[Connect a provider](/docs/studio/ai#connect-a-provider)**.

## Send a message

Type in the message box at the bottom and press :kbd[Enter] to send. :kbd[Shift+Enter] inserts a newline. The box grows as you type, and the send button enables once there's something to send.

The row under the message box holds the composer's controls:

- **Attach context** (paperclip) pins the current page or the selected element to your message (below).
- The **model picker** switches models mid-conversation. The list comes from the provider you have configured, and only from that one: change the key or the endpoint and the picker re-asks rather than showing you the previous provider's catalog. Where the provider says which of its models can call tools, one that cannot is labeled, and picking it puts a line under the picker: that model will answer your questions but will not edit anything. It is a fine choice when you want to think out loud, just not the one to blame when nothing changes on the canvas. If the provider could not list its models, hovering the picker says why, and the list still offers a default model.
- **API key & endpoint** (gear) reopens the **Assistant settings** dialog.
- **Send** becomes **Stop** for the whole of a reply, including while its actions run; click it to halt the reply and any further actions. A new message can't start until the reply has finished. When the assistant is waiting on a question, the button reads **Answer** instead, because what you send is the answer.

## How much the assistant is holding

The chat header shows how much of the model's context the conversation is using: `18.4k` for about eighteen thousand tokens. It appears once there's something to count and stays quiet until it matters.

Past **half** the model's window it turns amber, a warning that the conversation is getting long. Once it passes 80% of the window, the earlier part of the conversation is replaced before your next message is sent, and a note in the transcript says so. What replaces it depends on the provider:

- With **Claude**, the assistant writes a summary of the conversation so far, and the summary takes the place of the earlier messages. This takes one extra request, so the reply starts a little later. If the summary cannot be written, the oldest messages are dropped instead.
- With an **OpenAI-compatible** provider, the oldest messages are dropped and the most recent ones are kept.

Either way the assistant no longer has the exact words of the earlier messages. When you see amber and the assistant seems to have lost the thread, start a new chat: the reply that follows will have your whole message rather than a shortened history.

## Attach context

The paperclip menu offers two attachments, each shown as a removable chip above the message box:

- **Current page**: the file open in the active tab.
- **Selected element**: the element currently selected on the canvas, identified by its tag and a snippet of its text.

With several elements selected, the chip carries the **primary** one (the last you added), so the attachment always names a single, unambiguous target. Attaching the selected element is the precise way to say "this one": "make _this_ heading smaller" works reliably when the heading rides along as a chip. One chip of each kind is kept, chips clear after sending, and sent messages display their chips so you can see later what a request pointed at.

Even without attachments the assistant already knows a lot: each message carries the open page's full contents and a summary of the project (its name, settings, component names, and file paths). Attachments are for pointing, not for granting access.

## Watch it work

The assistant's reply streams in live. When it acts on your project, each action appears as a small labeled chip in the reply (one per edit or file operation), and each chip says what **became** of that action: a tick and the change it made, or a cross and the reason it was refused. A chip with neither is still in flight, and it gets its tick or cross the moment that action finishes, while the rest of the reply carries on.

Under the chips, a reply that changed anything carries a one-line summary: "Changed 3 files", plus a count of any that were **written to disk, where undo cannot reach them**. Expand it for the list of paths. When every change in a reply went through the editor, the summary also offers **Restore to here**, which rolls that whole reply back in one step, in every page it edited, whether or not that page is the one open now. Restore only takes back the reply's own changes. If anything was changed in one of those pages since (your own edit, or an undo of the reply's change) or the page was closed, it says so and changes nothing, so you can undo by hand instead. In a document you are editing live with others, use undo in that document. The summary sits under the last part of the reply you can see, so a reply you stopped, or one whose last step said nothing, still shows what it changed.

A summary belongs to its chat and its project. **New chat** clears it along with the conversation, and so does opening another project in this window: the changes themselves stay, but the summaries under the earlier replies go, and **Restore to here** with them, because the pages they name belong to the project you left.

Document edits land on the canvas as they happen, so for canvas work you can literally watch the page change. If something goes wrong mid-request (a lost connection, a provider error), the chat shows the error with advice on how to recover, and a **Retry** button that sends your last message again. The error is the provider's own sentence, and the advice follows the kind of failure it reported: a rejected key, a rate limit, a provider outage, a lapsed connection or a conversation too long for the model. The half-finished part of the reply is removed rather than kept, so a half-written action is never sent back to the provider. Anything the assistant finished before the error stays, each chip with its outcome.

A long request that reaches the assistant's per-message limit on tool calls is not an error: the assistant stops calling tools and replies with what it found, what it changed and what is left, and everything it changed stays changed. The same happens if it keeps getting the same results from the same calls. Send another message to continue. If the model gives no reply at that point, Studio finishes with a note listing the actions that changed something without a problem, and creating or importing a project counts. If there is no reply and none of its actions changed anything, that is shown as an error instead. Any change that did land stays on the canvas.

If the model sends back an empty reply, with no text and no action, the chat says so in an error row with a **Retry** button rather than leaving your message unanswered.

## When the assistant asks you something

Some decisions are not the assistant's to make. These are yours: which pages of a site actually matter, whether to keep a design or replace it, whether a page that came out at 61% of the original is close enough. When the assistant hits one, it **stops and asks**, right in the conversation, and waits.

A question appears as a card in the reply. If there is a short list of sensible answers it offers them as buttons; you can always ignore them and type your own instead, because the composer beneath is live. Its placeholder changes to **Answer the assistant…** so you can see the difference. Whatever you send goes back as the answer to that question, not as a new message, and the assistant carries straight on from there.

Three things follow from that:

- **You can decline.** Every question has a **You decide** button. The assistant takes its best guess and tells you what it chose.
- **Waiting costs the assistant nothing.** A reply that stops to ask you three questions still has its full budget of work left. The limit is on how much it does on its own, and it does nothing at all while it waits for you. If you'd rather it stopped altogether, **Stop** ends the whole reply.
- **An open question does not survive a reload.** Reload Studio while one is open and the card stays in the transcript but goes quiet, with a line saying so. Just send a message to pick the thread back up. A question you had already answered keeps its answer when the chat is reopened.

:::doc-tip
The assistant is told to ask sparingly: only for things that are genuinely your judgement, only one at a time, and never for something it could have looked up itself. When it asks, the answer changes what it builds.
:::

## When the assistant asks before it acts

Most of what the assistant does can be undone with :kbd[⌘Z], so it does not ask first. Two things cannot, and it asks about those:

- **Replacing a file on disk.** Writing over a page, a component or any other file that already exists is saved straight to disk and is not in Studio's history. Creating a new file is not asked about, because nothing is lost.
- **Enabling an extension**, which installs a package into your project.

The request appears as a card on that action, saying what would happen and why it is asking, with three buttons. **Allow** lets this one action run. **Allow for this chat** also stops the assistant asking about that kind of action for the rest of the conversation; a new chat asks again. **Decline** tells the assistant you said no, and it carries on without doing it. You can type instead: "yes" allows, and anything else is taken as a no. Nothing has happened to the file until you allow it.

## Watching a long job

Some work takes minutes instead of seconds: cloning a site with **[Import](/docs/studio/projects/create)** is the main one. It runs as one of those chips, with its log open beneath it, reporting the phase it is in, what it is doing right now, and every line it has reported so far.

The log is a scroll region you own. It follows the newest line as it arrives, and stops following the moment you scroll up to read something, so you can go back through what happened without being yanked to the bottom every second.

**When the run ends the log stays.** The panel collapses to its outcome (`Imported example.com`, or the reason it failed) with a count of the lines folded behind it, and clicking the summary opens the whole thing again. A finished import is exactly when you want to reread what it warned you about.

The chip's own summary says how many pages the run found, what it skipped, and which pages didn't render faithfully if you asked it to check. That report is there so the assistant can act on it, and so it can ask you about the parts that were genuinely ambiguous.

:::doc-note
An import opens its project immediately, a few seconds in, rather than waiting for the run to finish. You watch the log in the Inspector while the Site panel fills up beside it.
:::

## Review and undo edits

What the assistant may change, and how you take it back, follows two rules:

**Edits to a page open on the canvas** are applied to the open editor, not to disk. The page's tab is marked unsaved, exactly as if you had made the edits yourself. Review them on the canvas, then save the tab to keep them or close without saving to discard. They also enter the page's normal undo history as **one undo step per request**: press :kbd[⌘Z] (macOS) or :kbd[Ctrl+Z] (Windows/Linux) once to roll back everything the assistant did to that page in its last reply. If one request edited several pages, each page carries its own single step.

**File-level changes** (new pages, new components, whole-file rewrites) are saved straight to disk and are **not undoable** from Studio's history. Three guards keep this safe. The assistant writes only inside the open project: a path outside it (one starting with `/`, a drive letter or `~`, or one that climbs out with `..`) is refused before anything is written. Jx documents are validated (and test-rendered) before writing. And the assistant refuses to overwrite a file you have open with unsaved changes. When it writes a file you _do_ have open (with no unsaved edits), the tab refreshes to show the new contents, and its undo history starts again from them.

:::doc-tip
For disk-level changes, source control is the review tool: **[Review changes](/docs/studio/publish/source-control)** in the Publish workspace shows every file the assistant touched as a pending change you can compare or discard before publishing.
:::

## Chats and history

The header names the current chat and holds two buttons: the history button (left) opens the **Chats** list, and **+** starts a new chat.

- Chats are titled after your first message and listed newest-first with a timestamp and message count.
- Click a chat to reopen it; the conversation continues where it left off, and each action the assistant took still shows whether it succeeded. Opening a chat while a reply is still running stops that reply, and nothing more from it lands in the chat you opened.
- Hover a row and click the trash button to delete a chat. Deleting the open one leaves you in a fresh empty chat.
- When you reopen Studio, your last open chat is restored.

History is stored on your machine and kept per project, so conversations never mix between projects. Each project keeps its 20 most recent chats, and each chat keeps up to its latest 50 messages, starting at one of yours, so a reopened chat never begins in the middle of a reply. What is stored is everything the provider needs to carry on, including a reasoning model's own thinking (which providers such as DeepSeek require back before they will answer again), so a reopened chat continues rather than starting over. Chats saved by an older version of Studio open the same way.

If your browser's storage is full, Studio tells you once that the chat is not being saved and carries on with the conversation. Delete older chats to make room, and the notice goes away with the next save that succeeds.

## By name, not only by button

Everything the chat can do is also a command, so it is in the palette under **Assistant**, works from the keyboard, and can be rebound: **Focus Composer** (:kbd[⌘⇧A]), **New Chat**, **Chat History**, **Retry**, **Attach Selection** and **Stop**. The header's buttons run those same commands rather than a private copy of them, which is why a button's tooltip always prints the shortcut you actually have.

Two of them state when they cannot act instead of going quiet: **Retry** needs a connected provider, a last message to re-send and no reply still running, and **Stop** is live only while a reply is running, its actions and questions included. Hover either one, or read the grayed row in the palette, and it says which.

## Next

- How the assistant edits the open page: **[Document assistant](/docs/studio/ai/document-assistant)**
- What each message shares with your provider: **[AI assistant](/docs/studio/ai#what-leaves-your-machine)**
- Where saved and unsaved files live: **[Documents and panes](/docs/studio/interface/tabs)**
