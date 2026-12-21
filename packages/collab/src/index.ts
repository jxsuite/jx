export type { JxDocOp, JxDocOpPair } from "./ops.ts";
export { applyDocOpToDoc, childArray, cloneValue, getNodeAtPath } from "./ops.ts";
export {
  COLLAB_SCHEMA_VERSION,
  describeSchemaSkew,
  FRONTMATTER_KEY,
  frontmatterMap,
  META_KEY,
  metaMap,
  resolveYPath,
  roomSchemaSkew,
  seedStructure,
  SOURCE_KEY,
  sourceText,
  STRUCTURE_KEY,
  structureMap,
  toYChildren,
  toYNode,
  UNDECLARED_SCHEMA_VERSION,
  updateSourceText,
  yDocToJson,
  yNodeKeyToJson,
  yValueToJson,
} from "./schema.ts";
/* Re-exported so consumers keep a single yjs import point (avoids dual-instance hazards).

   The two position helpers are here for exactly that reason. `studio/src/collab/monaco-binding.ts`
   mints a RelativePosition for every saved caret and resolves peers' back to offsets, and a
   RelativePosition minted by a SECOND yjs instance resolves to null against this doc — the failure
   is a cursor that silently stops moving, not an error. One import point, one instance. */
export {
  createAbsolutePositionFromRelativePosition,
  createRelativePositionFromTypeIndex,
  Doc as YDoc,
  UndoManager,
} from "yjs";
export {
  applyDocOpsToY,
  CollabPathError,
  LOCAL_ORIGIN,
  MIRROR_ORIGIN,
  SEED_ORIGIN,
  yEventsToDocOps,
} from "./op-bridge.ts";
export { deepEqual, diffDocs, replaceYStructure } from "./diff.ts";
export {
  acquireSourceCanonical,
  canonicalOf,
  canonicalRevOf,
  isSourceReconciler,
  isStructureMirror,
  otherSourceEditors,
  releaseSourceCanonical,
} from "./source-lock.ts";
export type { CanonicalRepresentation } from "./awareness-types.ts";
export type { DiffOptions } from "./diff.ts";
export {
  decodeFrame,
  encodeFrame,
  EnvelopeError,
  FRAME_AWARENESS,
  FRAME_CONTROL,
  FRAME_DOC_CLOSE,
  FRAME_DOC_SYNC,
} from "./envelope.ts";
export type { CollabFrame, CollabPermission, ControlMessage } from "./envelope.ts";
export { colorForKey, PRESENCE_PALETTE } from "./awareness-types.ts";
export type { CollabAwarenessState, CollabUser } from "./awareness-types.ts";
export type {
  CollabCapability,
  CollabConflict,
  CollabHandle,
  CollabIdentity,
  CollabStatus,
} from "./provider.ts";
