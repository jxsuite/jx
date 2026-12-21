/**
 * Types.ts — the turn engine's contract: what a host hands `runTurn`, and what it hears back.
 *
 * Type-only. `@jxsuite/ai/harness` re-exports all of it; the engine lives in `run.ts`.
 *
 * @module @jxsuite/ai/harness
 * @license MIT
 */

import type {
  AiWrite,
  ApprovalPolicy,
  InteractionRequest,
  InteractionResponse,
  SessionFacts,
  ToolCall,
  ToolRegistry,
  ToolResult,
  WriteLedger,
} from "../tools.ts";
import type { AiProviderFamily } from "@jxsuite/protocol/types";
import type {
  ChatMessage,
  JsonValue,
  ReasoningBlock,
  SystemBlock,
  ToolSpec,
} from "../messages/types.ts";
import type { StreamUsageEvent, WireEvent } from "../streaming-client.ts";

/** What one round asks the model. */
export interface ModelRequest {
  /** Fixed for the whole turn. */
  readonly system: readonly SystemBlock[];
  /** The conversation so far, this turn's own messages included. */
  readonly messages: readonly ChatMessage[];
  readonly tools: readonly ToolSpec[];
  /**
   * The note a closing round ends on (specs/ai.md §3.8), already the last of `messages`. It is on
   * no transcript, so a host that projects its request from its own transcript sends it from here.
   */
  readonly closing?: ChatMessage;
}

/**
 * Streams one round's answer. Called exactly once per round. The frames may be a version 2
 * stream's: the engine reads the eight it always has and passes over any other.
 */
export type ModelFn = (request: ModelRequest, signal: AbortSignal) => AsyncIterable<WireEvent>;

/** A provider's token count for one request. */
export type Usage = Omit<StreamUsageEvent, "type">;

/** Why a turn failed. */
export interface TurnError {
  readonly message: string;
  readonly code?: string;
}

/**
 * How a turn ended.
 *
 * - `complete`: the model stopped calling tools after drawing something.
 * - `cap_partial`: the turn stopped working (its work budget ran out, or it was repeating itself) and
 *   ended on a message: the model's closing reply, or the harness's when something was applied and
 *   the model gave none.
 * - `cap_failed`: the turn stopped working, nothing was applied, and the model gave no closing reply.
 * - `error`: the provider sent an error frame.
 * - `cancelled`: the turn was stopped.
 * - `empty`: the model answered with neither text nor a tool call, and nothing earlier in the turn
 *   was drawn either.
 * - `suspended`: the turn stopped where it needs something it cannot get now (a person's answer, or a
 *   provider that will accept the request later), and left a checkpoint to resume from (specs/ai.md
 *   §3.12).
 */
export type TurnOutcomeKind =
  | "complete"
  | "cap_partial"
  | "cap_failed"
  | "error"
  | "cancelled"
  | "empty"
  | "suspended";

/**
 * Why a turn suspended: on a question, on an approval (`permission`), or on a provider error the
 * host said is worth waiting out, read as a credential problem or a rate limit from its code.
 */
export type SuspendReason = "interaction" | "credentials" | "permission" | "rate_limit";

/** Why a turn stopped working: its work budget ran out, or it was repeating itself. */
export type CapReason = "budget" | "repeating";

/** The numbers and words a turn is bounded and reported by. */
export interface TurnPolicy {
  /** Rounds that did work: a round whose calls were all interactive does not count. */
  readonly maxWorkRounds: number;
  /** Rounds of every kind, so a turn ends whatever the model does. */
  readonly maxRounds: number;
  /** How many rounds of the same calls with the same results it takes to call a turn stuck. */
  readonly maxIdenticalRounds: number;
  /** What a turn's closing round tells the model. */
  readonly closingText: (reason: CapReason) => string;
  /** Whether neighbouring read-only calls in a round run at once. Their results stay in order. */
  readonly parallelReadOnly: boolean;
  /** A token estimate for a text, reported beside each usage count for the system prompt. */
  readonly estimateTokens: (text: string) => number;
  /** What a turn says when it stopped working and the model gave no closing reply. */
  readonly capText: (cap: {
    readonly maxWorkRounds: number;
    readonly reason: CapReason;
    readonly applied: readonly string[];
    readonly errors: readonly string[];
  }) => string;
  /** What a turn that drew nothing says. */
  readonly emptyText: string;
  /** Whether each call needs the author's approval before it runs. Defaults to `proceedAlways`. */
  readonly approval: ApprovalPolicy;
  /**
   * The provider error codes a turn suspends on rather than fails of (specs/ai.md §3.12): a lapsed
   * credential or a rate limit that a later resume can get past. None by default.
   */
  readonly suspendOn: readonly string[];
}

/**
 * How a turn gets a person's answer when a call needs one (specs/ai.md §3.11): `inline` asks the
 * host and waits on the answer within the turn, `suspend` ends the turn with a checkpoint to resume
 * once there is an answer (§3.12), and `none` answers that nobody is available.
 */
export type InteractionStrategy =
  | {
      readonly mode: "inline";
      /**
       * The person's answer to `request`. Resolve it when the call's `signal` aborts too, with the
       * answer a stopped turn gives (for a question, unanswered and not skipped).
       */
      readonly resolve: (
        request: InteractionRequest,
        at: { readonly callId: string; readonly signal: AbortSignal },
      ) => Promise<InteractionResponse>;
    }
  /** Checkpoint and end the turn `suspended`; a later turn resumes it with the answer (§3.12). */
  | { readonly mode: "suspend" }
  | { readonly mode: "none" };

/** What a host can do between the engine's steps. */
export interface TurnHooks {
  /** After a call has settled, before its result is reported. */
  afterTool?: (call: {
    readonly callId: string;
    readonly name: string;
    readonly result: ToolResult;
  }) => void;
  /** When a round ends on the provider's error frame, before `round_end` reports it. */
  onStreamError?: (error: TurnError) => void;
}

/** One turn at a time per lane: acquiring a held lock answers null. */
export interface TurnLock {
  /** The release function, or null when another turn holds the lock. */
  acquire: (turnId: string) => (() => void) | null;
  /** The turn holding the lock, or null. */
  readonly active: string | null;
}

/** Everything one turn runs with. */
export interface TurnInput {
  /**
   * The conversation before this turn's reply: it ends with the message the turn answers. The turn
   * repairs its tool-call pairing before the first request (`transcript_repaired`).
   */
  readonly history: readonly ChatMessage[];
  /** Fixed for the turn. */
  readonly system: readonly SystemBlock[];
  readonly model: ModelFn;
  /** Who answers: named in each call's actor. */
  readonly modelInfo?: { readonly family: AiProviderFamily; readonly model: string };
  readonly tools: ToolRegistry;
  /** Stops the turn when it aborts, with its reason. */
  readonly signal?: AbortSignal;
  /** Defaults to a fresh message id. */
  readonly turnId?: string;
  /** Defaults to the session facts' own id. */
  readonly sessionId?: string | null;
  /** The id of round one's message, for a host that has already put a placeholder on screen. */
  readonly firstMessageId?: string;
  /** Mints the ids of the messages the turn adds. Defaults to chat-state's scheme and counter. */
  readonly newId?: () => string;
  /** The clock messages are stamped with. Defaults to `Date.now`. */
  readonly now?: () => number;
  readonly policy?: Partial<TurnPolicy>;
  readonly hooks?: TurnHooks;
  /** How a call that needs a person gets their answer. Defaults to `{ mode: "none" }`. */
  readonly interactions?: InteractionStrategy;
  /** What the conversation's tools remember across turns. Defaults to a fresh set. */
  readonly session?: SessionFacts;
  /** Where the turn's tools record their writes. Defaults to a fresh ledger. */
  readonly ledger?: WriteLedger;
  /** Held for the whole turn; a turn started on a held lock throws `LaneBusyError`. */
  readonly lock?: TurnLock;
  /**
   * Continue a suspended turn (specs/ai.md §3.12): the checkpoint it left, and the person's answer
   * to the request it was waiting on, or null when it was waiting on none (or has none yet, in
   * which case the request is put to `interactions` again). `history` is the conversation the
   * original turn was given: what the turn itself added is in the checkpoint.
   */
  readonly resume?: {
    readonly checkpoint: TurnCheckpoint;
    readonly response: InteractionResponse | null;
  };
  /**
   * Called with every event, synchronously and in order, before the engine takes its next step. A
   * host that keeps its own transcript applies each event here.
   */
  readonly onEvent?: (event: HarnessEvent) => void;
}

/** A turn in flight. Iterate it for its events, or await `outcome`. */
export interface TurnRun extends AsyncIterable<HarnessEvent> {
  readonly turnId: string;
  /** The turn's own signal: armed before `runTurn` returns, aborted by `cancel` or `input.signal`. */
  readonly signal: AbortSignal;
  cancel: (reason?: "user" | "superseded" | "shutdown") => void;
  /**
   * Rejects when something the host supplied throws (the model function, the registry's listing, a
   * hook, `onEvent`); a provider failure is an `error` outcome.
   */
  readonly outcome: Promise<TurnOutcome>;
}

/** Every event carries the version, its place in the turn, and the turn. */
interface EventBase {
  readonly v: 1;
  /** Strictly increasing from 0 within a turn. */
  readonly seq: number;
  readonly turnId: string;
}

/** What a turn reports as it runs, in the order it happens. */
export type HarnessEvent = EventBase &
  /** `resumed` is present, and true, on a turn continuing from a checkpoint. */
  (
    | { readonly type: "turn_start"; readonly resumed?: true }
    | {
        /**
         * The history broke a tool call's pairing with its reply, and the turn repaired it before
         * its first request (`repairToolPairs`, specs/ai.md §3.4). Heard right after `turn_start`,
         * and only when the repair changed something. Each list is in transcript order: the calls
         * given a seal, and the ids of the `tool` messages dropped and moved.
         */
        readonly type: "transcript_repaired";
        readonly sealed: readonly string[];
        readonly dropped: readonly string[];
        readonly moved: readonly string[];
      }
    | {
        readonly type: "round_start";
        readonly round: number;
        readonly workRounds: number;
        readonly messageId: string;
        /** Set on a closing round (specs/ai.md §3.8): the last, whose calls will not run. */
        readonly closing?: CapReason;
      }
    | { readonly type: "text"; readonly messageId: string; readonly text: string }
    | { readonly type: "reasoning"; readonly messageId: string; readonly text: string }
    | {
        /**
         * A thinking block the provider signed or redacted, closed: with the provenance and the
         * binding it must be replayed under (specs/ai.md §2.6). Heard once per such block, after
         * the round's stream and before its `round_end`. A host that keeps its own transcript
         * records it on the round's message, since the text alone cannot be replayed.
         */
        readonly type: "reasoning_block";
        readonly messageId: string;
        readonly block: ReasoningBlock;
      }
    | {
        readonly type: "tool_call_start";
        readonly messageId: string;
        readonly callId: string;
        readonly name: string;
      }
    | {
        readonly type: "tool_call_delta";
        readonly messageId: string;
        readonly callId: string;
        readonly args: string;
      }
    | { readonly type: "tool_call_end"; readonly messageId: string; readonly callId: string }
    | {
        readonly type: "usage";
        readonly messageId: string;
        /** The provider's count exactly as the stream reported it. */
        readonly frame: StreamUsageEvent;
        /** The system prompt's estimate, so a later budget can add what it grew by since. */
        readonly systemTokens: number;
      }
    | {
        readonly type: "round_end";
        readonly messageId: string;
        readonly stopReason: string;
        /** The stream ended with no `done` frame. */
        readonly truncated: boolean;
        /** The round's message is gone: it failed, or the turn drew nothing. */
        readonly dropped: boolean;
        readonly error?: TurnError;
      }
    | {
        readonly type: "tool_start";
        readonly callId: string;
        readonly name: string;
        readonly interactive: boolean;
      }
    | {
        /** The call needs a person before it can run, and the host was asked. */
        readonly type: "interaction_request";
        readonly callId: string;
        readonly request: InteractionRequest;
      }
    | {
        /** The person answered (or the turn's stop answered for them). */
        readonly type: "interaction_settled";
        readonly callId: string;
        readonly response: InteractionResponse;
      }
    | { readonly type: "tool_progress"; readonly callId: string; readonly progress: JsonValue }
    | { readonly type: "write"; readonly callId: string; readonly write: AiWrite }
    | {
        readonly type: "tool_result";
        readonly callId: string;
        /** The assistant message that made the call. */
        readonly messageId: string;
        /** The `tool` message the result was appended as. */
        readonly toolMessageId: string;
        readonly result: ToolResult;
      }
    /** The turn is about to end `suspended`: what a host stores to resume it. */
    | { readonly type: "checkpoint"; readonly checkpoint: TurnCheckpoint }
    | { readonly type: "turn_end"; readonly outcome: TurnOutcome }
  );

/** How a turn ended, and what it left behind. */
export interface TurnOutcome {
  readonly kind: TurnOutcomeKind;
  readonly turnId: string;
  /** The last assistant message of the turn that was drawn, the cap message included. */
  readonly anchorMessageId: string | null;
  readonly rounds: number;
  readonly workRounds: number;
  readonly writes: readonly AiWrite[];
  readonly usage: { readonly last: Usage | null; readonly total: Usage | null };
  /** Every message the turn added, in its final form. */
  readonly appended: readonly ChatMessage[];
  /** For a `cap_partial` the harness ended, the model having given no closing reply: its message. */
  readonly cap?: { readonly messageId: string; readonly text: string };
  /** For `error` and `empty`: the round message that was dropped. */
  readonly removedMessageId?: string;
  /** For `error`, `empty` and `cap_failed`, and for a turn suspended on a provider error. */
  readonly error?: TurnError;
  /** For `suspended`: what the turn resumes from. */
  readonly checkpoint?: TurnCheckpoint;
}

/**
 * Where a suspended turn stopped (specs/ai.md §3.12). Plain JSON: a host stores it in the same
 * write as the conversation, and hands it back as `TurnInput.resume` to continue.
 */
export interface TurnCheckpoint {
  readonly v: 1;
  readonly turnId: string;
  readonly sessionId: string | null;
  readonly createdAt: number;
  readonly model: { readonly family: AiProviderFamily; readonly model: string };
  /** The tools, policy and system prompt the turn ran under; a resume under others is refused. */
  readonly catalogDigest: string;
  readonly policyDigest: string;
  readonly systemDigest: string;
  /** The last round the turn completed or was in the middle of. */
  readonly round: number;
  readonly workRounds: number;
  /** Every message the turn had added when it stopped. */
  readonly appended: readonly ChatMessage[];
  /**
   * The round whose calls were not all run: its message, its calls in order, and the index of the
   * first one still to run. Null when the turn stopped between rounds.
   */
  readonly pending: {
    readonly messageId: string;
    readonly calls: readonly ToolCall[];
    readonly next: number;
  } | null;
  /** The request the turn is waiting on a person for, and the call that made it. */
  readonly awaiting: { readonly callId: string; readonly request: InteractionRequest } | null;
  readonly writes: readonly AiWrite[];
  readonly applied: readonly string[];
  readonly errors: readonly string[];
  readonly reason: SuspendReason;
}
