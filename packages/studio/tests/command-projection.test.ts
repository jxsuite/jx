/** `commands/projection.ts`: one record, one control (`studio-ui-guidelines.md` §12.3, §12.5). */
import { describe, expect, test } from "bun:test";
import { makeContext } from "../src/commands/context";
import { commandControl, commandTooltip } from "../src/commands/projection";
import { createCommandRegistry } from "../src/commands/registry";
import type { AnyCommand } from "../src/commands/registry";

function registry(records: AnyCommand[], open = true) {
  const reg = createCommandRegistry({ getContext: () => makeContext({ project: { open } }) });
  reg.registerAll(records);
  return reg;
}

const RECORD: AnyCommand = {
  category: "Source Control",
  enablement: (ctx) => ctx.project.isRepo,
  id: "git.fake",
  level: "project",
  requires: "a project tracked by git",
  run: () => {},
  title: "Fake",
  when: (ctx) => ctx.project.open,
};

describe("commandControl", () => {
  test("a null registry or an unknown id draws a disabled, unnamed skeleton", () => {
    const skeleton = {
      disabled: true,
      hint: "",
      id: "git.fake",
      label: "",
      title: "",
      visible: false,
    };
    expect(commandControl(null, "git.fake")).toEqual(skeleton);
    expect(commandControl(registry([]), "git.fake")).toEqual(skeleton);
  });

  test("an enabled record's hint is its title with its chord", () => {
    const reg = registry([{ ...RECORD, enablement: () => true, keybinding: "mod+k" }]);
    const view = commandControl(reg, "git.fake");
    expect(view).toMatchObject({ disabled: false, label: "Fake", title: "Fake", visible: true });
    expect(view.hint).toMatch(/^Fake \(.+\)$/);
  });

  test("an enabled record with no chord has its label for a hint", () => {
    const reg = registry([{ ...RECORD, enablement: () => true }]);
    expect(commandControl(reg, "git.fake").hint).toBe("Fake");
  });

  test("a refused record is disabled and its hint names the requires sentence", () => {
    const view = commandControl(registry([RECORD]), "git.fake");
    expect(view.disabled).toBe(true);
    expect(view.visible).toBe(true);
    expect(view.hint).toBe("Fake — requires a project tracked by git");
  });

  test("a suffix composes into the label and the hint, never the title", () => {
    const reg = registry([{ ...RECORD, enablement: () => true }]);
    const view = commandControl(reg, "git.fake", " (2 behind)");
    expect(view).toMatchObject({
      hint: "Fake (2 behind)",
      label: "Fake (2 behind)",
      title: "Fake",
    });
  });

  test("a hidden record is invisible and disabled", () => {
    const view = commandControl(
      registry([{ ...RECORD, enablement: () => true }], false),
      "git.fake",
    );
    expect(view).toMatchObject({ disabled: true, visible: false });
  });
});

describe("commandTooltip", () => {
  test("keeps its old answers: empty for an unknown id, the hint otherwise", () => {
    const reg = registry([RECORD]);
    expect(commandTooltip(reg, "nope")).toBe("");
    expect(commandTooltip(reg, "git.fake")).toBe("Fake — requires a project tracked by git");
  });
});
