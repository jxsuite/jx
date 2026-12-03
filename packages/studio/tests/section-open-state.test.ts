import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";

/**
 * `studio-ui-guidelines.md` §5.3, held structurally: every `jx-accordion-item` a surface draws
 * binds `open` to a projected value and hands the kit's `toggle` detail to a setter that writes the
 * new state. The file needs no DOM, because the binding is a property of the documents.
 */
const SURFACES = join(import.meta.dir, "..", "src", "surfaces");

/**
 * A transient dialog's own disclosure is not a section of the open document: it is built fresh each
 * time the dialog opens, so it has no session to belong to.
 */
const EXEMPT = new Set(["dynamic-tag.json"]);

interface Found {
  node: JsonObject;
  path: string;
}

/** Every `jx-accordion-item` under a node, with the JSON path it was found at. */
function items(node: JsonValue | undefined, path: string, found: Found[]): void {
  if (Array.isArray(node)) {
    for (const [i, child] of node.entries()) {
      items(child, `${path}[${i}]`, found);
    }
  } else if (isJsonObject(node)) {
    if (node["tagName"] === "jx-accordion-item") {
      found.push({ node, path });
    }
    for (const [key, child] of Object.entries(node)) {
      items(child, `${path}.${key}`, found);
    }
  }
}

function surfaceItems(file: string): Found[] {
  const found: Found[] = [];
  const text = readFileSync(join(SURFACES, file), "utf8");
  items(JSON.parse(text), "$", found);
  return found;
}

/** The one `call` an `ontoggle` handler is made of, or null when it is anything else. */
function onlyCall(toggle: JsonValue | undefined): JsonObject | null {
  const body = isJsonObject(toggle) && toggle["$prototype"] === "Function" ? toggle["body"] : null;
  if (!Array.isArray(body) || body.length !== 1) {
    return null;
  }
  const [call] = body;
  return isJsonObject(call) ? call : null;
}

/** Why an item breaks the binding, or null when it keeps it. */
function violation(node: JsonObject): string | null {
  if ("open" in node) {
    return "top-level open";
  }
  const props = node["$props"];
  const open = isJsonObject(props) ? props["open"] : undefined;
  if (!isJsonObject(open) || !isString(open["$ref"])) {
    return "$props.open is not a $ref";
  }
  const call = onlyCall(node["ontoggle"]);
  if (!call) {
    return "ontoggle is not one call";
  }
  const { target, value } = call;
  const ref = isJsonObject(target) ? target["$ref"] : undefined;
  if (call["operator"] !== "call" || !isString(ref) || !ref.startsWith("#/state/")) {
    return "ontoggle does not call a #/state/ setter";
  }
  if (ref.startsWith("#/state/toggle")) {
    return `setter ${ref} is named toggle`;
  }
  const last = Array.isArray(value) ? value.at(-1) : undefined;
  if (!isJsonObject(last) || last["$ref"] !== "event#/detail") {
    return "the last argument is not event#/detail";
  }
  return null;
}

describe("every section a surface draws is driven by a setter the toggle feeds", () => {
  test("no accordion item breaks the binding", () => {
    const offenders: string[] = [];
    for (const file of new Glob("*.json").scanSync({ cwd: SURFACES })) {
      if (EXEMPT.has(file)) {
        continue;
      }
      for (const { node, path } of surfaceItems(file)) {
        const reason = violation(node);
        if (reason) {
          offenders.push(`${file}: ${path}: ${reason}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test("the walker finds items in every surface that has sections", () => {
    for (const file of [
      "style-panel.json",
      "properties-panel.json",
      "logic-panel.json",
      "panel-elements.json",
      "panel-signals.json",
    ]) {
      expect(surfaceItems(file).length).toBeGreaterThan(0);
    }
  });

  test("the check refuses each way of breaking the binding", () => {
    const good = {
      $props: { open: { $ref: "#/state/x" } },
      ontoggle: {
        $prototype: "Function",
        body: [
          {
            operator: "call",
            target: { $ref: "#/state/setSection" },
            value: ["k", { $ref: "event#/detail" }],
          },
        ],
      },
    };
    expect(violation(good)).toBeNull();
    expect(violation({ ...good, open: true })).toBe("top-level open");
    expect(violation({ ...good, $props: { open: true } })).toBe("$props.open is not a $ref");
    expect(violation({ $props: good.$props })).toBe("ontoggle is not one call");
    const withBody = (call: JsonObject) => ({
      ...good,
      ontoggle: { $prototype: "Function", body: [call] },
    });
    expect(violation(withBody({ operator: "call", target: { $ref: "x" }, value: [] }))).toBe(
      "ontoggle does not call a #/state/ setter",
    );
    expect(
      violation(
        withBody({
          operator: "call",
          target: { $ref: "#/state/toggleSection" },
          value: [{ $ref: "event#/detail" }],
        }),
      ),
    ).toBe("setter #/state/toggleSection is named toggle");
    expect(
      violation(withBody({ operator: "call", target: { $ref: "#/state/setSection" }, value: [] })),
    ).toBe("the last argument is not event#/detail");
  });
});
