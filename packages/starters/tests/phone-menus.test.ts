import { describe, expect, it } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import { parseNativeDocument } from "@jxsuite/schema/jxn";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";

const sites = join(import.meta.dir, "..", "sites");

/** Narrowest first: a rule at a later name also applies on every earlier one's screens. */
const BREAKPOINTS = ["@--sm", "@--md", "@--lg"];

/** Every element object in a document, depth first. */
function elements(value: JsonValue): JsonObject[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => elements(item));
  }
  if (!isJsonObject(value)) {
    return [];
  }
  return [value, ...Object.values(value).flatMap((held) => elements(held))];
}

function attribute(node: JsonObject, name: string): JsonValue | undefined {
  return isJsonObject(node.attributes) ? node.attributes[name] : undefined;
}

function links(nodes: JsonObject[]): string[] {
  return nodes.flatMap((node) => {
    const href = attribute(node, "href");
    return node.tagName === "a" && isString(href) ? [href] : [];
  });
}

/** The widest breakpoint (an index into `BREAKPOINTS`) whose `display` matches, else -1. */
function widest(node: JsonObject, matches: (display: JsonValue | undefined) => boolean): number {
  const style = isJsonObject(node.style) ? node.style : {};
  return BREAKPOINTS.findLastIndex((name) => {
    const rule = style[name];
    return isJsonObject(rule) && matches(rule.display);
  });
}

describe("starter navigation on a phone", () => {
  it("offers every link it hides in a menu with a button on those screens", async () => {
    const missing: string[] = [];
    let hiding = 0;
    for await (const file of new Glob("*/{layouts,components}/*{nav,base}.jxn").scan(sites)) {
      const text = await Bun.file(join(sites, file)).text();
      // SAFETY: a parsed document is JSON all the way down.
      const nodes = elements(parseNativeDocument(text, file) as JsonValue);
      const menus = nodes.filter((node) => attribute(node, "popover") !== undefined);
      const held = new Set(menus.flatMap((menu) => elements(menu)));
      // Keyed by link, so one hidden by itself and by its bar is asked for once.
      const gone = new Map<JsonObject, number>();
      for (const node of nodes.filter((each) => !held.has(each))) {
        const at = widest(node, (display) => display === "none");
        for (const link of at === -1 ? [] : elements(node).filter((each) => each.tagName === "a")) {
          gone.set(link, Math.max(at, gone.get(link) ?? -1));
        }
      }
      const hidden = [...gone].flatMap(([link, at]) => links([link]).map((href) => ({ at, href })));
      if (hidden.length === 0) {
        continue;
      }
      hiding += 1;
      // Counted, not merely present: two bar links to one page need two entries.
      const offered = links([...held]);
      for (const { href } of hidden) {
        const index = offered.indexOf(href);
        if (index === -1) {
          missing.push(`${file}: no menu entry for ${href}`);
        } else {
          offered.splice(index, 1);
        }
      }
      const opens = Math.max(
        -1,
        ...nodes
          .filter((node) =>
            menus.some((menu) => attribute(menu, "id") === attribute(node, "popovertarget")),
          )
          .filter((node) => !held.has(node))
          .map((node) => widest(node, (display) => display !== undefined && display !== "none")),
      );
      if (opens < Math.max(...hidden.map(({ at }) => at))) {
        missing.push(`${file}: no menu button on every screen that hides a link`);
      }
    }
    expect(hiding).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  });
});
