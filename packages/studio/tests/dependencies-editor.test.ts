/**
 * Tests for the Packages settings section — `src/settings/dependencies-editor.ts`, the flow, and
 * `src/surfaces/settings-packages.json`, the document it mounts.
 *
 * The Latest column is the registry's answer for EVERY row. The `../src/version` mock below is
 * deliberately a version no package in these fixtures is at: it is what the `@jxsuite/*` rows used
 * to be pinned to, so a row showing it again is the regression these tests exist to catch.
 *
 * Everything is addressed by `part`, because the section is a document: there is no `sp-table-row`,
 * `sp-table-cell` or `.settings-muted` to find any more. A row is a `jx-tr` carrying the package it
 * draws, and the two buttons on it are named after that package rather than after the verb, so the
 * queries below say which row they act on.
 */
import { flush, installMockPlatform, pointer, resetStudioState } from "./harness";
import { afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { initLayers } from "../src/ui/layers";
import { problems, resetNotifications } from "../src/services/notify";
import type { PackageInfo, StudioPlatform } from "../src/types";

void mock.module("../src/version", () => ({
  APP_NAME: "Jx Studio",
  BUILD_DATE: "",
  GIT_COMMIT: "test",
  LINKS: { docs: "", github: "", license: "" },
  VERSION: "0.30.1",
}));

const { renderDependenciesEditor } = await import("../src/settings/dependencies-editor");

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

function makeContainer(): HTMLElement {
  const c = document.createElement("div");
  document.body.append(c);
  return c;
}

afterEach(() => {
  for (const d of document.querySelectorAll("body > div")) {
    if (!d.id) {
      d.remove();
    }
  }
  document.querySelector("#layer-modal")?.replaceChildren();
});

const TWO_DEPS = {
  listPackages: async () => [
    { dev: true, name: "@jxsuite/compiler", version: "^0.19.0" },
    { name: "hono", version: "^4.0.0" },
  ],
  packageVersions: async () => [
    { current: "^0.19.0", dev: true, latest: "0.22.0", name: "@jxsuite/compiler" },
    { current: "^4.0.0", latest: "4.6.0", name: "hono" },
  ],
};

/** Draw the section into a fresh container and let the surface mount. */
async function setup(overrides: Partial<StudioPlatform>): Promise<HTMLElement> {
  installMockPlatform(overrides);
  const c = makeContainer();
  renderDependenciesEditor(c);
  await flush(4);
  return c;
}

/** Type a name into the add field and press Add. */
async function addByName(c: HTMLElement, name: string): Promise<void> {
  const field = c.querySelector('[part="add-field"] [part="input"]');
  if (!(field instanceof HTMLInputElement)) {
    throw new TypeError("the add field draws no native input");
  }
  field.value = name;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await flush(2);
  pointer(c.querySelector('[part="add-button"]')!, "click");
  await flush(4);
}

/** The line drawn where the table would be: "Loading…" or "No dependencies.". */
function status(c: HTMLElement): string {
  return c.querySelector('[part="status"]')?.textContent.trim() ?? "";
}

/** One package's row, found by the package it draws. */
function row(c: HTMLElement, name: string): HTMLElement | null {
  return c.querySelector(`[part="row"][data-package="${name}"]`);
}

/** A cell of one package's row, by the column it is in. */
function cell(c: HTMLElement, name: string, part: string): string | undefined {
  return row(c, name)?.querySelector(`[part="${part}"]`)?.textContent.trim();
}

/** Every package the table lists, in order. */
function listed(c: HTMLElement): (string | undefined)[] {
  return [...c.querySelectorAll<HTMLElement>('[part="row"]')].map((r) => r.dataset["package"]);
}

describe("renderDependenciesEditor", () => {
  test("shows a loading state until the list comes back", async () => {
    let release: (list: PackageInfo[]) => void = () => {};
    const pending = new Promise<PackageInfo[]>((resolve) => {
      release = resolve;
    });
    const c = await setup({ listPackages: () => pending });
    /* The list has not come back. "Loading…" is not the empty state: a table drawn now would say
       "No dependencies." about a project nobody has finished asking about. */
    expect(status(c)).toContain("Loading");

    release([{ name: "hono", version: "^4.0.0" }]);
    await flush(4);
    expect(status(c)).toBe("");
    expect(cell(c, "hono", "current")).toBe("^4.0.0");
  });

  test("the table lists every dependency with its current and latest version", async () => {
    const c = await setup(TWO_DEPS);
    expect(listed(c)).toEqual(["@jxsuite/compiler", "hono"]);
    expect(cell(c, "@jxsuite/compiler", "latest")).toBe("0.22.0");
    expect(cell(c, "hono", "latest")).toBe("4.6.0");
    // A devDependency says so beside its name rather than in a column of its own.
    expect(cell(c, "@jxsuite/compiler", "dev")).toBe("· dev");
    expect(row(c, "hono")?.querySelector('[part="dev"]')).toBeNull();
  });

  test("the package list is the kit's table: four column headers and a row per package", async () => {
    /* The section drew a native `<table>` while the kit had no table element; it is `jx-table` now
       (ui.md §5.4), so the roles and the header and cell look are written once, in the kit. */
    const c = await setup(TWO_DEPS);
    const table = c.querySelector<HTMLElement>('[part="table"]')!;
    expect(table.localName).toBe("jx-table");
    expect(table.getAttribute("role")).toBe("table");
    expect(table.getAttribute("aria-label")).toBe("Packages");
    const heads = [...table.querySelectorAll('[role="columnheader"]')];
    expect(heads.map((head) => head.textContent.trim())).toEqual([
      "Package",
      "Current",
      "Latest",
      "Actions",
    ]);
    const rows = [...table.querySelectorAll<HTMLElement>('[part="row"]')];
    expect(rows.map((line) => line.dataset["package"])).toEqual(["@jxsuite/compiler", "hono"]);
    expect(rows.every((line) => line.getAttribute("role") === "row")).toBe(true);
    // Nothing stands between the table and its rows, or between a row and its cells.
    expect([...table.children].every((child) => child.localName === "jx-tr")).toBe(true);
    expect(rows.every((line) => [...line.children].every((kid) => kid.localName === "jx-td"))).toBe(
      true,
    );
    expect(c.querySelector("table, thead, tbody, tr, th, td")).toBeNull();
  });

  test("a package already AT its latest shows that version, with no update button", async () => {
    /*
     * The reported defect. The backend was asked for OUTDATED packages, so a current dependency
     * arrived as an absence and the Latest column read `—` — the registry's answer was known and
     * discarded. It is a version now, and only the update affordance is conditional.
     */
    const c = await setup({
      listPackages: async () => [{ name: "hono", version: "^4.6.0" }],
      packageVersions: async () => [{ current: "^4.6.0", latest: "4.6.0", name: "hono" }],
    });
    expect(cell(c, "hono", "latest")).toBe("4.6.0");
    expect(c.querySelector('[part="update"]')).toBeNull();
    expect(c.querySelector('[part="update-all"]')).toBeNull();
  });

  test("a package pinned AHEAD of the registry shows latest but is not offered a downgrade", async () => {
    const c = await setup({
      listPackages: async () => [{ name: "hono", version: "^5.0.0-rc.1" }],
      packageVersions: async () => [{ current: "^5.0.0-rc.1", latest: "4.6.0", name: "hono" }],
    });
    expect(cell(c, "hono", "latest")).toBe("4.6.0");
    expect(c.querySelector('[part="update"]')).toBeNull();
  });

  test("a package the registry cannot answer for reads —", async () => {
    // A workspace:/file:/git spec, or a name npm does not serve: no row comes back for it at all.
    const c = await setup({
      listPackages: async () => [{ name: "local-thing", version: "workspace:^" }],
      packageVersions: async () => [],
    });
    expect(cell(c, "local-thing", "latest")).toBe("—");
  });

  test("opening the section warms the package service once", async () => {
    const warmPackages = mock(() => {});
    const c = await setup({ ...TWO_DEPS, warmPackages });
    expect(warmPackages).toHaveBeenCalledTimes(1);
    expect(row(c, "hono")).not.toBeNull();
  });

  test("a backend with no warm-up still draws the section", async () => {
    const c = await setup(TWO_DEPS);
    expect(row(c, "hono")).not.toBeNull();
  });

  test("renders the empty state when there are no dependencies", async () => {
    const c = await setup({ listPackages: async () => [] });
    expect(status(c)).toContain("No dependencies");
    expect(c.querySelector('[part="table"]')).toBeNull();
  });

  test("update sends a ^latest bump for the row", async () => {
    let received: { name: string; version: string; dev?: boolean }[] = [];
    const c = await setup({
      ...TWO_DEPS,
      setPackageVersions: async (u) => {
        received = u;
        return { ok: true };
      },
    });
    /* The button is named after the package and the version it would install: there is one of it
       per row, and "Update" alone would be the same name as many times over. The name is read off
       the control the reader reaches rather than off the host, because that is the one a screen
       reader announces. */
    expect(
      row(c, "hono")?.querySelector('[part="update"] [part="control"]')?.getAttribute("aria-label"),
    ).toBe("Update hono to 4.6.0");
    pointer(row(c, "hono")!.querySelector('[part="update"]')!, "click");
    await flush(4);
    expect(received).toEqual([{ dev: false, name: "hono", version: "^4.6.0" }]);
  });

  test("update all bumps every dependency that is actually behind", async () => {
    let received: { name: string }[] = [];
    const c = await setup({
      ...TWO_DEPS,
      setPackageVersions: async (u: { name: string }[]) => {
        received = u;
        return { ok: true };
      },
    });
    pointer(c.querySelector('[part="update-all"]')!, "click");
    await flush(4);
    expect(received.map((u) => u.name).toSorted()).toEqual(["@jxsuite/compiler", "hono"]);
  });

  test("a run in flight says why the others are refused, and loads its own button", async () => {
    let finish: (value: { ok: boolean }) => void = () => {};
    const c = await setup({
      ...TWO_DEPS,
      setPackageVersions: () =>
        new Promise<{ ok: boolean }>((resolve) => {
          finish = resolve;
        }),
    });
    const control = (part: string): HTMLButtonElement =>
      c.querySelector<HTMLButtonElement>(`[part="${part}"] [part="control"]`)!;
    const inRow = (name: string, part: string): HTMLButtonElement =>
      row(c, name)!.querySelector<HTMLButtonElement>(`[part="${part}"] [part="control"]`)!;
    pointer(row(c, "hono")!.querySelector('[part="update"]')!, "click");
    await flush(4);

    const reason = "Wait for updating hono to finish";
    // The button that started it is loading, not disabled.
    expect(inRow("hono", "update").getAttribute("aria-busy")).toBe("true");
    expect(inRow("hono", "update").disabled).toBe(false);
    for (const button of [
      control("add-button"),
      control("update-all"),
      control("reinstall"),
      inRow("hono", "remove"),
      inRow("@jxsuite/compiler", "update"),
    ]) {
      expect(button.disabled).toBe(true);
      expect(button.getAttribute("title")).toBe(reason);
    }
    expect(c.querySelector('[part="add-field"] [part="help"]')?.textContent.trim()).toBe(reason);

    finish({ ok: true });
    await flush(4);
    expect(control("reinstall").disabled).toBe(false);
    expect(inRow("hono", "update").getAttribute("aria-busy")).toBeNull();
  });

  test("remove calls removePackage", async () => {
    let removed: string | undefined;
    const c = await setup({
      ...TWO_DEPS,
      removePackage: async (name: string) => {
        removed = name;
      },
    });
    pointer(row(c, "@jxsuite/compiler")!.querySelector('[part="remove"]')!, "click");
    await flush(4);
    expect(removed).toBe("@jxsuite/compiler");
  });

  test("remove refuses a package an enabled extension still needs, and removes nothing", async () => {
    resetStudioState({ projectConfig: { extensions: ["@jxsuite/compiler"] } });
    let removed: string | undefined;
    const c = await setup({
      ...TWO_DEPS,
      removePackage: async (name: string) => {
        removed = name;
      },
    });
    pointer(row(c, "@jxsuite/compiler")!.querySelector('[part="remove"]')!, "click");
    await flush(4);
    expect(removed).toBeUndefined();
    expect(document.body.textContent).toContain("is still enabled in");
  });

  test("add installs the typed package name and empties the field", async () => {
    let added: string | undefined;
    const c = await setup({
      listPackages: async () => [],
      addPackage: async (name: string) => {
        added = name;
      },
    });
    const field = c.querySelector('[part="add-field"] [part="input"]');
    if (!(field instanceof HTMLInputElement)) {
      throw new TypeError("the add field draws no native input");
    }
    field.value = "lodash";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await flush(2);
    pointer(c.querySelector('[part="add-button"]')!, "click");
    await flush(4);
    expect(added).toBe("lodash");
    /*
     * The echo, asserted rather than assumed. The section clears `_addName` after the install and
     * redraws; that write only reaches the field because the keystroke was stated to the scope
     * first — a scope that had never moved off "" would be written "" again, which is not a change,
     * and the installed package's name would still be sitting in the field.
     */
    expect(field.value).toBe("");
  });

  test.each([
    ["one line", "ETARGET: No matching version found for hono@999.0.0."],
    ["an installer log", "ETARGET\nNo matching version found for hono@999.0.0."],
  ])("a failed add (%s) leaves Problems once that package is added", async (_kind, log) => {
    resetNotifications();
    const c = await setup({
      listPackages: async () => [],
      addPackage: async (name: string) => {
        if (name.endsWith("@999.0.0")) {
          throw new Error(log);
        }
      },
    });
    await addByName(c, "hono@999.0.0");
    expect(problems).toHaveLength(1);
    await addByName(c, "zod");
    // Another package working says nothing about this one.
    expect(problems).toHaveLength(1);
    await addByName(c, "hono");
    expect(problems).toEqual([]);
  });

  test.each(["update", "remove"])(
    "a failed %s leaves Problems once that package is updated",
    async (verb) => {
      resetNotifications();
      let broken = true;
      const c = await setup({
        ...TWO_DEPS,
        removePackage: async () => {
          throw new Error("EACCES: permission denied");
        },
        setPackageVersions: async () =>
          broken ? { log: "ERESOLVE could not resolve", ok: false } : { ok: true },
      });
      pointer(row(c, "hono")!.querySelector(`[part="${verb}"]`)!, "click");
      await flush(4);
      expect(problems).toHaveLength(1);
      broken = false;
      pointer(row(c, "hono")!.querySelector('[part="update"]')!, "click");
      await flush(4);
      expect(problems).toEqual([]);
    },
  );

  test("a failed add names the package that was being added, and keeps the installer's log", async () => {
    resetNotifications();
    const log = "ETARGET: No matching version for other@^9\nat resolve";
    const c = await setup({
      listPackages: async () => [],
      addPackage: async () => {
        throw new Error(log);
      },
    });
    await addByName(c, "hono");
    expect(problems[0]?.message).toBe(
      "Could not add hono: ETARGET: No matching version for other@^9",
    );
    expect(problems[0]?.detail).toBe(log);
  });

  test("repeated failed reinstalls are one Problem, which one that works takes off", async () => {
    resetNotifications();
    let ok = false;
    const c = await setup({
      ...TWO_DEPS,
      installDependencies: async () => ({ log: "ERESOLVE could not resolve", ok }),
    });
    const reinstall = async () => {
      pointer(c.querySelector('[part="reinstall"]')!, "click");
      await flush(4);
    };
    await reinstall();
    await reinstall();
    expect(problems).toHaveLength(1);
    ok = true;
    await reinstall();
    expect(problems).toEqual([]);
  });

  test("Update all takes each updated package's failure off Problems", async () => {
    resetNotifications();
    let broken = true;
    const c = await setup({
      ...TWO_DEPS,
      setPackageVersions: async () =>
        broken ? { log: "ERESOLVE could not resolve", ok: false } : { ok: true },
    });
    pointer(row(c, "hono")!.querySelector('[part="update"]')!, "click");
    await flush(4);
    expect(problems).toHaveLength(1);
    broken = false;
    pointer(c.querySelector('[part="update-all"]')!, "click");
    await flush(4);
    expect(problems).toEqual([]);
  });

  test("a failed Update all is one Problem however often it fails, and success clears it", async () => {
    resetNotifications();
    let broken = true;
    const c = await setup({
      ...TWO_DEPS,
      setPackageVersions: async () =>
        broken ? { log: "ERESOLVE could not resolve", ok: false } : { ok: true },
    });
    const updateAll = async () => {
      pointer(c.querySelector('[part="update-all"]')!, "click");
      await flush(4);
    };
    await updateAll();
    await updateAll();
    expect(problems).toHaveLength(1);
    broken = false;
    await updateAll();
    expect(problems).toEqual([]);
  });

  test("reinstall runs installDependencies", async () => {
    let reinstalled = 0;
    const c = await setup({
      ...TWO_DEPS,
      installDependencies: async () => {
        reinstalled += 1;
        return { ok: true };
      },
    });
    pointer(c.querySelector('[part="reinstall"]')!, "click");
    await flush(4);
    expect(reinstalled).toBe(1);
  });
});
