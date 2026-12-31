/// <reference lib="dom" />
/**
 * The Environment section of Publish › Hosting (extensions.md §13.2): every variable the project's
 * server code reads, whether this machine and the Cloudflare deployment have it, and the writes
 * that set it.
 *
 * **A value goes one way.** A secret typed here goes to the platform's local store (`.dev.vars`) or
 * to Cloudflare, and nothing read back is ever a value: the platform lists names. A variable that
 * is not a secret is saved in the project file's `env` key, which the build writes into
 * `wrangler.jsonc` as a `var`.
 *
 * What it last read is kept in {@link environmentGaps}, which the publish checks read: a secret the
 * deployment is missing is a check that is not done.
 *
 * @docs framework/site/environment
 */

import { isFunction } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import { getPlatform, hasPlatform } from "../platform";
import { reactive } from "../reactivity";
import { getCfAccountId, getCfToken } from "../services/cf-settings";
import { updateSiteConfig } from "../site-context";
import { projectState } from "../store";
import { mountEnvironmentSurface } from "../surfaces/settings-environment";
import type {
  EnvironmentActions,
  EnvironmentRowView,
  EnvironmentSurfaceHandle,
  EnvironmentValues,
} from "../surfaces/settings-environment";
import type { CloudflareAuth, EnvironmentVariable, StudioPlatform } from "../types";

/** What the section last read: the variables, and the names each store holds. */
interface EnvironmentRead {
  vars: EnvironmentVariable[];
  local: string[] | null;
  /** The deployment's secret names; null when it was not read. */
  remote: string[] | null;
  /** Why the deployment was not read, when it was meant to be. */
  remoteNote: string;
}

/** The secrets the deployment is missing, as the publish checks read them; null before a read. */
export const environmentGaps = reactive<{ missing: string[] | null }>({ missing: null });

const mounts = new WeakMap<HTMLElement, EnvironmentSurfaceHandle>();
const reads = new WeakMap<HTMLElement, EnvironmentRead>();
const selections = new WeakMap<HTMLElement, string>();

/** The registered platform, or null before one is (early boot). */
function platformOrNull(): StudioPlatform | null {
  return hasPlatform() ? getPlatform() : null;
}

/** Whether the project is built for Cloudflare, so a deployment holds its secrets. */
function buildsForCloudflare(): boolean {
  const adapter = projectState?.projectConfig?.build?.adapter ?? "";
  return adapter.startsWith("cloudflare-");
}

/** Studio's Cloudflare connection, or null when there is none. */
function cloudflareAuth(): CloudflareAuth | null {
  const token = getCfToken();
  const accountId = getCfAccountId();
  return token === "" ? null : { accountId, token };
}

/** Why a push cannot reach the deployment from here; `""` when it can. */
function pushBlocked(platform: StudioPlatform | null): string {
  if (!buildsForCloudflare()) {
    return "This project is not built for Cloudflare";
  }
  if (cloudflareAuth() === null) {
    return "Connect a Cloudflare account first";
  }
  return isFunction(platform?.setRemoteSecrets)
    ? ""
    : "This platform cannot push secrets to Cloudflare";
}

/** One variable's row. */
function rowOf(variable: EnvironmentVariable, read: EnvironmentRead): EnvironmentRowView {
  const inLocal = read.local?.includes(variable.name) ?? false;
  let local: string;
  if (variable.secret) {
    local = inLocal ? "Set" : "Missing";
  } else {
    local = variable.value === undefined ? (inLocal ? "Set" : "Missing") : "In project";
  }
  let remote: string;
  if (!buildsForCloudflare()) {
    remote = "Not deployed there";
  } else if (!variable.secret) {
    remote = variable.value === undefined ? "Missing" : "Written as a var";
  } else if (read.remote === null) {
    remote = "Unknown";
  } else {
    remote = read.remote.includes(variable.name) ? "Set" : "Missing";
  }
  return {
    local,
    name: variable.name,
    neededBy: variable.neededBy.map((who) => (who === "project" ? "This project" : who)).join(", "),
    remote,
  };
}

/** The secrets the deployment does not hold, or null when that is not known. */
function missingRemote(read: EnvironmentRead): string[] | null {
  if (!buildsForCloudflare() || read.remote === null) {
    return null;
  }
  const { remote } = read;
  return read.vars.filter((v) => v.secret && !remote.includes(v.name)).map((v) => v.name);
}

/** The status line for a read. */
function statusOf(read: EnvironmentRead): string {
  if (read.vars.length === 0) {
    return "The project's server code reads no environment variables.";
  }
  const missing = missingRemote(read);
  if (missing !== null && missing.length > 0) {
    return `Cloudflare is missing ${missing.length === 1 ? "a secret" : `${missing.length} secrets`}: ${missing.join(", ")}.`;
  }
  return read.remoteNote || "Every variable the deployment needs is set.";
}

/** What to draw for a container. */
function valuesFor(container: HTMLElement, error = ""): EnvironmentValues {
  const platform = platformOrNull();
  const read = reads.get(container);
  const vars = read?.vars ?? [];
  const selected = selections.get(container) ?? vars[0]?.name ?? "";
  return {
    canSaveLocal: isFunction(platform?.setSecrets),
    error,
    pushBlocked: pushBlocked(platform),
    rows: read ? read.vars.map((variable) => rowOf(variable, read)) : [],
    selected,
    selectedSecret: vars.find((variable) => variable.name === selected)?.secret ?? true,
    status: read ? statusOf(read) : "Reading what the project needs…",
  };
}

/** Read the variables and the names each store holds. */
async function readEnvironment(platform: StudioPlatform): Promise<EnvironmentRead> {
  const { vars } = isFunction(platform.environment) ? await platform.environment() : { vars: [] };
  const local = isFunction(platform.listSecrets) ? await platform.listSecrets() : null;
  let remote: string[] | null = null;
  let remoteNote = "";
  const auth = cloudflareAuth();
  if (buildsForCloudflare() && vars.some((variable) => variable.secret)) {
    if (auth === null || !isFunction(platform.remoteSecrets)) {
      remoteNote = "Connect a Cloudflare account above to check the deployment's secrets.";
    } else {
      try {
        const answer = await platform.remoteSecrets(auth);
        remote = answer.names;
      } catch (error) {
        remoteNote = `Could not read the deployment's secrets: ${errorMessage(error)}`;
      }
    }
  }
  return { local, remote, remoteNote, vars };
}

/** Read again and redraw. */
async function refresh(container: HTMLElement): Promise<void> {
  const platform = platformOrNull();
  if (platform === null) {
    return;
  }
  let error = "";
  try {
    const read = await readEnvironment(platform);
    reads.set(container, read);
    environmentGaps.missing = missingRemote(read);
  } catch (error_) {
    error = `Could not read the environment: ${errorMessage(error_)}`;
  }
  mounts.get(container)?.update(valuesFor(container, error));
}

/** Run one write, then empty the field and read again; a failure is said in the section. */
async function write(container: HTMLElement, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    mounts.get(container)?.clearValue();
    await refresh(container);
  } catch (error) {
    mounts.get(container)?.update({ error: errorMessage(error) });
  }
}

/** The actions bound to one container. */
function actionsFor(container: HTMLElement): EnvironmentActions {
  const selected = () => selections.get(container) ?? valuesFor(container).selected;
  return {
    pushRemote: (value) => {
      const auth = cloudflareAuth();
      const push = platformOrNull()?.setRemoteSecrets;
      if (auth === null || push === undefined) {
        return;
      }
      void write(container, async () => {
        await push(auth, { set: { [selected()]: value } });
      });
    },
    refresh: () => {
      void refresh(container);
    },
    saveLocal: (value) => {
      const save = platformOrNull()?.setSecrets;
      if (save === undefined) {
        return;
      }
      void write(container, async () => {
        await save({ set: { [selected()]: value } });
      });
    },
    saveProject: (value) => {
      const name = selected();
      const env = projectState?.projectConfig?.env ?? {};
      void write(container, () =>
        updateSiteConfig({ env: { ...env, [name]: { ...env[name], value } } }),
      );
    },
    select: (name) => {
      selections.set(container, name);
      mounts.get(container)?.update(valuesFor(container));
    },
  };
}

/**
 * Draw the Environment section into `container`, or bring a standing one up to date, and read what
 * the project needs.
 *
 * @param container - The node Hosting announced for it.
 */
export function renderEnvironmentSection(container: HTMLElement): void {
  const standing = mounts.get(container);
  if (standing?.connected()) {
    standing.update(valuesFor(container));
  } else {
    standing?.dispose();
    mounts.set(
      container,
      mountEnvironmentSurface(container, valuesFor(container), actionsFor(container)),
    );
  }
  void refresh(container);
}

/**
 * Take the section out of a container its host is leaving. Idempotent.
 *
 * @param container - The node it was drawn into.
 */
export function disposeEnvironmentSection(container: HTMLElement): void {
  mounts.get(container)?.dispose();
  mounts.delete(container);
}
