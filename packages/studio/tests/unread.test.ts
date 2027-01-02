/**
 * A document file that does not parse opens as its text in Code view (`src/tabs/unread.ts`), is not
 * overwritten while it is still broken, and is a document again once the text reads.
 */
import { installMockPlatform, resetStudioState } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import { openFileInTab, reloadFileInTab } from "../src/files/files";
import { saveFile } from "../src/files/file-ops";
import { serializeDocument } from "../src/files/serialize-document";
import { problems, resetNotifications } from "../src/services/notify";
import { canUndo, transactDoc } from "../src/tabs/transact";
import { repairUnread } from "../src/tabs/unread";
import { activeTab, closeAllTabs } from "../src/workspace/workspace";
import { MARKDOWN_FORMAT, mockFormatAction } from "./format-fixture";

const BROKEN = '{ "tagName": "div", ';
const FIXED = '{ "tagName": "main" }';
const PATH = "pages/broken.json";

function install(seed: Record<string, string>) {
  return installMockPlatform(
    { formatAction: mockFormatAction, listFormats: async () => [MARKDOWN_FORMAT] },
    seed,
  );
}

const unreadProblems = () => problems.filter((record) => record.key === `unread:${PATH}`);

beforeEach(() => {
  closeAllTabs();
  resetNotifications();
  resetStudioState();
});

describe("a document that does not parse", () => {
  test("opens as its text, in Code view and no other mode, with a Problem", async () => {
    install({ [PATH]: BROKEN });

    await openFileInTab(PATH, { canvasMode: "design" });

    const tab = activeTab.value!;
    expect(tab.documentPath).toBe(PATH);
    expect(tab.session.ui.canvasMode).toBe("source");
    expect(tab.capabilities.modes).toEqual(["source"]);
    expect(await serializeDocument(tab)).toBe(BROKEN);
    expect(unreadProblems()).toHaveLength(1);
  });

  test("is not written over by Save while it is still broken", async () => {
    const { state } = install({ [PATH]: BROKEN });
    await openFileInTab(PATH);
    const tab = activeTab.value!;
    tab.doc.dirty = true;

    expect(await saveFile(tab)).toBe(false);

    expect(state.files.get(PATH)).toBe(BROKEN);
    expect(problems.map((record) => record.message)).toContain(
      `${PATH} still has an error, so it was not saved. Fix it in Code view.`,
    );
  });

  test("takes the file's new text when it changes on disk and is still broken", async () => {
    const { state } = install({ [PATH]: BROKEN });
    await openFileInTab(PATH);
    state.files.set(PATH, '{ "tagName": ');

    await reloadFileInTab(PATH);

    expect(await serializeDocument(activeTab.value!)).toBe('{ "tagName": ');
  });

  test("is a document again once the file reads, and the Problem is withdrawn", async () => {
    const { state } = install({ [PATH]: BROKEN });
    await openFileInTab(PATH);
    state.files.set(PATH, FIXED);

    await reloadFileInTab(PATH);

    const tab = activeTab.value!;
    expect(tab.doc.document.tagName).toBe("main");
    expect(tab.capabilities.modes).toContain("design");
    expect(unreadProblems()).toHaveLength(0);
  });

  test("a file that cannot be read at all is still a failure to open", async () => {
    install({});

    await openFileInTab(PATH);

    expect(activeTab.value).toBeNull();
    expect(problems.at(-1)?.message).toBe(`Could not open ${PATH}.`);
  });
});

describe("an unread tab", () => {
  test("takes no edit, so nothing can write over the stand-in or make the tab look changed", async () => {
    install({ [PATH]: BROKEN });
    await openFileInTab(PATH);
    const tab = activeTab.value!;

    const applied = transactDoc(tab, (t) => {
      t.doc.document.tagName = "span";
    });

    expect(applied).toBe(false);
    expect(tab.doc.dirty).toBe(false);
  });

  test("is repaired by an edit that is taken, and stays unread when it is refused", async () => {
    install({ [PATH]: BROKEN });
    await openFileInTab(PATH);
    const tab = activeTab.value!;

    expect(repairUnread(tab, () => false)).toBe(false);
    expect(tab.doc.unread).not.toBeNull();

    expect(
      repairUnread(tab, () =>
        transactDoc(tab, (t) => {
          t.doc.document.tagName = "main";
        }),
      ),
    ).toBe(true);
    expect(tab.doc.unread).toBeNull();
    expect(tab.capabilities.modes).toContain("design");
    expect(unreadProblems()).toHaveLength(0);
    expect(canUndo(tab)).toBe(false);
  });
});
