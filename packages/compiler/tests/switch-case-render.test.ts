/**
 * Switch-case-render.test.ts — a built page renders an external `$switch` case in a DOM (spec.md
 * §14.1).
 *
 * The build tests assert on emitted files. This one imports the built page module for real: the
 * case's module is fetched by `import()` the first time its key is active, defines the host
 * element, and the host renders the case document's root in the case's own scope.
 *
 * Happy-dom globals are installed before the modules are imported, because lit-html captures
 * `document` at import time.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { JsonValue } from "@jxsuite/schema/types";
import { Window } from "happy-dom";
import type { Element } from "happy-dom";
import { buildSite } from "../src/site/site-build";
import { caseTagName } from "../src/switch-cases";

const TMP = resolve(import.meta.dir, "__test-switch-case-render__");

function writeJSON(path: string, obj: JsonValue) {
  const full = resolve(TMP, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, JSON.stringify(obj), "utf8");
}

const tag = (path: string) => caseTagName(TMP, resolve(TMP, path));
const settle = () =>
  new Promise((done) => {
    setTimeout(done, 60);
  });

let win: Window;
let container: Element;

/** The page's own button for a view, clicked as a user would. */
function setView(view: string) {
  const button = win.document.querySelector(`button[data-view="${view}"]`);
  if (!button) {
    throw new Error(`Expected a button for ${view}`);
  }
  button.dispatchEvent(new win.Event("click", { bubbles: true }));
}

beforeAll(async () => {
  rmSync(TMP, { force: true, recursive: true });
  writeJSON("project.json", { build: { outDir: "./dist" }, name: "Render" });
  const views = ["home", "about", "late"];
  writeJSON("pages/index.json", {
    children: [
      ...views.map((view) => ({
        attributes: { "data-view": view },
        onclick: { $ref: `#/state/show_${view}` },
        tagName: "button",
      })),
      {
        $switch: { $ref: "#/state/view" },
        cases: Object.fromEntries(views.map((v) => [v, { $ref: `./views/${v}.json` }])),
        tagName: "div",
      },
    ],
    state: {
      show_about: { $prototype: "Function", body: "state.view = 'about'" },
      show_home: { $prototype: "Function", body: "state.view = 'home'" },
      show_late: { $prototype: "Function", body: "state.view = 'late'" },
      view: "home",
    },
    tagName: "main",
  });
  writeJSON("pages/views/home.json", {
    children: [{ tagName: "p", textContent: "${state.greeting}" }],
    state: { greeting: "HOME-STATE" },
    tagName: "section",
  });
  writeJSON("pages/views/about.json", { tagName: "section", textContent: "ABOUT-VIEW" });
  writeJSON("pages/views/late.json", { tagName: "section", textContent: "LATE-VIEW" });
  await buildSite(TMP, { verbose: false });

  win = new Window({ url: "https://example.test" });
  Object.assign(globalThis, {
    CustomEvent: win.CustomEvent,
    Element: win.Element,
    Event: win.Event,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    customElements: win.customElements,
    document: win.document,
    window: win.window,
  });
  const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
  win.document.body.innerHTML = /<body>([\s\S]*)<\/body>/u
    .exec(html)![1]!
    .replaceAll(/<script[\s\S]*?<\/script>/gu, "");
  await import(resolve(TMP, "dist/app.js"));
  await settle();
  const found = win.document.querySelector("main > div");
  if (!found) {
    throw new Error("Expected the page to render the switch container");
  }
  container = found;
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("a built page's external $switch case", () => {
  test("the section's example renders the active view in its own scope", () => {
    const host = container.querySelector(tag("pages/views/home.json"));
    expect(host?.querySelector("section > p")?.textContent).toBe("HOME-STATE");
    expect(container.children).toHaveLength(1);
  });

  test("a different key replaces the case and disconnects the old host", async () => {
    const old = container.querySelector(tag("pages/views/home.json"))!;
    setView("about");
    await settle();
    expect(old.isConnected).toBe(false);
    expect(container.textContent).toContain("ABOUT-VIEW");
    expect(container.textContent).not.toContain("HOME-STATE");
  });

  test("the same key keeps the host element", async () => {
    const host = container.querySelector(tag("pages/views/about.json"))!;
    setView("about");
    await settle();
    expect(container.querySelector(tag("pages/views/about.json"))).toBe(host);
  });

  test("a case left before its module loaded never paints", async () => {
    // The key flips to a case no earlier test loaded and straight back, before its module can load.
    setView("late");
    setView("about");
    await settle();
    expect(container.textContent).toContain("ABOUT-VIEW");
    expect(container.textContent).not.toContain("LATE-VIEW");
  });
});
