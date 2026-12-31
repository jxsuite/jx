/**
 * Tests for src/settings/environment-section.ts and the document it mounts,
 * `src/surfaces/settings-environment.{json,ts}`: Publish › Hosting's list of the variables the
 * project's server code reads, and the form that writes them (extensions.md §13.2).
 *
 * What is pinned is the one-way rule: a value typed here goes to `setSecrets`, `setRemoteSecrets`
 * or the project file, the field is emptied once it has, and nothing drawn is ever a value. The
 * platform members are stubbed per test, and Studio's Cloudflare connection is the stored setting.
 */
import { flush, installMockPlatform, resetStudioState, resetWorkspaceWithTab } from "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { projectState } from "../src/store";
import { resetProjectConfigDocument } from "../src/tabs/project-config";
import { clearCfConnection, setCfAccountId, setCfToken } from "../src/services/cf-settings";
import {
  disposeEnvironmentSection,
  environmentGaps,
  renderEnvironmentSection,
} from "../src/settings/environment-section";
import { publishChecks } from "../src/publish/publish-changes";
import type { ProjectConfig } from "@jxsuite/schema/types";
import type {
  CloudflareAuth,
  EnvironmentVariable,
  KeyValuePatch,
  StudioPlatform,
} from "../src/types";

const VARS: EnvironmentVariable[] = [
  { name: "BETTER_AUTH_SECRET", neededBy: ["Auth"], secret: true },
  { name: "FROM", neededBy: ["project"], secret: false, value: "hi@x.dev" },
  { name: "PLAIN", neededBy: ["project", "Mail"], secret: false },
];

const WORKERS: ProjectConfig = { build: { adapter: "cloudflare-workers" } };

/** The environment members a test can take away. */
type EnvironmentMember =
  | "environment"
  | "listSecrets"
  | "remoteSecrets"
  | "setRemoteSecrets"
  | "setSecrets";

/** A platform with the environment members, recording each write, less any `without` names. */
function members(overrides: Partial<StudioPlatform> = {}, without: EnvironmentMember[] = []) {
  const local: KeyValuePatch[] = [];
  const remote: KeyValuePatch[] = [];
  const writes = { local, remote };
  const platform: Partial<StudioPlatform> = {
    environment: async () => ({ vars: VARS }),
    listSecrets: async () => ["PLAIN"],
    remoteSecrets: async () => ({ names: [], target: { kind: "workers", name: "w" } }),
    setRemoteSecrets: async (_auth, patch) => {
      writes.remote.push(patch);
      return { names: ["BETTER_AUTH_SECRET"], target: { kind: "workers", name: "w" } };
    },
    setSecrets: async (patch) => {
      writes.local.push(patch);
      return { names: ["PLAIN"], ok: true };
    },
    ...overrides,
  };
  for (const name of without) {
    delete platform[name];
  }
  return { platform, writes };
}

/** Draw the section into a connected container and let it read. */
async function setup(
  cfg: ProjectConfig,
  overrides: Partial<StudioPlatform> = {},
  without: EnvironmentMember[] = [],
) {
  const { platform, writes } = members(overrides, without);
  const { state } = installMockPlatform(platform);
  resetStudioState({ projectConfig: cfg });
  const container = document.createElement("div");
  document.body.append(container);
  renderEnvironmentSection(container);
  await flush(6);
  return { container, state, writes };
}

/** Each row's cells, by part, under the header row. */
function rows(container: HTMLElement): string[][] {
  return [...container.querySelectorAll('[part="row"][data-variable]')].map((row) =>
    ["name", "needed-by", "local", "remote"].map(
      (part) => row.querySelector(`[part="${part}"]`)?.textContent.trim() ?? "",
    ),
  );
}

function status(container: HTMLElement): string {
  return container.querySelector('[part="status"]')?.textContent.trim() ?? "";
}

function errorText(container: HTMLElement): string {
  return container.querySelector('[part="section-error"]')?.textContent.trim() ?? "";
}

/** Choose a variable on the native select, as a reader does. */
async function choose(container: HTMLElement, name: string): Promise<void> {
  const select = container.querySelector('[part="variable"] select');
  if (!(select instanceof HTMLSelectElement)) {
    throw new TypeError("no variable <select>");
  }
  select.value = name;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await flush(4);
}

/** Type into the value field's native input. */
async function type(container: HTMLElement, value: string): Promise<HTMLInputElement> {
  const input = container.querySelector('[part="value"] input');
  if (!(input instanceof HTMLInputElement)) {
    throw new TypeError("no value <input>");
  }
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await flush(4);
  return input;
}

/** Click a form button by part, and let the write settle. */
async function press(container: HTMLElement, part: string): Promise<void> {
  const button = container.querySelector(`[part="${part}"]`);
  if (!(button instanceof HTMLElement)) {
    throw new TypeError(`no ${part} button`);
  }
  button.click();
  await flush(8);
}

function disabled(container: HTMLElement, part: string): boolean {
  const button = container.querySelector(`[part="${part}"]`);
  return button !== null && "disabled" in button && button.disabled === true;
}

beforeEach(() => {
  resetProjectConfigDocument();
  resetWorkspaceWithTab();
  setCfToken("cf-token");
  setCfAccountId("0123456789abcdef0123456789abcdef");
  environmentGaps.missing = null;
});

afterEach(() => {
  clearCfConnection();
  resetProjectConfigDocument();
  document.body.replaceChildren();
});

describe("the Environment section", () => {
  test("lists each variable, who needs it, and where it is set", async () => {
    const { container } = await setup(WORKERS);
    expect(rows(container)).toEqual([
      ["BETTER_AUTH_SECRET", "Auth", "Missing", "Missing"],
      ["FROM", "This project", "In project", "Written as a var"],
      ["PLAIN", "This project, Mail", "Set", "Missing"],
    ]);
    expect(status(container)).toBe("Cloudflare is missing a secret: BETTER_AUTH_SECRET.");
    expect(environmentGaps.missing).toEqual(["BETTER_AUTH_SECRET"]);
  });

  test("a missing secret is a publish check that is not done", async () => {
    await setup(WORKERS);
    const check = publishChecks().find((entry) => entry.key === "environment");
    expect(check?.state).toBe("todo");
    expect(check?.text).toContain("BETTER_AUTH_SECRET");
  });

  test("a secret saved on this machine goes to setSecrets, and the field empties", async () => {
    const { container, writes } = await setup(WORKERS);
    await choose(container, "BETTER_AUTH_SECRET");
    expect(disabled(container, "save-local")).toBe(true);
    const input = await type(container, "s3cret");
    expect(input.type).toBe("password");
    expect(disabled(container, "save-project")).toBe(true);
    await press(container, "save-local");
    expect(writes.local).toEqual([{ set: { BETTER_AUTH_SECRET: "s3cret" } }]);
    expect(input.value).toBe("");
    expect(container.textContent).not.toContain("s3cret");
  });

  test("a refused button says why", async () => {
    const { container } = await setup(WORKERS);
    const why = (part: string): string | null =>
      container.querySelector(`[part="${part}"] [part="control"]`)!.getAttribute("title");
    await choose(container, "BETTER_AUTH_SECRET");
    expect(why("save-local")).toBe("Type a value first");
    expect(why("push-remote")).toBe("Type a value first");
    expect(why("save-project")).toBe("A secret is never saved in the project file");
    await type(container, "x");
    expect(why("save-local")).toBeNull();
    await choose(container, "PLAIN");
    expect(why("push-remote")).toBe("Only a secret is pushed to Cloudflare");
    clearCfConnection();
    await press(container, "refresh");
    expect(why("push-remote")).toBe("Connect a Cloudflare account first");
  });

  test("a secret pushed to Cloudflare goes to setRemoteSecrets with the stored connection", async () => {
    const setRemoteSecrets = mock(async (_auth: CloudflareAuth, _patch: KeyValuePatch) => ({
      names: ["BETTER_AUTH_SECRET"],
      target: { kind: "workers" as const, name: "w" },
    }));
    const { container } = await setup(WORKERS, { setRemoteSecrets });
    await choose(container, "BETTER_AUTH_SECRET");
    await type(container, "v");
    await press(container, "push-remote");
    expect(setRemoteSecrets.mock.calls).toEqual([
      [
        { accountId: "0123456789abcdef0123456789abcdef", token: "cf-token" },
        { set: { BETTER_AUTH_SECRET: "v" } },
      ],
    ]);
  });

  test("a value that is not secret is saved in the project file", async () => {
    const { container } = await setup(WORKERS);
    await choose(container, "PLAIN");
    const input = await type(container, "hello");
    expect(input.type).toBe("text");
    expect(disabled(container, "push-remote")).toBe(true);
    await press(container, "save-project");
    expect(projectState?.projectConfig?.env).toEqual({ PLAIN: { value: "hello" } });
  });

  test("a refused write is said in the section", async () => {
    const { container } = await setup(WORKERS, {
      setSecrets: async () => {
        throw new Error("EROFS");
      },
    });
    await type(container, "x");
    await press(container, "save-local");
    expect(errorText(container)).toBe("EROFS");
  });

  test("without a Cloudflare connection the deployment is not read", async () => {
    clearCfConnection();
    const { container } = await setup(WORKERS);
    expect(rows(container)[0]).toEqual(["BETTER_AUTH_SECRET", "Auth", "Missing", "Unknown"]);
    expect(status(container)).toContain("Connect a Cloudflare account");
    expect(environmentGaps.missing).toBeNull();
    expect(disabled(container, "push-remote")).toBe(true);
  });

  test("a deployment that cannot be read says why", async () => {
    const { container } = await setup(WORKERS, {
      remoteSecrets: async () => {
        throw new Error("Bad token");
      },
    });
    expect(status(container)).toBe("Could not read the deployment's secrets: Bad token");
  });

  test("a project not built for Cloudflare has nothing deployed to check", async () => {
    const { container } = await setup({ build: { adapter: "node" } });
    expect(rows(container).map((row) => row[3])).toEqual([
      "Not deployed there",
      "Not deployed there",
      "Not deployed there",
    ]);
    expect(status(container)).toBe("Every variable the deployment needs is set.");
  });

  test("a project that reads nothing says so, and a failed read is an error", async () => {
    const empty = await setup(WORKERS, { environment: async () => ({ vars: [] }) });
    expect(status(empty.container)).toBe(
      "The project's server code reads no environment variables.",
    );
    const failed = await setup(WORKERS, {
      environment: async () => {
        throw new Error("no project");
      },
    });
    expect(errorText(failed.container)).toBe("Could not read the environment: no project");
  });

  test("a platform without the members still draws, and Refresh reads again", async () => {
    const environment = mock(async () => ({ vars: VARS }));
    const { container } = await setup(WORKERS, { environment }, [
      "listSecrets",
      "remoteSecrets",
      "setRemoteSecrets",
      "setSecrets",
    ]);
    expect(rows(container)[2]).toEqual(["PLAIN", "This project, Mail", "Missing", "Missing"]);
    await type(container, "x");
    expect(disabled(container, "save-local")).toBe(true);
    await press(container, "refresh");
    expect(environment.mock.calls.length).toBe(2);
  });

  test("a write the platform can no longer take, or a read with no platform, does nothing", async () => {
    const { container, writes } = await setup(WORKERS);
    await choose(container, "BETTER_AUTH_SECRET");
    await type(container, "v");
    // The connection and the member go after the form was drawn with them.
    clearCfConnection();
    await press(container, "push-remote");
    Reflect.deleteProperty(globalThis.__jxPlatform ?? {}, "setSecrets");
    await press(container, "save-local");
    expect(writes).toEqual({ local: [], remote: [] });
    const saved = globalThis.__jxPlatform;
    globalThis.__jxPlatform = undefined;
    try {
      await press(container, "refresh");
      expect(rows(container).length).toBe(VARS.length);
    } finally {
      globalThis.__jxPlatform = saved;
    }
  });

  test("taken down before its document mounts, the section draws nothing", async () => {
    installMockPlatform(members().platform);
    resetStudioState({ projectConfig: WORKERS });
    const container = document.createElement("div");
    document.body.append(container);
    renderEnvironmentSection(container);
    // Still mounting: drawing again keeps the one in flight.
    renderEnvironmentSection(container);
    disposeEnvironmentSection(container);
    await flush(6);
    expect(container.querySelector('[part="environment"]')).toBeNull();
  });

  test("drawing again updates the standing document, and dispose takes it down", async () => {
    const { container } = await setup(WORKERS);
    const first = container.firstElementChild;
    renderEnvironmentSection(container);
    await flush(6);
    expect(container.firstElementChild).toBe(first);
    disposeEnvironmentSection(container);
    disposeEnvironmentSection(container);
    expect(container.querySelector('[part="environment"]')).toBeNull();
  });
});
