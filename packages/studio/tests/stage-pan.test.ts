import "./with-dom.js";
import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  PAN_ARMED_ATTR,
  PANNING_ATTR,
  isPanHeld,
  panStageBy,
  publishStageContext,
  setPanHeld,
  setPanning,
  spaceArmsPan,
  stageContextOf,
} from "../src/canvas/stage-pan";
import { makeContext } from "../src/commands/context";
import { surfaceForPane, unregisterCanvasSurface } from "../src/canvas/surface-registry";

/** The Space arm and the one pan every drag origin shares (studio.md §4.3). */

function space(init: KeyboardEventInit = {}, target: EventTarget = document.body): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: " ", ...init });
  target.dispatchEvent(e);
  return e;
}

describe("spaceArmsPan", () => {
  test("Space with nothing focused arms", () => {
    expect(spaceArmsPan(space(), makeContext())).toBe(true);
    expect(spaceArmsPan(space({}, document), makeContext())).toBe(true);
    expect(spaceArmsPan(space({}, document.documentElement), makeContext())).toBe(true);
  });

  test("a caret, a modal or a focused control keeps Space", () => {
    expect(spaceArmsPan(space(), makeContext({ caret: { active: true } }))).toBe(false);
    expect(spaceArmsPan(space(), makeContext({ modal: { open: true } }))).toBe(false);
    const button = document.createElement("button");
    document.body.append(button);
    expect(spaceArmsPan(space({}, button), makeContext())).toBe(false);
    button.remove();
  });

  test("a modified, composing or claimed Space is not the pan's", () => {
    for (const init of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { isComposing: true },
      { key: "a" },
    ]) {
      expect(spaceArmsPan(space(init), makeContext())).toBe(false);
    }
    const prevented = new KeyboardEvent("keydown", { cancelable: true, key: " " });
    prevented.preventDefault();
    document.body.dispatchEvent(prevented);
    expect(spaceArmsPan(prevented, makeContext())).toBe(false);
  });
});

describe("the arm", () => {
  afterEach(() => {
    setPanHeld(false);
    unregisterCanvasSurface("stage-pan-a");
    unregisterCanvasSurface("stage-pan-b");
  });

  test("arming marks only pan/zoom stages, and releasing clears every stage", () => {
    const a = surfaceForPane("stage-pan-a");
    const b = surfaceForPane("stage-pan-b");
    // A surface with no host yet is skipped, not tripped over.
    setPanHeld(true);
    a.wrap = document.createElement("div");
    b.wrap = document.createElement("div");
    a.panzoomWrap = document.createElement("div");
    b.panzoomWrap = null;
    setPanHeld(true);
    expect(isPanHeld()).toBe(true);
    expect(a.wrap.hasAttribute(PAN_ARMED_ATTR)).toBe(true);
    expect(b.wrap.hasAttribute(PAN_ARMED_ATTR)).toBe(false);
    // A stage that changes mode mid-hold keeps the mark until the release.
    a.panzoomWrap = null;
    b.wrap.setAttribute(PAN_ARMED_ATTR, "");
    setPanHeld(false);
    expect(isPanHeld()).toBe(false);
    expect(a.wrap.hasAttribute(PAN_ARMED_ATTR)).toBe(false);
    expect(b.wrap.hasAttribute(PAN_ARMED_ATTR)).toBe(false);
  });

  test("setPanning toggles the panning mark", () => {
    const a = surfaceForPane("stage-pan-a");
    setPanning(a, true);
    a.wrap = document.createElement("div");
    setPanning(a, true);
    expect(a.wrap.hasAttribute(PANNING_ATTR)).toBe(true);
    setPanning(a, false);
    expect(a.wrap.hasAttribute(PANNING_ATTR)).toBe(false);
  });
});

describe("panStageBy", () => {
  afterEach(() => {
    unregisterCanvasSurface("stage-pan-a");
  });

  test("answers with an inert context before anything is published", () => {
    const a = surfaceForPane("stage-pan-a");
    const ctx = stageContextOf(a);
    expect(ctx.canvasMode).toBe("design");
    expect(() => {
      ctx.setPan(1, 2);
      ctx.applyTransform();
    }).not.toThrow();
  });

  test("runs the published stage context, and refuses a stage without a pan surface", () => {
    const a = surfaceForPane("stage-pan-a");
    const setPan = mock(() => {});
    const applyTransform = mock(() => {});
    publishStageContext(() => ({
      applyTransform,
      canvasMode: "design",
      panX: 10,
      panY: 20,
      setPan,
    }));
    panStageBy(a, 5, 6);
    expect(setPan).not.toHaveBeenCalled();
    a.panzoomWrap = document.createElement("div");
    panStageBy(a, 5, 6);
    expect(setPan).toHaveBeenCalledWith(15, 26);
    expect(applyTransform).toHaveBeenCalledTimes(1);
  });
});
