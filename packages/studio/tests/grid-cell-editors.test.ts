import { flush } from "./harness";
import { describe, expect, spyOn, test } from "bun:test";
import { editorForColumn, formatterForColumn } from "../src/grid/cell-editors";
import { notify } from "../src/services/notify";
import type { CellLike } from "../src/grid/cell-editors";
import type { GridCellValue, GridColumn } from "../src/grid/grid-source";

const makeHost = (className: string) => {
  const el = document.createElement("div");
  el.className = className;
  return el;
};

const col = (kind: GridColumn["kind"], schema?: GridColumn["schema"]): GridColumn => {
  const column: GridColumn = { editable: kind !== "readonly", field: "f", kind, title: "F" };
  if (schema) {
    column.schema = schema;
  }
  return column;
};

const cellWith = (value: GridCellValue): CellLike => ({ getValue: () => value });

/** What an editor reported back: each committed value, each cancel, each render callback. */
interface EditorOutcome {
  success: GridCellValue[];
  cancel: number;
  rendered: number;
}

/** Drive an editor factory and capture its success/cancel outcomes. */
function openEditor(column: GridColumn, value: GridCellValue) {
  const editor = editorForColumn(column, makeHost)!;
  const outcome: EditorOutcome = {
    cancel: 0,
    rendered: 0,
    success: [],
  };
  const host = editor(
    cellWith(value),
    (fn) => {
      outcome.rendered += 1;
      fn();
    },
    (v) => outcome.success.push(v),
    () => (outcome.cancel += 1),
  );
  document.body.append(host);
  return { host, outcome };
}

function keydown(el: Element, key: string) {
  el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
}

/**
 * The contract that keeps this surface lit, asserted rather than only written down.
 *
 * `Edit.edit()` appends what the factory returned and then, in the next two statements, calls the
 * `onRendered` callback (which focuses the control) and walks `element.children` to add a
 * click-stopper to each. Both read the editor's own subtree in the same turn as the append, so a
 * factory that handed back an empty box and filled it a microtask later — which is what mounting a
 * Jx document does — would focus nothing and stop no clicks. The file header carries the whole
 * reasoning; this is the half a change can break.
 */
describe("the editor contract Tabulator reads synchronously", () => {
  for (const kind of ["string", "number", "date", "boolean", "enum", "array"] as const) {
    test(`a ${kind} editor's control exists in the element it returns`, () => {
      const column = col(kind, kind === "enum" ? { enum: ["a"] } : undefined);
      let rendered: () => void = () => {};
      // Tabulator's own sequence: the factory registers a callback and returns an element; the
      // Engine appends it and only THEN runs the callback.
      const host = editorForColumn(column, makeHost)!(
        cellWith(null),
        (fn) => {
          rendered = fn;
        },
        () => {},
        () => {},
      );
      // Before the append, and before anything has had a chance to await: the control is there.
      expect(host.querySelector("input, select")).not.toBeNull();
      document.body.append(host);
      rendered();
      expect(host.contains(document.activeElement)).toBe(true);
      host.remove();
    });
  }

  test("a formatter's content exists in the element it returns", () => {
    const host = formatterForColumn(col("string"), makeHost)(cellWith("hello"));
    // Read before the element is ever parented: `Cell._generateContents()` appends what it is given
    // And never looks again.
    expect(host.textContent).toBe("hello");
  });
});

describe("editorForColumn", () => {
  test("readonly and non-editable columns get no editor", () => {
    expect(editorForColumn(col("readonly"), makeHost)).toBeUndefined();
    expect(
      editorForColumn({ editable: false, field: "f", kind: "string", title: "F" }, makeHost),
    ).toBeUndefined();
  });

  test("text editor commits coerced values on Enter and only once", async () => {
    const { host, outcome } = openEditor(col("number"), 10);
    await flush();
    const input = host.querySelector("input")!;
    expect(input.value).toBe("10");
    expect(outcome.rendered).toBe(1);

    input.value = "$1,234";
    keydown(input, "Enter");
    input.dispatchEvent(new Event("blur")); // Late blur must not double-commit.
    expect(outcome.success).toEqual([1234]);
    expect(outcome.cancel).toBe(0);
  });

  test("text that is not a number is not committed, and an emptied cell still clears", async () => {
    const typo = openEditor(col("number"), 10);
    await flush();
    const input = typo.host.querySelector("input")!;
    input.value = "abc";
    keydown(input, "Enter");
    expect(typo.outcome.success).toEqual([]);
    expect(typo.outcome.cancel).toBe(1);

    // JSON writes an infinity as null, so saving one would empty the field.
    const huge = openEditor(col("number"), 10);
    await flush();
    const big = huge.host.querySelector("input")!;
    big.value = "1e999";
    keydown(big, "Enter");
    expect(huge.outcome.success).toEqual([]);

    const emptied = openEditor(col("number"), 10);
    await flush();
    const blank = emptied.host.querySelector("input")!;
    blank.value = "";
    keydown(blank, "Enter");
    expect(emptied.outcome.success).toEqual([null]);
  });

  test("only changed text that is not a number is warned about", async () => {
    const warn = spyOn(notify, "warn");
    try {
      const untouched = openEditor(col("number"), "N/A");
      await flush();
      untouched.host.querySelector("input")!.dispatchEvent(new Event("blur"));
      expect(untouched.outcome.cancel).toBe(1);
      expect(untouched.outcome.success).toEqual([]);
      expect(warn).not.toHaveBeenCalled();

      const changed = openEditor(col("number"), "N/A");
      await flush();
      const input = changed.host.querySelector("input")!;
      input.value = "abc";
      input.dispatchEvent(new Event("blur"));
      expect(changed.outcome.cancel).toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("text editor cancels on Escape and commits on blur", async () => {
    const escape = openEditor(col("string"), "hello");
    await flush();
    keydown(escape.host.querySelector("input")!, "Escape");
    expect(escape.outcome.cancel).toBe(1);
    expect(escape.outcome.success).toEqual([]);

    const blur = openEditor(col("string"), "hello");
    await flush();
    const input = blur.host.querySelector("input")!;
    input.value = "world";
    input.dispatchEvent(new Event("blur"));
    expect(blur.outcome.success).toEqual(["world"]);
  });

  test("pill editor keeps a comma typed inside quotes as part of the item", async () => {
    const { host, outcome } = openEditor(col("array"), []);
    await flush();
    const input = host.querySelector("input")!;
    input.value = '"Smith';
    keydown(input, ",");
    expect(host.querySelectorAll(".jx-grid-chip")).toHaveLength(0);
    input.value = '"Smith, John"';
    keydown(input, "Enter");
    keydown(host.querySelector("input")!, "Enter");
    expect(outcome.success).toEqual([["Smith, John"]]);
  });

  test("pill editor renders chips, adds on Enter/comma, commits on empty Enter", async () => {
    const { host, outcome } = openEditor(col("array"), ["a", "b"]);
    await flush();
    expect(
      [...host.querySelectorAll(".jx-grid-chip")].map((c) =>
        c.textContent.replaceAll(/\s+/g, " ").trim(),
      ),
    ).toEqual(["a ×", "b ×"]);

    const input = host.querySelector("input")!;
    input.value = "c";
    keydown(input, "Enter"); // Adds a chip, keeps editing.
    expect(outcome.success).toEqual([]);
    expect(host.querySelectorAll(".jx-grid-chip")).toHaveLength(3);

    const next = host.querySelector("input")!;
    next.value = "d";
    keydown(next, ","); // Comma also adds.
    expect(host.querySelectorAll(".jx-grid-chip")).toHaveLength(4);

    keydown(host.querySelector("input")!, "Enter"); // Empty Enter commits.
    expect(outcome.success).toEqual([["a", "b", "c", "d"]]);
  });

  test("pill editor pops on Backspace, removes via ×, folds pending text on blur", async () => {
    const pops = openEditor(col("array"), ["x", "y"]);
    await flush();
    keydown(pops.host.querySelector("input")!, "Backspace");
    expect(pops.host.querySelectorAll(".jx-grid-chip")).toHaveLength(1);

    const remove = pops.host.querySelector(".jx-grid-chip-x");
    if (!(remove instanceof HTMLElement)) {
      throw new TypeError("the pill editor drew no × on its remaining chip");
    }
    remove.click();
    expect(pops.host.querySelectorAll(".jx-grid-chip")).toHaveLength(0);

    const input = pops.host.querySelector("input")!;
    input.value = "z";
    input.dispatchEvent(new Event("blur"));
    expect(pops.outcome.success).toEqual([["z"]]);

    const escape = openEditor(col("array"), ["a"]);
    await flush();
    keydown(escape.host.querySelector("input")!, "Escape");
    expect(escape.outcome.cancel).toBe(1);
  });

  test("insert-only columns still get an editor (row gating happens in the view)", () => {
    const column: GridColumn = {
      editable: false,
      field: "__path",
      insertOnly: true,
      kind: "string",
      title: "Path",
    };
    expect(editorForColumn(column, makeHost)).toBeDefined();
  });

  test("date editor shows the date part and commits the string", async () => {
    const { host, outcome } = openEditor(col("date"), "2026-07-13T10:00:00Z");
    await flush();
    const input = host.querySelector("input")!;
    expect(input.type).toBe("date");
    expect(input.value).toBe("2026-07-13");
    input.value = "2026-08-01";
    keydown(input, "Enter");
    expect(outcome.success).toEqual(["2026-08-01"]);
  });

  test("checkbox editor commits on change and cancels on Escape", async () => {
    const change = openEditor(col("boolean"), false);
    await flush();
    const box = change.host.querySelector("input")!;
    expect(box.type).toBe("checkbox");
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect(change.outcome.success).toEqual([true]);

    const escape = openEditor(col("boolean"), true);
    await flush();
    keydown(escape.host.querySelector("input")!, "Escape");
    expect(escape.outcome.cancel).toBe(1);
  });

  test("select editor lists enum options plus a none item; blur cancels", async () => {
    const schema = { enum: ["draft", "published"], type: "string" };
    const change = openEditor(col("enum", schema), "draft");
    await flush();
    const select = change.host.querySelector("select")!;
    const options = [...select.querySelectorAll("option")].map((o) => o.value);
    expect(options).toEqual(["", "draft", "published"]);

    select.value = "published";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(change.outcome.success).toEqual(["published"]);

    const none = openEditor(col("enum", schema), "draft");
    await flush();
    const noneSelect = none.host.querySelector("select")!;
    noneSelect.value = "";
    noneSelect.dispatchEvent(new Event("change", { bubbles: true }));
    expect(none.outcome.success).toEqual([null]);

    const blur = openEditor(col("enum", schema), "draft");
    await flush();
    blur.host.querySelector("select")!.dispatchEvent(new Event("blur"));
    expect(blur.outcome.cancel).toBe(1);
  });
});

describe("formatterForColumn", () => {
  test("renders plain text for scalars and kind classes on the host", () => {
    const format = formatterForColumn(col("string"), makeHost);
    const host = format(cellWith("hello"));
    expect(host.textContent).toContain("hello");
    expect(host.className).toContain("jx-grid-kind-string");
  });

  test("booleans render a read-only checkbox whether true or false", () => {
    const format = formatterForColumn(col("boolean"), makeHost);
    const ticked = format(cellWith(true)).querySelector("input");
    const clear = format(cellWith(false)).querySelector("input");
    expect(ticked?.type).toBe("checkbox");
    expect(ticked?.checked).toBe(true);
    expect(clear?.type).toBe("checkbox");
    expect(clear?.checked).toBe(false);
    // Out of the tab order: the grid's keyboard model moves between cells, not into them.
    expect(clear?.getAttribute("tabindex")).toBe("-1");
    expect(clear?.getAttribute("aria-readonly")).toBe("true");
    expect(format(cellWith(null)).querySelector("input")?.checked).toBe(false);
  });

  test("arrays render one chip per item", () => {
    const format = formatterForColumn(col("array"), makeHost);
    const host = format(cellWith(["red", "blue"]));
    const chips = host.querySelectorAll(".jx-grid-chip");
    expect(chips).toHaveLength(2);
    expect(chips[1]!.textContent).toContain("blue");
  });

  test("references render their target text", () => {
    const format = formatterForColumn(col("reference"), makeHost);
    const host = format(cellWith({ $ref: "#/content/posts/hi" }));
    expect(host.textContent).toContain("#/content/posts/hi");
  });
});
