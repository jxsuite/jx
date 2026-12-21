/**
 * `@jxsuite/ai/messages`: the provider-neutral conversation model (specs/ai.md §2.3).
 *
 * A conversation is a list of {@link ChatMessage}s, each a list of typed blocks: text, reasoning,
 * tool calls, tool results, and provider data with no neutral word. Chat-state and saved sessions
 * keep the v1 shape ({@link LiveMessage}); `toChatMessages` and `toLiveMessages` convert between
 * the two, and `toOpenAIMessages` is the OpenAI-compatible projection every request is built with.
 * `repairToolPairs` puts every tool call back beside its reply before a request carries it
 * (specs/ai.md §3.4).
 *
 * Worker-safe: it imports nothing at runtime outside itself (`tests/worker-safety.test.ts`,
 * `tsconfig.worker.json`).
 *
 * @module @jxsuite/ai/messages
 * @docs extending/embedding/assistant-harness
 */

export { bindingOf, isBoundReasoning, stripOlderSignatures } from "./binding.ts";
export { isEmptyAssistant, toChatMessages, toLiveMessages, toWireMessages } from "./convert.ts";
export { canonicalJson, digest } from "./digest.ts";
export { fromOpenAITools, toOpenAIMessages, toOpenAITools } from "./openai.ts";
export {
  DEFAULT_SESSION_TITLE,
  migrateTranscript,
  persistWindow,
  sessionTitle,
} from "./persist.ts";
export type { MigrateOptions } from "./persist.ts";
export { SEAL_CUT_OFF, SEAL_RELOADED, isSealContent, repairToolPairs } from "./repair.ts";
export type { RepairReport } from "./repair.ts";

export type {
  Block,
  ChatMessage,
  ConversationRole,
  JsonArray,
  JsonObject,
  JsonValue,
  LiveMessage,
  LiveToolCall,
  MessageKind,
  MessageMeta,
  OpaqueBlock,
  OpenAIMessage,
  OpenAITool,
  OpenAIToolCall,
  Provenance,
  ReasoningBlock,
  Role,
  SystemBlock,
  TextBlock,
  ToolCallBlock,
  ToolResultBlock,
  ToolSpec,
  WireMessage,
} from "./types.ts";
