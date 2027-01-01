import "./with-dom.js";
import { afterEach, describe, expect, test } from "bun:test";
import { focusOpenedDocumentTab } from "../src/ui/keyboard-home";

/** A pane's tab strip, with the inspector's own selected tab ahead of it in the document. */
function draw(): HTMLElement {
  document.body.innerHTML = `
    <div data-jx-region="inspector"><button id="page" aria-selected="true">Page</button></div>
    <div data-jx-region="pane.primary/tabs">
      <jx-tab tabindex="-1">Other</jx-tab>
      <jx-tab tabindex="0" aria-selected="true">Home</jx-tab>
    </div>
    <button id="elsewhere">Elsewhere</button>`;
  return document.querySelector<HTMLElement>('jx-tab[aria-selected="true"]')!;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => {
    requestAnimationFrame(() => {
      setTimeout(resolve, 5);
    });
  });
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("focusOpenedDocumentTab", () => {
  test("puts a lost keyboard on the open document's tab", async () => {
    const tab = draw();
    focusOpenedDocumentTab();
    await settle();
    expect(document.activeElement).toBe(tab);
  });

  test("leaves a reader who is on a control where they are", async () => {
    draw();
    const elsewhere = document.querySelector<HTMLElement>("#elsewhere")!;
    elsewhere.focus();
    focusOpenedDocumentTab();
    await settle();
    expect(document.activeElement).toBe(elsewhere);
  });

  test("does nothing when no document opened", async () => {
    focusOpenedDocumentTab();
    await settle();
    expect(document.activeElement).toBe(document.body);
  });
});
