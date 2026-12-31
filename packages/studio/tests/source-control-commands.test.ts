/**
 * `Source Control:` family tests — the four verbs that were only ever buttons.
 *
 * Two of them were reachable from an empty state that disappears the moment the repository exists;
 * one from a 20px icon with a `title`; and `signInToGithub` from nowhere at all, which is why a
 * failed sign-in had no Retry to name. These assertions are about the RECORDS — that they exist,
 * that they gate on the right fact, and that running one does the thing the panel button did.
 */
import "./with-dom.js";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { notifyModule } from "./notify-mock";
import type { NotifyCall } from "./notify-mock";
import type { ProjectState, StudioPlatform } from "../src/types";
import type { CommandArgValues } from "../src/commands/command-args";
import type { createGithubRepository } from "../src/github/github-publish";

/** What the panel hands `createGithubRepository`. */
type CreateRepoOptions = Parameters<typeof createGithubRepository>[0];

let mockPlatform: Partial<StudioPlatform>;
let authToken: string | null = "ghp_token";
let pulls = 0;
let pullFailure: Error | null = null;
const repoCalls: CreateRepoOptions[] = [];
let promptAnswer: string | null = null;
let logAnswer: Awaited<ReturnType<StudioPlatform["gitLog"]>> | "reject" = [];

void mock.module("../src/platform.js", () => ({
  getPlatform: () => mockPlatform,
  // Reached transitively: the settings kernel asks whether a platform is registered before writing.
  hasPlatform: () => true,
  registerPlatform: () => {},
}));

void mock.module("../src/ui/layers.js", () => ({
  showAlertDialog: async () => {},
  /* Converted surfaces mount themselves into a layer, so they import `layerHost` from
     here — a mock without it fails the whole file at import time. */
  layerHost: () => document.body,
  getLayerSlot: (_kind: string, id: string) => {
    const el = document.createElement("div");
    el.id = id;
    return el;
  },
  showConfirmDialog: async () => true,
  showDialog: async () => null,
  showPromptDialog: async () => promptAnswer,
}));

void mock.module("../src/packages/pull-package-sync.js", () => ({
  autoSyncProjectOnOpen: async () => {},
  isAutomatedPackageDiff: () => false,
  planPackageDiscard: async () => ({ automated: true, discard: [], removeUntracked: [] }),
  pullWithPackageSync: async () => {
    if (pullFailure) {
      throw pullFailure;
    }
    pulls += 1;
  },
}));

void mock.module("../src/github/github-auth.js", () => ({
  authenticateGithub: async () => authToken !== null,
  clearGithubToken: () => {},
  getGithubToken: () => authToken,
}));

void mock.module("../src/github/github-publish.js", () => ({
  createGithubRepository: async (opts: CreateRepoOptions) => {
    repoCalls.push(opts);
    return true;
  },
}));

const notifications: NotifyCall[] = [];
void mock.module("../src/services/notify.js", () =>
  notifyModule((call) => notifications.push(call)),
);

const { shell } = await import("../src/shell.js");
const { setProjectState } = await import("../src/state.js");
const { emptyContext, makeContext } = await import("../src/commands/context.js");
const { registerSourceControlCommands, setSourceControlDeps, sourceControlCommands } =
  await import("../src/publish/source-control.js");
const { createCommandRegistry } = await import("../src/commands/registry.js");

function command(id: string) {
  return sourceControlCommands().find((candidate) => candidate.id === id)!;
}

/** Run a Source Control record the way the palette does: an empty context and no arguments. */
function runCommand(id: string, args: CommandArgValues = {}): void | Promise<void> {
  /* SAFETY: a stored record is `AnyCommand`, whose args are erased to `never`; the registry hands
     each `run` the coerced record, which is what a test states here. */
  return command(id).run(emptyContext(), args as never);
}

/** What a record refuses with, or `null` when it ran. */
async function refusal(id: string, args: CommandArgValues = {}): Promise<Error | null> {
  try {
    await runCommand(id, args);
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  return null;
}

/** An open, empty project named `name`. */
function project(name: string): ProjectState {
  return {
    dirs: new Map(),
    expanded: new Set(),
    isSiteProject: false,
    name,
    projectConfig: null,
    projectRoot: "",
    searchQuery: "",
    selectedPath: null,
  };
}

beforeEach(() => {
  notifications.length = 0;
  repoCalls.length = 0;
  authToken = "ghp_token";
  pulls = 0;
  pullFailure = null;
  setProjectState(project("proj"));
  logAnswer = [{ author: "a", date: "2026-01-01T00:00:00Z", hash: "abc1234", message: "m" }];
  mockPlatform = {
    gitLog: async () => {
      if (logAnswer === "reject") {
        throw new Error("fatal: your current branch does not have any commits yet");
      }
      return logAnswer;
    },
    gitBranches: async () => ({ branches: ["main"], current: "main" }),
    gitInit: async () => {},
    gitPush: async () => {},
    gitStatus: async () => ({
      ahead: 0,
      behind: 0,
      branch: "main",
      files: [],
      isRepo: true,
      remotes: ["origin"],
    }),
  };
});

describe("the records", () => {
  test("the family: ids, one category, one precondition across the repository writers, no aiTool", () => {
    const records = sourceControlCommands();
    expect(records.map((record) => record.id)).toEqual([
      "git.init",
      "git.createGithubRepository",
      "git.pull",
      "git.push",
      "git.signInToGithub",
      "git.refresh",
      "git.stage",
      "git.stageAll",
      "git.unstage",
      "git.unstageAll",
      "git.discard",
      "git.checkout",
      "git.createBranch",
      "git.clone",
    ]);
    expect(records.every((record) => record.category === "Source Control")).toBe(true);
    expect(records.every((record) => (record.menus ?? []).includes("palette"))).toBe(true);
    expect(records.some((record) => record.aiTool)).toBe(false);
    for (const id of [
      "git.stage",
      "git.stageAll",
      "git.unstage",
      "git.unstageAll",
      "git.discard",
    ]) {
      expect(command(id).requires).toBe("a project tracked by git");
    }
    expect(command("git.discard").destructive).toBe(true);
  });

  test("signing in and cloning are application-level; the rest belong to one repository", () => {
    // The split is the credential's and the folder's: a device-flow token is one per machine, a
    // Clone needs no project, while a branch, a remote and a push belong to a repository.
    expect(command("git.signInToGithub").level).toBe("application");
    expect(command("git.clone").level).toBe("application");
    for (const id of ["git.init", "git.createGithubRepository", "git.push", "git.refresh"]) {
      expect(command(id).level).toBe("project");
    }
  });

  test("Clone is gated on the gitClone capability", () => {
    expect(command("git.clone").when!(emptyContext())).toBe(false);
    expect(command("git.clone").when!(makeContext({ capability: { gitClone: true } }))).toBe(true);
  });

  test("Pull Updates is drawn only while a repository is behind its remote", () => {
    const pull = command("git.pull");
    const tracked = { open: true, isRepo: true };
    expect(pull.when!(makeContext({ project: tracked, git: { behind: 2 } }))).toBe(true);
    expect(pull.when!(makeContext({ project: tracked, git: { behind: 0 } }))).toBe(false);
    expect(pull.when!(makeContext({ project: { open: true }, git: { behind: 2 } }))).toBe(false);
    expect(pull.menus).toContain("commandbar/primary");
  });

  test("Initialize is refused on a project git already tracks", () => {
    const untracked = makeContext({ project: { open: true } });
    const tracked = makeContext({ project: { isRepo: true, open: true } });
    expect(command("git.init").enablement!(untracked)).toBe(true);
    expect(command("git.init").enablement!(tracked)).toBe(false);
    expect(command("git.init").requires).toContain("not already tracking");
  });

  test("Create is refused without a repository and on one that already has a remote", () => {
    const untracked = makeContext({ project: { open: true } });
    const local = makeContext({ project: { isRepo: true, open: true } });
    const hosted = makeContext({ git: { hasRemote: true }, project: { isRepo: true, open: true } });
    const create = command("git.createGithubRepository");
    expect([untracked, local, hosted].map((ctx) => create.enablement!(ctx))).toEqual([
      false,
      true,
      false,
    ]);
    expect(create.requires).toBe("a project tracked by git, with no remote yet");
  });

  test("push is refused without a remote", () => {
    const local = makeContext({ project: { isRepo: true, open: true } });
    const hosted = makeContext({ git: { hasRemote: true }, project: { isRepo: true, open: true } });
    const untracked = makeContext({ git: { hasRemote: true }, project: { open: true } });
    expect([untracked, local, hosted].map((ctx) => command("git.push").enablement!(ctx))).toEqual([
      false,
      false,
      true,
    ]);
    expect(command("git.push").requires).toBe("a repository with a remote");
  });

  test("fetching is not a command: Pull Updates is the one remote-reading verb (studio.md §5.5)", () => {
    expect(sourceControlCommands().some((record) => record.id === "git.fetch")).toBe(false);
    expect(sourceControlCommands().some((record) => record.title === "Fetch")).toBe(false);
  });

  test("refresh is gated on an open project alone, because reading status is how it learns", () => {
    expect(command("git.refresh").enablement).toBeUndefined();
    expect(command("git.refresh").when!(emptyContext())).toBe(false);
  });

  test("every project-level record is hidden with no project open", () => {
    for (const id of ["git.init", "git.createGithubRepository", "git.push", "git.stage"]) {
      expect(command(id).when!(emptyContext())).toBe(false);
    }
  });

  test("registering them passes the registry's own placement and id checks", () => {
    const registry = createCommandRegistry({ getContext: emptyContext });
    registerSourceControlCommands(registry);
    expect([...registry.list()].map((record) => record.id).toSorted()).toEqual(
      sourceControlCommands()
        .map((record) => record.id)
        .toSorted(),
    );
  });
});

describe("running them", () => {
  test("Initialize reports the outcome and refreshes source control", async () => {
    let inits = 0;
    mockPlatform.gitInit = async () => {
      inits += 1;
    };
    await runCommand("git.init");
    expect(inits).toBe(1);
    expect(notifications.map((call) => call.message)).toContain("Repository initialized.");
  });

  test("an init that fails is a Problem naming itself as the Retry", async () => {
    mockPlatform.gitInit = () => Promise.reject(new Error("permission denied"));
    await runCommand("git.init");
    const failure = notifications.find((call) => call.severity === "error")!;
    expect(failure.message).toBe("Could not initialize the repository.");
    expect(failure.options.detail).toContain("permission denied");
    expect(failure.options.action).toBe("git.init");
  });

  test("Pull Updates pulls and says so", async () => {
    await runCommand("git.pull");
    expect(pulls).toBe(1);
    expect(notifications.map((call) => call.message)).toContain("Pulled the latest changes.");
  });

  test("a pull that fails is a Problem naming itself as the Retry", async () => {
    pullFailure = new Error("Pull stopped");
    await runCommand("git.pull");
    const failure = notifications.find((call) => call.severity === "error")!;
    expect(failure.message).toBe("Could not pull the latest changes.");
    expect(failure.options.detail).toContain("Pull stopped");
    expect(failure.options.action).toBe("git.pull");
  });

  test("Create GitHub Repository passes the project's own name once HEAD has a commit", async () => {
    await runCommand("git.createGithubRepository");
    expect(repoCalls).toEqual([{ projectName: "proj" }]);
  });

  test("Create GitHub Repository refuses a repository with no commit, before anything is created", async () => {
    logAnswer = [];
    expect(await refusal("git.createGithubRepository")).toEqual(
      new RangeError("Create GitHub Repository needs a commit to push: commit your changes first."),
    );
    expect(repoCalls).toEqual([]);
    logAnswer = "reject";
    expect(await refusal("git.createGithubRepository")).toBeInstanceOf(RangeError);
    expect(repoCalls).toEqual([]);
  });

  test("with no project name it still has a name to offer", async () => {
    // An empty name is no name: the flow falls back the same way it does for a missing one.
    setProjectState(project(""));
    await runCommand("git.createGithubRepository");
    expect(repoCalls).toEqual([{ projectName: "my-project" }]);
  });

  test("Push goes through the platform", async () => {
    let pushes = 0;
    mockPlatform.gitPush = async () => {
      pushes += 1;
    };
    await runCommand("git.push");
    expect(pushes).toBe(1);
  });

  test("Sign In confirms a success, and stays silent when the module already reported", async () => {
    await runCommand("git.signInToGithub");
    expect(notifications.map((call) => call.message)).toEqual(["Signed in to GitHub."]);

    // A null token means `github-auth.ts` has ALREADY reported why; a second sentence here would
    // Be the double-reporting the tier system exists to prevent.
    notifications.length = 0;
    authToken = null;
    await runCommand("git.signInToGithub");
    expect(notifications).toHaveLength(0);
  });
});

describe("the panel verbs, as records", () => {
  const calls: unknown[][] = [];

  beforeEach(() => {
    calls.length = 0;
    promptAnswer = null;
    mockPlatform = {
      ...mockPlatform,
      gitCheckout: async (name: string) => {
        calls.push(["checkout", name]);
      },
      gitCreateBranch: async (name: string) => {
        calls.push(["createBranch", name]);
      },
      gitDiscard: async (paths: string[]) => {
        calls.push(["discard", paths]);
      },
      gitFetch: async () => {
        calls.push(["fetch"]);
      },
      gitStage: async (paths: string[]) => {
        calls.push(["stage", paths]);
      },
      gitUnstage: async (paths: string[]) => {
        calls.push(["unstage", paths]);
      },
    };
    shell.git.status = {
      ahead: 0,
      behind: 0,
      branch: "main",
      files: [
        { path: "a.md", staged: false, status: "M" },
        { path: "b.md", staged: true, status: "M" },
        { path: "new.md", staged: false, status: "U" },
      ],
      isRepo: true,
      remotes: ["origin"],
    };
    shell.git.branches = { branches: ["main", "feature"], current: "main" };
  });

  const enumOf = (id: string, key: string): readonly string[] => {
    const { args } = command(id);
    const property = args?.properties?.[key];
    return property !== undefined && "enum" in property ? (property.enum ?? []) : [];
  };

  test("a row verb names only the paths it can act on", () => {
    expect(enumOf("git.stage", "path")).toEqual(["a.md", "new.md"]);
    expect(enumOf("git.unstage", "path")).toEqual(["b.md"]);
    expect(enumOf("git.discard", "path")).toEqual(["a.md", "b.md"]);
    expect(enumOf("git.checkout", "branch")).toEqual(["main", "feature"]);
    shell.git.status = null;
    shell.git.branches = null;
    expect(enumOf("git.stage", "path")).toEqual([]);
    expect(enumOf("git.checkout", "branch")).toEqual([]);
  });

  test("pull and refresh read the status afterwards", async () => {
    let reads = 0;
    mockPlatform.gitStatus = async () => {
      reads += 1;
      return shell.git.status!;
    };
    await runCommand("git.refresh");
    expect(calls).toEqual([["fetch"]]);
    expect(reads).toBeGreaterThan(0);
    const before = reads;
    await runCommand("git.pull");
    await runCommand("git.refresh");
    expect(reads).toBeGreaterThan(before);
  });

  test("Check for Updates fetches when there is a remote, and only reads the status without one", async () => {
    await runCommand("git.refresh");
    expect(calls).toEqual([["fetch"]]);
    calls.length = 0;
    shell.git.status = { ...shell.git.status!, remotes: [] };
    await runCommand("git.refresh");
    expect(calls).toEqual([]);
  });

  test("stage and unstage act on one path, and the All forms on every one that differs", async () => {
    await runCommand("git.stage", { path: "a.md" });
    await runCommand("git.unstage", { path: "b.md" });
    expect(calls).toEqual([
      ["stage", ["a.md"]],
      ["unstage", ["b.md"]],
    ]);
    calls.length = 0;
    const seeded = {
      ahead: 0,
      behind: 0,
      branch: "main",
      files: [
        { path: "a.md", staged: false, status: "M" },
        { path: "b.md", staged: true, status: "M" },
      ],
      isRepo: true,
      remotes: ["origin"],
    };
    // Each verb re-reads the status, so the second pair needs it read back the way it started.
    mockPlatform.gitStatus = async () => seeded;
    shell.git.status = seeded;
    await runCommand("git.stageAll");
    await runCommand("git.unstageAll");
    expect(calls).toEqual([
      ["stage", ["a.md"]],
      ["unstage", ["b.md"]],
    ]);
  });

  test("the registry refuses a path that is not in the status", async () => {
    const registry = createCommandRegistry({
      getContext: () => makeContext({ project: { isRepo: true, open: true } }),
    });
    registerSourceControlCommands(registry);
    expect(() => registry.run("git.stage", { path: "ghost.md" })).toThrow(RangeError);
    expect(() => registry.run("git.discard", { path: "new.md" })).toThrow(RangeError);
    expect(calls).toEqual([]);
  });

  test("discard refuses an untracked file when handed one directly, and confirms a tracked one", async () => {
    const refused = await refusal("git.discard", { path: "new.md" });
    expect(refused?.message).toContain("is not in the last commit");
    await runCommand("git.discard", { path: "a.md" });
    expect(calls).toEqual([["discard", ["a.md"]]]);
  });

  test("discard refuses a renamed file, whose new name the last commit does not hold", async () => {
    shell.git.status = {
      ahead: 0,
      behind: 0,
      branch: "main",
      files: [{ path: "renamed.md", staged: true, status: "R" }],
      isRepo: true,
      remotes: [],
    };
    const refused = await refusal("git.discard", { path: "renamed.md" });
    expect(refused).toBeDefined();
    expect(calls).toEqual([]);
  });

  test("discard refuses a deleted path that a new file or folder has taken over", async () => {
    shell.git.status = {
      ahead: 0,
      behind: 0,
      branch: "main",
      files: [
        { path: "dir/b.md", staged: true, status: "D" },
        { path: "dir", staged: true, status: "A" },
        { path: "f", staged: true, status: "D" },
        { path: "f/new.md", staged: false, status: "U" },
      ],
      isRepo: true,
      remotes: [],
    };
    expect(await refusal("git.discard", { path: "dir/b.md" })).toBeDefined();
    expect(await refusal("git.discard", { path: "f" })).toBeDefined();
    expect(calls).toEqual([]);
  });

  test("discard allows a renamed file whose old name the status carries", async () => {
    shell.git.status = {
      ahead: 0,
      behind: 0,
      branch: "main",
      files: [{ from: "old.md", path: "renamed.md", staged: true, status: "R" }],
      isRepo: true,
      remotes: [],
    };
    await runCommand("git.discard", { path: "renamed.md" });
    expect(calls).toEqual([["discard", ["renamed.md"]]]);
  });

  test("discard refuses a newly staged file, which the last commit does not hold", async () => {
    shell.git.status = {
      ahead: 0,
      behind: 0,
      branch: "main",
      files: [{ path: "added.md", staged: true, status: "A" }],
      isRepo: true,
      remotes: [],
    };
    const refused = await refusal("git.discard", { path: "added.md" });
    expect(refused).toBeDefined();
    expect(calls).toEqual([]);
  });

  test("checkout is a no-op on the current branch", async () => {
    await runCommand("git.checkout", { branch: "main" });
    expect(calls).toEqual([]);
    await runCommand("git.checkout", { branch: "feature" });
    expect(calls).toEqual([["checkout", "feature"]]);
  });

  test("create branch prompts only without a name", async () => {
    await runCommand("git.createBranch", { name: "topic" });
    expect(calls).toEqual([["createBranch", "topic"]]);
    calls.length = 0;
    promptAnswer = "asked";
    await runCommand("git.createBranch");
    expect(calls).toEqual([["createBranch", "asked"]]);
  });

  test("clone runs the injected flow", () => {
    let cloned = 0;
    setSourceControlDeps({
      cloneRepository: () => {
        cloned += 1;
      },
    });
    void runCommand("git.clone");
    expect(cloned).toBe(1);
    setSourceControlDeps({});
  });
});
