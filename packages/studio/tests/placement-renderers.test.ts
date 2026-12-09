/**
 * Every command placement but `never` is READ by a surface (studio-ui-guidelines.md §12.1).
 *
 * `scripts/check-command-levels.ts` validates declarations only, so a placement that no surface
 * reads, or a record declared into a surface that cannot draw it, was invisible to it. This names,
 * for each placement, the module that reads it, and holds the source to it.
 */
import "./harness";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PLACEMENTS } from "../src/commands/levels";

const SRC = resolve(import.meta.dir, "..", "src");

/** The module that reads each placement: it asks the registry for the members and draws them. */
const READERS = {
  blockbar: "panels/block-action-bar.ts",
  "blockbar/format": "panels/block-action-bar.ts",
  "commandbar/overflow": "surfaces/commandbar.ts",
  "commandbar/primary": "surfaces/commandbar.ts",
  "context/element": "editor/context-menu.ts",
  "context/file": "files/files.ts",
  "context/pane": "panels/pane-context.ts",
  "context/tab": "panels/tab-strip.ts",
  "outline/row": "panels/layers-panel.ts",
  "outline/toolbar": "panels/layers-panel.ts",
  palette: "panels/quick-search.ts",
  "settings/menu": "panels/settings-menu.ts",
} satisfies Partial<Record<(typeof PLACEMENTS)[number], string>>;

/** A module's source with block and line comments and every `menus: [ … ]` literal blanked. */
function readerSource(rel: string): string {
  return readFileSync(join(SRC, rel), "utf8")
    .replaceAll(/\/\*[\s\S]*?\*\//g, "")
    .replaceAll(/^\s*\/\/.*$/gm, "")
    .replaceAll(/menus:\s*\[[^\]]*\]/g, "menus: []");
}

describe("every placement is read by the surface it names", () => {
  test("every placement but never names the module that reads it", () => {
    expect(Object.keys(READERS).toSorted()).toEqual(
      PLACEMENTS.filter((placement) => placement !== "never").toSorted(),
    );
  });

  test("each named module reads its placement rather than declaring into it", () => {
    for (const [placement, rel] of Object.entries(READERS)) {
      expect(readerSource(rel), `${rel} reads "${placement}"`).toContain(`"${placement}"`);
    }
  });

  test("a record declares context/pane exactly when it answers paneRows", async () => {
    const { appCommandSet } = await import("../src/commands/app-commands");
    for (const record of appCommandSet()) {
      expect(
        (record.menus ?? []).includes("context/pane"),
        `${record.id} declares context/pane`,
      ).toBe(record.paneRows !== undefined);
    }
  });
});
