import { describe, expect, test } from "bun:test";
import { ariaBoolean, listedWhen, shownWhen } from "../src/ui/surface-states";

describe("surface state tokens", () => {
  test("shownWhen names the shown case or none", () => {
    expect(shownWhen(true)).toBe("shown");
    expect(shownWhen(false)).toBe("hidden");
  });

  test("listedWhen picks the list or its empty state", () => {
    expect(listedWhen(true)).toBe("listed");
    expect(listedWhen(false)).toBe("empty");
  });

  test("ariaBoolean spells an ARIA true/false token", () => {
    expect(ariaBoolean(true)).toBe("true");
    expect(ariaBoolean(false)).toBe("false");
  });
});
