/**
 * Accessibility every starter ships with: a skip link that reaches the page's main content, a
 * footer landmark, focus rings left in place, toggles that say their state, and colours that read.
 */
import { parseNativeDocument } from "@jxsuite/schema/jxn";
import { projectFilePath } from "@jxsuite/schema/project-file/node";
import { parseProjectSource } from "@jxsuite/schema/project-file";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";
import { listStarters, SITES_DIR } from "../index";

const read = (path: string) => readFileSync(path, "utf8");
const documents = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith(".jxn"))
    .map((name) => ({ name, path: join(dir, name) }));

/** Every element object under a document node, the node included. */
function elements(node: JsonValue | undefined): Record<string, JsonValue>[] {
  if (Array.isArray(node)) {
    return node.flatMap((child) => elements(child));
  }
  if (!isJsonObject(node)) {
    return [];
  }
  return [node, ...elements(node["children"])];
}

// SAFETY: a document parser returns the file's data, which is JSON by construction.
const parse = (path: string) => parseNativeDocument(read(path), path) as JsonValue;

/** WCAG 2.2 relative luminance of a `#rrggbb` colour. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const v = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [light, dim] = [luminance(a), luminance(b)].toSorted((x, y) => y - x);
  return (light! + 0.05) / (dim! + 0.05);
}

describe.each(listStarters().map((s) => s.id))("%s", (id) => {
  const site = join(SITES_DIR, id);

  test("the base layout skips to the main content", () => {
    const nodes = elements(parse(join(site, "layouts", "base.jxn")));
    const main = nodes.find((n) => n["tagName"] === "main");
    const ids = [main?.["id"], isJsonObject(main?.["attributes"]) && main["attributes"]["id"]];
    expect(ids).toContain("main");
    expect(
      nodes.some(
        (n) =>
          n["tagName"] === "a" &&
          isJsonObject(n["attributes"]) &&
          n["attributes"]["href"] === "#main",
      ),
    ).toBe(true);
  });

  test("the footer component renders a footer landmark", () => {
    const footers = documents(join(site, "components")).filter((d) =>
      d.name.endsWith("-footer.jxn"),
    );
    expect(footers).not.toHaveLength(0);
    for (const footer of footers) {
      const nodes = elements(parse(footer.path));
      const landmark = elements(nodes.find((n) => n["tagName"] === "footer"));
      // The landmark holds everything with text, not a decorative strip beside it.
      for (const node of nodes.filter((n) => isString(n["textContent"]))) {
        expect(landmark).toContain(node);
      }
    }
  });

  test("no component removes the focus ring", () => {
    // The navigations keep their own `:focus-within` indicator.
    const removing = documents(join(site, "components")).filter(
      (d) => !d.name.endsWith("-nav.jxn") && /outline(=| )"?none/.test(read(d.path)),
    );
    expect(removing.map((d) => d.name)).toEqual([]);
  });

  test("a button that changes state says which state it is in", () => {
    // The navigations' menu buttons belong to the navigation's own tests.
    const components = documents(join(site, "components")).filter(
      (d) => !d.name.endsWith("-nav.jxn"),
    );
    const silent = components.flatMap((component) =>
      elements(parse(component.path))
        .filter((n) => n["tagName"] === "button" && n["onclick"] !== undefined)
        .filter((n) => {
          const attributes = isJsonObject(n["attributes"]) ? n["attributes"] : {};
          return !isString(attributes["aria-pressed"] ?? attributes["aria-expanded"]);
        })
        .map(() => component.name),
    );
    expect(silent).toEqual([]);
  });

  test("a filtered list announces its count", () => {
    for (const component of documents(join(site, "components"))) {
      const doc = parse(component.path);
      if (isJsonObject(doc) && isJsonObject(doc["state"]) && "visibleCount" in doc["state"]) {
        const roles = elements(doc).map((n) =>
          isJsonObject(n["attributes"]) ? n["attributes"]["role"] : undefined,
        );
        expect(roles).toContain("status");
      }
    }
  });

  test("white text reads on the button fills", () => {
    const project = projectFilePath(site);
    const { style } = parseProjectSource(read(project), project);
    for (const name of [
      "--color-primary-text",
      "--color-primary-fill",
      "--color-primary-fill-hover",
    ]) {
      const fill = style?.[name];
      if (isString(fill)) {
        expect(contrast("#ffffff", fill)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("muted text reads on the page background", () => {
    const project = projectFilePath(site);
    const { style } = parseProjectSource(read(project), project);
    const token = (name: string) => style?.[name];
    const muted = token("--color-text-muted") ?? token("--color-muted");
    const page = token("--color-bg-white") ?? token("--color-card");
    if (isString(muted) && isString(page)) {
      expect(contrast(muted, page)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
