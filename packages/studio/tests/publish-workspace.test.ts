/**
 * The Publish workspace, `src/publish/publish-workspace.ts` over
 * `src/surfaces/publish-workspace.json` (studio.md §22.8): Review changes, Deploys, Branches and
 * Hosting.
 *
 * The workspace is drawn the way the canvas draws a home, into a stage, and every control is
 * addressed by `part` and by the `data-*` the document stamps on it. Every verb behind a control is
 * somebody else's (source control's, publishing's, a command record's), so the assertions are about
 * what reached the platform, the shell record or the registry.
 */
import { flush, installMockPlatform, resetStudioState, setValue, surfaceOf } from "./harness";
import { hintOf } from "./kit-readers";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { GitStatusResult, StudioPlatform } from "../src/types";
import type { AnyCommand } from "../src/commands/registry";

let confirmAnswer = true;
let promptAnswer: string | null = null;
/* The real layer module, with its two answers stood in: the workspace reaches the whole overlay
   stack through the kit, so a mock of four names would be a load error rather than a double. */
const realLayers = await import("../src/ui/layers");
void mock.module("../src/ui/layers.js", () => ({
  ...realLayers,
  showConfirmDialog: async () => confirmAnswer,
  showPromptDialog: async () => promptAnswer,
}));

const { createCommandRegistry } = await import("../src/commands/registry");
const { setActiveRegistry } = await import("../src/commands/active-registry");
const { problems, resetNotifications } = await import("../src/services/notify");
const { makeContext } = await import("../src/commands/context");
const { getPlatform } = await import("../src/platform");
const { resetProjectShell, shell } = await import("../src/shell");
const { setPreviewNavigateHandler } = await import("../src/canvas/preview-navigate");
const { beginActivity, resetActivities } = await import("../src/panels/activity-panel");
const { forgetDeployment } = await import("../src/publish/deploy-checklist");
const { cleanupSourceControl, sourceControlCommands } =
  await import("../src/publish/source-control");
const { openWorkspaceHome } = await import("../src/workspace/workspace-home");
const { closeAllTabs } = await import("../src/workspace/workspace");
const pw = await import("../src/publish/publish-workspace");

const DEPLOY = {
  accountId: "a".repeat(32),
  productionUrl: "https://my-site.pages.dev",
  projectName: "my-site",
  provider: "cloudflare-pages" as const,
};

function repo(files: GitStatusResult["files"], extra: Partial<GitStatusResult> = {}) {
  return {
    ahead: 1,
    behind: 2,
    branch: "main",
    files,
    isRepo: true,
    remotes: ["origin"],
    ...extra,
  } satisfies GitStatusResult;
}

const FILES: GitStatusResult["files"] = [
  { path: "pages/index.json", staged: true, status: "M" },
  { path: "pages/about.json", staged: false, status: "U" },
];

let calls: unknown[][] = [];
let current: GitStatusResult = repo(FILES);

/** A platform member that records its calls beside the harness's own, for the defaults below. */
function logged<A extends unknown[], R>(name: string, fn: (...args: A) => R) {
  return (...args: A): R => {
    calls.push([name, ...args]);
    return fn(...args);
  };
}

function install(overrides: Partial<StudioPlatform> = {}) {
  const installed = installMockPlatform(
    {
      gitBranches: logged("gitBranches", async () => ({
        branches: ["main", "feature"],
        current: "main",
      })),
      gitLog: async () => [
        { author: "ada", date: "2026-01-01T00:00:00Z", hash: "abcdef1234", message: "First" },
      ],
      gitStatus: logged("gitStatus", async () => current),
      ...overrides,
    },
    { "pages/about.json": "{}", "pages/index.json": "{}" },
  );
  ({ calls } = installed.state);
  return installed;
}

const ran: { id: string; args: unknown }[] = [];

/** A registry carrying stand-ins for every record the workspace draws a button for. */
function registry(disabled: readonly string[] = []) {
  const reg = createCommandRegistry({
    getContext: () =>
      makeContext({
        capability: { gitClone: getPlatform().gitClone !== undefined },
        git: { hasRemote: (shell.git.status?.remotes.length ?? 0) > 0 },
        project: { isRepo: Boolean(shell.git.status?.isRepo), open: true },
      }),
  });
  const ids = [
    "git.init",
    "git.createGithubRepository",
    "git.push",
    "git.signInToGithub",
    "publish.setUp",
    "publish.deploy",
    "publish.openDashboard",
  ];
  for (const id of ids) {
    const record: AnyCommand = {
      category: "Publish",
      enablement: () => !disabled.includes(id),
      id,
      level: "project",
      requires: "a reason",
      run: (_ctx, args) => {
        ran.push({ args, id });
      },
      title: `Run ${id}`,
    };
    reg.register(record);
  }
  // The verbs with no stand-in are the real records, so the controls run what ships.
  const standIns = new Set(ids);
  reg.registerAll(sourceControlCommands().filter((command) => !standIns.has(command.id)));
  setActiveRegistry(reg);
  return reg;
}

let host: HTMLElement;

/** Draw the Publish home into a fresh stage and let the document settle. */
async function draw(): Promise<HTMLElement> {
  host = document.createElement("div");
  document.body.append(host);
  pw.renderPublishWorkspace(surfaceOf(host), openWorkspaceHome("publish"));
  await flush(6);
  return host.querySelector<HTMLElement>('[part="publish"]')!;
}

/**
 * Draw Review changes' stage regions the way the canvas does: one host per stage part, each handed
 * to the workspace as the stage announces it (`canvas/canvas-render.ts`).
 */
async function drawReview(): Promise<void> {
  host = document.createElement("div");
  document.body.append(host);
  for (const stagePart of pw.REVIEW_REGION_PARTS) {
    const box = document.createElement("div");
    box.dataset.stagePart = stagePart;
    host.append(box);
    pw.attachReviewRegion("primary", stagePart, box);
  }
  await flush(6);
}

const part = (name: string) => host.querySelector<HTMLElement>(`[part="${name}"]`);
const parts = (name: string) => [...host.querySelectorAll<HTMLElement>(`[part="${name}"]`)];
const asked = () => calls.map(([name]) => name);

beforeEach(async () => {
  resetProjectShell();
  forgetDeployment();
  resetActivities();
  closeAllTabs();
  resetStudioState({ name: "Demo", projectConfig: { name: "Demo" }, projectRoot: "/p" });
  current = repo(FILES);
  install();
  registry();
  ran.length = 0;
  resetNotifications();
  confirmAnswer = true;
  promptAnswer = null;
  // The first read, as the workspace's own mount would start it.
  const { refreshGitStatus } = await import("../src/publish/source-control");
  await refreshGitStatus();
  calls.length = 0;
});

afterEach(() => {
  pw.detachPublishWorkspace("primary");
  cleanupSourceControl();
  setActiveRegistry(null);
  setPreviewNavigateHandler(null);
  closeAllTabs();
  document.body.textContent = "";
});

// ─── The frame ───────────────────────────────────────────────────────────────

describe("the frame", () => {
  test("stamps its region, names itself, and lists the four sub-tabs with the count", async () => {
    const root = await draw();
    expect(root.dataset.jxRegion).toBe("pane.primary/publish");
    expect(root.getAttribute("aria-labelledby")).toBe(part("heading")!.id);
    expect(parts("tab").map((tab) => tab.getAttribute("label"))).toEqual([
      "Review changes (2)",
      "Deploys",
      "Branches",
      "Hosting",
    ]);
    expect(part("headline")?.textContent).toBe("On main · 2 changes to publish");
    expect(pw.publishWorkspaceMounted("primary", openWorkspaceHome("publish"))).toBe(true);
  });

  test("a sub-tab is chosen through the strip, and an unknown one is ignored", async () => {
    await draw();
    const tabs = part("tabs")!;
    tabs.dispatchEvent(new CustomEvent("change", { detail: "branches" }));
    await flush(4);
    expect(shell.publish.tab).toBe("branches");
    expect(part("branches")).not.toBeNull();
    tabs.dispatchEvent(new CustomEvent("change", { detail: "nowhere" }));
    await flush(2);
    expect(shell.publish.tab).toBe("branches");
  });

  test("detaching takes it down, and is idempotent", async () => {
    await draw();
    pw.detachPublishWorkspace("primary");
    pw.detachPublishWorkspace("primary");
    await flush(2);
    expect(part("publish")).toBeNull();
  });

  test("the first mount starts the first read when nothing has been read", async () => {
    resetProjectShell();
    await draw();
    await flush(4);
    expect(asked()).toContain("gitStatus");
  });
});

// ─── Review changes ──────────────────────────────────────────────────────────

describe("Review changes", () => {
  test("with no project open it says what publishing is for, and clones where it can", async () => {
    let cloned = 0;
    const { setSourceControlDeps } = await import("../src/publish/source-control");
    setSourceControlDeps({
      cloneRepository: () => {
        cloned += 1;
      },
    });
    install({ gitClone: async () => ({ ok: true, root: "/x" }) });
    const { setProjectState } = await import("../src/state");
    setProjectState(null);
    await draw();
    expect(part("empty-message")?.textContent).toMatch(/^Open a project to publish it\./);
    part("clone")!.click();
    expect(cloned).toBe(1);
    setSourceControlDeps({});
  });

  test("lists each change by what the site calls it, its controls named after it", async () => {
    await drawReview();
    expect(parts("change-label").map((label) => label.textContent)).toEqual(["Home", "About"]);
    expect(parts("change-kind").map((kind) => kind.textContent)).toEqual([
      "Page · /",
      "Page · /about",
    ]);
    expect(parts("change-tag").map((tag) => tag.textContent)).toContain("EDIT");
    expect(part("included")?.textContent).toBe("1 of 2 included");
    const include = host.querySelector<HTMLElement>(
      '[part="include"][data-path="pages/index.json"]',
    );
    expect(
      include?.getAttribute("label") ?? include?.querySelector("input")?.getAttribute("aria-label"),
    ).toBe("Include Home in this publish");
    expect(part("sync-label")?.textContent).toBe("1 ahead, 2 behind");
  });
  test("a checkbox includes or leaves out its file, and Include all takes every one", async () => {
    await drawReview();
    const box = host.querySelector<HTMLInputElement>(
      '[part="include"][data-path="pages/about.json"] input',
    )!;
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    await flush(2);
    // The last one: the first is Review changes including what it had not shown before.
    expect(calls.findLast(([name]) => name === "gitStage")).toEqual([
      "gitStage",
      ["pages/about.json"],
    ]);
    const all = host.querySelector<HTMLInputElement>('[part="include-all"] input')!;
    all.checked = false;
    all.dispatchEvent(new Event("change", { bubbles: true }));
    await flush(2);
    expect(calls.find(([name]) => name === "gitUnstage")).toEqual([
      "gitUnstage",
      ["pages/index.json"],
    ]);
  });

  /* Back from a view (`workspace/workspace-back.ts`) asks for this: the keyboard lands on the change
     the centre shows rather than on the page body. */
  test("focusPublishHome gives the keyboard to the change the centre shows", async () => {
    await drawReview();
    const shown = host.querySelector<HTMLElement>('[part="change-pick"][aria-current="true"]');
    expect(shown?.dataset.path).toBe("pages/index.json");
    document.body.focus();
    pw.focusPublishHome("primary");
    expect(document.activeElement).toBe(shown);
    // A pane with no list standing gives nothing, rather than throwing.
    pw.focusPublishHome("secondary");
  });

  test("picking a change shows it in the centre; Discard asks and discards", async () => {
    await drawReview();
    expect(part("change-title")?.textContent).toBe("Home");
    host.querySelector<HTMLElement>('[part="change-pick"][data-path="pages/about.json"]')!.click();
    await flush(4);
    expect(shell.publish.selected).toBe("pages/about.json");
    expect(part("change-title")?.textContent).toBe("About");
    expect(part("change-url")?.textContent).toBe("/about");
    // Untracked, so new: what publishing does is put it live.
    expect(part("change-summary")?.textContent).toBe("A new page. It goes live at /about.");
    host.querySelector<HTMLElement>('[part="discard"][data-path="pages/index.json"]')!.click();
    await flush(4);
    expect(calls.find(([name]) => name === "gitDiscard")).toEqual([
      "gitDiscard",
      ["pages/index.json"],
    ]);
  });
  test("Discard draws a glyph, not a blank square", async () => {
    await drawReview();
    const glyph = host.querySelector('[part="discard"] jx-icon path');
    expect(glyph?.getAttribute("d")).toBeTruthy();
  });

  test("the sync verbs run from the bar, Push as its record", async () => {
    await drawReview();
    expect(part("incoming-text")?.textContent).toBe("2 new updates are ready to pull");
    expect(part("fetch")).toBeNull();
    for (const name of ["refresh", "pull", "push"]) {
      part(name)!.click();
      await flush(2);
    }
    expect(asked()).toEqual(expect.arrayContaining(["gitStatus", "gitFetch"]));
    expect(ran.map((entry) => entry.id)).toEqual(["git.push"]);
  });

  test("with nothing to pull there is no callout and no Pull button", async () => {
    current = repo(FILES, { behind: 0 });
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await drawReview();
    expect(part("incoming")).toBeNull();
    expect(part("pull")).toBeNull();
  });

  test("with no remote, Create GitHub repository runs its record", async () => {
    current = repo(FILES, { remotes: [] });
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await drawReview();
    part("create-repository")!.click();
    expect(ran.map((entry) => entry.id)).toEqual(["git.createGithubRepository"]);
  });

  test("a click that reaches the refused record files the refusal under Publish and creates nothing", async () => {
    current = { ...repo([]), isRepo: false };
    // The real records, no stand-ins: the gate is the record's own.
    const reg = createCommandRegistry({
      getContext: () =>
        makeContext({
          git: { hasRemote: false },
          project: { isRepo: Boolean(shell.git.status?.isRepo), open: true },
        }),
    });
    reg.registerAll(sourceControlCommands());
    setActiveRegistry(reg);
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await draw();
    const create = part("create-repository")!;
    expect(create.querySelector<HTMLElement>('[part="control"]')?.getAttribute("title")).toBe(
      "Create GitHub Repository — requires a project tracked by git, with no remote yet",
    );
    // The click lands on the host, which fires `onclick` even while the inner control is disabled.
    create.click();
    await flush(2);
    expect(problems.map((record) => [record.source, record.message.includes("requires")])).toEqual([
      ["Publish", true],
    ]);
    expect(asked()).not.toContain("gitAddRemote");
  });

  test("with no registry published, the command-backed controls draw disabled rather than guessing", async () => {
    setActiveRegistry(null);
    await draw();
    const view = pw.publishWorkspaceView("pane.primary/publish");
    expect(view.controls.push).toMatchObject({ disabled: true, label: "", visible: false });
    expect(view.controls.init.disabled).toBe(true);
  });

  test("ahead and behind counts join the labels, never the titles, and a busy repository disables them", async () => {
    current = repo(FILES, { remotes: ["origin"] });
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    const view = pw.publishWorkspaceView("pane.primary/publish");
    expect(view.controls.push.label).toBe("Run git.push (1 ahead)");
    expect(view.controls.pull.label).toBe("Pull Updates (2 behind)");
    expect(view.controls.pull.title).toBe("Pull Updates");
    shell.git.loading = true;
    expect(pw.publishWorkspaceView("pane.primary/publish").controls.refresh.disabled).toBe(true);
    shell.git.loading = false;
  });

  test("the destination card is stamped as its own region; Send for review is refused here", async () => {
    await drawReview();
    const destination = host.querySelector<HTMLElement>(
      '[data-jx-region="pane.primary/publish/commit"]',
    );
    expect(destination?.getAttribute("part")).toBe("destination");
    const review = host.querySelector<HTMLElement>(
      '[part="destination-card"][data-destination="review"]',
    );
    review!.click();
    await flush(4);
    expect(shell.publish.destination).toBe("review");
    expect(part("refusal")?.textContent).toMatch(/cannot open a pull request/);
    // The button never names a destination this host refuses.
    expect(part("publish-button")?.dataset.destination).toBe("live");
  });

  test("the summary is the commit message, and Publish commits and pushes", async () => {
    await drawReview();
    expect(part("blocker")?.textContent).toBe("Write a summary of the change first.");
    const field = host.querySelector<HTMLTextAreaElement>('[part="summary"] textarea')!;
    setValue(field, "Fix the header");
    await flush(4);
    expect(shell.git.commitMessage).toBe("Fix the header");
    expect(part("blocker")).toBeNull();
    expect(part("publish-button")?.textContent.trim()).toBe("Commit and push");
    part("publish-button")!.click();
    await flush(6);
    expect(asked()).toEqual(expect.arrayContaining(["gitCommit", "gitPush"]));
  });

  test("the checks name the next deploy step and run its command", async () => {
    await drawReview();
    const deploy = host.querySelector<HTMLElement>('[part="check"][data-check="deploy"]')!;
    // One commit is not on the remote yet, so the next link of the chain is the push.
    expect(deploy.dataset.state).toBe("todo");
    expect(deploy.querySelector('[part="check-text"]')?.textContent).toMatch(/^Push to a remote: /);
    // The state is a kit icon named in words, never a text glyph.
    const icon = deploy.querySelector<HTMLElement & { name: string; label: string }>(
      '[part="check-icon"]',
    )!;
    expect(icon.tagName.toLowerCase()).toBe("jx-icon");
    expect(icon.name).toBe("warning-circle");
    expect(icon.label).toBe("To do");
    expect(icon.textContent.trim()).toBe("");
    deploy.querySelector<HTMLElement>('[part="check-action"]')!.click();
    await flush(2);
    expect(ran.map((entry) => entry.id)).toEqual(["git.push"]);
  });

  test("a build check is offered where the host can build, and runs", async () => {
    install({ buildSite: async () => ({ errors: [], files: 1, routes: 3 }) });
    await drawReview();
    host
      .querySelector<HTMLElement>('[part="check"][data-check="build"] [part="check-action"]')!
      .click();
    await flush(6);
    expect(
      host.querySelector('[part="check"][data-check="build"] [part="check-text"]')?.textContent,
    ).toBe("Site builds: 3 page(s).");
  });

  test("every check state has a kit icon and a state in words", async () => {
    const { checkStateMark } = await import("../src/publish/publish-workspace");
    const { iconPath } = await import("@jxsuite/ui/icons");
    for (const state of ["done", "failed", "running", "todo", "unknown"] as const) {
      const mark = checkStateMark(state);
      expect(iconPath(mark.icon, "regular")).not.toBe("");
      expect(mark.label).not.toBe("");
    }
    expect(checkStateMark("done")).toEqual({ icon: "check", label: "Passed" });
    // SAFETY: a state outside the union, as a stale record could carry, to prove the fallback.
    expect(checkStateMark("bogus" as "done")).toEqual({
      icon: "question",
      label: "Not checked yet",
    });
  });

  test("the recent commits are read the first time Review changes is shown", async () => {
    await draw();
    await flush(4);
    expect(part("history-message")?.textContent).toBe("First");
  });

  test("the moods: no project, no repository, nothing to publish", async () => {
    current = { ...repo([]), isRepo: false };
    // The real gate is `isRepo`; the stand-in refuses the same way, with a reason to print.
    registry(["git.createGithubRepository"]);
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await draw();
    // Initialize is the way forward. Create GitHub Repository stands beside it from its record,
    // Disabled with the record's reason, so the pair teaches the order: nothing creates a
    // Repository for a project git does not track.
    const create = part("create-repository")!;
    expect(create.textContent).toContain("Run git.createGithubRepository");
    const control = create.querySelector<HTMLElement>('[part="control"]')!;
    expect(control.hasAttribute("disabled")).toBe(true);
    expect(control.getAttribute("title")).toBe(
      "Run git.createGithubRepository — requires a reason",
    );
    part("init")!.click();
    await flush(2);
    expect(ran.map((entry) => entry.id)).toEqual(["git.init"]);
    pw.detachPublishWorkspace("primary");

    current = repo([]);
    await refreshGitStatus();
    await draw();
    expect(part("empty-message")?.textContent).toMatch(/^Nothing to publish\./);
    expect(part("headline")?.textContent).toBe("On main · nothing to publish");
  });

  test("while a git operation runs, the no-repository action is disabled and says why", async () => {
    current = { ...repo([]), isRepo: false };
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await draw();
    // Idle, the hint is the record's own tooltip; only a running operation replaces it.
    expect(hintOf(part("init"))).not.toBe("Wait for the current git operation to finish.");
    shell.git.loading = true;
    await flush(2);
    expect(part("init")?.querySelector("button")?.disabled).toBe(true);
    expect(hintOf(part("init"))).toBe("Wait for the current git operation to finish.");
    shell.git.loading = false;
  });

  test("the control that started a git operation spins and is off; the publish button says what it waits for", async () => {
    current = repo(FILES, { remotes: ["origin"] });
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    install({ gitPush: () => held });
    registry();
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    // The real record, so the push runs and holds the git flag.
    const reg = createCommandRegistry({
      getContext: () =>
        makeContext({ git: { hasRemote: true }, project: { isRepo: true, open: true } }),
    });
    reg.registerAll(sourceControlCommands());
    setActiveRegistry(reg);
    await drawReview();
    const push = () => host.querySelector<HTMLElement>('[part="push"]')!;
    push().click();
    await flush(4);
    const control = () => push().querySelector<HTMLButtonElement>("button")!;
    expect(control().getAttribute("aria-busy")).toBe("true");
    expect(control().disabled).toBe(true);
    expect(hintOf(push())).toBe("Wait for the current git operation to finish.");
    expect(part("publish-button")?.querySelector("button")?.disabled).toBe(true);
    expect(hintOf(part("publish-button"))).toBe("Wait for the current git operation to finish.");
    release();
    await flush(6);
    expect(control().getAttribute("aria-busy")).toBeNull();
  });

  test("each control started while another is running spins until its own work settles", async () => {
    const releases = new Map<string, () => void>();
    const reg = createCommandRegistry({
      getContext: () =>
        makeContext({ git: { hasRemote: true }, project: { isRepo: true, open: true } }),
    });
    for (const id of ["git.push", "git.refresh"]) {
      reg.register({
        category: "Publish",
        id,
        level: "project",
        // Held, and leaves the git flag alone, so the other control stays enabled.
        run: () =>
          new Promise<void>((resolve) => {
            releases.set(id, resolve);
          }),
        title: `Run ${id}`,
      });
    }
    setActiveRegistry(reg);
    await drawReview();
    const busy = (name: string) => part(name)!.querySelector("button")!.getAttribute("aria-busy");

    part("push")!.click();
    await flush(4);
    part("refresh")!.click();
    await flush(4);
    expect(busy("push")).toBe("true");
    expect(busy("refresh")).toBe("true");

    releases.get("git.push")!();
    await flush(6);
    expect(busy("push")).toBeNull();
    expect(busy("refresh")).toBe("true");

    releases.get("git.refresh")!();
    await flush(6);
    expect(busy("refresh")).toBeNull();
  });

  test("a new file's discard button says why it is off", async () => {
    current = repo([{ path: "pages/new.json", staged: true, status: "U" }]);
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await drawReview();
    const discard = host.querySelector<HTMLElement>('[part="discard"]')!;
    expect(discard.querySelector("button")?.disabled).toBe(true);
    expect(hintOf(discard)).toBe("A new file has no saved version to go back to");
  });

  test.each([
    [
      "a renamed file",
      [{ path: "pages/moved.json", staged: true, status: "R" }],
      "A renamed or copied file has no saved version to go back to",
    ],
    [
      "a deleted file a new folder replaced",
      [
        { path: "pages/about", staged: true, status: "D" },
        { path: "pages/about/index.json", staged: false, status: "U" },
      ],
      "Restoring this would delete the new file in its place",
    ],
  ])("the discard button on %s says why it is off", async (_name, files, reason) => {
    current = repo(files);
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await drawReview();
    const discard = host.querySelector<HTMLElement>('[part="discard"]')!;
    expect(discard.querySelector("button")?.disabled).toBe(true);
    expect(hintOf(discard)).toBe(reason);
  });

  test("an error is the workspace's one failure line, on the home and beside the comparison", async () => {
    await draw();
    shell.git.error = "index.lock exists";
    await flush(2);
    expect(part("failure")?.textContent).toBe("index.lock exists");
    pw.detachPublishWorkspace("primary");
    await drawReview();
    // Drawn after the list's first include, which clears the error a verb before it left.
    shell.git.error = "index.lock exists";
    await flush(2);
    expect(part("failure")?.textContent).toBe("index.lock exists");
  });
});

// ─── Deploys ─────────────────────────────────────────────────────────────────

describe("Deploys", () => {
  test("with no host that can reach Cloudflare, it says so and lists nothing", async () => {
    shell.publish.tab = "deploys";
    await draw();
    expect(part("deploys")).not.toBeNull();
    expect(part("live-none")?.textContent).toMatch(/^No host is connected\./);
    expect(
      host.querySelector('[part="deploy-history"] [part="empty-message"]')?.textContent,
    ).toMatch(/cannot reach the Cloudflare API/);
  });

  test("lists every deployment, the previews apart, and opens one outside Studio", async () => {
    const urls: string[] = [];
    setPreviewNavigateHandler((url) => {
      urls.push(url);
    });
    install({
      cfApi: async () => [
        {
          created_on: "2026-01-01T00:00:00Z",
          deployment_trigger: { metadata: { branch: "studio/pricing" } },
          environment: "preview",
          id: "d2",
          latest_stage: { name: "deploy", status: "success" },
          url: "https://d2.my-site.pages.dev",
        },
        {
          created_on: "2026-01-01T00:00:00Z",
          environment: "production",
          id: "d1",
          latest_stage: { name: "deploy", status: "success" },
          url: "https://d1.my-site.pages.dev",
        },
      ],
    });
    resetStudioState({ name: "Demo", projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    shell.publish.tab = "deploys";
    await draw();
    await flush(6);
    expect(part("live-url")?.textContent).toBe("https://my-site.pages.dev");
    expect(part("live-summary")?.textContent).toMatch(/· deploy: success$/);
    expect(parts("deployment-label").map((label) => label.textContent)).toEqual([
      "studio/pricing",
      "Production",
      "studio/pricing",
    ]);
    part("open-deployment")!.click();
    part("visit")!.click();
    expect(urls).toEqual(["https://d2.my-site.pages.dev", "https://my-site.pages.dev"]);
    host.querySelector<HTMLElement>('[part="command"][data-command="publish.deploy"]')!.click();
    expect(ran.map((entry) => entry.id)).toEqual(["publish.deploy"]);
  });

  test("a host that does not answer is said in words, and Refresh asks again", async () => {
    let asks = 0;
    install({
      cfApi: async () => {
        asks += 1;
        throw new Error("401");
      },
    });
    resetStudioState({ name: "Demo", projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    shell.publish.tab = "deploys";
    await draw();
    await flush(6);
    expect(host.querySelector('[part="deploy-history"] [part="empty-message"]')?.textContent).toBe(
      "The host did not answer: 401",
    );
    part("reload-deploys")!.click();
    await flush(4);
    expect(asks).toBe(2);
  });

  test("a deploy in progress shows its steps", async () => {
    beginActivity({
      source: "Publish",
      steps: ["Push to the remote", "Ask Cloudflare for the deployment"],
      title: "Deploy",
    }).step("Push to the remote");
    shell.publish.tab = "deploys";
    await draw();
    expect(part("activity-title")?.textContent).toBe("Deploy");
    expect(parts("activity-step").map((step) => step.dataset.state)).toEqual([
      "running",
      "pending",
    ]);
  });
});

// ─── Branches ────────────────────────────────────────────────────────────────

describe("Branches", () => {
  test("lists the branches, the current one with its sync, and switches another", async () => {
    shell.publish.tab = "branches";
    await draw();
    expect(parts("branch-name").map((name) => name.textContent)).toEqual(["main", "feature"]);
    expect(part("branch-sync")?.textContent).toBe("1 ahead, 2 behind");
    host.querySelector<HTMLElement>('[part="switch"][data-branch="feature"]')!.click();
    await flush(4);
    expect(calls.find(([name]) => name === "gitCheckout")).toEqual(["gitCheckout", "feature"]);
  });

  test("builds the list when the tab is first opened, and keeps its rows for the next visit", async () => {
    await draw();
    expect(part("branches")).toBeNull();

    shell.publish.tab = "branches";
    await flush(4);
    const rows = parts("branch");
    expect(rows).toHaveLength(2);
    expect(getComputedStyle(part("branches")!).display).toBe("flex");

    shell.publish.tab = "hosting";
    await flush(4);
    expect(getComputedStyle(part("branches")!).display).toBe("none");
    // A branch made while another tab is open is there on return.
    shell.git.branches = { branches: ["main", "feature", "later"], current: "main" };
    await flush(4);

    shell.publish.tab = "branches";
    await flush(4);
    expect(getComputedStyle(part("branches")!).display).toBe("flex");
    expect(parts("branch-name").map((name) => name.textContent)).toEqual([
      "main",
      "feature",
      "later",
    ]);
    expect(parts("branch")[0]).toBe(rows[0]);
    expect(parts("branch")[1]).toBe(rows[1]);
  });

  test("New branch asks for a name; on the cloud a switch says it reloads", async () => {
    install({ gitHosted: true });
    shell.publish.tab = "branches";
    await draw();
    expect(part("branch-note")?.textContent).toMatch(/reloads Studio/);
    expect(part("switch")?.textContent.trim()).toBe("Switch and reload");
    promptAnswer = "studio/new";
    part("new-branch")!.click();
    await flush(4);
    expect(calls.find(([name]) => name === "gitCreateBranch")).toEqual([
      "gitCreateBranch",
      "studio/new",
    ]);
  });
});

// ─── Hosting ─────────────────────────────────────────────────────────────────

describe("Hosting", () => {
  test("says where the project is saved and hosted, with each source command as a button", async () => {
    shell.publish.tab = "hosting";
    await draw();
    expect(part("hosting")).not.toBeNull();
    expect(parts("hosting-summary")[0]?.textContent).toBe(
      "Saved in git and pushed to origin, on main.",
    );
    expect(part("host-name")?.textContent).toBe("Another host");
    const commands = parts("command").map((button) => button.dataset.command);
    // No host is connected, so the dashboard of one is not offered: only connecting one is.
    expect(commands).toEqual(["git.push", "git.signInToGithub", "publish.setUp"]);
    host.querySelector<HTMLElement>('[part="command"][data-command="publish.setUp"]')!.click();
    expect(ran.at(-1)?.id).toBe("publish.setUp");
  });

  test("with no host, Deploys and Hosting agree: connect one, and nothing deploys", async () => {
    install({ cfApi: async () => [] });
    shell.publish.tab = "deploys";
    await draw();
    expect(parts("command").map((button) => button.dataset.command)).toEqual(["publish.setUp"]);
    pw.detachPublishWorkspace("primary");
    resetStudioState({ name: "Demo", projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    await draw();
    expect(parts("command").map((button) => button.dataset.command)).toEqual([
      "publish.deploy",
      "publish.openDashboard",
    ]);
    pw.detachPublishWorkspace("primary");
    shell.publish.tab = "hosting";
    await draw();
    expect(parts("command").map((button) => button.dataset.command)).toContain(
      "publish.openDashboard",
    );
  });

  test("the configured Production URL is the site's address before a host is connected", async () => {
    resetStudioState({
      name: "Demo",
      projectConfig: { name: "Demo", url: "https://example.com" },
    });
    shell.publish.tab = "hosting";
    await draw();
    const address = host.querySelector('[part="address"]')!;
    expect(address.querySelector('[part="live-url"]')?.textContent).toBe("https://example.com");
    expect(address.querySelector('[part="hosting-summary"]')?.textContent).toMatch(
      /^The Production URL in Project Settings › Overview\. No host is connected yet/,
    );
    pw.detachPublishWorkspace("primary");
    shell.publish.tab = "deploys";
    await draw();
    expect(part("live-url")?.textContent).toBe("https://example.com");
    expect(part("live-summary")?.textContent).toMatch(/^No host is connected/);
  });

  test("with neither a host nor a Production URL, Your address says how to get one", async () => {
    shell.publish.tab = "hosting";
    await draw();
    const address = host.querySelector('[part="address"]')!;
    expect(address.querySelector('[part="live-url"]')).toBeNull();
    expect(address.querySelector('[part="hosting-summary"]')?.textContent).toMatch(
      /^Your site gets an address when a host is connected/,
    );
  });

  test("a connected host that has reported no address says so", async () => {
    install({ cfApi: async () => [] });
    resetStudioState({
      name: "Demo",
      projectConfig: { build: { deploy: { ...DEPLOY, productionUrl: "" } }, name: "Demo" },
    });
    shell.publish.tab = "hosting";
    await draw();
    expect(host.querySelector('[part="address"] [part="hosting-summary"]')?.textContent).toMatch(
      /^Cloudflare has not reported an address yet/,
    );
  });

  test("the build adapter is the Deploy section, mounted into its island", async () => {
    shell.publish.tab = "hosting";
    await draw();
    await flush(4);
    expect(host.querySelector('[part="adapter-island"] [part="adapter"]')).not.toBeNull();
  });

  test("a refused command is drawn disabled with its reason", async () => {
    registry(["publish.setUp"]);
    shell.publish.tab = "hosting";
    await draw();
    const setUp = host.querySelector<HTMLElement>('[part="command"][data-command="publish.setUp"]');
    expect(setUp?.getAttribute("title")).toBe("Run publish.setUp: requires a reason");
  });

  test("the host block says which host this is before one is connected", async () => {
    install({ cfApi: async () => [], cfConnect: async () => null });
    shell.publish.tab = "hosting";
    await draw();
    expect(part("host-name")?.textContent).toBe("Jx Cloud, on Cloudflare");
    pw.detachPublishWorkspace("primary");
    install({ cfApi: async () => [] });
    await draw();
    expect(part("host-name")?.textContent).toBe("Your Cloudflare account");
    expect(part("hosting-summary")).not.toBeNull();
  });

  test("Review changes says where a publish goes, beside the choice of destination", async () => {
    install({ cfApi: async () => [], cfConnect: async () => null });
    await drawReview();
    expect(part("host-card-name")?.textContent).toBe("Jx Cloud, on Cloudflare");
    expect(part("host-card-text")?.textContent).toContain("every publish builds and deploys");
  });

  test("Deploys with a reachable host and no provider says to connect one", async () => {
    install({ cfApi: async () => [] });
    shell.publish.tab = "deploys";
    await draw();
    expect(host.querySelector('[part="deploy-history"] [part="empty-message"]')?.textContent).toBe(
      "Connect a host under Hosting, and every deployment it makes is listed here.",
    );
  });

  test("Hosting is three numbered steps, each saying whether it is done", async () => {
    shell.publish.tab = "hosting";
    current = repo(FILES, { remotes: [] });
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await draw();
    expect(part("setup-title")?.textContent).toBe("Set up publishing");
    expect(parts("step-number").map((n) => n.textContent)).toEqual(["1", "2", "3"]);
    // No remote, no host, and no address yet: nothing is done.
    expect(parts("step-state").map((mark) => mark.dataset.state)).toEqual(["todo", "todo", "todo"]);
    pw.detachPublishWorkspace("primary");
    current = repo(FILES);
    const { projectState } = await import("../src/state");
    projectState!.projectConfig!.url = "https://example.com";
    await refreshGitStatus();
    await draw();
    expect(parts("step-state").map((mark) => mark.textContent)).toEqual(["Done", "To do", "Done"]);
  });

  test("where the project is saved follows the repository's state", async () => {
    shell.publish.tab = "hosting";
    current = repo(FILES, { remotes: [] });
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await draw();
    expect(parts("hosting-summary")[0]?.textContent).toMatch(/^Saved in git on this machine only/);
    expect(parts("command").map((button) => button.dataset.command)).toContain(
      "git.createGithubRepository",
    );
    pw.detachPublishWorkspace("primary");
    install({ gitHosted: true });
    current = repo(FILES);
    await refreshGitStatus();
    await draw();
    expect(parts("hosting-summary")[0]?.textContent).toMatch(/^Saved on GitHub \(origin\)/);
    pw.detachPublishWorkspace("primary");
    current = { ...repo([]), isRepo: false };
    await refreshGitStatus();
    await draw();
    expect(parts("hosting-summary")[0]?.textContent).toMatch(/^Not tracked by git yet/);
    expect(parts("command").map((button) => button.dataset.command)[0]).toBe("git.init");
  });

  test("a connected host names its project and its address, and the checklist follows", async () => {
    install({ cfApi: async () => [] });
    resetStudioState({ name: "Demo", projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    shell.publish.tab = "hosting";
    await draw();
    expect(part("host-name")?.textContent).toBe("Cloudflare Pages: my-site");
    expect(part("live-url")?.textContent).toBe("https://my-site.pages.dev");
    expect(parts("checklist-step").map((step) => step.dataset.step)).toEqual([
      "repo",
      "remote",
      "provider",
      "deployed",
    ]);
  });

  /* The picker is the Deploy section's own surface, mounted into a node of this document, so it
     does not follow this document's state. An adapter changed elsewhere (Raw JSON, the Code view,
     a collaborator) reaches it on the workspace's next projection. */
  test("the build adapter follows project.json when it is changed elsewhere", async () => {
    resetStudioState({
      name: "Demo",
      projectConfig: { build: { adapter: "static" }, name: "Demo" },
    });
    shell.publish.tab = "hosting";
    await draw();
    await flush(4);
    const picker = () =>
      host.querySelector<HTMLElement & { value?: string }>(
        '[part="adapter-island"] [part="adapter"]',
      );
    expect(picker()?.value).toBe("static");
    const { projectState } = await import("../src/state");
    projectState!.projectConfig!.build = { adapter: "bun" };
    shell.git.commitMessage = "anything the projection reads";
    await flush(4);
    expect(picker()?.value).toBe("bun");
  });

  test("Hosting drawn again mounts the adapter afresh, and detaching takes it down", async () => {
    shell.publish.tab = "hosting";
    await draw();
    await flush(4);
    host.querySelector<HTMLElement>('[part="tab"][data-tab="review"]')?.click();
    pw.showPublishTab("review");
    await flush(4);
    pw.showPublishTab("hosting");
    await flush(4);
    expect(host.querySelectorAll('[part="adapter-island"] [part="adapter"]')).toHaveLength(1);
    pw.detachPublishWorkspace("primary");
    expect(host.querySelector('[part="adapter"]')).toBeNull();
  });
});

// ─── The fixes the review asked for ─────────────────────────────────────────

describe("Review changes includes what it shows for the first time", () => {
  /** A platform whose index really moves, so the status after a stage says what was staged. */
  function staging() {
    install({
      gitStage: logged("gitStage", async (paths: string[]) => {
        current = repo(
          current.files.map((file) =>
            paths.includes(file.path) ? { ...file, staged: true } : file,
          ),
        );
      }),
      gitUnstage: logged("gitUnstage", async (paths: string[]) => {
        current = repo(
          current.files.map((file) =>
            paths.includes(file.path) ? { ...file, staged: false } : file,
          ),
        );
      }),
    });
  }

  test("an untouched change set opens with every change included, as the board draws it", async () => {
    staging();
    await drawReview();
    await flush(6);
    expect(calls.filter(([name]) => name === "gitStage")).toEqual([
      ["gitStage", ["pages/about.json"]],
    ]);
    expect(part("included")?.textContent).toBe("2 of 2 included");
  });

  test("a file the author leaves out stays out; a new change is included", async () => {
    staging();
    await drawReview();
    await flush(6);
    const box = host.querySelector<HTMLInputElement>(
      '[part="include"][data-path="pages/about.json"] input',
    )!;
    box.checked = false;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    await flush(6);
    expect(part("included")?.textContent).toBe("1 of 2 included");
    current = repo([...current.files, { path: "pages/new.json", staged: false, status: "U" }]);
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await flush(6);
    expect(calls.filter(([name]) => name === "gitStage")).toEqual([
      ["gitStage", ["pages/about.json"]],
      ["gitStage", ["pages/new.json"]],
    ]);
    expect(part("included")?.textContent).toBe("2 of 3 included");
  });

  test("on another sub-tab nothing is staged", async () => {
    staging();
    shell.publish.tab = "branches";
    await draw();
    await flush(6);
    expect(asked()).not.toContain("gitStage");
  });
});

describe("the destination cards", () => {
  test("exactly the chosen card is a checked radio, drawn selected", async () => {
    await drawReview();
    const card = (value: string) =>
      host.querySelector<HTMLElement>(`[part="destination-card"][data-destination="${value}"]`)!;
    const radio = (value: string) => card(value).querySelector<HTMLElement>('[role="radio"]');
    expect(radio("live")?.getAttribute("aria-checked")).toBe("true");
    expect(radio("review")?.getAttribute("aria-checked")).toBe("false");
    expect(card("live").dataset.selected).toBe("");
    expect(card("review").dataset.selected).toBeUndefined();
  });
});

describe("Deploys, kept current", () => {
  const ROW = (id: string, createdOn: string, environment = "production", status = "success") => ({
    created_on: createdOn,
    environment,
    id,
    latest_stage: { name: status === "active" ? "build" : "deploy", status },
    url: `https://${id}.my-site.pages.dev`,
  });
  type Row = ReturnType<typeof ROW>;

  test("each deployment says its state in words, with what the host reported as its tooltip", async () => {
    install({
      cfApi: async () => [
        ROW("d5", "2026-01-05T00:00:00Z", "production", "failure"),
        ROW("d4", "2026-01-04T00:00:00Z", "production", "active"),
        ROW("d3", "2026-01-03T00:00:00Z", "production", "canceled"),
        ROW("d2", "2026-01-02T00:00:00Z"),
        ROW("d1", "2026-01-01T00:00:00Z"),
        ROW("p1", "2026-01-01T00:00:00Z", "preview"),
      ],
    });
    resetStudioState({ name: "Demo", projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    shell.publish.tab = "deploys";
    await draw();
    await flush(6);
    const history = [
      ...host.querySelectorAll<HTMLElement>('[part="deploy-history"] [part="deployment-status"]'),
    ];
    expect(history.map((status) => status.textContent)).toEqual([
      "Failed",
      "Building…",
      "Canceled",
      "Live",
      "Replaced",
      "Ready",
    ]);
    expect(history[3]?.getAttribute("title")).toBe("deploy: success");
    expect(history[1]?.getAttribute("title")).toBe("build: active");
  });

  test("an answer that arrives after a project switch is dropped, never observed", async () => {
    let answer: (rows: Row[]) => void = () => {};
    install({
      cfApi: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    resetStudioState({ name: "Demo", projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    const loading = pw.loadDeployments();
    expect(shell.publish.deploys.state).toBe("loading");
    resetProjectShell();
    answer([ROW("old", "2026-01-01T00:00:00Z")]);
    await loading;
    expect([
      shell.publish.deploys.project,
      shell.publish.deploys.rows,
      shell.publish.deploys.state,
    ]).toEqual(["", [], "idle"]);
    const { observedDeployment } = await import("../src/publish/deploy-checklist");
    expect(observedDeployment()).toBeNull();
  });

  test("…and so is one about a Pages project the config no longer names", async () => {
    let answer: (rows: Row[]) => void = () => {};
    install({
      cfApi: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    resetStudioState({ name: "Demo", projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    const loading = pw.loadDeployments();
    const { projectState } = await import("../src/state");
    projectState!.projectConfig!.build = { deploy: { ...DEPLOY, projectName: "other" } };
    answer([ROW("old", "2026-01-01T00:00:00Z")]);
    await loading;
    // Settled, so the next read is not refused as one already in flight.
    expect(shell.publish.deploys.state).toBe("idle");
    expect(shell.publish.deploys.rows).toEqual([]);
  });

  test("…a failure after a switch is dropped the same way", async () => {
    let fail: (error: Error) => void = () => {};
    install({
      cfApi: () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    });
    resetStudioState({ name: "Demo", projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    const loading = pw.loadDeployments();
    resetProjectShell();
    fail(new Error("401"));
    await loading;
    expect(shell.publish.deploys).toMatchObject({ error: "", state: "idle" });
  });

  test("a deploy that finishes after the list was read makes Deploys read it again", async () => {
    let asks = 0;
    install({
      cfApi: async () => {
        asks += 1;
        return asks === 1
          ? [ROW("d1", "2026-01-01T00:00:00Z")]
          : [ROW("d2", "2026-01-02T00:00:00Z"), ROW("d1", "2026-01-01T00:00:00Z")];
      },
    });
    resetStudioState({ name: "Demo", projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    shell.publish.tab = "deploys";
    await draw();
    await flush(6);
    expect(asks).toBe(1);
    const { noteDeployment } = await import("../src/publish/deploy-checklist");
    noteDeployment({
      createdOn: "2026-01-02T00:00:00Z",
      environment: "production",
      id: "d2",
      stage: "deploy",
      status: "success",
      url: "https://d2.my-site.pages.dev",
    });
    await flush(8);
    expect(asks).toBe(2);
    expect(shell.publish.deploys.rows.map((row) => row.id)).toEqual(["d2", "d1"]);
  });

  test("the live line names the newer of the listed and the observed deployment", async () => {
    resetStudioState({ name: "Demo", projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    install({ cfApi: async () => [] });
    shell.publish.deploys.project = "my-site";
    shell.publish.deploys.state = "loaded";
    shell.publish.deploys.rows = [
      {
        createdOn: "2026-01-01T00:00:00Z",
        environment: "production",
        id: "d1",
        stage: "deploy",
        status: "success",
        url: "u1",
      },
    ];
    const { noteDeployment } = await import("../src/publish/deploy-checklist");
    noteDeployment({
      branch: "main",
      createdOn: "2026-01-02T00:00:00Z",
      environment: "production",
      id: "d2",
      stage: "deploy",
      status: "success",
      url: "u2",
    });
    expect(pw.publishWorkspaceView("pane.primary/publish").liveSummary).toMatch(/ from main · /);
    // An observed preview never stands in for the live site while a production row is listed.
    noteDeployment({
      branch: "studio/x",
      createdOn: "2026-01-03T00:00:00Z",
      environment: "preview",
      id: "p1",
      stage: "deploy",
      status: "success",
      url: "u3",
    });
    expect(pw.publishWorkspaceView("pane.primary/publish").liveSummary).not.toMatch(/studio\/x/);
  });
});

describe("Branches, named for a screen reader", () => {
  test("each switch button is named after its branch", async () => {
    shell.publish.tab = "branches";
    await draw();
    const button = host.querySelector<HTMLElement>('[part="switch"][data-branch="feature"]')!;
    expect(
      button.getAttribute("label") ?? button.querySelector("button")?.getAttribute("aria-label"),
    ).toBe("Switch to feature");
  });

  test("…and on the cloud, says it reloads", async () => {
    install({ gitHosted: true });
    shell.publish.tab = "branches";
    await draw();
    const button = host.querySelector<HTMLElement>('[part="switch"][data-branch="feature"]')!;
    expect(
      button.getAttribute("label") ?? button.querySelector("button")?.getAttribute("aria-label"),
    ).toBe("Switch to feature and reload");
  });
});

// ─── Review changes' stage ───────────────────────────────────────────────────

describe("Review changes' stage", () => {
  /** Read the status again, after `current` changed. */
  async function reread(): Promise<void> {
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
  }

  test("the two sides are named for what publishing does to the site", () => {
    expect(pw.reviewSideLabels("M")).toEqual({
      current: "After publishing",
      original: "Last published",
    });
    expect(pw.reviewSideLabels("U").original).toBe("Not published yet");
    expect(pw.reviewSideLabels("A").original).toBe("Not published yet");
    expect(pw.reviewSideLabels("D").current).toBe("Removed by publishing");
  });

  test("an image change is shown as the image; a rename says why it has no comparison", async () => {
    current = repo([
      { path: "public/hero.jpg", staged: true, status: "U" },
      { path: "pages/old.json", staged: true, status: "R" },
      { path: "pages/index.json", staged: true, status: "M" },
    ]);
    await reread();
    shell.publish.selected = "public/hero.jpg";
    await drawReview();
    const image = part("notice-image");
    expect(image?.getAttribute("src")).toContain("hero.jpg");
    expect(image?.getAttribute("alt")).toBe("hero.jpg");
    expect(part("notice-text")?.textContent).toBe(
      "A new file. It is published as it is shown here.",
    );

    shell.publish.selected = "pages/old.json";
    await flush(4);
    expect(part("notice-image")).toBeNull();
    expect(part("notice-text")?.textContent).toMatch(/renamed file/);

    // A change that has a comparison says it is being read until the canvas draws it.
    shell.publish.selected = "pages/index.json";
    await flush(4);
    expect(part("notice-text")?.textContent).toBe("Reading this change…");
  });

  test("a replaced image says it is replaced; a deleted one shows nothing", async () => {
    current = repo([
      { path: "public/hero.jpg", staged: true, status: "M" },
      { path: "public/old.jpg", staged: true, status: "D" },
    ]);
    await reread();
    shell.publish.selected = "public/hero.jpg";
    await drawReview();
    expect(part("notice-text")?.textContent).toBe("This file is replaced by the one shown here.");
    shell.publish.selected = "public/old.jpg";
    await flush(4);
    expect(part("notice-image")).toBeNull();
  });

  test("with no change the heading and the notice are empty", async () => {
    current = repo([]);
    await reread();
    await drawReview();
    expect(part("change-title")?.textContent).toBe("");
    expect(part("notice-text")?.textContent).toBe("");
  });

  test("a region is mounted once per host, replaced in a new one, and detached idempotently", async () => {
    await drawReview();
    const list = host.querySelector<HTMLElement>('[data-stage-part="review-changes"]')!;
    const first = list.firstElementChild;
    // The same host announced again keeps its mount.
    pw.attachReviewRegion("primary", "review-changes", list);
    await flush(2);
    expect(list.firstElementChild).toBe(first);
    // A part the workspace does not draw is ignored.
    pw.attachReviewRegion("primary", "review-nothing", list);
    // A new host takes the region over, and the old one is let go.
    const next = document.createElement("div");
    host.append(next);
    pw.attachReviewRegion("primary", "review-changes", next);
    await flush(4);
    expect(next.querySelector('[part="review-list"]')).not.toBeNull();
    pw.detachReviewRegions("primary");
    pw.detachReviewRegions("primary");
  });

  test("the artboards are a view of the compared file, one at a time", () => {
    const tab = pw.reviewViewTab("pages/about.json");
    expect(tab.documentPath).toBe("pages/about.json");
    expect(pw.reviewViewTab("pages/about.json")).toBe(tab);
    const next = pw.reviewViewTab("pages/index.json");
    expect(next).not.toBe(tab);
    expect(next.documentPath).toBe("pages/index.json");
  });
});

describe("Review changes keeps its centre on a change", () => {
  const modes: string[] = [];
  let home: ReturnType<typeof openWorkspaceHome>;

  beforeEach(() => {
    modes.length = 0;
    install({
      gitShow: logged("gitShow", async ({ path }: { path: string }) => `old ${path}`),
      readFile: logged("readFile", async (path: string) => `new ${path}`),
    });
    shell.workspace = "publish";
    home = openWorkspaceHome("publish");
    pw.startPublishReview({
      setCanvasMode: (tab, mode) => {
        modes.push(mode);
        tab.session.ui.canvasMode = mode;
      },
    });
  });

  test("with changes it compares the first, and the home draws the comparison", async () => {
    await flush(8);
    expect(pw.reviewDrawsStage()).toBe(true);
    expect(home.session.ui.canvasMode).toBe("git-diff");
    expect(shell.publish.selected).toBe("pages/index.json");
    expect(shell.git.diffState).toEqual({
      currentContent: "new pages/index.json",
      filePath: "pages/index.json",
      fileStatus: "M",
      originalContent: "old pages/index.json",
    });
  });

  test("another pick is read, and only the last of two quick picks lands", async () => {
    await flush(8);
    shell.publish.selected = "pages/about.json";
    shell.publish.selected = "pages/index.json";
    shell.publish.selected = "pages/about.json";
    await flush(8);
    expect(shell.git.diffState?.filePath).toBe("pages/about.json");
    // Untracked: there is no committed side to read.
    expect(shell.git.diffState?.originalContent).toBe("");
  });

  test("a change with no comparison clears the one in hand", async () => {
    current = repo([
      { path: "pages/index.json", staged: true, status: "M" },
      { path: "public/hero.jpg", staged: true, status: "U" },
    ]);
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await flush(8);
    expect(shell.git.diffState?.filePath).toBe("pages/index.json");
    shell.publish.selected = "public/hero.jpg";
    await flush(4);
    expect(shell.git.diffState).toBeNull();
  });

  test("a failed read is the workspace's error line", async () => {
    install({
      gitShow: async () => {
        throw new Error("no HEAD");
      },
    });
    shell.git.diffState = null;
    shell.publish.selected = "pages/about.json";
    shell.publish.selected = "pages/index.json";
    await flush(8);
    expect(shell.git.error).toBe("Failed to load the comparison: no HEAD");
  });

  test("another sub-tab, or nothing to publish, gives the home its own surface back", async () => {
    await flush(8);
    shell.publish.tab = "deploys";
    await flush(2);
    expect(home.session.ui.canvasMode).toBe("publish-home");
    shell.publish.tab = "review";
    await flush(2);
    expect(home.session.ui.canvasMode).toBe("git-diff");
    current = repo([]);
    const { refreshGitStatus } = await import("../src/publish/source-control");
    await refreshGitStatus();
    await flush(2);
    expect(home.session.ui.canvasMode).toBe("publish-home");
  });

  test("outside Publish nothing is read", async () => {
    shell.workspace = "design";
    shell.git.diffState = null;
    calls.length = 0;
    shell.publish.selected = "pages/about.json";
    await flush(8);
    expect(calls.map(([name]) => name)).not.toContain("gitShow");
    expect(shell.git.diffState).toBeNull();
  });

  test("with no Publish home open there is nothing to switch", async () => {
    closeAllTabs();
    shell.publish.tab = "deploys";
    await flush(2);
    expect(modes.at(-1)).toBe("git-diff");
  });
});

describe("the Publish tabs from the keyboard", () => {
  test("leaving Review changes, whose header goes with it, leaves the keyboard on the new tab", async () => {
    shell.publish.tab = "review";
    await drawReview();
    const review = host.querySelector<HTMLElement>('[part="tab"][data-tab="review"]')!;
    review.focus();
    const strip = review.closest("jx-tabs")!;
    strip.dispatchEvent(new CustomEvent("change", { bubbles: true, detail: "deploys" }));
    // The canvas swaps the stage regions for the pane's own stage.
    host.remove();
    await draw();
    await new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 10));
    });
    expect(document.activeElement).toBe(host.querySelector('[part="tab"][data-tab="deploys"]'));
  });
});

describe("the Branches tab from the keyboard", () => {
  test("a switch that takes its own button away leaves the keyboard on the Branches tab", async () => {
    shell.publish.tab = "branches";
    await draw();
    await flush(6);
    const button = host.querySelector<HTMLElement>('[part="switch"] button')!;
    button.focus();
    button.click();
    // A browser drops focus from a control that is disabled or removed; happy-dom does not.
    button.blur();
    await flush(12);
    await new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 10));
    });
    expect(document.activeElement).toBe(host.querySelector('[part="tab"][data-tab="branches"]'));
  });
});

describe("a verb run from the Publish keyboard", () => {
  const frame = () =>
    new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 10));
    });

  async function switchButton(): Promise<HTMLElement> {
    shell.publish.tab = "branches";
    await draw();
    await flush(6);
    return host.querySelector<HTMLElement>('[part="switch"] button')!;
  }

  test("a commit puts the keyboard back on the Review changes tab", async () => {
    shell.publish.tab = "review";
    shell.git.commitMessage = "from the keyboard";
    await drawReview();
    await flush(6);
    const commit = host.querySelector<HTMLElement>('[part="publish-button"] button')!;
    commit.focus();
    commit.click();
    // A browser drops focus from a control that is disabled or removed; happy-dom does not.
    commit.blur();
    await flush(20);
    await frame();
    expect(asked()).toContain("gitCommit");
    expect(document.activeElement).toBe(host.querySelector('[part="tab"][data-tab="review"]'));
  });

  test("a reader who pressed the pointer elsewhere is not pulled back", async () => {
    const button = await switchButton();
    button.focus();
    button.click();
    button.blur();
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await flush(12);
    await frame();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("a reader who moves on by keyboard", () => {
  test("focus landing outside Publish ends the claim on the keyboard", async () => {
    shell.publish.tab = "branches";
    await draw();
    await flush(6);
    const button = host.querySelector<HTMLElement>('[part="switch"] button')!;
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    button.focus();
    button.click();
    elsewhere.focus();
    elsewhere.remove();
    await flush(12);
    await new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 10));
    });
    expect(document.activeElement).toBe(document.body);
  });
});
