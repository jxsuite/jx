/**
 * The folder (or repository) name the New Project wizard suggests from a project name. It lands on
 * disk, on GitHub and in `package.json`, so it is Latin only and never empty.
 */
import {
  flush,
  installMockPlatform,
  mountOverlayLayers,
  npName,
  npPress,
  npSlug,
  npType,
} from "./harness";
import { describe, expect, test } from "bun:test";

const { openNewProjectModal } = await import("../src/new-project/new-project-modal");
const { initLayers } = await import("../src/ui/layers");

mountOverlayLayers(document.body);
initLayers();

describe("the folder name suggested from a project name", () => {
  test("folds accents, and stands in a default for a name with no Latin letter", async () => {
    installMockPlatform();
    void openNewProjectModal();
    await flush(3);
    npPress("Confirm");
    await flush(2);

    npType(npName(), "Café & Menu!");
    await flush(1);
    expect(npSlug().value).toBe("cafe-and-menu");

    npType(npName(), "記事");
    await flush(1);
    expect(npSlug().value).toBe("my-site");

    npType(npName(), "");
    await flush(1);
    expect(npSlug().value).toBe("");
  });
});
