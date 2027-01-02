import "./harness";
import { describe, expect, test } from "bun:test";
import { watchTypedFields } from "../src/ui/pending-edits";

function field(container: string) {
  document.body.innerHTML = container;
  // SAFETY: every caller passes markup holding one input.
  const input = document.querySelector("input") as HTMLInputElement;
  const written: string[] = [];
  input.addEventListener("change", () => written.push(input.value));
  input.focus();
  return { input, written };
}

function type(input: HTMLInputElement, text: string) {
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("watchTypedFields", () => {
  test("writes a setting still being typed, once", () => {
    const commit = watchTypedFields(document);
    const { input, written } = field('<div part="settings"><input></div>');
    type(input, "half typed");
    expect(commit()).toBe(true);
    expect(written).toEqual(["half typed"]);
    expect(commit()).toBe(false);
  });

  test("asks nothing once the control around the field has committed it", () => {
    const commit = watchTypedFields(document);
    const { input } = field('<div part="settings"><span><input></span></div>');
    type(input, "picked");
    input.parentElement?.dispatchEvent(new Event("change", { bubbles: true }));
    expect(commit()).toBe(false);
  });

  test("leaves alone a field nobody typed in, and a field that is not one that writes", () => {
    const commit = watchTypedFields(document);
    const untouched = field('<div part="settings"><input></div>');
    expect(commit()).toBe(false);
    expect(untouched.written).toEqual([]);
    const search = field('<div part="media-library"><input></div>');
    type(search.input, "hero");
    expect(commit()).toBe(false);
    expect(search.written).toEqual([]);
  });
});
