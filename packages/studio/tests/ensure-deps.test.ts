/** Tests for src/packages/ensure-deps.ts — blocking install-on-open. */
import { flush, installMockPlatform } from "./harness";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { initLayers } from "../src/ui/layers";
import { ensureDependenciesInstalled, installDependencies } from "../src/packages/ensure-deps";
import { problems, resetNotifications } from "../src/services/notify";
import { activities, resetActivities } from "../src/panels/activity-panel";

beforeAll(() => {
  for (const id of ["layer-popover", "layer-modal", "layer-dialog"]) {
    if (!document.querySelector(`#${id}`)) {
      const el = document.createElement("div");
      el.id = id;
      document.body.append(el);
    }
  }
  initLayers();
});

/** The modal layer `beforeAll` guarantees exists before any test runs. */
function modalLayer(): Element {
  const layer = document.querySelector("#layer-modal");
  if (!layer) {
    throw new Error("#layer-modal is missing: beforeAll creates it before every test");
  }
  return layer;
}

function card(): Element | null {
  return modalLayer().querySelector(".progress-modal");
}

afterEach(() => {
  modalLayer().innerHTML = "";
  resetNotifications();
  resetActivities();
});

describe("ensureDependenciesInstalled", () => {
  test("no-op when the platform lacks package methods", async () => {
    installMockPlatform();
    await ensureDependenciesInstalled();
    expect(card()).toBeNull();
  });

  test("skips install when dependencies are already present", async () => {
    let installs = 0;
    installMockPlatform({
      dependenciesNeedInstall: async () => false,
      installDependencies: async () => {
        installs += 1;
        return { ok: true };
      },
    });
    await ensureDependenciesInstalled();
    expect(installs).toBe(0);
    expect(card()).toBeNull();
  });

  test("runs install behind a modal and closes on success", async () => {
    let installs = 0;
    installMockPlatform({
      dependenciesNeedInstall: async () => true,
      installDependencies: async () => {
        installs += 1;
        return { ok: true };
      },
    });
    await ensureDependenciesInstalled();
    await flush();
    expect(installs).toBe(1);
    expect(card()).toBeNull();
  });

  test("surfaces the failure log as a Problem, which outlives the modal", async () => {
    installMockPlatform({
      dependenciesNeedInstall: async () => true,
      installDependencies: async () => ({ log: "EACCES denied", ok: false }),
    });
    await ensureDependenciesInstalled();
    await flush();
    // §16.4: the modal's error view is promoted into Problems, so the log is still readable after
    // The blocking surface has gone — which it has.
    expect(card()).toBeNull();
    expect(problems[0]?.message).toContain("EACCES denied");
    expect(activities[0]?.state).toBe("failed");
  });

  test("a failed install offers to run again, and a later success takes the Problem off", async () => {
    let ok = false;
    installMockPlatform({
      dependenciesNeedInstall: async () => true,
      installDependencies: async () =>
        ok ? { ok } : { log: "ETARGET: no such version\nat x", ok },
    });
    await ensureDependenciesInstalled();
    await flush();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      action: "packages.install",
      detail: "ETARGET: no such version\nat x",
      message: "Could not install the dependencies: ETARGET: no such version",
    });
    ok = true;
    await ensureDependenciesInstalled();
    await flush();
    expect(problems).toEqual([]);
  });

  test("a second request waits for the install under way", async () => {
    let installs = 0;
    installMockPlatform({
      installDependencies: async () => {
        installs += 1;
        return { ok: true };
      },
    });
    await Promise.all([installDependencies("One"), installDependencies("Two")]);
    expect(installs).toBe(1);
  });

  test("skips install entirely in automation mode (never mutates the project)", async () => {
    /* SAFETY: the harness registers happy-dom's GlobalRegistrator, which copies the window's members
       onto globalThis, `happyDOM` (the DetachedWindowAPI that owns setURL) among them. */
    const { happyDOM } = globalThis as typeof globalThis & {
      happyDOM: { setURL: (u: string) => void };
    };
    happyDOM.setURL("http://localhost:3000/packages/studio/index.html?automation=1");
    let installs = 0;
    let checked = 0;
    installMockPlatform({
      dependenciesNeedInstall: async () => {
        checked += 1;
        return true;
      },
      installDependencies: async () => {
        installs += 1;
        return { ok: true };
      },
    });
    try {
      await ensureDependenciesInstalled();
      expect(checked).toBe(0);
      expect(installs).toBe(0);
      expect(card()).toBeNull();
    } finally {
      happyDOM.setURL("http://localhost:3000/packages/studio/index.html");
    }
  });

  test("swallows a throwing dependenciesNeedInstall", async () => {
    installMockPlatform({
      dependenciesNeedInstall: async () => {
        throw new Error("rpc down");
      },
      installDependencies: async () => ({ ok: true }),
    });
    await ensureDependenciesInstalled();
    expect(card()).toBeNull();
  });

  test("a thrown failure lands in Problems too", async () => {
    installMockPlatform({
      dependenciesNeedInstall: async () => true,
      installDependencies: async () => {
        throw new Error("spawn ENOENT");
      },
    });
    await ensureDependenciesInstalled();
    await flush();
    // A one-line message IS the headline; only a captured log gets folded into the detail.
    expect(problems[0]?.message).toContain("spawn ENOENT");
  });
});

describe("installDependencies", () => {
  test("answers no on a host that cannot install", async () => {
    installMockPlatform();
    expect(await installDependencies("Installing")).toBe(false);
    expect(card()).toBeNull();
    expect(problems).toEqual([]);
    expect(activities).toEqual([]);
  });

  test("says the install failed when the host gives no reason", async () => {
    installMockPlatform({ installDependencies: async () => ({ ok: false }) });
    expect(await installDependencies("Installing")).toBe(false);
    expect(problems.map((problem) => problem.message)).toEqual([
      "Could not install the dependencies.",
    ]);
  });
});
