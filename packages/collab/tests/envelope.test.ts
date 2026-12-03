import { describe, expect, test } from "bun:test";
import { decodeFrame, encodeFrame, EnvelopeError, FRAME_CONTROL } from "../src/envelope.ts";
import type { CollabFrame, ControlMessage } from "../src/envelope.ts";
import * as encoding from "lib0/encoding";

function roundtrip(frame: CollabFrame): CollabFrame {
  return decodeFrame(encodeFrame(frame));
}

describe("envelope roundtrip", () => {
  test("doc-sync carries path, epoch, and the opaque sync body", () => {
    const body = new Uint8Array([0, 1, 2, 250, 255]);
    const frame = roundtrip({ body, epoch: 7, path: "pages/index.md", type: "doc-sync" });
    expect(frame).toEqual({ body, epoch: 7, path: "pages/index.md", type: "doc-sync" });
  });

  test("doc-sync and opened carry an epoch past 32 bits", () => {
    const epoch = 2 ** 32 + 5;
    const sync = roundtrip({ body: new Uint8Array(0), epoch, path: "a", type: "doc-sync" });
    expect(sync).toEqual({ body: new Uint8Array(0), epoch, path: "a", type: "doc-sync" });
    const opened = roundtrip({ message: { epoch, path: "a", type: "opened" }, type: "control" });
    expect(opened).toEqual({ message: { epoch, path: "a", type: "opened" }, type: "control" });
  });

  test("doc-sync with empty body and epoch zero", () => {
    const frame = roundtrip({ body: new Uint8Array(0), epoch: 0, path: "a", type: "doc-sync" });
    expect(frame).toEqual({ body: new Uint8Array(0), epoch: 0, path: "a", type: "doc-sync" });
  });

  test("awareness passes its payload through", () => {
    const body = new Uint8Array([9, 8, 7]);
    expect(roundtrip({ body, type: "awareness" })).toEqual({ body, type: "awareness" });
  });

  test("doc-close carries the path (unicode-safe)", () => {
    const frame = roundtrip({ path: "pages/ünïcødé — página.md", type: "doc-close" });
    expect(frame).toEqual({ path: "pages/ünïcødé — página.md", type: "doc-close" });
  });

  test("every control message shape survives", () => {
    const messages: ControlMessage[] = [
      {
        avatarUrl: "https://a.png",
        color: "#4f9cf9",
        login: "octocat",
        name: "Octo",
        permission: "write",
        type: "hello",
      },
      { path: "p.md", type: "open" },
      { path: "p.md", schemaVersion: 2, type: "open" },
      { epoch: 3, path: "p.md", type: "opened" },
      { epoch: 4, path: "p.md", type: "doc-reset" },
      { path: "p.md", type: "flush" },
      { path: "p.md", type: "flush-ack" },
      { error: "Could not write p.md: disk full", path: "p.md", type: "flush-ack" },
      { dirty: true, path: "p.md", type: "doc-dirty" },
      { dirty: false, path: "p.md", type: "doc-dirty" },
      { diskHash: null, docId: "d1", path: "p.md", type: "doc-conflict" },
      { code: "read-only", message: "Write access required", path: "p.md", type: "error" },
    ];
    for (const message of messages) {
      expect(roundtrip({ message, type: "control" })).toEqual({ message, type: "control" });
    }
  });
});

describe("malformed frames", () => {
  test("unknown frame type is rejected", () => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 42);
    expect(() => decodeFrame(encoding.toUint8Array(encoder))).toThrow(EnvelopeError);
  });

  test("truncated frame is rejected", () => {
    const good = encodeFrame({
      body: new Uint8Array([1, 2, 3]),
      epoch: 1,
      path: "x",
      type: "doc-sync",
    });
    expect(() => decodeFrame(good.slice(0, -2))).toThrow(EnvelopeError);
  });

  test("control with non-json payload is rejected", () => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, FRAME_CONTROL);
    encoding.writeVarString(encoder, "not json {");
    expect(() => decodeFrame(encoding.toUint8Array(encoder))).toThrow(EnvelopeError);
  });

  test("control with a non-object payload is rejected", () => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, FRAME_CONTROL);
    encoding.writeVarString(encoder, '"just a string"');
    expect(() => decodeFrame(encoding.toUint8Array(encoder))).toThrow(EnvelopeError);
  });

  test("empty input is rejected", () => {
    expect(() => decodeFrame(new Uint8Array(0))).toThrow(EnvelopeError);
  });

  test("encoding an unknown frame shape is rejected", () => {
    /* SAFETY: deliberately false. This is the frame a caller outside the type system hands over (a
       parsed message is the realistic source), and encodeFrame's default branch exists for it. */
    const bogus = JSON.parse('{"type":"bogus"}') as CollabFrame;
    expect(() => encodeFrame(bogus)).toThrow(new EnvelopeError("unknown-frame:bogus"));
  });
});
