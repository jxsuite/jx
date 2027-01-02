import { errorMessage } from "@jxsuite/schema/parse";
import { spawn } from "node:child_process";
import { defaultRemote, listBranches, switchBranch } from "@jxsuite/protocol/git-branches";
import { pullBranch } from "@jxsuite/protocol/git-pull";
import { restoreFromHead } from "@jxsuite/server/git-restore";
import { projectCommitArgs, projectRelativePath, readGitPrefix } from "@jxsuite/protocol/git-scope";
import type {
  GitBranchesResult,
  GitFileStatus,
  GitLogEntry,
  GitStatusResult,
} from "../shared/rpc-schema";

/**
 * The porcelain code → the one letter Studio's git panel understands. Copied from the dev server's
 * `parseGitStatus` so the two backends say the same thing about the same change; anything not here
 * passes through as itself.
 */
const STATUS_LETTERS = new Map<string, string>([
  ["A", "A"],
  ["C", "C"],
  ["D", "D"],
  ["M", "M"],
  ["R", "R"],
  ["T", "T"],
  ["U", "U"],
]);

/**
 * `git status --porcelain=v1` → the panel's rows.
 *
 * A v1 line is `XY<space>path`: column X is the index, column Y the working tree, and either may be
 * a SPACE. That is the bug this function replaces. The old code trimmed the whole output before
 * splitting it into lines, which ate the leading space of the FIRST line only — ` M pages/index.md`
 * became `M pages/index.md`, `slice(3)` then landed one character late, and the panel showed
 * `index.md` under a folder called `ages` and asked git for a file that did not exist. The second
 * changed file in a list was fine; the first was always wrong when its change was unstaged.
 *
 * Lines are split first and never trimmed. Then, as the dev server does with v2: one row per
 * non-space column, so a file both staged and modified again is two rows, `staged` says which. `??`
 * is one untracked row, `!!` is nothing, and a rename's path is the NEW name — the one the working
 * tree has, and the one a click will read.
 *
 * @param {string} out - Raw stdout of `git status --porcelain=v1`
 * @returns {GitFileStatus[]}
 */
export function parsePorcelainV1(out: string): GitFileStatus[] {
  const files: GitFileStatus[] = [];
  /*
   * `gitStatus` asks for `-z`: without it git C-quotes any path holding a byte outside printable
   * ASCII (`"72\342\200\235 Grapple.md"`), which no file on disk is called. With `-z` records end
   * in NUL, paths are verbatim, and a rename is `XY new` followed by the original path as its own
   * record. Newline output is still read, for callers and tests that hand it plain text.
   */
  const nulTerminated = out.includes("\0");
  const records = out.split(nulTerminated ? "\0" : "\n");
  for (let index = 0; index < records.length; index += 1) {
    const line = records[index]!;
    if (line.length < 4) {
      continue;
    }
    const xy = line.slice(0, 2);
    const rest = line.slice(3);
    if (xy === "!!") {
      continue;
    }
    if (xy === "??") {
      files.push({ path: rest, staged: false, status: "U" });
      continue;
    }
    let path = rest;
    let from: string | undefined;
    if (nulTerminated) {
      if (xy.includes("R") || xy.includes("C")) {
        index += 1;
        from = records[index];
      }
    } else {
      const arrow = rest.indexOf(" -> ");
      path = arrow === -1 ? rest : rest.slice(arrow + " -> ".length);
    }
    const [x = " ", y = " "] = xy;
    if (x !== " ") {
      const status = STATUS_LETTERS.get(x) ?? x;
      files.push({ path, staged: true, status, ...(status === "R" && from && { from }) });
    }
    if (y !== " ") {
      files.push({ path, staged: false, status: STATUS_LETTERS.get(y) ?? y });
    }
  }
  return files;
}

/** What one `git` run printed and how it exited. */
interface GitRun {
  exitCode: number;
  stderr: string;
  stdout: string;
}

/** Run `git` with `args` in `cwd`, collecting both streams; a spawn failure rejects. */
function runGit(args: string[], cwd: string, env = process.env): Promise<GitRun> {
  return new Promise((resolvePromise, reject) => {
    const proc = spawn("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    proc.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    proc.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    proc.once("error", reject);
    proc.once("close", (code) => {
      resolvePromise({
        exitCode: code ?? 1,
        stderr: Buffer.concat(err).toString("utf8"),
        stdout: Buffer.concat(out).toString("utf8"),
      });
    });
  });
}

/** Whether a remote URL is an HTTPS one, the only kind the sandboxed build can reach. */
export function isHttpsRemote(url: string): boolean {
  return /^https:\/\//i.test(url.trim());
}

/** What `createGitOps` may be told about the build it runs in. */
export interface GitOptions {
  /**
   * The Mac App Store build: the system `git` there is Apple's shim and cannot read the user's SSH
   * keys, configuration or credential helpers, so only HTTPS remotes are kept (§7.7).
   */
  httpsOnly?: boolean;
}

/** The refusal a sandboxed build gives a remote it cannot reach, naming the URL. */
function httpsOnlyMessage(url: string): string {
  return (
    `The Mac App Store build of Jx Studio reaches Git remotes over HTTPS only, and "${url}" is ` +
    `not one. The sandbox hides your SSH keys and Git configuration; use an https:// URL, or ` +
    `the downloadable build for SSH remotes.`
  );
}

/**
 * Build git operations bound to one project session (its projectRoot is the git cwd).
 *
 * @param session - The project session whose root is the git cwd.
 * @param options - What the build allows; `httpsOnly` defaults to the sandboxed build's flag.
 */
export function createGitOps(
  session: { readonly projectRoot: string | null },
  options?: GitOptions,
) {
  const httpsOnly = options ? options.httpsOnly === true : process.env.JX_STUDIO_SANDBOX === "1";

  function git(...args: string[]): Promise<string> {
    return gitIn(process.env, args);
  }

  /** {@link git} under an environment of the caller's choosing. */
  async function gitIn(env: NodeJS.ProcessEnv, args: string[]): Promise<string> {
    const root = session.projectRoot;
    if (!root) {
      throw new Error("No project open");
    }
    const { exitCode, stderr, stdout } = await runGit(args, root, env);
    if (exitCode !== 0) {
      throw new Error(`git ${args[0]} failed: ${stderr.trim()}`);
    }
    return stdout;
  }

  /**
   * Whether the project is under version control of its OWN: inside a work tree, and not in a
   * folder that work tree ignores. Git answers for the nearest enclosing checkout, so a project
   * copied into another repository's ignored folder would otherwise publish, branch and pull
   * against that repository (the dev server's `projectHasRepository` says the same).
   */
  async function hasRepository(): Promise<boolean> {
    try {
      await git("rev-parse", "--is-inside-work-tree");
    } catch (error) {
      // No project at all is `git()`'s own refusal, not an answer about one.
      if (!session.projectRoot) {
        throw error;
      }
      return false;
    }
    try {
      // `check-ignore` exits 0 (resolves) when the path IS ignored, and 1 (throws) when not.
      await git("check-ignore", "-q", ".");
      return false;
    } catch {
      return true;
    }
  }

  /** {@link git} for a command that acts on the project's repository, refused when it has none. */
  async function repoGit(...args: string[]): Promise<string> {
    await requireRepository();
    return git(...args);
  }

  async function requireRepository(): Promise<void> {
    if (!(await hasRepository())) {
      throw new Error(
        "This project is not a git repository of its own. Initialize one to use source control.",
      );
    }
  }

  async function gitStatus(): Promise<GitStatusResult> {
    if (!session.projectRoot) {
      throw new Error("No project open");
    }

    if (!(await hasRepository())) {
      return {
        ahead: 0,
        behind: 0,
        branch: "",
        files: [],
        isRepo: false,
        remotes: [],
      };
    }

    const branchRaw = await git("branch", "--show-current");
    const branch = branchRaw.trim();
    // Every untracked FILE, not its collapsed folder, and only the project's, in the coordinates
    // Every other verb reads: see the dev server's status route.
    const [out, prefix] = await Promise.all([
      git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."),
      readGitPrefix((args) => git(...args)),
    ]);
    const files = parsePorcelainV1(out);
    for (const file of files) {
      file.path = projectRelativePath(prefix, file.path);
      if (file.from !== undefined) {
        file.from = projectRelativePath(prefix, file.from);
      }
    }

    let ahead = 0;
    let behind = 0;
    try {
      ahead = Math.trunc(Number(await git("rev-list", "--count", "@{u}..HEAD"))) || 0;
      behind = Math.trunc(Number(await git("rev-list", "--count", "HEAD..@{u}"))) || 0;
    } catch {
      // No upstream configured
    }

    let remotes: string[] = [];
    try {
      const remotesOut = await git("remote");
      remotes = remotesOut.trim().split("\n").filter(Boolean);
    } catch {
      // No remotes
    }

    return { ahead, behind, branch, files, isRepo: true, remotes };
  }

  async function gitBranches(): Promise<GitBranchesResult> {
    const currentRaw = await repoGit("branch", "--show-current");
    const current = currentRaw.trim();
    const branches = await listBranches((args) => repoGit(...args));
    try {
      const behind = await repoGit("branch", "--no-merged", "HEAD", "--format=%(refname:lstrip=2)");
      return { branches, current, unmerged: behind.split("\n").filter(Boolean) };
    } catch {
      // A repository with no commits, or a detached HEAD, cannot say: leave the answer unknown.
      return { branches, current };
    }
  }

  async function gitLog(params: { limit?: number }): Promise<GitLogEntry[]> {
    const limit = params.limit ?? 50;
    // No commits yet is an empty history, not a failure: `git log` exits 128 on an unborn HEAD.
    // RepoGit first, so a folder that is not a repository still fails as it always has.
    await repoGit("rev-parse", "--git-dir");
    const hasHead = await git("rev-parse", "--verify", "--quiet", "HEAD").then(
      () => true,
      () => false,
    );
    if (!hasHead) {
      return [];
    }
    const output = await repoGit("log", `--max-count=${limit}`, "--format=%H%n%s%n%an%n%aI%n---");
    const entries: GitLogEntry[] = [];
    const chunks = output.trim().split("\n---\n").filter(Boolean);
    for (const chunk of chunks) {
      const [hash, message, author, date] = chunk.split("\n");
      if (hash && message && author && date) {
        entries.push({ author, date, hash, message });
      }
    }
    return entries;
  }

  async function gitStage(params: { files: string[] }): Promise<void> {
    await repoGit("--literal-pathspecs", "add", "--", ...params.files);
  }

  async function gitUnstage(params: { files: string[] }): Promise<void> {
    // With no paths, `reset` would unstage everything.
    if (params.files.length === 0) {
      return;
    }
    // `reset` rather than `restore --staged`, which fails before the first commit.
    await repoGit("--literal-pathspecs", "reset", "-q", "--", ...params.files);
  }

  async function gitCommit(params: { message: string }): Promise<void> {
    // RepoGit first, so a folder that is not a repository fails as every other verb does.
    await repoGit("rev-parse", "--git-dir");
    await git(...(await projectCommitArgs((args) => git(...args), params.message)));
  }

  /** Refuse, in the sandboxed build, a remote that is not HTTPS: `remote` or the branch's own. */
  async function requireHttpsRemote(remote?: string): Promise<void> {
    if (!httpsOnly) {
      return;
    }
    let name = remote;
    if (!name) {
      const current = await repoGit("branch", "--show-current");
      const branch = current.trim();
      name = await git("config", "--get", `branch.${branch}.remote`).then(
        (out) => out.trim() || "origin",
        () => "origin",
      );
    }
    const url = await git("remote", "get-url", name).then(
      (out) => out.trim(),
      () => "",
    );
    // No such remote: git's own message is the better one.
    if (url && !isHttpsRemote(url)) {
      throw new Error(httpsOnlyMessage(url));
    }
  }

  /** The remote git would push `branch` to, read in git's own order, else the default one. */
  async function pushDestination(branch: string): Promise<string> {
    const keys = [`branch.${branch}.pushRemote`, "remote.pushDefault", `branch.${branch}.remote`];
    for (const key of keys) {
      const name = await git("config", "--get", key).then(
        (out) => out.trim(),
        () => "",
      );
      if (name) {
        return name;
      }
    }
    return defaultRemote((args) => git(...args));
  }

  /** Push with tracking: to the default remote when asked to, else to where git would push. */
  async function pushUpstream(toDefault = false): Promise<void> {
    const current = await repoGit("branch", "--show-current");
    const branch = current.trim();
    const target = toDefault
      ? await defaultRemote((args) => git(...args))
      : await pushDestination(branch);
    await requireHttpsRemote(target);
    await repoGit("push", "-u", target, branch || "HEAD");
  }

  async function gitPush(params?: { setUpstream?: boolean }): Promise<void> {
    if (params?.setUpstream) {
      await pushUpstream(true);
      return;
    }
    if (httpsOnly) {
      // A plain push goes to the push remote, which need not be the branch's own.
      const current = await repoGit("branch", "--show-current");
      await requireHttpsRemote(await pushDestination(current.trim()));
    }
    try {
      await requireRepository();
      /* The refusal below is told by git's words, so this push asks for them untranslated.
         `LC_ALL` would override that, so it is kept for the character set only. */
      const { LC_ALL, ...env } = process.env;
      await gitIn({ ...env, ...(LC_ALL && { LC_CTYPE: LC_ALL }), LC_MESSAGES: "C" }, ["push"]);
    } catch (error) {
      /* A branch never pushed. Where the repository's settings let git accept a plain push
         (`push.autoSetupRemote`, say), it never gets here; a push remote alone does not. */
      if (!errorMessage(error).includes("has no upstream branch")) {
        throw error;
      }
      await pushUpstream();
    }
  }

  async function gitPull(): Promise<void> {
    await requireHttpsRemote();
    await pullBranch((args) => repoGit(...args));
  }

  async function gitFetch(): Promise<void> {
    await requireHttpsRemote();
    // A branch deleted on the remote would otherwise stay offered in Branches.
    await repoGit("fetch", "--prune");
  }

  async function gitCheckout(params: { branch: string }): Promise<void> {
    await switchBranch((args) => repoGit(...args), params.branch);
  }

  async function gitCreateBranch(params: { name: string }): Promise<void> {
    await repoGit("checkout", "-b", params.name);
  }

  async function gitDiff(params: { path?: string }): Promise<string> {
    if (params.path) {
      return repoGit("diff", "--", params.path);
    }
    return repoGit("diff");
  }

  async function gitShow(params: { path: string; ref?: string }): Promise<string> {
    const ref = params.ref || "HEAD";
    // `./` so the path resolves against the project root rather than the repository root. See the
    // Same call in the dev server's studio API for what it costs to omit.
    return repoGit("show", `${ref}:./${params.path}`);
  }

  async function gitDiscard(params: { files: string[] }): Promise<void> {
    // `checkout HEAD --` with no paths is a checkout of the commit, which detaches HEAD.
    if (params.files.length === 0) {
      return;
    }
    await restoreFromHead(session.projectRoot ?? "", params.files, (args) => repoGit(...args));
  }

  async function gitInit(): Promise<void> {
    await git("init");
  }

  async function gitAddRemote(params: { name: string; url: string }): Promise<void> {
    if (httpsOnly && !isHttpsRemote(params.url)) {
      throw new Error(httpsOnlyMessage(params.url));
    }
    await repoGit("remote", "add", params.name, params.url);
  }

  return {
    gitStatus,
    gitBranches,
    gitLog,
    gitStage,
    gitUnstage,
    gitCommit,
    gitPush,
    gitPull,
    gitFetch,
    gitCheckout,
    gitCreateBranch,
    gitDiff,
    gitShow,
    gitDiscard,
    gitInit,
    gitAddRemote,
  };
}
