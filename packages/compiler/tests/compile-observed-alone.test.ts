/**
 * A component that declares `observedAttributes` is never compiled as fully static (spec.md §16.5):
 * only its module hears an attribute change. That holds when it is compiled on its own, where
 * nothing else about it needs a module.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { JxDocument } from "@jxsuite/schema/types";
import { Window } from "happy-dom";
import { compile, runCli } from "../src/compiler";

const TMP = resolve(import.meta.dir, "__test-observed-alone__");

/** Its one state entry is a pure type definition, which alone keeps a document static. */
const LABEL: JxDocument = {
  children: [{ tagName: "span", textContent: "fixed" }],
  observedAttributes: ["label"],
  state: { label: { type: "string" } },
  tagName: "observed-alone",
};

describe("compiling a component whose only live feature is observedAttributes", () => {
  beforeAll(() => {
    rmSync(TMP, { force: true, recursive: true });
    mkdirSync(TMP, { recursive: true });
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("emits its module and loads it", async () => {
    const { files, html } = await compile(LABEL);
    expect(files.map((file) => file.path)).toEqual(["observed-alone.js"]);
    expect(html).toContain('src="./observed-alone.js"');
  });

  it("writes a module through runCli that carries an attribute change to state", async () => {
    const source = resolve(TMP, "label.json");
    writeFileSync(source, JSON.stringify(LABEL), "utf8");
    await runCli(source, resolve(TMP, "index.html"));
    const modulePath = resolve(TMP, "observed-alone.js");
    expect(existsSync(modulePath)).toBe(true);

    const win = new Window({ url: "https://example.test" });
    Object.assign(globalThis, {
      HTMLElement: win.HTMLElement,
      customElements: win.customElements,
      document: win.document,
      window: win.window,
    });
    await import(modulePath);
    const el = win.document.createElement("observed-alone");
    win.document.body.append(el);
    el.setAttribute("label", "Ada");
    expect(JSON.stringify(Reflect.get(el, "state"))).toBe(JSON.stringify({ label: "Ada" }));
  });

  it("stays static when the list is empty", async () => {
    const { files, html } = await compile({ ...LABEL, observedAttributes: [] });
    expect(files).toHaveLength(0);
    expect(html).not.toContain("<script");
  });

  it("stays static when the root is not a custom element, which observes nothing", async () => {
    const { files, html } = await compile({ ...LABEL, tagName: "div" });
    expect(files).toHaveLength(0);
    expect(html).not.toContain("<script");
  });
});
