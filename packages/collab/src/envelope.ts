/**
 * The binary wire envelope every Jx collab provider speaks: the Cloudflare platform DO, the
 * devserver endpoint in the server package, and the browser client. One WebSocket per project
 * carries every open document, multiplexed by path:
 *
 *     frame          := varUint frameType, body
 *     0 DOC_SYNC     := varString path, varUint docEpoch, varUint8Array y-protocols sync body
 *     1 AWARENESS    := varUint8Array y-protocols awareness update (project-scoped)
 *     2 DOC_CLOSE    := varString path                (client → server unsubscribe)
 *     3 CONTROL      := varString json                (see ControlMessage)
 *
 * `docEpoch` names one incarnation of a document's Y history. It is compared only for equality, is
 * reissued for no path while a host runs, and starts at a random point per host instance. A host
 * issues a new one whenever it discards a history (out-of-band replacement, or tearing down an
 * empty room); frames carrying a stale epoch are dropped and answered with a `doc-reset` control
 * message, upon which the client destroys its Y.Doc and re-opens. A client re-opened at an epoch
 * other than the one it last held resets the same way. The invariant "Y history is never deleted or
 * replaced without an epoch bump" is what prevents divergent-history duplicate-content merges.
 *
 * The layout above is what the `jx.collab.v1` WebSocket subprotocol names. A change that would make
 * a peer mis-parse a frame is a new token, not a silent edit here — see `negotiate.ts` for the bump
 * rule and for why the capability probe, not the socket, is where the two sides agree.
 */

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { isNonNullObject, isString } from "@jxsuite/schema/guards";

export { COLLAB_SUBPROTOCOL } from "./negotiate.ts";

export const FRAME_DOC_SYNC = 0;
export const FRAME_AWARENESS = 1;
export const FRAME_DOC_CLOSE = 2;
export const FRAME_CONTROL = 3;

export type CollabPermission = "admin" | "write" | "read";

/** JSON payloads of CONTROL frames. */
export type ControlMessage =
  /** Server → client on accept: the socket's identity and effective permission. */
  | {
      type: "hello";
      login: string;
      name?: string;
      avatarUrl?: string;
      color: string;
      permission: CollabPermission;
    }
  /**
   * Client → server: subscribe to a document (the client's Y.Doc must start EMPTY). `schemaVersion`
   * is the shared-document version the client writes (collab.md §5); an `open` that omits it counts
   * as the version before the declaration shipped.
   */
  | { type: "open"; path: string; schemaVersion?: number }
  /** Server → client: the room is ready at this epoch; sync follows. */
  | { type: "opened"; path: string; epoch: number }
  /** Server → client: the doc's history was replaced; destroy the local Y.Doc and re-open. */
  | { type: "doc-reset"; path: string; epoch: number }
  /**
   * Client → server: persist this doc to durable storage now (Cmd+S). `baseHash`, when present,
   * names the bytes the save replaces in place of the room's own base (`null`: nothing is there):
   * the author chose to keep the room's edits over what is on disk now (`project-state.md` §6.1). A
   * host that saves without a base ignores it.
   */
  | { type: "flush"; path: string; baseHash?: string | null }
  /**
   * Server → client: the flush was handled, once per `flush` and in the order a path's flushes
   * arrived. Without `error` the room's text as of the flush is durable (a `doc-dirty` `false`
   * precedes it when that cleared the room). With `error` nothing was written, and `error` says why
   * in a sentence an author can read (collab.md §1.2).
   */
  | { type: "flush-ack"; path: string; error?: string }
  /**
   * Client → server: discard the room's unsaved edits and reseed it from storage
   * (`project-state.md` §6.1, taking the disk's copy). The host answers every subscriber with
   * `doc-reset`, then the requester with `revert-ack`. A read-only connection, or a path it has not
   * opened, reverts nothing and is acknowledged all the same.
   */
  | { type: "revert"; path: string }
  /** Server → client: the revert was handled. */
  | { type: "revert-ack"; path: string }
  /**
   * Server → client: the room's unsaved-since-last-persist state changed (drives the Save
   * affordance). Room-level and authoritative: any peer's edit dirties the room for everyone; a
   * persist clears it for everyone. Sent to a newly-subscribing connection during the open
   * handshake so it learns the current state.
   */
  | { type: "doc-dirty"; path: string; dirty: boolean }
  /**
   * Server → client: a save was refused because the file is no longer what the room was loaded from
   * or last saved (project-state.md §5): `diskHash` and `docId` name what is there now, both `null`
   * when nothing is. The room stays dirty; a client that does not know the type skips it.
   */
  | { type: "doc-conflict"; path: string; diskHash: string | null; docId: string | null }
  /**
   * Server → client: a request was refused (codes: read-only, content-not-loaded, too-large,
   * rate-limited, binary-file, schema-version-mismatch, unknown-frame).
   */
  | { type: "error"; path?: string; code: string; message: string };

export type CollabFrame =
  | { type: "doc-sync"; path: string; epoch: number; body: Uint8Array }
  | { type: "awareness"; body: Uint8Array }
  | { type: "doc-close"; path: string }
  | { type: "control"; message: ControlMessage };

export class EnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvelopeError";
  }
}

/**
 * A parsed control payload: an object whose `type` is a string. That is all the envelope checks;
 * each receiver dispatches on `type` and skips a kind it does not know.
 */
function isControlMessage(value: unknown): value is ControlMessage {
  return isNonNullObject(value) && "type" in value && isString(value.type);
}

export function encodeFrame(frame: CollabFrame): Uint8Array {
  const encoder = encoding.createEncoder();
  // Read before the switch: a caller outside the type system may pass a kind the union does not name.
  const { type: kind } = frame;
  switch (frame.type) {
    case "doc-sync": {
      encoding.writeVarUint(encoder, FRAME_DOC_SYNC);
      encoding.writeVarString(encoder, frame.path);
      encoding.writeVarUint(encoder, frame.epoch);
      encoding.writeVarUint8Array(encoder, frame.body);
      break;
    }
    case "awareness": {
      encoding.writeVarUint(encoder, FRAME_AWARENESS);
      encoding.writeVarUint8Array(encoder, frame.body);
      break;
    }
    case "doc-close": {
      encoding.writeVarUint(encoder, FRAME_DOC_CLOSE);
      encoding.writeVarString(encoder, frame.path);
      break;
    }
    case "control": {
      encoding.writeVarUint(encoder, FRAME_CONTROL);
      encoding.writeVarString(encoder, JSON.stringify(frame.message));
      break;
    }
    default: {
      throw new EnvelopeError(`unknown-frame:${kind}`);
    }
  }
  return encoding.toUint8Array(encoder);
}

export function decodeFrame(data: Uint8Array): CollabFrame {
  try {
    const decoder = decoding.createDecoder(data);
    const frameType = decoding.readVarUint(decoder);
    switch (frameType) {
      case FRAME_DOC_SYNC: {
        const path = decoding.readVarString(decoder);
        const epoch = decoding.readVarUint(decoder);
        const body = decoding.readVarUint8Array(decoder);
        return { body, epoch, path, type: "doc-sync" };
      }
      case FRAME_AWARENESS: {
        return { body: decoding.readVarUint8Array(decoder), type: "awareness" };
      }
      case FRAME_DOC_CLOSE: {
        return { path: decoding.readVarString(decoder), type: "doc-close" };
      }
      case FRAME_CONTROL: {
        const message: unknown = JSON.parse(decoding.readVarString(decoder));
        if (!isControlMessage(message)) {
          throw new EnvelopeError("malformed-control");
        }
        return { message, type: "control" };
      }
      default: {
        throw new EnvelopeError(`unknown-frame-type:${frameType}`);
      }
    }
  } catch (error) {
    if (error instanceof EnvelopeError) {
      throw error;
    }
    throw new EnvelopeError(
      `malformed-frame: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
