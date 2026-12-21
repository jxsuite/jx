/// <reference lib="dom" />
/**
 * Chat-view.ts — the transcript's PROJECTION: what the assistant surface is told about a turn.
 *
 * Message-row anatomy: user messages render as right-aligned bubbles (attached-context blocks
 * become chips), assistant messages render sanitized markdown plus tool-call chips, tool messages
 * surface failures only, the streaming tail renders as plain text with a cursor (markdown parses
 * once on finalize), and chat errors get a danger row with recovery advice and a Retry. **None of
 * that is markup here any more** — `surfaces/ai-chat.json` draws it and this module decides what it
 * says, which is the same split the file always had with a document on the other side of it instead
 * of a lit template.
 *
 * The accountable turn (ai.md §3.2) is why three things here are not what they were:
 *
 * - **A chip renders its OUTCOME.** It reads `LiveToolCall.result`, so a chip that said
 *   `update_style: ["children",0]` no longer says exactly as much when the edit was refused as when
 *   it landed. The live loop attaches each result as its call finishes (`appendToolResult`), and a
 *   restored chat backfills it from the tool message that answered the call
 *   (`services/tool-outcomes.ts`).
 * - **A turn renders what it CHANGED.** The changed-files summary comes off the write ledger
 *   (`services/ai-writes.ts`), which records whether each change went through a transaction or
 *   straight to disk — so the undo caveat is rendered to the human holding ⌘Z instead of being
 *   appended to the model-facing tool summary.
 * - **An error offers Retry.** `chatState.retryLast()` has been implemented, exported and called by
 *   nobody; the error row is where it belongs.
 *
 * The assistant being addressable by name (ai.md §3.0) is why the three buttons here are not
 * callbacks any more. History, New Chat and Retry were closures this module received and invoked,
 * so the capabilities existed ONLY as buttons: the `Assistant` category held zero records, and
 * nothing could reach them from the palette, a chord, the automation runner or the generated
 * commands sheet. They are {@link projectCommand} now, in the idiom `surfaces/statusbar.ts`
 * established — the record is the definition site, and this file only decides where it is drawn and
 * with which glyph.
 *
 * @license MIT
 */

import type { LiveMessage, LiveToolCall } from "@jxsuite/ai/messages";
import { isBoolean, isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import { splitAttachedContext } from "./attached-context";
import { renderMarkdown } from "./chat-markdown";
import { summarizeWrites, writesForTurn } from "../../services/ai-writes";
import { ASK_TOOL } from "../../services/tool-outcomes";
import { APPROVAL_CHOICES } from "../../services/harness/interaction-store";
import type { PendingInteraction } from "../../services/harness/interaction-store";
import { activeRegistry } from "../../commands/active-registry";

import type { AskAnswer } from "../../services/ai-ask";
import type { CommandRegistry } from "../../commands/registry";
import type { ImportRunRecord } from "../../services/import-run";
import type { ChatChipView, ChatCommandView, ChatRowView } from "../../surfaces/ai-chat";
import type { KeyedLabel } from "../../ui/surface";
import { shownWhen } from "../../ui/surface-states";

// ─── Helpers (moved from ai-panel.ts) ────────────────────────────────────────

/** The parts of a tool result message the transcript reads. */
export interface ParsedToolResult {
  success: boolean;
  error?: string;
  summary?: string;
}

/**
 * Parse a tool result message content (JSON string) into its success/error shape. Returns null if
 * the content isn't a valid tool result.
 *
 * @param {string} content
 * @returns {ParsedToolResult | null}
 */
export function tryParseToolResult(content: string): ParsedToolResult | null {
  try {
    // SAFETY: JSON.parse only ever produces JSON values.
    const parsed = JSON.parse(content) as JsonValue;
    if (isJsonObject(parsed) && isBoolean(parsed.success)) {
      /* SAFETY: a tool message's content is the agent loop's JSON.stringify of a ToolResult, whose
         `error` and `summary` are strings when present; a boolean `success` is what tells that
         envelope apart from any other JSON a message might carry. */
      return parsed as JsonObject & ParsedToolResult;
    }
  } catch {
    /* Not JSON — not a tool result */
  }
  return null;
}

/**
 * Label for an assistant tool call: the tool name plus the target path when present.
 *
 * @param {{ name: string; arguments: string }} tc
 * @returns {string}
 */
export function formatToolLabel(tc: { name: string; arguments: string }): string {
  let detail = "";
  try {
    // SAFETY: JSON.parse only ever produces JSON values.
    const args = (tc.arguments ? JSON.parse(tc.arguments) : {}) as JsonValue;
    if (isJsonObject(args) && Array.isArray(args.path)) {
      detail = `: ${JSON.stringify(args.path)}`;
    } else if (isJsonObject(args) && Array.isArray(args.parentPath)) {
      detail = `: ${JSON.stringify(args.parentPath)}`;
    }
  } catch {
    /* Partial/unparsed args — show name only */
  }
  return `${tc.name}${detail}`;
}

/** The advice for each kind of failure, keyed below by code and, failing that, by sentence. */
const ADVICE = {
  credentials: "Use the settings button below the message box to add an OpenAI-compatible API key.",
  network: "Check that the dev server is running and reachable.",
  overflow:
    "The conversation is longer than this model can read. Start a new chat, or pick a model with a larger context window.",
  rateLimit: "The API rate limit was hit. Wait a moment and try again.",
  reconnect:
    "The connection to your AI provider lapsed. Reconnect it from the settings button below the message box.",
  server: "The upstream API returned a server error. Try again in a moment.",
  silent:
    "Try again, or pick another model: some send back nothing for a request they cannot handle.",
} as const;

/** The advice a failure's machine code decides on its own, whatever its sentence says. */
const ADVICE_BY_CODE: ReadonlyMap<string, string> = new Map([
  ["401", ADVICE.credentials],
  ["403", ADVICE.credentials],
  ["cf_reconnect_required", ADVICE.reconnect],
  ["429", ADVICE.rateLimit],
  ["context_overflow", ADVICE.overflow],
  ["500", ADVICE.server],
  ["502", ADVICE.server],
  ["503", ADVICE.server],
  ["504", ADVICE.server],
]);

/**
 * What to try after a chat error (specs/ai.md §2).
 *
 * The code decides first, because it is what the failure IS: an upstream's status, or a backend's
 * own reason. The sentence is read only when there is no code or the code is one this table does
 * not know, since a provider's wording is the least stable thing about it. An error neither names
 * gets no advice, which is better than a guess.
 *
 * @param {string} error - The sentence the error row shows
 * @param {string | null} [code] - The machine code the error arrived with, when it had one
 * @returns {string}
 */
export function formatErrorAdvice(error: string, code?: string | null): string {
  const byCode = code ? ADVICE_BY_CODE.get(code) : undefined;
  if (byCode !== undefined) {
    return byCode;
  }
  const lower = error.toLowerCase();
  if (lower.includes("no api key") || lower.includes("401")) {
    return ADVICE.credentials;
  }
  if (lower.includes("network error") || lower.includes("fetch")) {
    return ADVICE.network;
  }
  if (lower.includes("429") || lower.includes("rate limit")) {
    return ADVICE.rateLimit;
  }
  if (lower.includes("500") || lower.includes("internal")) {
    return ADVICE.server;
  }
  if (lower.includes("empty reply")) {
    return ADVICE.silent;
  }
  return "";
}

// ─── Commands as buttons ────────────────────────────────────────────────────

/** Where a projected command is drawn, and with what. */
export interface CommandButtonOptions {
  /** The kit glyph, by its name in the manifest. Empty for a text-only button. */
  icon?: string;
  /** Visible text. Empty on an icon-only button. */
  text?: string;
}

/**
 * One control that IS a command — `surfaces/statusbar.ts`'s `projectItem`, for the assistant.
 *
 * A command the registry does not hold, or whose `when` is false, projects to NOTHING rather than a
 * dead button; a visible-but-refused one projects disabled with its `requires` sentence in the
 * tooltip. That is what keeps the assistant a rendering of the registry instead of a second place
 * its capabilities are decided — and it is why `tests/ai-chat-view.test.ts` asserts the ids,
 * exactly as `tests/statusbar.test.ts` does: an id is not an interface between two files unless
 * something checks it.
 *
 * Before any registry exists (the bootstrap composes one at the END of `studio.ts`, and a reduced
 * test fixture may compose none) the button is simply absent. The chat is still readable, which is
 * the same bargain the status bar strikes for the frame it paints early.
 *
 * @param {string} id
 * @param {CommandButtonOptions} [opts]
 * @param {CommandRegistry | null} [registry] - The registry to ask; the active one by default.
 * @returns {ChatCommandView | null}
 */
export function projectCommand(
  id: string,
  opts: CommandButtonOptions = {},
  registry: CommandRegistry | null = activeRegistry(),
): ChatCommandView | null {
  const command = registry?.get(id);
  if (!registry || !command || !registry.isVisible(id)) {
    return null;
  }
  const reason = registry.disabledReason(id);
  const chord = registry.keymap.formatBinding(id);
  const hint = reason
    ? `${command.title} — requires ${reason}`
    : chord
      ? `${command.title} (${chord})`
      : command.title;
  return {
    disabled: reason !== undefined,
    hint,
    icon: opts.icon ?? "",
    id,
    key: id,
    label: command.title,
    text: opts.text ?? "",
  };
}

/** The projections that survived, as a list — a `null` is a command that is not on offer. */
export function projectCommands(entries: readonly (ChatCommandView | null)[]): ChatCommandView[] {
  return entries.filter((entry): entry is ChatCommandView => entry !== null);
}

// ─── Header ─────────────────────────────────────────────────────────────────

/** Compact token count: 18400 → "18.4k". A four-digit number in a 28px header is noise. */
export function tokenLabel(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
}

/**
 * The sentence behind the token readout.
 *
 * `services/context-manager.ts` has computed both numbers on every turn since it was written, and
 * `chat-state.ts` has stored them — with NO READER anywhere. So a conversation was silently
 * trimmed, the assistant forgot what you told it ten turns ago, and the two numbers that would have
 * explained why sat in the store.
 *
 * @param {number} tokens
 * @param {boolean} overBudget
 * @returns {string}
 */
export function tokenHint(tokens: number, overBudget: boolean): string {
  return overBudget
    ? `About ${tokens.toLocaleString()} tokens — past half the model's context. ` +
        "The oldest turns are dropped as this grows; start a new chat to keep them."
    : `About ${tokens.toLocaleString()} tokens of the model's context in use`;
}

// ─── Tool calls ─────────────────────────────────────────────────────────────

/** The tool whose chip grows a live progress line while it runs. */
const IMPORT_TOOL = "import_site";

/** What `ask_user` was called with, as far as the arguments actually parse. */
interface AskArgs {
  question: string;
  options: string[];
  context: string;
}

/**
 * Read a question out of a tool call's arguments.
 *
 * Tolerant on purpose: the arguments are assembled from streamed fragments, so a chip can be asked
 * to render a call whose JSON is still half-written. A card with an empty question renders as an
 * ordinary chip rather than as an empty box.
 *
 * @param {LiveToolCall} tc
 * @returns {AskArgs | null}
 */
export function parseAsk(tc: LiveToolCall): AskArgs | null {
  let parsed: JsonValue;
  try {
    // SAFETY: JSON.parse only ever produces JSON values.
    parsed = tc.arguments ? (JSON.parse(tc.arguments) as JsonValue) : {};
  } catch {
    return null; // Still streaming, or malformed — the generic chip is the honest fallback.
  }
  if (!isJsonObject(parsed)) {
    return null;
  }
  const { context, options, question } = parsed;
  if (!isString(question) || !question.trim()) {
    return null;
  }
  return {
    context: isString(context) ? context : "",
    options: Array.isArray(options)
      ? options.filter((o): o is string => isString(o) && o.trim().length > 0)
      : [],
    question,
  };
}

/** Why a call is put to the author, said to them. */
const APPROVAL_REASONS = {
  destructive: "This removes or replaces something, and cannot be undone from Studio's history.",
  "not-undoable": "This is saved straight to disk, and cannot be undone from Studio's history.",
  "open-world": "This installs a package from the registry into your project.",
} as const;

/**
 * The card for a call waiting on the author's leave to run, or null when the loop is not waiting on
 * that for this call. It is drawn as a question is: what is asked, why, and the three answers.
 *
 * @param {LiveToolCall} tc
 * @param {PendingInteraction | null | undefined} pending - What the loop is waiting on
 * @returns {AskArgs | null}
 */
function approvalFor(
  tc: LiveToolCall,
  pending: PendingInteraction | null | undefined,
): AskArgs | null {
  if (!pending || pending.callId !== tc.id || pending.request.kind !== "approval") {
    return null;
  }
  return {
    context: APPROVAL_REASONS[pending.request.reason],
    options: Object.values(APPROVAL_CHOICES),
    question: pending.request.summary,
  };
}

/**
 * What became of one tool call.
 *
 * `"unanswered"` is the fourth value and it exists for `ask_user`. A question's promise lives in
 * memory, so a reload kills it while the transcript survives: without this the restored card is
 * indistinguishable from a live one and spins forever waiting for a loop that is gone. It is a
 * property of the RUN, not of the record, so the caller supplies whether this call is still live.
 *
 * @param {LiveToolCall} tc
 * @param {boolean} [live] - Whether the loop is still waiting on this call. Only consulted for a
 *   result-less interactive call; every other pending call belongs to a turn still in flight.
 * @returns {"pending" | "unanswered" | "ok" | "failed"}
 */
export function toolOutcome(
  tc: LiveToolCall,
  live = true,
): "pending" | "unanswered" | "ok" | "failed" {
  if (!tc.result) {
    return tc.name === ASK_TOOL && !live ? "unanswered" : "pending";
  }
  return tc.result.success ? "ok" : "failed";
}

/**
 * The one line a chip says about its outcome — the tool's own words where it has any.
 *
 * A tool that succeeded already writes a human sentence into `summary` for the model to read; there
 * is no reason the human could not have been reading it all along. A tool that failed writes
 * `error`, which was surfaced only through the separate tool-message row and only after the fact.
 *
 * @param {LiveToolCall} tc
 * @returns {string}
 */
export function toolOutcomeText(tc: LiveToolCall): string {
  const { result } = tc;
  if (!result) {
    return "";
  }
  const text = (result.success ? result.summary : result.error) ?? "";
  /* An import's summary is written for the model: its first sentence says what happened ("Imported
     <url> into <root> and opened it", or that it was not opened), and the rest instructs the model
     what to read and ask next. The person reads the first sentence; the rest is not addressed to
     them. The live chip draws the run's own log beside it. */
  if (tc.name === IMPORT_TOOL && result.success) {
    const end = /\.(?:\s|$)/.exec(text);
    return end ? text.slice(0, end.index + 1) : text;
  }
  return text;
}

/** How a question card reaches the store that resolves it, and an import its record. */
export interface AskHandlers {
  /** The id of the question the loop is still waiting on, or null. */
  pendingId?: string | null;
  /**
   * What the loop is waiting on, when it is the author's leave to run a call (ai.md §3.11). That
   * call's chip is drawn as the card that asks.
   */
  approval?: PendingInteraction | null;
  /** The live record for an `import_site` call, if this renderer's host has one. */
  importRun?: (id: string) => ImportRunRecord | null;
}

/** The import fields of a chip: empty, or projected from a running import's record. */
type ChipImportView = Pick<
  ChatChipView,
  | "hasPhase"
  | "importCount"
  | "importLog"
  | "importMessage"
  | "importOpen"
  | "importPhase"
  | "importProgress"
  | "importSpinner"
  | "importState"
>;

/** The empty import fields every chip carries, so a `$switch` never reads an absent path. */
function noImport(): ChipImportView {
  return {
    hasPhase: false,
    importCount: "",
    importLog: [],
    importMessage: "",
    importOpen: false,
    importPhase: "",
    importProgress: "",
    importSpinner: "none",
    importState: "none",
  };
}

/**
 * A running import, under the chip that started it.
 *
 * An import takes minutes and says a line at a time. Rendering it under the chip rather than in the
 * modal it used to live in is what stops a successful run destroying its own account of what it
 * did: the chip and the progress are one thing, joined by the tool-call id.
 *
 * Projected for EVERY import chip, not only a running one. A finished run used to lose its whole
 * account of itself at the instant it finished — the record was fetched only while the call was
 * pending, so the log vanished on success. That is the failure the hand-off from the wizard to the
 * assistant was made to fix, reproduced one layer in.
 *
 * @param {ImportRunRecord} record
 * @returns {Partial<ChatChipView>}
 */
function projectImport(record: ImportRunRecord): ChipImportView {
  const running = record.status === "running";
  const determinate = record.total !== null && record.current !== null;
  const outcome =
    record.status === "done"
      ? `Imported ${record.url}`
      : record.status === "failed"
        ? `Import failed — ${record.error || "the run did not say why"}`
        : record.status === "stopped"
          ? "Import stopped"
          : record.message;
  return {
    hasPhase: running && record.phase !== "",
    importCount: String(record.log.length),
    importLog: record.log.map((evt, index) => ({
      key: `${index}:${evt.phase}`,
      message: evt.message,
      phase: evt.phase,
    })),
    importMessage: outcome,
    importOpen: running,
    importPhase: record.phase,
    importProgress: determinate
      ? String(Math.round((record.current! / Math.max(record.total!, 1)) * 100))
      : "",
    importSpinner: running ? (determinate ? "progress" : "busy") : "none",
    importState: "run",
  };
}

/**
 * One tool call, as the transcript draws it.
 *
 * The question card IS the tool chip rather than a row beside it: the question, its options and its
 * answer are all facts about one tool call, and putting them anywhere else would give the
 * transcript two accounts of the same event that can disagree after a reload.
 *
 * @param {LiveToolCall} tc
 * @param {AskHandlers} handlers
 * @returns {ChatChipView}
 */
export function projectChip(tc: LiveToolCall, handlers: AskHandlers = {}): ChatChipView {
  const outcome = toolOutcome(tc, tc.id === handlers.pendingId || Boolean(tc.result));
  const text = toolOutcomeText(tc);
  const run = tc.name === IMPORT_TOOL ? (handlers.importRun?.(tc.id) ?? null) : null;
  const approval = approvalFor(tc, handlers.approval);
  const ask = approval ?? (tc.name === ASK_TOOL ? parseAsk(tc) : null);
  /* SAFETY: a successful ask_user result carries an AskAnswer (services/ai-ask.ts). Any other
     tool's data only feeds `answer`, which the surface draws inside the ask card alone, and
     `askState`, which is set only when `ask` is non-null, so a mistyped read never reaches the
     screen. */
  const answered = tc.result?.success
    ? ((tc.result.data as Partial<AskAnswer> | undefined) ?? null)
    : null;
  const base: ChatChipView = {
    answer: answered ? (answered.skipped ? "You decide" : (answered.answer ?? "")) : "",
    askState: "none",
    context: ask?.context ?? "",
    hasContext: Boolean(ask?.context),
    hint: text || formatToolLabel(tc),
    key: tc.id,
    kind: ask ? "ask" : "chip",
    label: formatToolLabel(tc),
    mark: outcome === "ok" ? "✓" : "✗",
    options: (ask?.options ?? []).map((option) => ({ key: option, label: option })),
    outcome,
    outcomeState: shownWhen(outcome !== "pending" && outcome !== "unanswered"),
    outcomeText: text,
    question: ask?.question ?? "",
    tool: tc.name,
    ...(run ? projectImport(run) : noImport()),
  };
  if (approval) {
    // Its choices and nothing else: nobody can decide an approval but the author.
    base.askState = "approval";
  } else if (ask) {
    /* The options are a shortcut, never the whole answer — the composer is always live beneath, and
       its placeholder says so. A question whose real answer is "neither, do this instead" must stay
       answerable, which is why `pending` draws the options AND leaves the field alone. */
    base.askState =
      outcome === "pending"
        ? "pending"
        : outcome === "unanswered"
          ? "unanswered"
          : answered
            ? "answered"
            : outcome === "failed"
              ? "failed"
              : "none";
  }
  return base;
}

// ─── Changed files ──────────────────────────────────────────────────────────

/**
 * The turn's changed-files summary, with the two things it can honestly offer.
 *
 * Projected only for a turn that changed something — "Changed 0 files" is noise, and a turn that
 * only read is the common case. **Restore to here** is offered only when every recorded change went
 * through a transaction: a disk write has no history behind it, so a button that claimed to restore
 * one would be the same lie the model-facing caveat used to be.
 *
 * @param {string} messageId
 * @returns {Pick<ChatRowView, "canRestore" | "changes" | "changesState" | "changesSummary">}
 */
export function projectChanges(
  messageId: string,
): Pick<ChatRowView, "canRestore" | "changes" | "changesState" | "changesSummary"> {
  const writes = writesForTurn(messageId);
  const summary = writes.length > 0 ? summarizeWrites(writes) : "";
  if (!summary) {
    return { canRestore: false, changes: [], changesState: "none", changesSummary: "" };
  }
  return {
    canRestore: writes.every((w) => !w.disk),
    changes: writes.map((w, index) => ({
      disk: w.disk,
      key: `${index}:${w.path}`,
      note: w.ok ? w.tool : `failed — ${w.error ?? w.tool}`,
      ok: w.ok,
      path: w.path,
    })),
    changesState: "list",
    changesSummary: summary,
  };
}

// ─── Rows ───────────────────────────────────────────────────────────────────

/** Every field a row carries, so a `$switch` case never reads an absent path. */
function emptyRow(key: string, kind: string): ChatRowView {
  return {
    body: "",
    canRestore: false,
    changes: [],
    changesState: "none",
    changesSummary: "",
    chips: [],
    contextChips: [],
    hasChips: false,
    hasContextChips: false,
    key,
    kind,
    markdown: "",
  };
}

/** The attached-context block on a user turn, back apart into chips. */
function contextChips(lines: readonly string[]): KeyedLabel[] {
  return lines.map((line, index) => ({ key: `${index}:${line}`, label: line }));
}

export interface MessageListOptions {
  messages: readonly LiveMessage[];
  /** ChatState status — "streaming" projects the tail live. */
  status: string;
  /** The outstanding question and the import records, passed down rather than read here. */
  ask?: AskHandlers | undefined;
}

/**
 * The transcript, as rows.
 *
 * Keyed on `msg.id`, for two reasons a reader can see. The last assistant row swaps between the
 * streaming tail and the finished message the moment a stream completes, so an unkeyed list would
 * tear down and rebuild the longest node in the transcript every time one finishes. And an
 * assistant row holds the reader's OWN open/closed state on its changed-files disclosure, which
 * position-based reuse hands to a different message.
 *
 * A message that would draw nothing — an empty assistant turn with no tool calls, a successful tool
 * result — is absent rather than an empty row, which is the same thing the lit template's `nothing`
 * did and one fewer node for the runtime to reconcile.
 *
 * @param {MessageListOptions} opts
 * @returns {ChatRowView[]}
 */
export function projectRows(opts: MessageListOptions): ChatRowView[] {
  const ask = opts.ask ?? {};
  const lastIdx = opts.messages.length - 1;
  const rows: ChatRowView[] = [];
  for (const [i, msg] of opts.messages.entries()) {
    if (msg.role === "user") {
      const { body, contextLines } = splitAttachedContext(msg.content);
      rows.push({
        ...emptyRow(msg.id, "user"),
        body,
        contextChips: contextChips(contextLines),
        hasContextChips: contextLines.length > 0,
      });
      continue;
    }
    if (msg.role === "tool") {
      /* Show only failed tool results so the user knows why an edit didn't land. Successful tool
         results stay hidden to reduce noise; the chip on the call already states its outcome. */
      const parsed = tryParseToolResult(msg.content);
      if (parsed && !parsed.success) {
        rows.push({
          ...emptyRow(msg.id, "tool-error"),
          body: `⚠️ ${parsed.error || "Tool call failed"}`,
        });
      }
      continue;
    }
    if (msg.role !== "assistant") {
      continue;
    }
    const toolCalls = msg.toolCalls ?? [];
    const chips = toolCalls.map((tc) => projectChip(tc, ask));
    if (opts.status === "streaming" && i === lastIdx) {
      rows.push({
        ...emptyRow(msg.id, msg.content ? "streaming" : "typing"),
        body: msg.content,
        chips,
        hasChips: chips.length > 0,
      });
      continue;
    }
    if (!msg.content && toolCalls.length === 0) {
      continue;
    }
    rows.push({
      ...emptyRow(msg.id, "assistant"),
      chips,
      hasChips: chips.length > 0,
      markdown: msg.content ? renderMarkdown(msg.id, msg.content) : "",
      ...projectChanges(msg.id),
    });
  }
  return rows;
}
