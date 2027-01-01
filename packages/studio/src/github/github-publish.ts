/// <reference lib="dom" />
/**
 * Create a GitHub repository for a local project, add it as `origin`, and push.
 *
 * **This is not publishing, and it used to say it was.** Two unrelated operations shared the verb
 * (`docs/studio/publish.md`): this one creates a git repository, and `publish/publish-panel.ts`
 * connects a hosting provider that then builds the site. A user who wanted the second and found the
 * first got a GitHub repository and no site, and a user who wanted the first read "Publish to
 * GitHub" and reasonably expected a URL. The function, the dialog headline, the activity title and
 * the notification source now all say _Create GitHub Repository_; `Publish:` belongs to
 * `publish/publish-commands.ts`.
 *
 * **It is an Activity, not three toasts.** Three `notify.info` lines sharing one key replaced each
 * other in a corner while a multi-second, three-request, partially-committing operation ran with no
 * log and no cancel — and its middle step (`gitAddRemote`) had no error path at all, so a remote
 * that already existed failed the push with a message about pushing. `beginActivity` gives it the
 * ordered steps, the captured log, and `fail()`, which raises the Problem the failure needs and
 * carries the log as its detail (§16.4). The caller therefore never also notifies.
 *
 * **The dialog is a document.** `surfaces/github-publish.json` collects the name, the description
 * and the visibility; this module keeps the requests and the activity; on the desktop the launcher
 * holds the token. What it used to be is worth recording, because it is the shape every converted
 * surface starts from: three `ref()` callbacks holding three Spectrum controls, read for their
 * `.value` at the moment confirm fired. Nothing owned the reader's answer until the answer was
 * needed.
 */

import { errorMessage } from "@jxsuite/schema/parse";
import { layerHost } from "../ui/layers";
import { openGithubPublishSurface } from "../surfaces/github-publish";
import { authenticateGithub, getGithubToken, nativeGithubAuth } from "./github-auth";
import { beginActivity } from "../panels/activity-panel";
import { getPlatform } from "../platform";
import { clearRefusedPush } from "../publish/protected-branch";
import { noteSyncBranch } from "../publish/sync-problem";
import { notify } from "../services/notify";
import type { RepoOptions } from "../surfaces/github-publish";
import type { GithubRepositoryResult } from "./github-auth";
import type { DialogLayerHandle } from "../ui/surface";

interface GithubErrorResponse {
  errors?: { message?: string }[];
  message?: string;
}

interface GithubRepoResponse {
  clone_url: string;
  html_url: string;
}

/**
 * What the dialog collects.
 *
 * Defined by the surface now and re-exported under the name this module has always exported, so the
 * record and the document that fills it have one definition between them.
 */
export type { RepoOptions } from "../surfaces/github-publish";

/** The ordered steps, named once so the activity and its tests cannot disagree. */
export const REPO_STEPS = ["Create the repository", "Add the remote", "Push"] as const;

/**
 * Ask for the repository's name, description and visibility.
 *
 * The promise is this module's, not the surface's: the dialog reports three answers as callbacks
 * and lets the flow decide what each one means, so `resolve` happens here and closing the dialog is
 * a consequence of that rather than the thing that produces the value. `settle` is guarded because
 * both ends arrive — confirming closes the dialog, which raises `onClosed` behind it, and a
 * resolved promise must not be re-resolved with `null` a tick later.
 *
 * An empty name falls back to the project's, exactly as the template's `|| projectName` did. That
 * belongs to the flow: the field is empty because the reader emptied it, and the surface would be
 * lying about its own state if it reported a name nobody typed.
 */
function askForRepoOptions(projectName: string): Promise<RepoOptions | null> {
  return new Promise((resolve) => {
    let answered = false;
    const settle = (value: RepoOptions | null): void => {
      if (answered) {
        return;
      }
      answered = true;
      resolve(value);
    };
    const handle: DialogLayerHandle = openGithubPublishSurface({
      layer: layerHost("dialog"),
      name: projectName,
      onCancel: () => {
        handle.close();
      },
      onClosed: () => {
        settle(null);
      },
      onConfirm: (values) => {
        settle({ ...values, name: values.name || projectName });
        handle.close();
      },
    });
  });
}

/**
 * Create the repository: through the launcher on the desktop, which holds the token, and with the
 * browser's own device-flow token otherwise. Refusal is a value either way.
 */
async function requestRepository(opts: RepoOptions): Promise<GithubRepositoryResult> {
  const native = nativeGithubAuth();
  if (native) {
    try {
      return await native.createRepository(opts);
    } catch (error) {
      return { detail: errorMessage(error), ok: false, reason: "refused" };
    }
  }

  const token = getGithubToken();
  if (token === null) {
    return { detail: "No GitHub account is signed in.", ok: false, reason: "signed-out" };
  }
  let response: Response;
  try {
    response = await fetch("https://api.github.com/user/repos", {
      body: JSON.stringify({
        auto_init: false,
        description: opts.description,
        name: opts.name,
        private: opts.isPrivate,
      }),
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    });
  } catch (error) {
    return { detail: errorMessage(error), ok: false, reason: "unreachable" };
  }

  if (!response.ok) {
    let body: GithubErrorResponse = {};
    try {
      /* SAFETY: GitHub's REST API answers a failed request with a JSON body carrying `message` and,
         For a validation failure, an `errors` array; both are optional here and read with fallbacks. */
      body = (await response.json()) as GithubErrorResponse;
    } catch {
      // A body that is not JSON (a proxy's error page) falls through to the status line.
    }
    return {
      detail: body.errors?.[0]?.message || body.message || `GitHub answered ${response.status}.`,
      ok: false,
      reason: "refused",
    };
  }

  /* SAFETY: `response.ok` was checked above, and a successful `POST /user/repos` answers with the
     Full repository object, of which `clone_url` and `html_url` are required members. */
  const repo = (await response.json()) as GithubRepoResponse;
  return { cloneUrl: repo.clone_url, htmlUrl: repo.html_url, ok: true };
}

/**
 * Full "Create GitHub Repository" flow: 1. Authenticate (or reuse a stored token) 2. Prompt for
 * repo name / visibility 3. Create the repo via the GitHub API 4. Add remote + push
 *
 * A failed sign-in returns `false` having already reported itself — `github-auth.ts` owns that
 * message, because "GitHub is unreachable from a browser" is not a fact about creating a
 * repository.
 *
 * @param {{ projectName: string }} opts
 * @returns {Promise<boolean>} True if the repository was created and pushed.
 */
export async function createGithubRepository({ projectName }: { projectName: string }) {
  if (!(await authenticateGithub())) {
    return false;
  }

  const repoOpts = await askForRepoOptions(projectName);

  if (!repoOpts) {
    return false;
  }

  const activity = beginActivity({
    source: "Source Control",
    status: `Creating ${repoOpts.name}…`,
    steps: [...REPO_STEPS],
    title: "Create GitHub repository",
  });

  activity.step(REPO_STEPS[0]);
  const created = await requestRepository(repoOpts);
  if (!created.ok) {
    activity.log(created.detail);
    if (created.reason === "signed-out") {
      activity.fail("Sign in to GitHub to create the repository.", {
        action: "git.signInToGithub",
      });
    } else {
      activity.fail(
        created.reason === "unreachable"
          ? "Could not reach GitHub to create the repository."
          : "Could not create the GitHub repository.",
        { action: "git.createGithubRepository" },
      );
    }
    return false;
  }

  const repo = { clone_url: created.cloneUrl, html_url: created.htmlUrl };
  activity.log(`Created ${repo.html_url}`);
  const platform = getPlatform();

  activity.step(REPO_STEPS[1]);
  try {
    await platform.gitAddRemote("origin", repo.clone_url);
  } catch (error) {
    // The remote had no error path at all before this, so an `origin` that already existed
    // Surfaced as a push failure describing the push.
    activity.log(errorMessage(error));
    activity.fail("The repository was created, but the remote could not be added.", {
      action: "view.setWorkspace",
      actionArgs: { workspace: "publish" },
    });
    return false;
  }

  activity.step(REPO_STEPS[2]);
  try {
    const synced = await noteSyncBranch();
    await platform.gitPush({ setUpstream: true });
    clearRefusedPush();
    await synced();
  } catch (error) {
    activity.log(errorMessage(error));
    activity.fail("The repository was created, but the push failed.", {
      action: "git.push",
    });
    return false;
  }

  // Lazy import breaks the github-publish ↔ source-control module cycle
  const { refreshGitStatus } = await import("../publish/source-control");
  await refreshGitStatus();
  activity.done(repo.html_url);
  notify.success(`Repository created: ${repo.html_url}`, { key: "github.repo" });
  return true;
}
