/**
 * Start-pane tests (E9). Renders the no-project pane into a detached host with a mock platform and
 * seeded recents, then asserts the Start commands, the disambiguated recents (name + distinguishing
 * folder + last opened), the per-row remove and Clear all, the GitHub-App prompt, and the
 * catalogue.
 */
import { flush, installMockPlatform, pointer } from "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { JsonValue } from "@jxsuite/schema/types";
import type { AccountNotice } from "../src/types";
import type { AnyCommand } from "../src/commands/registry";
import { INSTALL_URL, JOIN_OFFER } from "./shared-fixtures";

const {
  disposeWelcome,
  initWelcome,
  lastOpenedLabel,
  recentLocations,
  renderWelcome,
  shortenPath,
} = await import("../src/surfaces/welcome");
const { problems, resetNotifications } = await import("../src/services/notify");
const { createCommandRegistry } = await import("../src/commands/registry");
const { makeContext } = await import("../src/commands/context");
const { setActiveRegistry } = await import("../src/commands/active-registry");
const { canOpenProject, getPlatform } = await import("../src/platform");
const { isFunction } = await import("@jxsuite/schema/guards");
const { hydrateProjectList, resetProjectList } = await import("../src/project-list");
const projectOpeningModule = await import("../src/project-opening");
const { beginProjectOpening, isOpeningProject } = projectOpeningModule;
const { hydrateAccountStatus, resetAccountStatus } = await import("../src/account-status");

const RECENT_KEY = "jx-studio-recent-projects";

interface Ctx {
  openProject: ReturnType<typeof mock>;
  openRecentProject: ReturnType<typeof mock>;
  openNewProject: ReturnType<typeof mock>;
  cloneRepository: ReturnType<typeof mock>;
  addExistingRepo: ReturnType<typeof mock>;
}

function makeCtx(): Ctx {
  return {
    addExistingRepo: mock(() => {}),
    cloneRepository: mock(() => {}),
    openNewProject: mock(() => {}),
    openProject: mock(() => {}),
    openRecentProject: mock((_root: string) => {}),
  };
}

/**
 * The registry the bootstrap would publish, holding the four Start records. Each stand-in keeps the
 * real record's title, icon and `when`, and runs the test's spy where the real one runs its flow.
 */
function startRegistry(ctx: Ctx, refuse = false) {
  const platform = getPlatform();
  const reg = createCommandRegistry({
    getContext: () =>
      makeContext({
        capability: {
          addRepository: isFunction(platform.listRepos) && isFunction(platform.importProject),
          gitClone: isFunction(platform.gitClone),
          openProject: canOpenProject(platform),
        },
      }),
  });
  const record = (
    id: string,
    title: string,
    icon: string,
    run: () => void,
    when?: AnyCommand["when"],
  ): AnyCommand => ({
    category: "Project",
    icon,
    id,
    level: "application",
    run,
    title,
    when: when ?? (() => true),
  });
  reg.registerAll([
    record("project.new", "New Project…", "plus", () => {
      if (refuse) {
        throw new RangeError("the wizard refused");
      }
      ctx.openNewProject();
    }),
    record(
      "project.open",
      "Open Project…",
      "folder-open",
      () => ctx.openProject(),
      (c) => c.capability.openProject,
    ),
    record(
      "git.clone",
      "Clone Git Repository…",
      "download-simple",
      () => ctx.cloneRepository(),
      (c) => c.capability.gitClone,
    ),
    record(
      "project.addRepository",
      "Add Existing Repository…",
      "cube",
      () => ctx.addExistingRepo(),
      (c) => c.capability.addRepository,
    ),
  ]);
  return reg;
}

/** Draw the pane into a fresh host and let the surface mount, reconcile and connect. */
async function renderScreen(ctx: Ctx, publish = true): Promise<HTMLElement> {
  initWelcome({ openRecentProject: ctx.openRecentProject });
  setActiveRegistry(publish ? startRegistry(ctx) : null);
  const host = document.createElement("div");
  document.body.append(host);
  renderWelcome(host);
  await flush();
  await flush();
  return host;
}

/** Bring a drawn pane up to date with the stores, and let the rows reconcile. */
async function redraw(host: HTMLElement): Promise<void> {
  renderWelcome(host);
  await flush();
  await flush();
}

/** The first match of `selector` under `root`, which the test needs to exist and to be a `kind`. */
function must<T extends Element>(
  root: ParentNode,
  selector: string,
  kind: abstract new () => T,
): T {
  const found = root.querySelector(selector);
  if (!(found instanceof kind)) {
    throw new TypeError(`expected a ${kind.name} at ${selector}`);
  }
  return found;
}

/** Every match of `selector` under `root`, each of which the test needs to be a `kind`. */
function allOf<T extends Element>(
  root: ParentNode,
  selector: string,
  kind: abstract new () => T,
): T[] {
  return [...root.querySelectorAll(selector)].map((found) => {
    if (!(found instanceof kind)) {
      throw new TypeError(`expected every ${selector} to be a ${kind.name}`);
    }
    return found;
  });
}

function actions(host: HTMLElement): HTMLElement[] {
  return allOf(host, '[part="action"]', HTMLElement);
}

function texts(host: HTMLElement, selector: string): string[] {
  return [...host.querySelectorAll(selector)].map((n) => n.textContent.trim());
}

function seedRecents(entries: { name: string; root: string; timestamp: number }[]): void {
  localStorage.setItem(RECENT_KEY, JSON.stringify(entries));
}

beforeEach(() => {
  resetNotifications();
  localStorage.removeItem(RECENT_KEY);
  resetProjectList();
  resetAccountStatus();
  installMockPlatform();
});

afterEach(async () => {
  disposeWelcome();
  setActiveRegistry(null);
  document.body.replaceChildren();
  await flush();
});

describe("renderWelcome — start commands", () => {
  test("renders the title, the corrected tagline, and the two always-available commands", async () => {
    const host = await renderScreen(makeCtx());
    expect(host.querySelector('[part="title"]')?.textContent).toBe("Jx Studio");
    expect(host.querySelector('[part="subtitle"]')?.textContent).toBe(
      "Design, build, and publish websites",
    );

    const btns = actions(host);
    expect(btns).toHaveLength(2);
    expect(btns[0]!.textContent).toContain("New Project…");
    expect(btns[1]!.textContent).toContain("Open Project…");
    // Starters are the first step of New Project now, not a second button beside it.
    expect(host.textContent).not.toContain("Start from an Example");
    // Mock platform has no gitClone, so the clone action is hidden.
    expect(host.textContent).not.toContain("Clone Git Repository");
  });

  test("New Project and Open Project invoke the ctx callbacks", async () => {
    const ctx = makeCtx();
    const host = await renderScreen(ctx);
    const [newBtn, openBtn] = actions(host);
    pointer(newBtn!, "click");
    expect(ctx.openNewProject).toHaveBeenCalledTimes(1);
    expect(ctx.openNewProject).toHaveBeenLastCalledWith();
    pointer(openBtn!, "click");
    expect(ctx.openProject).toHaveBeenCalledTimes(1);
    expect(ctx.cloneRepository).not.toHaveBeenCalled();
  });

  test("hides Open Project on a host that has no way to open one", async () => {
    // The dev server: a window there opens its project from `?project=`.
    delete installMockPlatform().platform.openProject;
    const host = await renderScreen(makeCtx());
    const btns = actions(host);
    expect(btns).toHaveLength(1);
    expect(btns[0]!.textContent).toContain("New Project…");
    expect(host.textContent).not.toContain("Open Project…");
  });

  test("shows Add Existing Repository when the platform can browse + import repos", async () => {
    installMockPlatform({
      importProject: () => Promise.resolve({ root: "octocat/site@main" }),
      listRepos: () => Promise.resolve([]),
    });
    const ctx = makeCtx();
    const host = await renderScreen(ctx);
    const btns = actions(host);
    expect(btns).toHaveLength(3);
    expect(btns[2]!.textContent).toContain("Add Existing Repository…");
    pointer(btns[2]!, "click");
    expect(ctx.addExistingRepo).toHaveBeenCalledTimes(1);
  });

  test("shows the clone action when the platform supports gitClone", async () => {
    installMockPlatform({
      gitClone: async () => ({ ok: true, root: "/cloned" }),
    });
    const ctx = makeCtx();
    const host = await renderScreen(ctx);
    const btns = actions(host);
    expect(btns).toHaveLength(3);
    expect(btns[2]!.textContent).toContain("Clone Git Repository…");
    pointer(btns[2]!, "click");
    expect(ctx.cloneRepository).toHaveBeenCalledTimes(1);
  });
});

describe("renderWelcome — the Start list is the records", () => {
  test("the Start list is the four records, titled and iconed by the registry", async () => {
    installMockPlatform({
      gitClone: async () => ({ ok: true, root: "/cloned" }),
      importProject: () => Promise.resolve({ root: "octocat/site@main" }),
      listRepos: () => Promise.resolve([]),
    });
    const host = await renderScreen(makeCtx());
    expect(actions(host).map((button) => button.textContent.trim())).toEqual([
      "New Project…",
      "Open Project…",
      "Clone Git Repository…",
      "Add Existing Repository…",
    ]);
  });

  test("a record whose `when` fails is not listed", async () => {
    delete installMockPlatform().platform.openProject;
    const host = await renderScreen(makeCtx());
    expect(actions(host).map((button) => button.textContent.trim())).toEqual(["New Project…"]);
  });

  test("a tile runs its record, and a refusal is filed under Welcome", async () => {
    const ctx = makeCtx();
    const host = await renderScreen(ctx);
    const [newBtn, openBtn] = actions(host);
    pointer(newBtn!, "click");
    pointer(openBtn!, "click");
    expect(ctx.openNewProject).toHaveBeenCalledTimes(1);
    expect(ctx.openProject).toHaveBeenCalledTimes(1);
    // A record refused after the list was drawn is filed in Problems, not swallowed.
    setActiveRegistry(startRegistry(ctx, true));
    await flush();
    pointer(actions(host)[0]!, "click");
    await flush();
    expect(problems.map((record) => [record.source, record.message])).toEqual([
      ["Welcome", "the wizard refused"],
    ]);
  });

  test("no registry, no tiles and no throw", async () => {
    const host = await renderScreen(makeCtx(), false);
    expect(actions(host)).toHaveLength(0);
  });

  test("the tiles appear when the registry is published after the pane mounted", async () => {
    const ctx = makeCtx();
    const host = await renderScreen(ctx, false);
    expect(actions(host)).toHaveLength(0);
    setActiveRegistry(startRegistry(ctx));
    await flush();
    await flush();
    expect(actions(host).map((button) => button.textContent.trim())).toEqual([
      "New Project…",
      "Open Project…",
    ]);
  });
});

describe("shortenPath", () => {
  test("rewrites a home path and leaves everything else alone", () => {
    expect(shortenPath("/home/dev/Sites/alpha")).toBe("~/Sites/alpha");
    expect(shortenPath("/Users/dev/Sites/alpha")).toBe("~/Sites/alpha");
    expect(shortenPath("/home/dev")).toBe("~");
    expect(shortenPath("/srv/sites/beta")).toBe("/srv/sites/beta");
    expect(shortenPath("acme/shop")).toBe("acme/shop");
  });
});

describe("recentLocations", () => {
  test("uses the immediate parent folder when names are unique", () => {
    const labels = recentLocations([
      { name: "Alpha", root: "/home/dev/Sites/alpha" },
      { name: "Beta", root: "/srv/www/beta" },
    ]);
    expect(labels.get("/home/dev/Sites/alpha")).toBe("…/Sites");
    expect(labels.get("/srv/www/beta")).toBe("…/www");
  });

  test("deepens the path until two same-named projects are distinguishable", () => {
    const labels = recentLocations([
      { name: "My Site", root: "/home/dev/clients/acme/site" },
      { name: "My Site", root: "/home/dev/personal/acme/site" },
    ]);
    expect(labels.get("/home/dev/clients/acme/site")).toBe("…/clients/acme");
    expect(labels.get("/home/dev/personal/acme/site")).toBe("…/personal/acme");
  });

  test("falls back to the whole shortened root when the ancestors are identical", () => {
    const labels = recentLocations([
      { name: "My Site", root: "/home/dev/Sites/one" },
      { name: "My Site", root: "/home/dev/Sites/two" },
    ]);
    expect(labels.get("/home/dev/Sites/one")).toBe("~/Sites/one");
    expect(labels.get("/home/dev/Sites/two")).toBe("~/Sites/two");
  });

  test("keeps the leading marker when the label reaches the top of the path", () => {
    const labels = recentLocations([
      { name: "One", root: "/srv/one" },
      { name: "Two", root: "/home/dev/two" },
      { name: "Three", root: "acme/three" },
      { name: "Root", root: "/root-project" },
    ]);
    expect(labels.get("/srv/one")).toBe("/srv");
    expect(labels.get("/home/dev/two")).toBe("~");
    expect(labels.get("acme/three")).toBe("acme");
    // No ancestors at all — the root is its own label.
    expect(labels.get("/root-project")).toBe("/root-project");
  });
});

describe("lastOpenedLabel", () => {
  const NOW = 1_700_000_000_000;
  const cases: [number, string][] = [
    [0, "just now"],
    [30_000, "just now"],
    [60_000, "1 minute ago"],
    [5 * 60_000, "5 minutes ago"],
    [3_600_000, "1 hour ago"],
    [5 * 3_600_000, "5 hours ago"],
    [86_400_000, "yesterday"],
    [4 * 86_400_000, "4 days ago"],
    [40 * 86_400_000, "1 month ago"],
    [100 * 86_400_000, "3 months ago"],
    [800 * 86_400_000, "over a year ago"],
  ];
  for (const [elapsed, expected] of cases) {
    test(`${elapsed}ms ago reads "${expected}"`, () => {
      expect(lastOpenedLabel(NOW - elapsed, NOW)).toBe(expected);
    });
  }

  test("a future timestamp reads as just now rather than a negative age", () => {
    expect(lastOpenedLabel(NOW + 60_000, NOW)).toBe("just now");
  });

  test("defaults to the current clock", () => {
    expect(lastOpenedLabel(Date.now())).toBe("just now");
  });
});

describe("renderWelcome — recent projects", () => {
  test("omits the Recent section when there are no recent projects", async () => {
    const host = await renderScreen(makeCtx());
    expect(host.textContent).not.toContain("Recent");
    expect(host.querySelectorAll('[part="recent"]')).toHaveLength(0);
  });

  test("lists recents newest-first as name + folder + last opened, never a raw path", async () => {
    const now = Date.now();
    seedRecents([
      { name: "Beta", root: "/srv/sites/beta", timestamp: now - 2 * 86_400_000 },
      { name: "Alpha", root: "/home/user/dev/alpha", timestamp: now - 3_600_000 },
    ]);
    const host = await renderScreen(makeCtx());

    const rows = allOf(host, '[part="recent"]:not([data-catalogue])', HTMLElement);
    expect(rows).toHaveLength(2);
    expect(texts(host, '[part="recent"] [part="name"]')).toEqual(["Alpha", "Beta"]);
    expect(texts(host, '[part="recent"] [part="path"]')).toEqual(["…/dev", "…/sites"]);
    expect(texts(host, '[part="recent"] [part="when"]')).toEqual(["1 hour ago", "2 days ago"]);
    // The full root stays reachable as a tooltip, not as the row's headline.
    expect(rows[0]!.getAttribute("title")).toBe("/home/user/dev/alpha");
  });

  test("same-named projects get enough path to tell them apart", async () => {
    seedRecents([
      { name: "My Site", root: "/home/user/clients/acme/site", timestamp: 2 },
      { name: "My Site", root: "/home/user/personal/acme/site", timestamp: 1 },
    ]);
    const host = await renderScreen(makeCtx());
    expect(texts(host, '[part="recent"] [part="path"]')).toEqual([
      "…/clients/acme",
      "…/personal/acme",
    ]);
  });

  test("clicking a recent project opens it by root", async () => {
    seedRecents([{ name: "Alpha", root: "/home/user/dev/alpha", timestamp: 5 }]);
    const ctx = makeCtx();
    const host = await renderScreen(ctx);
    pointer(host.querySelector('[part="recent"]:not([data-catalogue])')!, "click");
    expect(ctx.openRecentProject).toHaveBeenCalledWith("/home/user/dev/alpha");
  });

  test("each recent project has a remove control that drops just that entry", async () => {
    seedRecents([
      { name: "Alpha", root: "/a", timestamp: 2 },
      { name: "Beta", root: "/b", timestamp: 1 },
    ]);
    const ctx = makeCtx();
    const host = await renderScreen(ctx);
    const removes = allOf(host, '[part="remove"]', HTMLElement);
    expect(removes).toHaveLength(2);
    expect(removes[0]!.querySelector('[part="control"]')?.getAttribute("aria-label")).toBe(
      "Remove Alpha from Recent",
    );
    pointer(removes[0]!, "click"); // Alpha is newest-first
    await flush();
    expect(ctx.openRecentProject).not.toHaveBeenCalled();
    await redraw(host); // Reflect the mutation
    expect(texts(host, '[part="recent"] [part="name"]')).toEqual(["Beta"]);
  });

  test("the Recent header centres its title against Clear all, with the gap on the header", async () => {
    /* `Clear all` is a small kit button, layout-contained, so it exports no baseline and the header
       centres instead (surface-baseline-rows.test.ts). Centring aligns MARGIN boxes, though: while
       the h2 kept its own 8px block-end margin its margin box filled the header exactly, so
       `center` had nothing to move and left the title flush at the top with the button's label
       3.6px below its baseline. The spacing under the header has to be the HEADER's. */
    seedRecents([{ name: "Alpha", root: "/a", timestamp: 1 }]);
    const host = await renderScreen(makeCtx());
    const header = host.querySelector<HTMLElement>('[part="section-header"]')!;
    const title = header.querySelector<HTMLElement>('[part="section-title"]')!;
    expect(getComputedStyle(header).alignItems).toBe("center");
    expect(getComputedStyle(title).marginBlockEnd).toBe("0");
    /* The spacing the title gave up, now on the header. A token resolves to nothing in happy-dom,
       so the document is what says where it went. */
    const doc: JsonValue = JSON.parse(
      readFileSync(resolve(import.meta.dir, "../src/surfaces/welcome.json"), "utf8"),
    );
    expect(doc).toMatchObject({
      style: { '& [part="section-header"]': { marginBottom: "var(--jx-space-3)" } },
    });
  });

  test("Clear all empties the recent list", async () => {
    seedRecents([{ name: "Alpha", root: "/a", timestamp: 1 }]);
    const host = await renderScreen(makeCtx());
    const clear = must(host, '[part="clear"]', HTMLElement);
    expect(clear.textContent.trim()).toBe("Clear all");
    pointer(clear, "click");
    await redraw(host);
    expect(host.querySelectorAll('[part="recent"]')).toHaveLength(0);
  });
});

describe("renderWelcome — GitHub App install prompt", () => {
  test("prompts to install the App when the account has no installations", async () => {
    installMockPlatform({
      getAccountStatus: () => Promise.resolve({ appInstallUrl: INSTALL_URL, installations: [] }),
    });
    await hydrateAccountStatus();
    const host = await renderScreen(makeCtx());
    const link = must(host, '[part="link"]', HTMLElement);
    expect(link.textContent).toContain("Install the Jx Suite GitHub App");
    expect(link.getAttribute("href")).toBe(INSTALL_URL);
    expect(host.textContent).toContain("Repository access");
  });

  test("stays silent with an installation present, without the member, or on unknown status", async () => {
    installMockPlatform({
      getAccountStatus: () =>
        Promise.resolve({
          appInstallUrl: INSTALL_URL,
          installations: [{ account: "octocat", id: 1 }],
        }),
    });
    await hydrateAccountStatus();
    const screen1 = await renderScreen(makeCtx());
    expect(screen1.textContent).not.toContain("Repository access");

    installMockPlatform(); // No getAccountStatus member at all.
    await hydrateAccountStatus();
    const screen2 = await renderScreen(makeCtx());
    expect(screen2.textContent).not.toContain("Repository access");

    installMockPlatform({ getAccountStatus: () => Promise.reject(new Error("offline")) });
    await hydrateAccountStatus();
    const screen3 = await renderScreen(makeCtx());
    expect(screen3.textContent).not.toContain("Repository access");
  });
});

describe("renderWelcome — platform notices", () => {
  const LATER = { href: "https://example.test/later", id: "later", label: "Remind me" };

  test("each banner notice is its own section, in the platform's words, with its actions", async () => {
    installMockPlatform({
      getAccountStatus: () =>
        Promise.resolve({
          installations: [],
          notices: [
            {
              actions: [LATER, JOIN_OFFER],
              id: "team",
              level: "warning",
              message: "Editing here is for team members.",
              title: "Join the team",
            },
            { display: "toast", id: "once", message: "Shown as a toast.", title: "Toast" },
          ],
        }),
    });
    await hydrateAccountStatus();
    const host = await renderScreen(makeCtx());
    const sections = allOf(host, '[data-section="notice"]', HTMLElement);
    expect(sections).toHaveLength(1);
    const section = sections[0]!;
    expect(section.dataset["notice"]).toBe("team");
    expect(section.dataset["level"]).toBe("warning");
    expect(section.querySelector('[part="section-title"]')?.textContent).toBe("Join the team");
    expect(section.querySelector('[part="note"]')?.textContent).toBe(
      "Editing here is for team members.",
    );
    const buttons = allOf(section, '[part="notice-action"]', HTMLElement);
    expect(buttons.map((button) => [button.dataset["action"], button.textContent.trim()])).toEqual([
      ["team/later", "Remind me"],
      ["team/join", "Join"],
    ]);
    expect(buttons.map((button) => ("variant" in button ? button.variant : undefined))).toEqual([
      "secondary",
      "accent",
    ]);
  });

  test("a notice's button runs its action, and the notice follows the account", async () => {
    let notices = [{ actions: [JOIN_OFFER], id: "team", message: "Join to edit.", title: "Team" }];
    const performAction = mock(async () => {
      notices = [];
      return { status: "done" as const };
    });
    installMockPlatform({
      getAccountStatus: () => Promise.resolve({ installations: [], notices }),
      performAction,
    });
    await hydrateAccountStatus();
    const host = await renderScreen(makeCtx());
    const section = must(host, '[data-section="notice"]', HTMLElement);
    expect(section.dataset["level"]).toBe("info");
    must(host, '[part="notice-action"]', HTMLElement).click();
    await flush();
    await flush();
    expect(performAction).toHaveBeenCalledWith(JOIN_OFFER);
    // Done: the platform no longer sends it, so it is gone.
    expect(host.querySelector('[data-section="notice"]')).toBeNull();
  });

  /* The button names its action by key and the key is resolved at click time, against the notices as
     they stand: a notice the account no longer carries offers nothing to run. */
  test("a button whose notice has since gone runs nothing", async () => {
    let notices: AccountNotice[] = [
      { id: "policy", message: "Read it.", title: "Policy" },
      { actions: [JOIN_OFFER], id: "team", message: "Join to edit.", title: "Team" },
    ];
    const performAction = mock(async () => ({ status: "done" as const }));
    installMockPlatform({
      getAccountStatus: () => Promise.resolve({ installations: [], notices }),
      performAction,
    });
    await hydrateAccountStatus();
    const host = await renderScreen(makeCtx());
    const button = must(host, '[part="notice-action"]', HTMLElement);
    // The same notice, now offering something else: the old key names nothing.
    notices = [
      { id: "policy", message: "Read it.", title: "Policy" },
      { actions: [LATER], id: "team", message: "Join to edit.", title: "Team" },
    ];
    await hydrateAccountStatus();
    // The drawn button still names the action the notice used to offer.
    expect(button.dataset["action"]).toBe("team/join");
    button.click();
    await flush();
    expect(performAction).not.toHaveBeenCalled();
    // The notice is still carried, and a redraw offers its new action, not the one clicked.
    await redraw(host);
    expect(
      allOf(host, '[part="notice-action"]', HTMLElement).map((drawn) => drawn.dataset["action"]),
    ).toEqual(["team/later"]);
  });

  test("a notice with no actions draws no button; none at all draws no section", async () => {
    installMockPlatform({
      getAccountStatus: () =>
        Promise.resolve({
          installations: [],
          notices: [{ id: "policy", message: "Read the new policy.", title: "Policy" }],
        }),
    });
    await hydrateAccountStatus();
    const announced = await renderScreen(makeCtx());
    expect(announced.querySelector('[data-section="notice"] [part="note"]')?.textContent).toBe(
      "Read the new policy.",
    );
    expect(announced.querySelector('[part="notice-action"]')).toBeNull();

    installMockPlatform({ getAccountStatus: () => Promise.resolve({ installations: [] }) });
    await hydrateAccountStatus();
    const quiet = await renderScreen(makeCtx());
    expect(quiet.querySelector('[data-section="notice"]')).toBeNull();
  });
});

describe("renderWelcome — project catalogue", () => {
  const CATALOGUE = [
    { name: "Portfolio", root: "sites/portfolio", description: "sites/portfolio" },
    { name: "Shop", root: "acme/shop", description: "write access" },
  ];

  test("lists platform projects and opens one through openRecentProject", async () => {
    installMockPlatform({ listProjects: () => Promise.resolve(CATALOGUE) });
    await hydrateProjectList();
    const ctx = makeCtx();
    const host = await renderScreen(ctx);
    const rows = allOf(host, '[part="recent"][data-catalogue]', HTMLElement);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("Portfolio");
    expect(rows[1]!.textContent).toContain("write access");
    pointer(rows[1]!, "click");
    expect(ctx.openRecentProject).toHaveBeenCalledWith("acme/shop");
  });

  test("a catalogue entry with no description falls back to its distinguishing folder", async () => {
    installMockPlatform({
      listProjects: () => Promise.resolve([{ name: "Portfolio", root: "/home/dev/w/portfolio" }]),
    });
    await hydrateProjectList();
    const host = await renderScreen(makeCtx());
    expect(texts(host, '[part="recent"][data-catalogue] [part="path"]')).toEqual(["…/w"]);
  });

  test("hides the section when the platform has no catalogue", async () => {
    installMockPlatform();
    const host = await renderScreen(makeCtx());
    expect(host.querySelectorAll('[part="recent"][data-catalogue]')).toHaveLength(0);
  });

  test("entries already in Recent are not duplicated, and Recent renders above the catalogue", async () => {
    seedRecents([{ name: "Portfolio", root: "sites/portfolio", timestamp: 1 }]);
    installMockPlatform({ listProjects: () => Promise.resolve(CATALOGUE) });
    await hydrateProjectList();
    const host = await renderScreen(makeCtx());
    expect(texts(host, '[part="recent"][data-catalogue] [part="name"]')).toEqual(["Shop"]);
    expect(texts(host, '[part="recent"] [part="name"]')).toEqual(["Portfolio", "Shop"]);
  });
});

describe("renderWelcome — while a project opens", () => {
  test("shows progress in place of the actions, and the actions do nothing", async () => {
    seedRecents([{ name: "Portfolio", root: "/home/u/sites/portfolio", timestamp: 1 }]);
    const performAction = mock(async () => ({ status: "done" as const }));
    installMockPlatform({
      getAccountStatus: () =>
        Promise.resolve({
          installations: [],
          notices: [{ actions: [JOIN_OFFER], id: "team", message: "Join to edit.", title: "Team" }],
        }),
      performAction,
    });
    await hydrateAccountStatus();
    const ctx = makeCtx();
    const host = await renderScreen(ctx);
    const opening = beginProjectOpening("portfolio", ["Sync with the remote", "Read the project"]);
    await flush();
    await flush();

    expect(host.querySelector<HTMLElement>('[part="screen"]')?.dataset["busy"]).toBeDefined();
    expect(host.querySelector('[part="opening-title"]')?.textContent).toContain("portfolio");
    expect(texts(host, '[part="opening-step"]')).toEqual([
      "Sync with the remote",
      "Read the project",
    ]);

    opening?.step("Read the project");
    await flush();
    await flush();
    expect(host.querySelector('[part="opening-status"]')?.textContent).toBe("Read the project");
    expect(host.querySelector('[data-state="done"]')?.textContent).toBe("Sync with the remote");

    // Even a click that reached a (hidden) control is refused.
    for (const button of actions(host)) {
      button.click();
    }
    host.querySelector<HTMLElement>('[part="recent"]')?.click();
    host.querySelector<HTMLElement>('[part="remove"]')?.click();
    host.querySelector<HTMLElement>('[part="clear"]')?.click();
    host.querySelector<HTMLElement>('[part="notice-action"]')?.click();
    await flush();
    expect(performAction).not.toHaveBeenCalled();
    expect(localStorage.getItem(RECENT_KEY)).toContain("Portfolio");
    expect(ctx.openNewProject).not.toHaveBeenCalled();
    expect(ctx.openProject).not.toHaveBeenCalled();
    expect(ctx.openRecentProject).not.toHaveBeenCalled();

    opening?.end();
    await flush();
    await flush();
    expect(host.querySelector<HTMLElement>('[part="screen"]')?.dataset["busy"]).toBeUndefined();
    expect(host.querySelector('[part="opening"]')).toBeNull();
  });

  test("a step the plan did not list is appended, and a finished open ignores late steps", () => {
    const { projectOpening } = projectOpeningModule;
    const handle = beginProjectOpening("a", ["one"]);
    handle?.step("surprise");
    expect(projectOpening.current?.steps.map((step) => step.label)).toEqual(["one", "surprise"]);
    expect(projectOpening.current?.steps.map((step) => step.state)).toEqual(["done", "running"]);
    expect(projectOpening.current?.status).toBe("surprise");

    handle?.end();
    handle?.step("late");
    handle?.end();
    expect(projectOpening.current).toBeNull();
  });

  test("a second open is refused while one is in flight", () => {
    const first = beginProjectOpening("a");
    expect(isOpeningProject()).toBe(true);
    expect(beginProjectOpening("b")).toBeNull();
    first?.end();
    expect(isOpeningProject()).toBe(false);
  });
});
