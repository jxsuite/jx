---
title: "The backend protocol"
description: "The Studio Backend Protocol contract: core vs optional routes, transport freedom, versioning, the error shape, and behaviors implementers must match."
spec:
  - desktop.md#5 # backend API contract
  - ai.md#4 # the provider base-URL guard
  - collab.md#1.1 # the room host
  - collab.md#1.2 # persistence and the flush answer
  - collab.md#2.3 # control messages
  - collab.md#1 # the backends that serve collab
  - collab.md#2 # the wire protocol and compression
  - collab.md#3 # the epoch a room opens at
code:
  - packages/schema/src/npm-components.ts
  - packages/protocol/src/routes.ts
  - packages/collab/src/ws-room.ts
  - packages/protocol/src/problem.ts
  - packages/protocol/src/problems.ts
  - packages/protocol/src/types.ts
  - packages/protocol/README.md
  - packages/ai/src/streaming-client.ts
  - packages/ai/src/cache-hints.ts
  - packages/ai/src/gateway/index.ts
  - packages/ai/src/gateway/chat.ts
  - packages/ai/src/gateway/normalize.ts
  - packages/ai/src/gateway/models.ts
  - packages/ai/src/gateway/anthropic.ts
  - packages/ai/src/testing/index.ts
  - packages/ai/src/gateway/wire.ts
  - packages/ai/src/providers/anthropic.ts
  - packages/ai/src/messages/binding.ts
  - packages/server/src/ai-api.ts
---

# The backend protocol

The Studio Backend Protocol is the wire contract every Jx Studio backend implements. It lives in one package, `@jxsuite/protocol`, with two entrypoints. `@jxsuite/protocol/types` holds the request/response shapes (`DirEntry`, `GitStatusResult`, `StarterInfo`, and friends), which are environment-agnostic and importable in browsers, Bun, and Workers alike. `@jxsuite/protocol/routes` holds `STUDIO_ROUTES`, the canonical endpoint table. If you're serving the protocol over HTTP, this page plus the [route reference](/docs/extending/reference/studio-routes) is your specification; if you're [writing a platform adapter](/docs/extending/embedding/platform-adapter) instead, these are still the semantics your adapter must preserve.

## What exactly is the contract

The **sub-path, method, and body shapes are the contract**. The transport and path prefix are not. The dev server serves the literal `/__studio/*` routes; the desktop app dispatches the same operations over typed RPC / WebSocket JSON-RPC; cloud platforms serve them over HTTP behind a session gateway prefix. All three answer the same shapes for the same sub-paths, so Studio can't tell them apart.

Each entry in `STUDIO_ROUTES` carries its method, path, a one-line contract summary, and, for optional routes, what Studio does without it:

```ts
// packages/protocol/src/routes.ts
export interface StudioRoute {
  path: string;
  method: StudioRouteMethod;
  /**
   * True when a backend may omit the route: its PAL member is optional, or it has no member and an
   * adapter falls back to another route.
   */
  optional: boolean;
  /** One-line contract summary. */
  summary: string;
  /** What Studio does when an optional route is absent. */
  degradation?: string;
}
```

The full table is generated into the [protocol route reference](/docs/extending/reference/studio-routes). Consult it there rather than re-reading the source.

## Core vs optional

Optional routes back optional `StudioPlatform` members. Omitting one is not an error. Studio degrades exactly as the entry's `degradation` describes: the starter picker empties, the Projects catalogue hides, the Publish panel explains git-push publishing instead, and so on.

A few optional routes back no member at all. They let an adapter serve the members it already has more cheaply, and their `degradation` names the route they stand in for. `filesRead` (`POST /__studio/files/read`) is the first: the cloud adapter folds the `readFile` calls issued in one tick into one batch request, and against a backend without the route it reads one file per request, exactly as before. Answer it only if your reads cross a network. The answer may be partial: list the paths you did not get to under `omitted` (never a 400), always answer the first path, and give each answered path its own content or error.

`coreRouteNames()` and `optionalRouteNames()` split the table programmatically, so a conformance test for a new backend can iterate `STUDIO_ROUTES` and assert that every core route answers.

The core set is what a minimal backend must serve: project session and probing (`activate`, `project`, `project-info`, `resolve-site`, `create-project`), the filesystem CRUD family, component discovery, package listing, the git suite, and the AI proxy pair (`ai/chat`, `ai/models`). Everything else is optional: collab, starters, the data surface, secrets, Cloudflare publishing.

`project-info` and `resolve-site` answer `projectConfig` as `parseProjectConfig` from `@jxsuite/schema/parse` reads it: a repeated key or an integer too large to keep exactly refuses the file, and every name arrives in Unicode Normalization Form C, as the build reads it. A backend that parses `project.json` another way hands Studio a configuration the build would refuse or read differently.

## Versioning

`STUDIO_PROTOCOL_VERSION` (currently `1`) bumps whenever any route's request or response shape changes incompatibly. The types are published as TypeScript source on the monorepo's release train; the package's only runtime dependency is `@jxsuite/schema`.

## The error shape

Every failure is an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem document, sent as `application/problem+json`:

```json
{
  "type": "https://jxsuite.com/problems/conflict",
  "title": "The request conflicts with the current state",
  "status": 409,
  "detail": "Pull stopped: 2 file(s) changed on both sides.",
  "conflicts": ["src/app.json", "README.md"]
}
```

Four things are worth knowing before you implement one:

- **`type` is what Studio keys on**, and it's an absolute URI. The full list is in [Studio routes](/docs/extending/reference/studio-routes#failures), generated from the same table the reference backend answers from, so it can't drift.
- **`title` describes the _type_; `detail` describes _this_ failure.** Keep `title` identical across occurrences and put the specifics in `detail`. Swapping them is the standard's most common misuse, and it's what stops Studio grouping two instances of the same problem.
- **The status belongs to the type.** If you find yourself wanting to send one type at two statuses, it's two types.
- **Extension members carry anything else the type documents**: `conflicts` on a pull conflict, `installUrl` on a missing GitHub App installation. Studio's recovery UI reads them.

:::doc-note
`error` is emitted alongside `detail`, with the same value, for one release. It's the pre-RFC-9457 field name, kept so a client written against the older shape keeps working while it migrates. Don't write new readers against it.
:::

Three surfaces deliberately answer **200 with an error field instead**, and a conforming backend should too:

| Surface                   | Why                                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| Code services (`/code/*`) | A syntax error in the author's snippet is the _result_ of a lint, not a failed request         |
| AI model catalogue        | Degraded success: the catalogue is still delivered, from defaults                              |
| Mid-stream SSE frames     | The response began with a 200; nothing can change the status, so the frame _carries_ a problem |

## Behaviors implementers must match

Route shapes alone don't capture everything. These semantics are part of the contract:

- **`components`** lists the project's component documents and, when the project's dependencies are installed, one `source: "npm"` entry per custom element a dependency's Custom Elements Manifest declares, carrying `package`, `modulePath`, `props` from its attributes, and its `slots`, `events`, `cssProperties` and public field `members`. `discoverNpmComponents` from `@jxsuite/schema/npm-components` is that scan for a backend running under Bun (the package ships TypeScript source). A backend whose project has no installed dependencies, like the cloud adapter, answers project components only.
- **`code/format`** may be withheld: Studio formats a function body when its editor opens, and a backend whose formatter cannot load answers `501` (`capability-unavailable`), which Studio reads as no service. `code/lint` degrades on its own, to `{ "diagnostics": [] }`. There is no minify route, because a body is stored as written.
- **`git/commit`** commits the staged files if any are staged, otherwise all dirty files. Cloud backends may make commit+push atomic and treat `git/push` as a sync check (`ahead` stays 0).
- **`git/status`** names a staged rename's earlier path in `from`. **`git/discard`** restores from the last commit, and takes a renamed file by its new path: it restores the old name, and removes the new file only if it is identical to what was committed. A backend that sends no `from` leaves Discard disabled for renamed files.
- **`git/pull`** returns `409 { code: "pull_conflict", conflicts: [paths] }` when local dirty files overlap remote changes; a clean pull fast-forwards. A dirty file whose working copy is already exactly the remote's (the same bytes and mode, or a deletion the remote made too) is not a conflict: adopt it as clean. Otherwise a hosted commit that reached GitHub after its request failed leaves every later commit refused as conflicting with itself. A hosted `git/commit` that retries over a moved branch applies the same rule, and commits nothing when every file was adopted.
- **`git/commit-branch`** (optional, for `gitHosted` backends) takes `{ branch, message }`, commits the commit set as a new branch whose parent is the session's base commit, and answers `GitCommitBranchResult` (`branch`, `sha`, `moved`, `kept`). It creates the ref and never moves one, so an existing name is `409 { code: "branch_exists" }`. It then discards each committed file from the session unless the file changed while the commit was being made (`kept`). Studio offers it when a publish is refused with `pull_conflict`, and for **Send for review** from the default branch.
- **`project/events`** (optional) is the project state contract's Server-Sent Events binding ([`project-state.md` §3.2](https://github.com/jxsuite/jx/blob/main/specs/project-state.md#32-transport-bindings)): the first frame answers the subscribe that `Last-Event-ID` (`<epoch>:<rev>`) names, with the events since or a snapshot, and every later frame carries `{ epoch, events }` with the last revision in its `id:`. A backend that serves it also takes the conditional form of `PUT` and `DELETE file`: a base in `If-Match` (or `If-None-Match: *` for a new file, a `{ files }` body for a directory) and an issuer in `Jx-Write-Id`, refused with `412 precondition-failed` when the base is stale. Without it, Studio keeps the resync reasons of `subscribeFileEvents`.
- **`project/rename`** (optional, `POST`) is a rename as one operation ([`project-state.md` §9](https://github.com/jxsuite/jx/blob/main/specs/project-state.md#9-rename-cascade)): the body is a `RenameOperation` with project-relative paths, and the `200` answer is the `RenameOperationResult`, either what the host applied or why it applied nothing, with every file as it was unless the refusal lists `unrestored` paths an undo could not restore. Name the project the paths are relative to with `?root=`, and refuse a request naming a project never activated with `409 conflict`. Without it, Studio renames through `file/rename`.
- **`format`** dispatches `{ format, action: "parse" | "serialize", source? | doc?, options? }` through the project's format registry. Without it, only `.json` documents open.
- **`ai/chat`** accepts `{ messages, tools, systemPrompt, model }` and streams the normalized `StreamEvent` SSE defined by `@jxsuite/ai/streaming-client`. Studio also sends the conversation's id in an `X-Jx-Ai-Session` header so a backend can keep a conversation's requests on one warm prompt cache. Never forward that id to a provider: check it with `isAiSessionId`, hash it with `affinityKey(scope, id)` under a scope of your own, and forward only the hash. A missing or malformed header means no hint, never a refusal. The union and its eight members are exported, so implementers can import the type they are satisfying rather than reconstruct it. Two of them carry a turn's text: `delta` is the answer, and `reasoning` is a thinking model's chain-of-thought (`reasoning_content`, or `reasoning` at OpenRouter). A backend **must forward the second as well as the first**, because DeepSeek's thinking mode requires every prior turn's reasoning back on any request carrying `tools`, which is every request the assistant makes; a proxy that swallows those frames turns the round after a tool call into a 400 no client can repair. `usage` is optional: send it once, immediately before `done`, when the provider reported a count (`inputTokens`, `outputTokens`, and `cachedInputTokens` or `reasoningTokens` when the provider says). Studio replaces its four-characters-per-token estimate with it, and a reader that predates the frame ignores it. With OpenAI's `include_usage` the count arrives in a chunk of its own after the one carrying `finish_reason`, so keep reading past the finish until `[DONE]`. Tool calls run whenever the stream carried any, whichever finish the provider reported (`stop`, `length` or `tool_calls`), because some OpenAI-compatible providers end a tool-calling turn with `stop`. A round that ends `cancelled` runs nothing: that is the author pressing Stop, not a finish. An `error` frame carries the provider's own sentence as `message`, a `code` when the failure has one (the upstream's status, or your own reason for it, such as `cf_reconnect_required`), and a `problem` naming the kind of failure. Studio chooses its recovery advice from the `code` before it reads the sentence. Three problem types belong to this route: `context-overflow`, `rate-limited` (what an upstream `429` maps to) and `wire-unsupported`. When the provider's body closes having sent neither `[DONE]` nor a finish reason, the reply was cut off: end with `done` carrying `truncated: true` and `stopReason: "stop"`, so a reader that predates the member ends the round as it always did. `ai/models` returns `AiModelsResponse`; report `configured: true` when the backend holds credentials (Studio then unlocks the assistant without a locally stored key) and `managed: true` when the platform brokers them. It is a capability probe, so it answers `200` in every credential state. A non-2xx makes the probe throw, which withdraws the connect affordance from exactly the users who need it. Where a model's capabilities are known, report them per entry: `toolSupport: false` makes Studio warn that the chosen model will answer but never edit, and `contextWindow` replaces Studio's model-id prefix table, which recognizes only the families it was written for and budgets everything else at its default. A brokered backend distinguishes `cf_not_connected` (invite), `cf_reconnect_required` (the grant lapsed, so explain and offer reconnection), `cf_account_required` (the grant is live but no account is chosen; offer a picker, since re-authorizing lands back here) and `cf_upstream_error`, which is reported **with** `configured: true` because a briefly unreachable provider is not a credential problem. Advertise what your chat route accepts in the same answer: `wire` lists its wire versions (leave it out and Studio assumes `[1]`), and `limits` carries `maxMessages` and `maxBodyBytes` when you enforce them, so Studio trims a long conversation before it sends rather than meeting a `413`. Leave `contextWindow` out of a model entry when you have no positive figure for it. Listing is best-effort per BYOK endpoint: a provider is not required to serve one at all (Cloudflare Workers AI's OpenAI-compatible surface has no `/models` route), so a backend that cannot list still answers `200` with `upstreamError` set, and should carry the upstream's own reason in `upstreamMessage` rather than leave a caller unable to tell a missing route from a bad key. Set `upstreamError` to the upstream's HTTP status, or `"network"` when it could not be reached. Studio shows `upstreamMessage` when it is non-empty and that status when it is not, and words a `401` or `403` as a refused key.
- **Wire version 2.** The body above is version 1, and every backend accepts it forever. A backend may also accept version 2, which carries the conversation in no provider's words: `{ wire: 2, model, system, messages, tools }`, where `system` is a list of text parts, each message is a role and a list of typed blocks (`text`, `reasoning`, `tool_call`, `tool_result`, `opaque`), and each tool is `{ name, description, inputSchema }`. List the versions you accept in `ai/models` as `wire`. Studio sends version 2 only to a backend that lists `2`, with an `X-Jx-AI-Wire: 2` request header. Answer every chat stream with an `X-Jx-AI-Wire` response header naming the version you served, and open a version 2 stream with one `stream_start` frame (`wire: 2`, the `family` you forwarded to and the `model`). Never send `stream_start`, `reasoning_signature` or `reasoning_redacted` to a version 1 request. Refuse a version you do not accept with a `400` `wire-unsupported` problem whose `supported` member lists the ones you do: Studio then sends the round again as version 1 and stays there. The request's `metadata` is for your own audit and rate limiting, so never forward it to a provider. Both shapes are published as JSON Schema 2020-12 documents, `@jxsuite/ai/schemas/wire-v2.request.schema.json` and `wire-v2.frame.schema.json`. `createChatHandler` accepts both versions by default and reads a version 2 body as the version 1 body it describes, so the provider receives the same bytes on either wire. Pass `wire: [1]` to hold your clients to version 1.
- **Provider families.** Both AI routes read an `X-Api-Provider` header naming the wire the caller's key belongs to: absent means the OpenAI-compatible default, and `anthropic` means the Anthropic Messages API. The chat body and the frames are the same either way; only the upstream request differs. List the families you serve in `ai/models` as `providers` (the dev server answers `["openai-compat", "anthropic"]`). Studio offers the Anthropic choice **only** to a backend that lists it, because a backend that predates the header forwards every key to an OpenAI-compatible endpoint, and a Claude key must never go there. Refuse a family you do not reach rather than guessing.
- **`@jxsuite/ai/gateway`** implements both AI routes for a TypeScript backend, and it is the code the dev server itself runs. `createChatHandler({ resolveUpstream })` answers `ai/chat`: it reads and checks the body, forwards it as an OpenAI-compatible streaming request, and normalizes the provider's stream into the frames above, so a backend inherits the `reasoning`, `usage` and finish rules instead of re-deriving them. The policy stays yours. `resolveUpstream` decides whose key a request uses and which base URL it may reach (the dev server never sends its own environment key to a URL the caller chose, refuses a base URL that is not `http` or `https` or whose host is link-local in either address family or a cloud metadata endpoint, and follows no redirect from the provider), and the optional `admit`, `maxBodyBytes`, `maxMessages` and `onAccepted` add rate limits, size limits and an audit hook. An upstream may carry a `sessionAffinity` (the hashed key above), which the gateway forwards in the form the provider understands: `prompt_cache_key` to OpenAI, the `x-session-affinity` header to Workers AI and AI Gateway, and nothing to any other host. An upstream whose `family` is `anthropic` gets the same body projected onto `POST <baseUrl>/v1/messages`, with the key as `x-api-key`, and its event stream normalized into the same frames. Its base URL is the origin (`ANTHROPIC_BASE_URL`, default `https://api.anthropic.com`), not a `/v1` path. A version 1 body cannot carry a thinking signature, so on that wire each round is answered without the previous rounds' reasoning. A version 2 body can: the gateway projects it from the neutral conversation, replays each signed thinking block while the request it was produced under still matches (the same system prompt, the same tools and the same earlier messages), and drops the thinking of any turn where it does not. If the API still refuses a block as bound to a different conversation, the gateway sends the request once more with no thinking. On version 2 the stream names each frame's `block`, ends a signed thinking block with `reasoning_signature`, and sends a redacted one as `reasoning_redacted`. Requests to `api.anthropic.com` carry prompt caching and eager tool-input streaming. A failure that says the prompt is too long is reported as the `context-overflow` problem with the code `context_overflow`. `listAnthropicModels(upstream)` reads the caller's own Claude catalogue for `ai/models`. A refusal at any of those steps is an `application/problem+json` answer, sent before the provider is contacted. `modelsResponse(body, { wire, limits })` answers `ai/models` with the `200` the probe requires, whatever catalogue you pass it, and adds the wire versions and limits you declare. Two more options cover an upstream that departs from the chat-completions wire: an upstream's `quirks` (a single reasoning field, another path to the cached-token count, how tool-call fragments are joined) and `upstreamErrorCode(status, upstream)`, which names the `code` an error frame carries when you know a better one than the status. To prove a backend of your own behaves as Studio expects, run `gatewayConformanceCases()` from `@jxsuite/ai/testing` in its test suite: each case drives your two routes through a scripted upstream (`fakeUpstream`) and throws naming the expectation it missed, and it imports no test runner. The module imports nothing host-bound, so the same handler runs in a Cloudflare Worker, under Bun or under Node.
- **`collab`** is a WebSocket upgrade speaking the `@jxsuite/collab` wire envelope: one socket per project, documents multiplexed by path. A plain GET (no Upgrade) answers `{ collab: true, protocols, version }` as the capability probe. `{ collab: false }` means collaboration is switched off, and Studio edits solo without a status pill. Before `opened`, the refusal codes `binary-file` and `content-not-loaded` tell Studio no room serves the path, while any other refusal code shows the author **Not connected** with the reason. Answer each `flush` control message exactly once, with `flush-ack`, in the order a document's flushes arrive. When nothing was written, add `error`, a sentence Studio shows the author; refuse a flush from a read-only connection, or for a document the connection has not opened, the same way. A `flush-ack` without `error` tells Studio the file is saved.

  Studio starts a document's shared history afresh when the backend opens it at an epoch other than the one Studio last held, and merges into it when the epoch matches. A backend that hosts rooms itself, rather than through `createCollabHost` in `@jxsuite/collab/room`, must therefore never open two different histories of one path at the same epoch: it issues a new epoch whenever it resets or tears down a room, and starts at an unpredictable point each time it starts, so a restart almost never reissues an epoch a client still holds.

  `protocols` lists the WebSocket subprotocols the backend speaks, currently `["jx.collab.v1"]`, and it is also the negotiation: Studio offers one of them as `Sec-WebSocket-Protocol` and the backend must echo the one it accepts. **A backend that lists none is offered none**, because [RFC 6455 §4.1](https://www.rfc-editor.org/rfc/rfc6455#section-4.1) makes a client whose offer went unechoed fail the connection. An older backend keeps working exactly as before. A backend that lists only tokens Studio cannot parse gets no socket at all, which is the point: two peers whose envelopes disagree would merge divergent histories.

  Each `open` control message also names the shared-document version the editor writes, as `schemaVersion`. A backend built on `createCollabHost` from `@jxsuite/collab/room` keeps editors on different versions out of one document's session by itself. A backend with its own room host should answer an `open` whose version differs from the one that created the room with an `error` of code `schema-version-mismatch` before `opened`, or, when nobody is in that session, start it again at the new version. Studio also checks the room it joined, but only after the first sync.

  Decline `permessage-deflate`. Browsers offer it on every handshake, and a backend answers the upgrade without a `Sec-WebSocket-Extensions` header, because the envelope's frames are already compact binary and a compression context per socket costs more than it saves (collab.md §2).

- **`files`** answers in **stable path order**, both when listing a directory (`?dir=`) and when searching (`?glob=`). `readdir` and glob scans report in filesystem order, which varies with a directory's write history; Studio's collection grid inserts rows in listing order, so an unsorted listing reaches the user as a table that reshuffles itself between opens. Sort by codepoint rather than locale collation, so two backends and two machines agree.
- **`cf/proxy`** is an allowlisted Cloudflare API passthrough (accounts and Pages projects/deployments only). The backend injects credentials (a header-borne user token on the dev server, a vaulted OAuth token on cloud), and stateless implementations must never persist them.
- **The data routes** (`data/connections`, `data/rows`, `data/push`, …) intentionally bypass table permission rules. They are the owner console, and the backend boundary (loopback/token locally, collaboration permission on cloud) is the gate. The secrets routes carry env-var **names only**, never values. See [connectors](/docs/extending/extensions/connectors) and the [extension security model](/docs/extending/extensions/security).
- **`data/rows` columns** carry `required` when the table's declared schema lists them. The database itself allows nulls, so the grid uses it to hold back an incomplete row.

- **`data/rows` sorting** travels as `orderBy` plus `orderDir` (`desc`, otherwise ascending). `dir` on this route names the project, as it does elsewhere, and never the sort direction.

## Related

- [Protocol route reference](/docs/extending/reference/studio-routes): the generated table of every route, method, summary, and degradation
- [Dev server internals](/docs/extending/embedding/dev-server): the reference implementation of these routes
- [Writing a platform adapter](/docs/extending/embedding/platform-adapter): the in-page interface these routes back
