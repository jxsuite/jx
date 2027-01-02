/** Gap coverage for src/files/components.ts — loadComponentRegistry (lines 18-23). */
import { flush, installMockPlatform, resetStudioState } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import { setProjectState } from "../src/store";
import * as components from "../src/files/components";
import { problems, resetNotifications } from "../src/services/notify";
import type { ComponentMeta } from "../src/types";

describe("loadComponentRegistry", () => {
  beforeEach(() => {
    setProjectState(null);
  });

  test("populates the registry from platform discovery, scoped to projectRoot", async () => {
    resetStudioState({ projectRoot: "my-site" });
    const discovered: ComponentMeta[] = [
      { path: "components/card.json", tagName: "x-card" },
      { path: "components/nav.json", tagName: "x-nav" },
    ];
    const { state } = installMockPlatform({
      discoverComponents: async (dir?: string) => {
        state.calls.push(["discoverComponents", dir]);
        return discovered;
      },
    });

    await components.loadComponentRegistry();

    expect(components.componentRegistry).toEqual(discovered);
    expect(components._componentRegistryLoaded).toBe(true);
    expect(state.calls).toContainEqual(["discoverComponents", "my-site"]);
  });

  test("passes undefined scope when no project state is set", async () => {
    const { state } = installMockPlatform({
      discoverComponents: async (dir?: string) => {
        state.calls.push(["discoverComponents", dir]);
        return [];
      },
    });

    await components.loadComponentRegistry();

    expect(state.calls).toContainEqual(["discoverComponents", undefined]);
    expect(components.componentRegistry).toEqual([]);
  });

  test("falsy projectRoot falls back to undefined scope", async () => {
    resetStudioState({ projectRoot: "" });
    const { state } = installMockPlatform({
      discoverComponents: async (dir?: string) => {
        state.calls.push(["discoverComponents", dir]);
        return [];
      },
    });

    await components.loadComponentRegistry();

    expect(state.calls).toContainEqual(["discoverComponents", undefined]);
  });

  test("keeps the previous registry and still marks loaded when discovery fails", async () => {
    resetStudioState({ projectRoot: "site" });
    const seeded: ComponentMeta[] = [{ path: "components/keep.json", tagName: "x-keep" }];
    installMockPlatform({ discoverComponents: async () => seeded });
    await components.loadComponentRegistry();
    expect(components.componentRegistry).toEqual(seeded);

    installMockPlatform({
      discoverComponents: async () => {
        throw new Error("discovery offline");
      },
    });

    await components.loadComponentRegistry();

    expect(components.componentRegistry).toEqual(seeded);
    expect(components._componentRegistryLoaded).toBe(true);
  });
});

describe("a component file that does not read", () => {
  beforeEach(() => {
    resetNotifications();
    resetStudioState({ projectRoot: "my-site" });
  });

  test("is named in a Problem, which goes once the file reads again", async () => {
    const files = {
      "components/card.json": '{ "tagName": "x-card"',
      "components/nav.json": '{ "tagName": "x-nav" }',
      // A data file kept beside the components is not one of them.
      "components/rows.csv": '"',
      // Nobody has written this one yet, so it is not reported.
      "components/new.json": "",
    };
    installMockPlatform({
      discoverComponents: async () => [{ path: "components/nav.json", tagName: "x-nav" }],
      listDirectory: async (dir: string) =>
        dir === "components"
          ? Object.keys(files).map((path) => ({ name: path, path, type: "file" as const }))
          : [],
      // SAFETY: the registry reads only the paths `listDirectory` above returned, which are these keys.
      readFile: async (path: string) => files[path as keyof typeof files],
    });

    await components.loadComponentRegistry();

    expect(problems.map((problem) => problem.message)).toEqual([
      "Could not read components/card.json, so its component is missing from the project.",
    ]);

    files["components/card.json"] = '{ "tagName": "x-card" }';
    await components.loadComponentRegistry();
    expect(problems).toEqual([]);
  });

  test("is found in a sub-folder and in Jx Notation, and one that cannot be read is skipped", async () => {
    installMockPlatform({
      discoverComponents: async () => [],
      listDirectory: async (dir: string) => {
        if (dir === "components") {
          return [
            { name: "forms", path: "components/forms", type: "directory" as const },
            { name: "locked.json", path: "components/locked.json", type: "file" as const },
          ];
        }
        return [{ name: "field.jxn", path: "components/forms/field.jxn", type: "file" as const }];
      },
      // One half-written component, and one the host will not open.
      readFile: async (path: string) => {
        if (path === "components/locked.json") {
          throw new Error("EACCES");
        }
        return "} }";
      },
    });

    await components.loadComponentRegistry();

    expect(problems.map((problem) => problem.message)).toEqual([
      "Could not read components/forms/field.jxn, so its component is missing from the project.",
    ]);
  });

  test("is cleared where the project no longer has a components folder", async () => {
    installMockPlatform({
      discoverComponents: async () => [],
      listDirectory: async () => [
        { name: "card.json", path: "components/card.json", type: "file" as const },
      ],
      readFile: async () => "{",
    });
    await components.loadComponentRegistry();
    expect(problems).toHaveLength(1);

    installMockPlatform({
      discoverComponents: async () => [],
      listDirectory: async () => {
        throw new Error("ENOENT");
      },
    });

    await components.loadComponentRegistry();

    expect(problems).toEqual([]);
  });

  test("is not reported by a scan a newer one has overtaken", async () => {
    let broken = true;
    const listed = Promise.withResolvers<null>();
    installMockPlatform({
      discoverComponents: async () => [],
      listDirectory: async () => {
        if (!broken) {
          return [];
        }
        await listed.promise;
        return [{ name: "card.json", path: "components/card.json", type: "file" as const }];
      },
      readFile: async () => "{",
    });

    const older = components.loadComponentRegistry();
    await flush();
    broken = false;
    const newer = components.loadComponentRegistry();
    await newer;
    listed.resolve(null);
    await older;

    expect(problems).toEqual([]);
  });

  test("list the check cannot read does not lose the scanned components", async () => {
    installMockPlatform({
      discoverComponents: async () => [{ path: "components/nav.json", tagName: "x-nav" }],
      // A host answering with no list at all.
      listDirectory: async () => JSON.parse("null"),
    });

    await components.loadComponentRegistry();

    expect(components._componentRegistryLoaded).toBe(true);
    expect(components.componentRegistry.map((entry) => entry.tagName)).toEqual(["x-nav"]);
  });
});
