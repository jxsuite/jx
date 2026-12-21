/** Pressing an entry's picture on the canvas offers the media picker (content/entry-image-pick.ts). */
import { resetStudioState } from "./harness";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { pickEntryImage } from "../src/content/entry-image-pick";
import * as library from "../src/media/media-library";
import { closeAllTabs, openTab } from "../src/workspace/workspace";

afterEach(() => {
  closeAllTabs();
});

describe("pickEntryImage", () => {
  test("asks for an image, and writes the chosen one to the field", () => {
    resetStudioState({ projectConfig: { name: "Demo" } });
    const tab = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "content/posts/spring.md",
      frontmatter: { image: "/old.jpg" },
      id: "content/posts/spring.md",
      sourceFormat: "Markdown",
    });
    const dialog = spyOn(library, "openMediaPickDialog").mockImplementation(() => {});
    pickEntryImage(tab, "image");
    const [request] = dialog.mock.calls[0]!;
    expect(request.images).toBe(true);
    request.onPick("/new.jpg");
    expect(tab.doc.content.frontmatter.image).toBe("/new.jpg");
    dialog.mockRestore();
  });
});
