/**
 * Publishing a change set, `src/publish/publish-changes.ts`: the destinations a host allows, the
 * words each control shows, the checks, and the one operation both Review changes and the quick
 * publish dialog run (studio.md §22.8).
 *
 * Every host shape is a platform member, never an assumption: `createPullRequest` decides whether
 * Send for review can run, `gitHosted` decides what a commit and a branch mean, `cfApi` and
 * `build.deploy` decide whether Publish live deploys, and `buildSite` decides whether there is a
 * build check at all.
 */
import "./with-dom.js";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { notifyModule } from "./notify-mock";
import type { NotifyCall } from "./notify-mock";
import type { PromptDialogOptions } from "../src/ui/layers";
import type { GitStatusResult, SiteBuildResult, StudioPlatform } from "../src/types";

let promptAnswer: string | null = null;
const prompts: { headline: string; opts: PromptDialogOptions }[] = [];
// Every other export stays real: modules this one loads draw through the layers too.
const realLayers = await import("../src/ui/layers.js");
void mock.module("../src/ui/layers.js", () => ({
  ...realLayers,
  showPromptDialog: async (headline: string, opts: PromptDialogOptions) => {
    prompts.push({ headline, opts });
    return promptAnswer;
  },
}));

let deploys = 0;
let deployResult = true;
let onDeploy: () => Promise<void> | void = () => {};
void mock.module("../src/publish/publish-commands.js", () => ({
  runDeploy: async () => {
    deploys += 1;
    await onDeploy();
    return deployResult;
  },
}));

const notes: NotifyCall[] = [];
const cleared: string[] = [];
void mock.module("../src/services/notify.js", () => ({
  ...notifyModule((call) => notes.push(call)),
  clearProblems: (match: (record: { key: string }) => boolean) =>
    cleared.push(...["publish.push:/p", "publish.push:/other"].filter((key) => match({ key }))),
}));

const { installMockPlatform, resetStudioState } = await import("./harness");
const { resetProjectShell, shell } = await import("../src/shell.js");
const { setProjectState } = await import("../src/state.js");
const pc = await import("../src/publish/publish-changes.js");
const { includeNewChanges, refreshGitStatus, unshownUnstagedChanges } =
  await import("../src/publish/source-control.js");
const { createMockCollabHub, HELLO_DOC, waitForCollab } = await import("./collab-mock");
const { closeAllTabs, openTab } = await import("../src/workspace/workspace.js");
const { resetCollabForTests } = await import("../src/collab/collab-session.js");
const { collabState } = await import("../src/collab/collab-state.js");

const DEPLOY = {
  accountId: "a".repeat(32),
  productionUrl: "https://my-site.pages.dev",
  projectName: "my-site",
  provider: "cloudflare-pages" as const,
};

function status(files: GitStatusResult["files"], extra: Partial<GitStatusResult> = {}) {
  shell.git.status = {
    ahead: 0,
    behind: 0,
    branch: "main",
    files,
    isRepo: true,
    remotes: ["origin"],
    ...extra,
  };
  shell.git.branches = { branches: ["main"], current: "main" };
}

let calls: unknown[][] = [];

/** The platform, with every verb this module calls recorded in order. */
function install(overrides: Partial<StudioPlatform> = {}) {
  const installed = installMockPlatform({
    gitBranches: async () => ({ branches: ["main"], current: "main" }),
    gitStatus: async () => shell.git.status ?? { ...emptyStatus(), isRepo: true },
    ...overrides,
  });
  ({ calls } = installed.state);
  return installed;
}

function emptyStatus(): GitStatusResult {
  return { ahead: 0, behind: 0, branch: "main", files: [], isRepo: false, remotes: [] };
}

const asked = () => calls.map(([name]) => name);

beforeEach(() => {
  resetProjectShell();
  resetStudioState({ name: "Demo", projectConfig: { name: "Demo" }, projectRoot: "/p" });
  install();
  deploys = 0;
  deployResult = true;
  onDeploy = () => {};
  notes.length = 0;
  cleared.length = 0;
  promptAnswer = null;
  prompts.length = 0;
});

describe("the review branch", () => {
  test("is studio/ and the summary as a slug, cut short, never empty", () => {
    expect(pc.reviewBranchName("Add a pricing page!")).toBe("studio/add-a-pricing-page");
    expect(pc.reviewBranchName("  --  ")).toBe("studio/changes");
    expect(pc.reviewBranchName("x".repeat(80)).length).toBeLessThanOrEqual("studio/".length + 48);
    expect(pc.reviewBranchName("a  -  b")).toBe("studio/a-b");
  });
});

describe("destinations", () => {
  test("Publish live says where the commit lands, for every host shape", () => {
    status([]);
    expect(pc.destinationChoices("live")[0]?.note).toBe("Commits to main and pushes it to origin.");
    status([], { remotes: [] });
    expect(pc.destinationChoices("live")[0]?.note).toBe(
      "Commits to main. This repository has no remote, so nothing leaves this machine.",
    );
    install({ gitHosted: true });
    expect(pc.destinationChoices("live")[0]?.note).toBe("Commits to main on GitHub.");
    install({ cfApi: async () => null });
    status([]);
    resetStudioState({ projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    expect(pc.destinationChoices("live")[0]?.note).toBe(
      "Commits to main and deploys to https://my-site.pages.dev.",
    );
    expect(pc.deployReady()).toBe(true);
  });

  test("Send for review is refused, with the reason, on a host that cannot open a pull request", () => {
    status([]);
    const [, review] = pc.destinationChoices("review");
    expect(review?.disabled).toBe(true);
    expect(review?.reason).toMatch(/^This host cannot open a pull request yet\./);
    // The chosen destination falls back to the one that can run, so the button never names it.
    expect(pc.effectiveDestination("review")).toBe("live");
    expect(pc.effectiveDestination("live")).toBe("live");
  });

  test("…needs a remote on an ordinary working tree, and says what it does where it can run", () => {
    install({ createPullRequest: async () => ({ number: 1, url: "u" }) });
    status([], { remotes: [] });
    expect(pc.reviewRefusal()).toMatch(/needs a remote/);
    status([]);
    expect(pc.reviewRefusal()).toBe("");
    expect(pc.destinationChoices("review")[1]).toMatchObject({
      checked: "true",
      disabled: false,
      note: "Saves to a new studio/ branch, pushes it and opens a pull request into main.",
    });
    expect(pc.effectiveDestination("review")).toBe("review");
  });

  test("once a summary is written, the review note names the branch it will create", () => {
    install({ createPullRequest: async () => ({ number: 1, url: "u" }) });
    status([]);
    shell.git.commitMessage = "Pricing page";
    expect(pc.destinationChoices("review")[1]?.note).toBe(
      "Saves to studio/pricing-page, pushes it and opens a pull request into main.",
    );
  });

  /* `jx-action-button`'s `checked` is the radio segment's "true"/"false"; a boolean draws neither
     the selection nor the radio role, so exactly one card carries "true". */
  test("the chosen destination is the one card checked, as the string the kit reads", () => {
    expect(pc.destinationChoices("live").map((choice) => choice.checked)).toEqual([
      "true",
      "false",
    ]);
    expect(pc.destinationChoices("review").map((choice) => choice.checked)).toEqual([
      "false",
      "true",
    ]);
  });

  test("where a branch is a session, review opens the pull request from the current branch", () => {
    install({ createPullRequest: async () => ({ number: 1, url: "u" }), gitHosted: true });
    status([], { remotes: [] });
    shell.git.branches = {
      branches: ["main", "pricing"],
      current: "pricing",
      defaultBranch: "main",
    };
    expect(pc.reviewRefusal()).toBe("");
    expect(pc.destinationChoices("review")[1]?.note).toBe(
      "Commits to pricing and opens a pull request from it into main.",
    );
  });

  /* A commit on that host lands on GitHub as it is made. On the default branch, review would be a
     live publish followed by a pull request into itself, so it is refused, and so is a host that
     never said which branch is the default. */
  test("where a branch is a session, review is refused on the default branch", () => {
    install({ createPullRequest: async () => ({ number: 1, url: "u" }), gitHosted: true });
    status([]);
    shell.git.branches = { branches: ["main"], current: "main", defaultBranch: "main" };
    expect(pc.reviewRefusal()).toBe(
      "Every commit to main on this host is live. Create a branch under Branches and send it " +
        "for review from there.",
    );
    expect(pc.destinationChoices("review")[1]).toMatchObject({ disabled: true });
    expect(pc.effectiveDestination("review")).toBe("live");
    shell.git.branches = { branches: ["main", "pricing"], current: "pricing" };
    expect(pc.reviewRefusal()).toMatch(/^Every commit to the default branch on this host is live/);
    expect(pc.destinationChoices("review")[1]?.note).toBe(
      "Commits to pricing and opens a pull request from it into the default branch.",
    );
  });

  test("…unless the host commits a branch of its own: then review from the default branch saves to one", () => {
    install({
      createPullRequest: async () => ({ number: 1, url: "u" }),
      gitCommitBranch: async (opts) => ({ branch: opts.branch, kept: [], moved: [], sha: "c" }),
      gitHosted: true,
    });
    status([]);
    shell.git.branches = { branches: ["main"], current: "main", defaultBranch: "main" };
    expect(pc.reviewRefusal()).toBe("");
    expect(pc.destinationChoices("review")[1]?.note).toBe(
      "Saves to a new studio/ branch on GitHub and opens a pull request into main.",
    );
    shell.git.commitMessage = "Pricing page";
    expect(pc.destinationChoices("review")[1]?.note).toBe(
      "Saves to studio/pricing-page on GitHub and opens a pull request into main.",
    );
    // A host that never said which branch is the default is still refused.
    shell.git.branches = { branches: ["main"], current: "main" };
    expect(pc.reviewRefusal()).toMatch(/^Every commit to the default branch/);
  });

  test("the primary button names what it will do", () => {
    status([]);
    expect(pc.publishLabel("review")).toBe("Send for review");
    expect(pc.publishLabel("live")).toBe("Commit and push");
    status([], { remotes: [] });
    expect(pc.publishLabel("live")).toBe("Commit");
    install({ cfApi: async () => null });
    status([]);
    resetStudioState({ projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    expect(pc.publishLabel("live")).toBe("Publish live");
  });

  test("with no branch read, the notes say so in words", () => {
    shell.git.status = { ...emptyStatus(), branch: "", isRepo: true };
    expect(pc.currentBranch()).toBe("");
    expect(pc.destinationChoices("live")[0]?.note).toMatch(/^Commits to the current branch\./);
  });
});

describe("the blocker", () => {
  test("says what stands between the author and publishing, one fact at a time", () => {
    expect(pc.publishBlocker("live")).toBe("Track this project with git first.");
    status([]);
    expect(pc.publishBlocker("live")).toBe("There is nothing to publish.");
    status([{ path: "a.json", staged: false, status: "M" }]);
    expect(pc.publishBlocker("live")).toBe("Include at least one change.");
    // The quick dialog takes every change, so leaving one out is not a blocker there.
    expect(pc.publishBlocker("live", true)).toBe("Write a summary of the change first.");
    shell.git.commitMessage = "Fix the header";
    expect(pc.publishBlocker("live", true)).toBe("");
    expect(pc.publishBlocker("review", true)).toMatch(/cannot open a pull request/);
    shell.git.loading = true;
    expect(pc.publishBlocker("live", true)).toBe("Source control is busy.");
    setProjectState(null);
    expect(pc.publishBlocker("live")).toBe("Track this project with git first.");
  });
});

describe("checks", () => {
  test("the deploy check is the checklist's next step, or done when nothing is missing", () => {
    status([]);
    const [deploy] = pc.publishChecks();
    expect(deploy).toMatchObject({ command: "publish.setUp", key: "deploy", state: "unknown" });
    expect(deploy?.text).toMatch(/^Connect a deploy provider: /);
    install({ cfApi: async () => null });
    expect(pc.publishChecks()[0]).toMatchObject({ state: "todo" });
  });

  test("with no buildSite there is no build check; with one it is unknown until run", async () => {
    status([{ path: "a.json", staged: false, status: "M" }]);
    expect(pc.canCheckBuild()).toBe(false);
    expect(pc.publishChecks().map((check) => check.key)).toEqual(["deploy"]);
    await pc.runBuildCheck();
    let finish: (result: SiteBuildResult) => void = () => {};
    install({
      buildSite: () =>
        new Promise<SiteBuildResult>((resolve) => {
          finish = resolve;
        }),
    });
    expect(pc.publishChecks()[1]).toMatchObject({ key: "build", state: "unknown" });
    const running = pc.runBuildCheck();
    expect(pc.publishChecks()[1]).toMatchObject({ state: "running", text: "Building the site…" });
    // A second click while it runs starts nothing.
    await pc.runBuildCheck();
    finish({ errors: [], files: 3, routes: 2 });
    await running;
    expect(pc.publishChecks()[1]).toMatchObject({ state: "done", text: "Site builds: 2 page(s)." });
    // A different set of changes is not shown as checked.
    status([{ path: "b.json", staged: false, status: "M" }]);
    expect(pc.publishChecks()[1]).toMatchObject({ state: "unknown" });
  });

  test("a failed check shows one line, and files every error as a Problem", async () => {
    status([{ path: "a.json", staged: false, status: "M" }]);
    const errors = ["Error compiling /: no addon\n- tried gnu", "pages/b.json: bad ref"];
    install({ buildSite: async () => ({ errors, files: 0, routes: 0 }) });
    await pc.runBuildCheck();
    expect(pc.publishChecks()[1]).toMatchObject({
      text: "Built with 2 error(s): Error compiling /: no addon",
    });
    expect(notes.at(-1)).toMatchObject({
      options: { detail: errors.join("\n\n"), key: "project.buildSite" },
      severity: "error",
    });
  });

  test("a passed check is forgotten once a file is written again", async () => {
    status([{ path: "a.json", staged: false, status: "M" }]);
    install({ buildSite: async () => ({ errors: [], files: 1, routes: 1 }) });
    await pc.runBuildCheck();
    expect(pc.publishChecks()[1]).toMatchObject({ state: "done" });
    // The same file saved again: the status reads exactly as it did.
    pc.forgetBuildCheck();
    expect(pc.publishChecks()[1]).toMatchObject({ state: "unknown" });
    // Even with nothing changed, which is what an empty status signs as.
    status([]);
    expect(pc.publishChecks()[1]).toMatchObject({ state: "unknown" });
  });

  test("what the build itself writes does not forget its check", async () => {
    status([]);
    resetStudioState({
      name: "Demo",
      projectConfig: { build: { outDir: "./public/" }, name: "Demo" },
      projectRoot: "/p",
    });
    install({ buildSite: async () => ({ errors: [], files: 1, routes: 1 }) });
    await pc.runBuildCheck();
    pc.forgetBuildCheck([
      { isDir: true, path: "public", type: "add" },
      { isDir: false, path: "public/index.html", type: "change" },
      { isDir: false, path: ".cache/images/a.webp", type: "add" },
    ]);
    expect(pc.publishChecks()[1]).toMatchObject({ state: "done" });
    pc.forgetBuildCheck([{ isDir: false, path: "pages/index.json", type: "change" }]);
    expect(pc.publishChecks()[1]).toMatchObject({ state: "unknown" });
  });

  test("making the parent of a nested output folder keeps the check", async () => {
    status([]);
    resetStudioState({
      name: "Demo",
      projectConfig: { build: { outDir: "build/site" }, name: "Demo" },
      projectRoot: "/p",
    });
    install({ buildSite: async () => ({ errors: [], files: 1, routes: 1 }) });
    await pc.runBuildCheck();
    pc.forgetBuildCheck([{ isDir: true, path: "build", type: "add" }]);
    expect(pc.publishChecks()[1]).toMatchObject({ state: "done" });
    pc.forgetBuildCheck([{ isDir: false, path: "build/notes.txt", type: "add" }]);
    expect(pc.publishChecks()[1]).toMatchObject({ state: "unknown" });
  });

  test("a build with errors fails the check; a live preview says it is not a build", async () => {
    status([]);
    install({ buildSite: async () => ({ errors: ["pages/a.json: bad"], files: 0, routes: 0 }) });
    await pc.runBuildCheck();
    expect(pc.publishChecks()[1]).toMatchObject({
      state: "failed",
      text: "Built with 1 error(s): pages/a.json: bad",
    });
    install({ buildSite: async () => ({ errors: [], files: 0, mode: "live", routes: 4 }) });
    await pc.runBuildCheck();
    expect(pc.publishChecks()[1]?.text).toMatch(/^4 page\(s\) render\. This host previews/);
    install({
      buildSite: async () => {
        throw new Error("no bun");
      },
    });
    await pc.runBuildCheck();
    expect(pc.publishChecks()[1]?.text).toBe("The site could not be built: no bun");
  });

  test("the one-line summary names what is open, or says all passed", () => {
    expect(pc.checksLine([{ command: "", key: "deploy", state: "done", text: "fine" }])).toBe(
      "Checks passed: ready to publish.",
    );
    expect(
      pc.checksLine([
        { command: "", key: "deploy", state: "todo", text: "Connect" },
        { command: "", key: "build", state: "unknown", text: "Not built" },
      ]),
    ).toBe("Connect · Not built");
  });
});

describe("publishChanges", () => {
  test("refuses with the blocker, and changes nothing", async () => {
    status([{ path: "a.json", staged: true, status: "M" }]);
    expect(await pc.publishChanges("live")).toBe(false);
    expect(shell.git.error).toBe("Write a summary of the change first.");
    expect(asked()).toEqual([]);
  });

  test("Publish live commits what is included, pushes, and re-reads", async () => {
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "  Fix the header ";
    expect(await pc.publishChanges("live")).toBe(true);
    expect(calls.filter(([name]) => name !== "gitStatus" && name !== "gitBranches")).toEqual([
      ["gitCommit", "Fix the header"],
      ["gitPush"],
    ]);
    expect(shell.git.commitMessage).toBe("");
    expect(deploys).toBe(0);
  });

  type Verb = "commit" | "push";

  test.each([
    ["the new change is included", () => includeNewChanges()],
    ["the status is read again", () => refreshGitStatus()],
  ])("…a deploy is not source control being busy after %s during it", async (_what, during) => {
    const file = { path: "a.json", staged: false, status: "M" };
    let files = [{ ...file, staged: true }];
    install({
      cfApi: async () => null,
      // Saved while the commit ran, so it is new as soon as the deploy starts.
      gitCommit: async () => {
        files = [file];
      },
      gitStatus: async () => ({ ...emptyStatus(), files, isRepo: true, remotes: ["origin"] }),
    });
    resetStudioState({ projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    status(files);
    const busy: boolean[] = [];
    onDeploy = async () => {
      await during();
      busy.push(shell.git.loading);
    };
    shell.git.commitMessage = "Fix the header";
    expect(await pc.publishChanges("live")).toBe(true);
    expect(busy).toEqual([false]);
  });

  /**
   * Publish with one file included and one left out, both already shown by Review changes, saving
   * the included one again during the commit or during the push.
   *
   * @returns The paths Review changes would include next.
   */
  async function publishWhileSaving(
    destination: "live" | "review",
    during: Verb,
  ): Promise<string[]> {
    const file = { path: "a.json", staged: false, status: "M" };
    const left = { path: "b.json", staged: false, status: "M" };
    let files = [{ ...file, staged: true }, left];
    const at = (verb: Verb) => {
      if (verb === "commit") {
        files = [left];
      }
      if (verb === during) {
        files = [file, left];
      }
    };
    install({
      createPullRequest: async () => ({ number: 7, url: "u" }),
      gitCommit: async () => at("commit"),
      gitPush: async () => at("push"),
      gitStatus: async () => ({ ...emptyStatus(), files, isRepo: true, remotes: ["origin"] }),
    });
    status(files);
    unshownUnstagedChanges();
    shell.git.commitMessage = "Fix the header";
    expect(await pc.publishChanges(destination)).toBe(true);
    return unshownUnstagedChanges();
  }

  test.each([
    ["live", "commit"],
    ["live", "push"],
    ["review", "commit"],
    ["review", "push"],
  ] as const)(
    "…%s: a file saved again during the %s is included, one left out stays out",
    async (destination, during) => {
      expect(await publishWhileSaving(destination, during)).toEqual(["a.json"]);
    },
  );

  test.each(["read", "not read"])(
    "…deploying: a file saved during the deploy is included when the status after the commit was %s",
    async (outcome) => {
      const file = { path: "a.json", staged: false, status: "M" };
      let files = [{ ...file, staged: true }];
      let unreadable = false;
      install({
        cfApi: async () => null,
        gitCommit: async () => {
          files = [];
          unreadable = outcome === "not read";
        },
        gitStatus: async () => {
          if (unreadable) {
            throw new Error("git is busy");
          }
          return { ...emptyStatus(), files, isRepo: true, remotes: ["origin"] };
        },
      });
      resetStudioState({ projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
      status(files);
      unshownUnstagedChanges();
      onDeploy = () => {
        // Review changes asks what is new as soon as the busy flag drops, then the file is saved.
        unshownUnstagedChanges();
        unreadable = false;
        files = [file];
      };
      shell.git.commitMessage = "Fix the header";
      expect(await pc.publishChanges("live")).toBe(true);
      expect(unshownUnstagedChanges()).toEqual(["a.json"]);
    },
  );

  test("…a push the branch's rules refuse offers a branch of its own instead", async () => {
    install({
      gitPush: (opts) =>
        opts?.setUpstream
          ? Promise.resolve()
          : Promise.reject(new Error("remote: error: GH013: Repository rule violations found")),
    });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Fix the header";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(prompts[0]?.headline).toBe("Push to a New Branch");
    expect(prompts[0]?.opts.value).toBe("studio/fix-the-header");
    expect(shell.git.error).toMatch(/^main is protected on GitHub/);
    expect(shell.git.commitMessage).toBe("");
    promptAnswer = "studio/fix";
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Fix the header";
    expect(await pc.publishChanges("live")).toBe(true);
    expect(asked()).toContain("gitCreateBranch");
  });

  test("…a refused push stays in Problems after the status is read again", async () => {
    let refuse = true;
    install({
      gitPush: () => (refuse ? Promise.reject(new Error("non-fast-forward")) : Promise.resolve()),
    });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Fix";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      message: "Committed, but the push was refused.",
      options: { action: "git.push", detail: "non-fast-forward", key: "publish.push:/p" },
      severity: "error",
    });
    // A later publish that reaches the remote takes the Problem down.
    refuse = false;
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Again";
    expect(await pc.publishChanges("live")).toBe(true);
    expect(cleared).toEqual(["publish.push:/p"]);
  });

  test("…and when the new branch's push fails too, Problems says why that one did", async () => {
    install({
      gitPush: (opts) =>
        Promise.reject(
          new Error(
            opts?.setUpstream ? "could not reach origin" : "protected branch hook declined",
          ),
        ),
    });
    status([{ path: "a.json", staged: true, status: "M" }]);
    promptAnswer = "studio/fix";
    shell.git.commitMessage = "Fix";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.options.detail).toBe("could not reach origin");
  });

  test("a refused push on the way to review stays in Problems", async () => {
    install({
      createPullRequest: async () => ({ number: 1, url: "u" }),
      gitPush: () => Promise.reject(new Error("could not reach origin")),
    });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Fix";
    expect(await pc.publishChanges("review")).toBe(false);
    expect(notes).toMatchObject([{ options: { detail: "could not reach origin" } }]);
  });

  test("…a protected branch left unmoved stays in Problems, with no Push button", async () => {
    install({ gitPush: () => Promise.reject(new Error("(protected branch hook declined)")) });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Fix";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(notes).toMatchObject([{ message: "Committed, but the push was refused." }]);
    expect(notes[0]!.options.action).toBeUndefined();
    // The offer was declined, so the host's own output is what the Problem carries.
    expect(notes[0]!.options.detail).toBe("(protected branch hook declined)");
  });

  test("…any other refused push is relayed as it stands", async () => {
    install({ gitPush: () => Promise.reject(new Error("non-fast-forward")) });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Fix";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(prompts).toEqual([]);
    expect(shell.git.error).toBe("non-fast-forward");
  });

  test("…commits an included file as it is now, not as it was when included", async () => {
    status([
      { path: "a.json", staged: true, status: "M" },
      { path: "a.json", staged: false, status: "M" },
      { path: "b.json", staged: false, status: "M" },
    ]);
    shell.git.commitMessage = "Latest";
    expect(await pc.publishChanges("live")).toBe(true);
    const writes = calls.filter(([name]) => name === "gitStage" || name === "gitCommit");
    expect(writes).toEqual([
      ["gitStage", ["a.json"]],
      ["gitCommit", "Latest"],
    ]);
  });

  test("…commits nothing when bringing the included files up to date leaves none", async () => {
    // A new file that was included and then deleted: staging that leaves the index empty.
    // A commit of an empty index would take every excluded change instead.
    status([
      { path: "new.json", staged: true, status: "A" },
      { path: "new.json", staged: false, status: "D" },
      { path: "b.json", staged: false, status: "M" },
    ]);
    install({
      gitStage: async () => {
        status([{ path: "b.json", staged: false, status: "M" }]);
      },
    });
    shell.git.commitMessage = "Latest";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(calls.map(([name]) => name)).not.toContain("gitCommit");
    expect(shell.git.error).toBe("Include at least one change.");
    expect(shell.git.commitMessage).toBe("Latest");
  });

  test("…commits nothing when the tree shows nothing included any more", async () => {
    status([{ path: "a.json", staged: true, status: "M" }]);
    install({
      gitStatus: async () => ({
        ahead: 0,
        behind: 0,
        branch: "main",
        files: [{ path: "a.json", staged: false, status: "M" }],
        isRepo: true,
        remotes: ["origin"],
      }),
    });
    shell.git.commitMessage = "Latest";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(calls.map(([name]) => name)).not.toContain("gitCommit");
    expect(shell.git.error).toBe("Include at least one change.");
  });

  test("…stages every change first when asked to take them all", async () => {
    status([
      { path: "a.json", staged: true, status: "M" },
      { path: "b.json", staged: false, status: "U" },
    ]);
    shell.git.commitMessage = "All of it";
    expect(await pc.publishChanges("live", { includeAll: true })).toBe(true);
    expect(calls[0]).toEqual(["gitStage", ["b.json"]]);
  });

  test("…commits alone where there is no remote, and only commits where git is the remote's", async () => {
    status([{ path: "a.json", staged: true, status: "M" }], { remotes: [] });
    shell.git.commitMessage = "Local";
    await pc.publishChanges("live");
    expect(asked()).not.toContain("gitPush");
    install({ gitHosted: true });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Hosted";
    await pc.publishChanges("live");
    const hosted = asked();
    expect(hosted).toContain("gitCommit");
    expect(hosted).not.toContain("gitPush");
  });

  test("…deploys through runDeploy when a provider is connected", async () => {
    install({ cfApi: async () => null });
    resetStudioState({ projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Ship";
    expect(await pc.publishChanges("live")).toBe(true);
    expect(deploys).toBe(1);
    expect(asked()).not.toContain("gitPush");
  });

  /* A `runDeploy` answers false for a push that failed, a Cloudflare that did not answer and a cancel,
     and says which in its Activity. The commit has landed, so the summary is not offered again, but
     the change set did not reach the live site and the caller (the quick dialog) must not close as
     though it had. */
  test("…a deploy that did not ship is not a publish that reached its destination", async () => {
    install({ cfApi: async () => null });
    resetStudioState({ projectConfig: { build: { deploy: DEPLOY }, name: "Demo" } });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Ship";
    deployResult = false;
    expect(await pc.publishChanges("live")).toBe(false);
    expect(deploys).toBe(1);
    expect(asked()).toContain("gitCommit");
    expect(shell.git.commitMessage).toBe("");
  });

  test("a commit that fails gives the summary back; a push that fails after it does not", async () => {
    install({
      gitCommit: async () => {
        throw new Error("hook refused");
      },
    });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Try";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(shell.git.error).toBe("hook refused");
    expect(shell.git.commitMessage).toBe("Try");
    expect(shell.git.loading).toBe(false);

    install({
      gitPush: async () => {
        throw new Error("rejected");
      },
    });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Again";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(shell.git.commitMessage).toBe("");
  });

  test("Send for review makes a studio/ branch, commits, pushes and opens the pull request", async () => {
    const requests: unknown[] = [];
    install({
      createPullRequest: async (request) => {
        requests.push(request);
        return { number: 12, url: "https://github.test/pr/12" };
      },
    });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.commitMessage = "Add pricing";
    expect(await pc.publishChanges("review")).toBe(true);
    expect(calls.filter(([name]) => name !== "gitStatus" && name !== "gitBranches")).toEqual([
      ["gitCreateBranch", "studio/add-pricing"],
      ["gitCommit", "Add pricing"],
      ["gitPush", { setUpstream: true }],
    ]);
    expect(requests).toEqual([{ base: "main", head: "studio/add-pricing", title: "Add pricing" }]);
    expect(pc.lastPullRequest()).toEqual({ number: 12, url: "https://github.test/pr/12" });
    expect(notes.at(-1)).toMatchObject({ message: "Pull request #12 opened for review." });
  });

  test("…from a branch with no name read, the pull request names no base", async () => {
    const requests: unknown[] = [];
    install({
      createPullRequest: async (request) => {
        requests.push(request);
        return { number: 3, url: "u" };
      },
    });
    shell.git.status = {
      ...emptyStatus(),
      branch: "",
      files: [{ path: "a.json", staged: true, status: "M" }],
      isRepo: true,
      remotes: ["origin"],
    };
    shell.git.commitMessage = "No base";
    await pc.publishChanges("review");
    expect(requests).toEqual([{ head: "studio/no-base", title: "No base" }]);
  });

  test("…where a branch is a session, commits there and opens the pull request from it", async () => {
    const requests: unknown[] = [];
    install({
      createPullRequest: async (request) => {
        requests.push(request);
        return { number: 7, url: "u" };
      },
      gitHosted: true,
    });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.branches = {
      branches: ["main", "pricing"],
      current: "pricing",
      defaultBranch: "main",
    };
    shell.git.commitMessage = "Cloud review";
    expect(await pc.publishChanges("review")).toBe(true);
    expect(asked()).not.toContain("gitCreateBranch");
    expect(requests).toEqual([{ base: "main", title: "Cloud review" }]);
    expect(pc.lastPullRequest()?.number).toBe(7);
  });

  test("…and from the default branch there, nothing is committed", async () => {
    const requests: unknown[] = [];
    install({
      createPullRequest: async (request) => {
        requests.push(request);
        return { number: 7, url: "u" };
      },
      gitHosted: true,
    });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.branches = { branches: ["main"], current: "main", defaultBranch: "main" };
    shell.git.commitMessage = "Cloud review";
    expect(await pc.publishChanges("review")).toBe(false);
    expect(asked()).not.toContain("gitCommit");
    expect(requests).toEqual([]);
    expect(shell.git.error).toMatch(/^Every commit to main on this host is live/);
    expect(shell.git.commitMessage).toBe("Cloud review");
  });

  test("…and from the default branch, a host that commits branches saves the review to one", async () => {
    const requests: unknown[] = [];
    const branched: unknown[] = [];
    install({
      createPullRequest: async (request) => {
        requests.push(request);
        return { number: 8, url: "u" };
      },
      gitCommitBranch: async (opts) => {
        branched.push(opts);
        return { branch: opts.branch, kept: [], moved: ["a.json"], sha: "c" };
      },
      gitHosted: true,
    });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.branches = { branches: ["main"], current: "main", defaultBranch: "main" };
    shell.git.commitMessage = "Cloud review";
    expect(await pc.publishChanges("review")).toBe(true);
    expect(branched).toEqual([{ branch: "studio/cloud-review", message: "Cloud review" }]);
    expect(asked()).not.toContain("gitCommit");
    expect(requests).toEqual([
      { base: "main", head: "studio/cloud-review", title: "Cloud review" },
    ]);
    expect(pc.lastPullRequest()?.number).toBe(8);
  });

  test("no pull request is on record before one is opened", () => {
    expect(pc.lastPullRequest()).toBeNull();
  });
});

describe("a co-edited file that cannot be saved", () => {
  const ROOM_PATH = "pages/index.json";

  /** A tab whose room cannot be written, attached through the mock hub. */
  async function openUnsavable() {
    const hub = createMockCollabHub({ flushError: () => "disk full" });
    install({
      collab: hub.capability,
      createPullRequest: async () => ({ number: 3, url: "u" }),
    });
    const tab = openTab({
      document: structuredClone(HELLO_DOC),
      documentPath: ROOM_PATH,
      id: ROOM_PATH,
    });
    await waitForCollab(() => collabState(tab).active);
    expect(collabState(tab).active).toBe(true);
    return tab;
  }

  afterEach(() => {
    closeAllTabs();
    resetCollabForTests();
  });

  for (const destination of ["live", "review"] as const) {
    test(`a publish stops when it cannot be saved, and keeps its summary (${destination})`, async () => {
      await openUnsavable();
      status([{ path: "a.json", staged: true, status: "M" }]);
      shell.git.branches = { branches: ["feature", "main"], current: "feature" };
      shell.git.commitMessage = "Fix the header";
      expect(await pc.publishChanges(destination)).toBe(false);
      expect(asked()).not.toContain("gitCommit");
      expect(shell.git.error).toContain(ROOM_PATH);
      expect(shell.git.error).toContain("disk full");
      expect(shell.git.commitMessage).toBe("Fix the header");
      expect(shell.git.loading).toBe(false);
    });
  }
});

describe("a publish the remote conflicts with", () => {
  /** What a hosted backend refuses a commit with when the branch moved under overlapping edits. */
  function conflict(paths: string[]): Error {
    return Object.assign(new Error("Local changes conflict with remote updates"), {
      code: "pull_conflict",
      conflicts: paths,
    });
  }

  const branched: unknown[] = [];
  const requests: unknown[] = [];
  let pulls = 0;

  /** A cloud host whose commit to `main` is refused for `paths`. */
  function hosted(paths: string[], overrides: Partial<StudioPlatform> = {}) {
    branched.length = 0;
    requests.length = 0;
    pulls = 0;
    const installed = install({
      createPullRequest: async (request) => {
        requests.push(request);
        return { number: 21, url: "https://github.test/pr/21" };
      },
      gitCommit: async () => {
        throw conflict(paths);
      },
      gitCommitBranch: async (opts) => {
        branched.push(opts);
        return { branch: opts.branch, kept: [], moved: paths, sha: "c9" };
      },
      gitHosted: true,
      gitPull: async () => {
        pulls += 1;
      },
      ...overrides,
    });
    status([{ path: "a.json", staged: true, status: "M" }]);
    shell.git.branches = { branches: ["main"], current: "main", defaultBranch: "main" };
    return installed.platform;
  }

  test("offers a branch of its own, naming the files, and publishes there on confirm", async () => {
    hosted(["pages/a.json", "pages/b.json", "pages/c.json", "pages/d.json"]);
    shell.git.commitMessage = "Update photos";
    promptAnswer = "studio/photos";
    expect(await pc.publishChanges("live")).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.headline).toBe("Publish to a New Branch");
    expect(prompts[0]?.opts).toMatchObject({
      confirmLabel: "Publish to branch",
      value: "studio/update-photos",
    });
    expect(prompts[0]?.opts.message).toBe(
      "main changed on GitHub after these edits began, and 4 files changed on both sides " +
        "(pages/a.json, pages/b.json, pages/c.json and 1 more). Publish your changes to a branch " +
        "of their own instead, and a pull request will bring them into main.",
    );
    expect(prompts[0]?.opts.validate?.("  ", "")).toBe("Enter a branch name.");
    expect(prompts[0]?.opts.validate?.("x", "")).toBe("");
    expect(branched).toEqual([{ branch: "studio/photos", message: "Update photos" }]);
    expect(requests).toEqual([{ base: "main", head: "studio/photos", title: "Update photos" }]);
    expect(pc.lastPullRequest()).toEqual({ number: 21, url: "https://github.test/pr/21" });
    // The colliding edits have left the session, so it is brought up to date.
    expect(pulls).toBe(1);
    expect(notes.at(-1)).toMatchObject({
      message: "Published to studio/photos. Pull request #21 brings it into main.",
    });
    expect(shell.git.error).toBeNull();
    expect(shell.git.commitMessage).toBe("");
  });

  test("…and spaces typed into that branch's name become hyphens", async () => {
    hosted(["a.json"]);
    shell.git.commitMessage = "Update";
    promptAnswer = " new photos ";
    await pc.publishChanges("live");
    expect(branched).toEqual([{ branch: "new-photos", message: "Update" }]);
  });

  test("…and a file saved while the pull request opens is included when it shows again", async () => {
    const file = { path: "a.json", staged: false, status: "M" };
    let files = [{ ...file, staged: true }];
    hosted(["a.json"], {
      createPullRequest: async () => {
        files = [file];
        return { number: 21, url: "https://github.test/pr/21" };
      },
      gitCommitBranch: async (opts) => {
        files = [];
        return { branch: opts.branch, kept: [], moved: ["a.json"], sha: "c9" };
      },
      gitStatus: async () => ({ ...emptyStatus(), files, isRepo: true, remotes: ["origin"] }),
    });
    unshownUnstagedChanges();
    shell.git.commitMessage = "Update";
    promptAnswer = "studio/update";
    expect(await pc.publishChanges("live")).toBe(true);
    expect(unshownUnstagedChanges()).toEqual(["a.json"]);
  });

  test("declining keeps the change set, the summary and the reason", async () => {
    hosted(["pages/a.json"]);
    shell.git.commitMessage = "Update";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(prompts[0]?.opts.message).toMatch(/and 1 file changed on both sides \(pages\/a\.json\)/);
    expect(branched).toEqual([]);
    expect(shell.git.commitMessage).toBe("Update");
    expect(shell.git.error).toBe("Local changes conflict with remote updates");
    expect(shell.git.loading).toBe(false);
  });

  test("a branch that cannot be made says why and gives the summary back", async () => {
    hosted(["pages/a.json"], {
      gitCommitBranch: async () => {
        throw Object.assign(new Error("A branch named studio/x already exists"), {
          code: "branch_exists",
        });
      },
    });
    shell.git.commitMessage = "Update";
    promptAnswer = "studio/x";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(shell.git.error).toBe("A branch named studio/x already exists");
    expect(shell.git.commitMessage).toBe("Update");
    expect(shell.git.loading).toBe(false);
    expect(requests).toEqual([]);
  });

  test("without a pull request member, it says where the change set went; a failed pull is not its failure", async () => {
    const platform = hosted(["pages/a.json"], {
      gitPull: async () => {
        throw new Error("still conflicting");
      },
    });
    delete platform.createPullRequest;
    shell.git.commitMessage = "Update";
    promptAnswer = "studio/update";
    expect(await pc.publishChanges("live")).toBe(true);
    expect(notes.at(-1)).toMatchObject({ message: "Published to studio/update." });
    expect(shell.git.error).toBeNull();
  });

  test("a host that cannot commit a branch reports the conflict as before", async () => {
    delete hosted(["pages/a.json"]).gitCommitBranch;
    shell.git.commitMessage = "Update";
    expect(await pc.publishChanges("live")).toBe(false);
    expect(prompts).toEqual([]);
    expect(shell.git.error).toBe("Local changes conflict with remote updates");
  });

  test("publishAsBranch does nothing on a host without the member", async () => {
    install();
    expect(await pc.publishAsBranch("x", ["a"])).toBe(false);
    expect(prompts).toEqual([]);
  });
});
