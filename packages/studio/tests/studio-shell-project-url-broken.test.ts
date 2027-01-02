/**
 * Studio shell: ?file= pointing at a page that does not parse. The window opens it as its text in
 * Code view, as the file tree does (`src/tabs/unread.ts`), instead of reporting it and showing
 * nothing.
 */
import "./harness";
import { describe, expect, test } from "bun:test";
import { bootStudio, statusMessages, waitFor } from "./studio-shell-fixture";
import { activeTab } from "../src/workspace/workspace";

const HALF_WRITTEN = '{ "tagName": "section", ';

await bootStudio({
  overrides: {
    resolveSiteContext: async () => ({ sitePath: null }),
  },
  seedFiles: {
    "pages/broken.json": HALF_WRITTEN,
  },
  url: "http://localhost/?project=/abs/broken&file=pages/broken.json",
});

await waitFor(() => activeTab.value?.id === "pages/broken.json");

describe("?file= naming a page that does not parse", () => {
  test("opens its text in Code view with a Problem", () => {
    const tab = activeTab.value!;
    expect(tab.doc.source).toBe(HALF_WRITTEN);
    expect(tab.session.ui.canvasMode).toBe("source");
    expect(tab.capabilities.modes).toEqual(["source"]);
    expect(statusMessages).toContain(
      "pages/broken.json does not read, so it is open in Code view to be fixed.",
    );
  });
});
