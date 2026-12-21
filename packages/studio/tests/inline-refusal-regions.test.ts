/**
 * Every inline refusal a Studio surface draws is a polite live region that exists before its text.
 *
 * `studio-ui-guidelines.md` §13.2 governs a refused VALUE: the sentence says why the value the
 * reader entered cannot be taken, after the control, from a region that is already in the tree so
 * the sentence is announced when it arrives. A live region announces a change to itself, and a node
 * inserted with its text already in it is announced reliably only as an alert, which would cut off
 * the echo of what the reader is typing. Operation failures (a save that failed, a load that did
 * not finish) are a different thing: nothing the reader is typing is being echoed, so those lines
 * stay `role="alert"` and are named one by one in {@link ALERT_PARTS}.
 *
 * This reads the documents, with no DOM: it finds each refusal line by its part and role, climbs to
 * the part of the nearest ancestor that also holds what the line refuses, and fails if a `$switch`
 * case lies on the way, which is what "exists before the refusal" means in a document.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";

const dir = resolve(import.meta.dir, "../src/surfaces");

interface RefusalLine {
  document: string;
  part: string;
  /** The part of the nearest ancestor that also holds what the line refuses. */
  anchor: string;
  /** How many such lines the document draws. */
  count: number;
}

const REFUSAL_LINES: RefusalLine[] = [
  { anchor: "field", count: 1, document: "schema-form.json", part: "field-error" },
  { anchor: "field", count: 8, document: "panel-signals.json", part: "field-error" },
  { anchor: "params", count: 1, document: "new-project.json", part: "name-failure" },
  { anchor: "params", count: 1, document: "new-project.json", part: "destination-failure" },
  { anchor: "field", count: 1, document: "settings-contexts.json", part: "row-error" },
  { anchor: "row-block", count: 1, document: "settings-contexts.json", part: "row-error" },
  { anchor: "keys", count: 1, document: "preferences.json", part: "refusal-reason" },
];

interface AlertPart {
  document: string;
  part: string;
  /** How many alert nodes of this part the document draws. */
  count: number;
}

/** Lines that report a failed operation rather than a refused value. */
const ALERT_PARTS: AlertPart[] = [
  { count: 1, document: "ai-chat.json", part: "error-card" },
  { count: 1, document: "boot-failure.json", part: "screen" },
  { count: 1, document: "expression-editor.json", part: "preview-error" },
  { count: 1, document: "grid-panel.json", part: "load-error" },
  { count: 1, document: "new-project.json", part: "failure" },
  { count: 1, document: "new-project.json", part: "import-failure" },
  { count: 2, document: "publish-workspace.json", part: "failure" },
  { count: 1, document: "push-plan.json", part: "failure" },
  { count: 1, document: "settings-contexts.json", part: "section-error" },
  { count: 1, document: "settings-css-vars.json", part: "section-error" },
  { count: 1, document: "settings-deploy.json", part: "section-error" },
  { count: 1, document: "settings-environment.json", part: "section-error" },
  { count: 1, document: "settings-extensions.json", part: "section-error" },
  { count: 1, document: "settings-format.json", part: "section-error" },
  { count: 1, document: "settings-locales.json", part: "section-error" },
  { count: 1, document: "settings-overview.json", part: "section-error" },
  { count: 1, document: "settings-overview.json", part: "favicon-error" },
  { count: 1, document: "settings-pane.json", part: "failure" },
];

/** A node, with the chain of enclosing nodes and whether each hop crossed a `$switch` case. */
interface Visit {
  node: JsonObject;
  /** Outermost first. `viaCase` is true when the hop INTO this ancestor's child crossed `cases`. */
  chain: { node: JsonObject; viaCase: boolean }[];
}

function visit(root: JsonValue, fn: (v: Visit) => void): void {
  const go = (value: JsonValue, chain: Visit["chain"], viaCase: boolean): void => {
    if (Array.isArray(value)) {
      for (const item of value) {
        go(item, chain, viaCase);
      }
      return;
    }
    if (!isJsonObject(value)) {
      return;
    }
    if (isJsonObject(value["attributes"])) {
      fn({ chain, node: value });
    }
    const next = [...chain, { node: value, viaCase }];
    for (const [key, child] of Object.entries(value)) {
      go(child, next, key === "cases");
    }
  };
  go(root, [], false);
}

function attr(node: JsonObject, name: string): JsonValue | undefined {
  const { attributes } = node;
  return isJsonObject(attributes) ? attributes[name] : undefined;
}

function load(document: string): JsonValue {
  /* SAFETY: JSON.parse returns only JSON values, and the text is a checked-in surface document. */
  return JSON.parse(readFileSync(join(dir, document), "utf8")) as JsonValue;
}

/**
 * Walk up from a node to the nearest ancestor of any listed anchor part. `anchor` is the one this
 * line answers to; `crossesCase` is whether a `$switch` case lies between the node and it.
 */
function nearestAnchor(
  chain: Visit["chain"],
  anchors: string[],
): { anchor: string; crossesCase: boolean } | undefined {
  let crossesCase = false;
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const entry = chain[i]!;
    crossesCase ||= entry.viaCase;
    const part = attr(entry.node, "part");
    if (isString(part) && anchors.includes(part)) {
      return { anchor: part, crossesCase };
    }
  }
  return undefined;
}

/** The lines of a document that carry the part and a role, with where they anchor. */
function refusalNodes(
  document: string,
  part: string,
  anchors: string[],
): { node: JsonObject; anchor: string | undefined; crossesCase: boolean }[] {
  const found: { node: JsonObject; anchor: string | undefined; crossesCase: boolean }[] = [];
  visit(load(document), ({ node, chain }) => {
    if (attr(node, "part") === part && attr(node, "role") !== undefined) {
      const near = nearestAnchor(chain, anchors);
      found.push({ anchor: near?.anchor, crossesCase: near?.crossesCase ?? true, node });
    }
  });
  return found;
}

/** Every `role="alert"` node in a document, by part. */
function alertsIn(document: string): Map<string, number> {
  const counts = new Map<string, number>();
  visit(load(document), ({ node }) => {
    if (attr(node, "role") === "alert") {
      const part = String(attr(node, "part"));
      counts.set(part, (counts.get(part) ?? 0) + 1);
    }
  });
  return counts;
}

describe("inline refusal regions (studio-ui-guidelines.md §13.2)", () => {
  test("every refusal line is a polite region that predates its text", () => {
    for (const { document, part, anchor, count } of REFUSAL_LINES) {
      const anchors = REFUSAL_LINES.flatMap((l) =>
        l.document === document && l.part === part ? [l.anchor] : [],
      );
      const nodes = refusalNodes(document, part, anchors).filter((n) => n.anchor === anchor);
      expect(nodes.length, `${document} ${part} under ${anchor}`).toBe(count);
      for (const { node, crossesCase } of nodes) {
        expect(attr(node, "role"), `${document} ${part} role`).toBe("status");
        expect(attr(node, "aria-live"), `${document} ${part} aria-live`).toBe("polite");
        expect(crossesCase, `${document} ${part} is mounted before the refusal`).toBe(false);
      }
    }
  });

  test("every alert in a surface is a named operation failure", () => {
    const listed = new Map(ALERT_PARTS.map((a) => [`${a.document} ${a.part}`, a.count]));
    const seen = new Map<string, number>();
    for (const document of readdirSync(dir).filter((name) => name.endsWith(".json"))) {
      for (const [part, count] of alertsIn(document)) {
        seen.set(`${document} ${part}`, count);
      }
    }
    expect(Object.fromEntries(seen)).toEqual(Object.fromEntries(listed));
  });

  test("a status line whose case sits below its anchor does not predate its text", () => {
    const doc: JsonValue = {
      attributes: { part: "anchor" },
      children: [
        {
          $switch: { $ref: "#/state/flag" },
          attributes: { part: "box" },
          cases: {
            true: {
              attributes: { "aria-live": "polite", part: "reason", role: "status" },
              children: [],
            },
          },
        },
      ],
    };
    const found: (boolean | undefined)[] = [];
    visit(doc, ({ node, chain }) => {
      if (attr(node, "part") === "reason") {
        found.push(nearestAnchor(chain, ["anchor"])?.crossesCase);
      }
    });
    expect(found).toEqual([true]);
  });

  test("an unlisted alert is found", () => {
    const doc: JsonValue = {
      attributes: { part: "anchor" },
      children: [{ attributes: { part: "stray", role: "alert" } }],
    };
    const parts: string[] = [];
    visit(doc, ({ node }) => {
      if (attr(node, "role") === "alert") {
        parts.push(String(attr(node, "part")));
      }
    });
    expect(parts).toEqual(["stray"]);
    expect(ALERT_PARTS.some((a) => a.part === "stray")).toBe(false);
  });
});
