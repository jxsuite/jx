/** What lit writes for a guarded row hole that throws (spec.md §6.1). */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { bindingGuardSource, guardRowHoles, rowGuardSource } from "../src/shared";

const win = new Window();
Object.assign(globalThis, { document: win.document, window: win });
const lit = await import("lit-html");

type Row = (item: { label: string } | null) => ReturnType<typeof lit.html>;

/** One row template, compiled as a module compiles it. */
function row(template: string): Row {
  const source = `${bindingGuardSource()}\n${rowGuardSource()}\nreturn (item, index = 0) => html\`${guardRowHoles(template)}\`;`;
  // SAFETY: the source returns the one function it declares last.
  return new Function("html", "nothing", "noChange", "console", source)(
    lit.html,
    lit.nothing,
    lit.noChange,
    { warn: () => {} },
  ) as Row;
}

function within(host: HTMLElement, selector: string): HTMLElement {
  const found = host.querySelector<HTMLElement>(selector);
  if (!found) {
    throw new Error(`no ${selector}`);
  }
  return found;
}

describe("a row hole that throws", () => {
  const template = '<li class="${item.label} fixed" title="${item.label}">${item.label}</li>';

  test("keeps the static half of a mixed attribute and writes no other", () => {
    const host = document.createElement("ul");
    lit.render(row(template)(null), host);
    const li = within(host, "li");
    expect(li.getAttribute("class")).toContain("fixed");
    expect(li.getAttribute("title") ?? "").toBe("");
    expect(li.textContent).toBe("");
  });

  test("leaves an attribute as it was once it has been written", () => {
    const host = document.createElement("ul");
    const render = row(template);
    lit.render(render({ label: "ok" }), host);
    lit.render(render(null), host);
    const li = within(host, "li");
    expect(li.getAttribute("title")).toBe("ok");
    expect(li.textContent).toBe("");
  });

  test("writes no property where there is one", () => {
    const host = document.createElement("ul");
    lit.render(row('<input .value="${item.label}">')(null), host);
    expect(within(host, "input").getAttribute("value")).toBeNull();
    // SAFETY: the selector asked for an input.
    expect((within(host, "input") as HTMLInputElement).value).toBe("");
  });
});
