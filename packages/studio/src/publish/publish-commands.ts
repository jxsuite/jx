/**
 * Publish-commands.ts — the `Publish:` family (`docs/studio/publish.md`), defined beside the deploy
 * it drives.
 *
 * Two unrelated operations were called "Publish" and neither was a command. `publishToGithub`
 * created a git repository; `openPublishPanel` connected Cloudflare Pages — and it had **zero call
 * sites in `src/`**, reachable only through the screenshot runner's seed, so the one flow that
 * ships a site was, in the shipped app, unreachable. The toolbar's Publish button had already gone
 * with the toolbar, and nothing replaced it.
 *
 * Five records, always reachable, each disabled with the one sentence that says why:
 *
 * | id                      | what it does                                                |
 * | ----------------------- | ----------------------------------------------------------- |
 * | `publish.setUp`         | opens the provider connection flow                          |
 * | `publish.deploy`        | pushes the branch and asks Cloudflare what it did with it   |
 * | `publish.openDashboard` | opens the connected Pages project on Cloudflare             |
 * | `publish.quick`         | opens the quick publish dialog (the chevron beside Publish) |
 * | `publish.open`          | shows the Publish workspace, on one of its four sub-tabs    |
 *
 * **`runDeploy` is an Activity, not a toast.** A deploy pushes a branch and then waits on a build
 * that is happening somewhere else; that is the definition of the long operation §16.4 gave the
 * Activity tab, and `fail()` raises the Problem so the failure outlives the run and carries a
 * Retry. The caller therefore never also notifies (§16).
 *
 * **No credential is read here.** Whether a provider is reachable is a capability question, and
 * whether one is connected is a `project.json` question; the token that proves it is read only by
 * `platforms/devserver.ts` on its way to the same-origin proxy (`studio.md` §15 rule 1).
 *
 * **The panel, the workspace and the quick dialog are imported lazily** so this module carries no
 * DOM at import time: `commands/app-commands.ts` is loaded by three CI checks in a bare Bun
 * process, and a module that opens a modal at import would break all three.
 */

import { getPlatform } from "../platform";
import { beginActivity } from "../panels/activity-panel";
import { currentDeploy, noteDeployment, noteLatestKnownDeployment } from "./deploy-checklist";
import { errorMessage } from "@jxsuite/schema/parse";
import { pushRefusedByRule } from "../platform-errors";
import { clearRefusedPush, offerBranchForRefusedPush } from "./protected-branch";
import { noteSyncBranch } from "./sync-problem";
import { refreshGitStatus, withGitVerb } from "./source-control";
import { listDeployments } from "./pages-service";
import { shell } from "../shell";
import { activeRegistry } from "../commands/active-registry";
import { argsSchema, enumArg, enumProperty } from "../commands/command-args";
import { PUBLISH_TABS } from "./publish-ids";
import type { PagesDeploymentInfo } from "./pages-service";
import type { GitStatusResult } from "../types";
import type { AnyCommand, CommandRegistry } from "../commands/registry";
import type { CommandArgValues } from "../commands/command-args";

/**
 * How long the deploy waits for Cloudflare to admit the push happened.
 *
 * Six attempts five seconds apart: a Pages build takes minutes, so this is not "wait for the build"
 * — it is "wait for the deployment RECORD", which appears within seconds of the push. The activity
 * says which of the two it is waiting for, because a progress line that implies the former and
 * delivers the latter is the dishonesty §16.4 exists to end.
 *
 * `unchangedAttempts` is the shorter wait of a push with nothing to send, where no record is
 * expected. It is not zero, because a push made just before may not be listed yet.
 */
export const DEPLOY_POLL = {
  attempts: 6,
  unchangedAttempts: 2,
  readMs: 10_000,
  delayMs: 5000,
} as const;

/** Cloudflare's dashboard, for a connected project. */
export function dashboardUrl(accountId: string, projectName: string): string {
  return `https://dash.cloudflare.com/${accountId}/pages/view/${projectName}`;
}

async function sleep(ms: number): Promise<void> {
  if (ms > 0) {
    await new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  }
}

class StalledError extends Error {
  override name = "StalledError";
}

/** `work`, or a rejection once `ms` have passed without it. */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new StalledError("Cloudflare did not answer in time."));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What git says is about to be pushed, or undefined when it cannot say.
 *
 * Read now, not off `shell.git.status`: the cached status is empty until something has asked for
 * it, and can be older than the commit being deployed. Bounded, so it cannot hold the push up.
 */
async function statusBeforePush(ms: number): Promise<GitStatusResult | undefined> {
  try {
    return await within(getPlatform().gitStatus(), ms);
  } catch {
    return undefined;
  }
}

/**
 * Whether the push has no commit to send, to a branch Cloudflare has already built.
 *
 * A host that holds the git pushes at commit time, so its count says nothing about what is new. A
 * branch with no upstream counts none ahead too, which is why Cloudflare must know the branch.
 */
function pushAddsNothing(
  status: GitStatusResult | undefined,
  rows: readonly PagesDeploymentInfo[],
): boolean {
  return (
    !getPlatform().gitHosted &&
    status?.ahead === 0 &&
    rows.some((row) => row.branch === status.branch)
  );
}

/**
 * Push the current branch and report what Cloudflare made of it.
 *
 * @param options - Poll shape, so a test does not wait 30 real seconds, and the summary of the
 *   commit being deployed, which names the branch a protected branch's refusal offers.
 * @returns Whether the push succeeded — NOT whether the build did, which is Cloudflare's to say.
 */
export async function runDeploy(
  options: { attempts?: number; readMs?: number; delayMs?: number; summary?: string } = {},
): Promise<boolean> {
  const deploy = currentDeploy();
  // Aborted by the activity's Cancel; the poll loop checks it between attempts.
  const cancellation = new AbortController();
  const activity = beginActivity({
    cancel: () => {
      cancellation.abort();
    },
    source: "Publish",
    status: "Starting…",
    steps: ["Push to the remote", "Ask Cloudflare for the deployment"],
    title: "Deploy",
  });

  // What Cloudflare already holds, so an earlier push's deployment is never reported as this one's.
  let before: Awaited<ReturnType<typeof listDeployments>> | undefined;
  let unread = "";
  if (deploy) {
    activity.setStatus("Asking Cloudflare what it already holds…");
    try {
      // Bounded, so a Cloudflare that stalls cannot hold the push up.
      before = await within(listDeployments(deploy), options.readMs ?? DEPLOY_POLL.readMs);
    } catch (error) {
      unread = errorMessage(error);
    }
  }

  activity.step("Push to the remote");
  // Asked before the push, which leaves nothing ahead whatever it sent.
  const status = before ? await statusBeforePush(options.readMs ?? DEPLOY_POLL.readMs) : undefined;
  const unchanged = before ? pushAddsNothing(status, before) : false;
  try {
    const synced = await noteSyncBranch();
    await getPlatform().gitPush({ setUpstream: true });
    clearRefusedPush();
    await synced();
    activity.log("Pushed the current branch.");
  } catch (error) {
    // Logged BEFORE the failure: `fail()` snapshots the log into the Problem's `detail`, so a line
    // Appended afterwards would be visible in the Activity row and absent from the report of it.
    const output = errorMessage(error);
    activity.log(output);
    if (pushRefusedByRule(output)) {
      /* The branch's rules refuse a direct push, so nothing will deploy from it. The failure says
         that in words, and the way on (a branch of its own and a pull request) is offered next. */
      activity.fail("This branch is protected on GitHub and refused the push.", {
        action: "git.push",
      });
      // A verb of its own, so a status read the watcher asks for meanwhile cannot clear its busy flag.
      await withGitVerb(() =>
        offerBranchForRefusedPush(output, {
          refresh: refreshGitStatus,
          summary: options.summary ?? "",
        }),
      );
      return false;
    }
    activity.fail("Could not push to the remote.", { action: "git.push" });
    return false;
  }

  if (!deploy) {
    // Reachable when `enablement` was true at click time and the config changed underneath — a
    // Push is still a real outcome, so this ends as a success that says exactly what it did.
    activity.done("Pushed. No provider is connected, so nothing was asked to build it.");
    return true;
  }

  activity.step("Ask Cloudflare for the deployment");
  if (!before) {
    // With nothing to compare against, no row can be called this push's.
    activity.log(unread);
    activity.done("Pushed. Publish › Deploys lists what Cloudflare did with it.");
    return true;
  }
  // With the branch unknown, only a deployment that names none can be claimed.
  const branch = status?.branch ?? shell.git.status?.branch;
  const seen = new Set(before.map((row) => row.id));
  const fullAttempts = options.attempts ?? DEPLOY_POLL.attempts;
  const attempts = unchanged ? Math.min(fullAttempts, DEPLOY_POLL.unchangedAttempts) : fullAttempts;
  const delayMs = options.delayMs ?? DEPLOY_POLL.delayMs;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (cancellation.signal.aborted) {
      return false;
    }
    let info;
    try {
      const rows = await within(listDeployments(deploy), options.readMs ?? DEPLOY_POLL.readMs);
      info = rows.find((row) => !seen.has(row.id) && (!row.branch || row.branch === branch));
    } catch (error) {
      activity.log(errorMessage(error));
      // A slow answer is asked for again; the push has already succeeded.
      if (!(error instanceof StalledError)) {
        activity.fail("Cloudflare did not answer.", { action: "publish.deploy" });
        return false;
      }
    }
    if (info) {
      noteDeployment(info);
      activity.log(`${info.stage}: ${info.status} — ${info.url}`);
      activity.done(`${info.stage}: ${info.status}`);
      return true;
    }
    await sleep(delayMs);
  }
  if (cancellation.signal.aborted) {
    return false;
  }
  // Not this push's, so the checklist keeps it as the latest known and says nothing newer came.
  const [latest] = before;
  if (latest) {
    noteLatestKnownDeployment(latest);
  } else {
    noteDeployment(null);
  }
  activity.done(
    before.length > 0
      ? "Pushed. Cloudflare has not reported a new deployment yet."
      : "Pushed. Cloudflare has not reported a deployment yet.",
  );
  return true;
}

/**
 * The five records.
 *
 * Whether the host can reach Cloudflare is `ctx.capability.publish` (presence of the PAL's
 * `cfApi`), so the family's refusals read the context like every other PAL difference does (§13.4)
 * rather than asking the platform from inside a predicate.
 */
export function publishCommands(): AnyCommand[] {
  return [
    {
      category: "Publish",
      id: "publish.setUp",
      level: "project",
      menus: ["commandbar/overflow", "palette"],
      group: "8_publish",
      /* THE CAPABILITY TERM BELONGS TO THE WHOLE FAMILY, not to its first member. All three of
         these reach Cloudflare, and only this one asked whether the host can: `currentDeploy()`
         reads config stored IN THE PROJECT, so a repository cloned or scaffolded with a deploy
         already configured carries it onto a host whose PAL has no `cfApi`. In that state Set Up
         Publishing was correctly disabled while Deploy was enabled and ran — pushing the branch,
         then failing at `latestDeployment` with "Cloudflare did not answer" after the push had
         already gone out. The refusal that was meant to protect the family guarded one third. */
      requires: "an open project on a platform that can reach the Cloudflare API",
      when: (ctx) => ctx.project.open,
      // `when` already asked about the project.
      enablement: (ctx) => ctx.capability.publish,
      /* No `aiTool`, by `studio-ui-guidelines.md` §12.4's second rule: an auth flow that waits on a
         person, with credentials. */
      run: async () => {
        const { openPublishPanel } = await import("./publish-panel");
        openPublishPanel();
      },
      title: "Set Up Publishing",
    },
    {
      category: "Publish",
      id: "publish.deploy",
      level: "project",
      menus: ["commandbar/overflow", "palette"],
      group: "8_publish",
      requires:
        "a repository with a remote and a connected deploy provider, on a platform that can " +
        "reach the Cloudflare API",
      when: (ctx) => ctx.project.open,
      enablement: (ctx) =>
        ctx.project.isRepo && currentDeploy() !== undefined && ctx.capability.publish,
      /* No `aiTool`, by `studio-ui-guidelines.md` §12.4's third rule: remote and irreversible, the
         same class as `packages.remove`. */
      run: async () => {
        await runDeploy();
      },
      title: "Deploy",
    },
    {
      category: "Publish",
      id: "publish.openDashboard",
      level: "project",
      menus: ["commandbar/overflow", "palette"],
      group: "8_publish",
      requires: "a connected deploy provider, on a platform that can reach the Cloudflare API",
      when: (ctx) => ctx.project.open,
      enablement: (ctx) => currentDeploy() !== undefined && ctx.capability.publish,
      run: () => {
        const deploy = currentDeploy();
        if (deploy) {
          window.open(dashboardUrl(deploy.accountId, deploy.projectName), "_blank", "noopener");
        }
      },
      title: "Open Deployment Dashboard",
    },
    {
      category: "Publish",
      id: "publish.quick",
      level: "project",
      /* Overflow and palette, never `commandbar/primary`: the Command Bar draws it as the chevron
         beside the Publish workspace tab (studio.md §22.2), which is a rendering of this record,
         and publishing is a workspace rather than a primary verb. */
      menus: ["commandbar/overflow", "palette"],
      group: "8_publish",
      requires: "a project tracked by git",
      when: (ctx) => ctx.project.open,
      enablement: (ctx) => ctx.project.isRepo,
      /* No `aiTool`, by `studio-ui-guidelines.md` §12.4's first rule: it opens a dialog for a
         person, and what that dialog publishes is the person's to send. */
      run: async () => {
        const { openQuickPublish } = await import("./publish-quick");
        openQuickPublish();
      },
      title: "Quick Publish",
    },
    {
      args: argsSchema(
        {
          tab: enumProperty(
            PUBLISH_TABS,
            "Which view of the Publish workspace to show: review (the changes and where they " +
              "go), deploys (the live site and its deployments), branches, or hosting (where the " +
              "project is saved and hosted). Defaults to the view the workspace was left on.",
          ),
        },
        [],
      ),
      category: "Publish",
      id: "publish.open",
      level: "project",
      /* `never`, for the reason `styles.open` gives: the palette's way into Publish is
         `workspace.focus.publish` ("Go to Publish"), and a second row running the same switch would
         be the same action under a second name. This is the scripted door, and `tab` is what it can
         say that the chord cannot: the quick dialog's Review all and the screenshot manifest name
         it. */
      menus: ["never"],
      group: "8_publish",
      requires: "an open project",
      enablement: (ctx) => ctx.project.open,
      /* No `aiTool`, by `studio-ui-guidelines.md` §12.4's first rule: it shows a surface. */
      run: async (_commandCtx, args: CommandArgValues) => {
        const tab =
          args["tab"] === undefined ? null : enumArg("publish.open", args, "tab", PUBLISH_TABS);
        const registry = activeRegistry();
        if (!registry) {
          throw new Error('command "publish.open" needs the window\'s command registry');
        }
        await registry.run("view.setWorkspace", { workspace: "publish" });
        if (tab !== null) {
          const { showPublishTab } = await import("./publish-workspace");
          showPublishTab(tab);
        }
      },
      title: "Show Publish",
    },
  ];
}

/** Register the `Publish:` family. */
export function registerPublishCommands(registry: CommandRegistry): void {
  registry.registerAll(publishCommands());
}
