/**
 * Coverage-gap tests for scattered UI/support modules:
 *
 * - Jxsuite-update: the non-semver dev-build bailout and the missing-capability bailout.
 * - Page-params: the state-less resolveParamBoundState guard.
 */
import { enableContentExtension, installMockPlatform } from "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { applyJxsuiteUpdate, checkJxsuiteUpdate } from "../src/packages/jxsuite-update";
import { invalidateParamValues, resolveParamBoundState } from "../src/page-params";
import { refreshFormats } from "../src/format/format-host";

// ─── Jxsuite update bailouts ─────────────────────────────────────────────────

describe("jxsuite-update bailouts", () => {
  test("a dev build still checks — the target is the registry, not this build's version", async () => {
    /*
     * This USED to bail: the target was `VERSION`, and a dev build's "dev" is not a semver, so no
     * project ever got an update prompt from a dev build. The target is each package's own newest
     * publish now, which a dev build can ask for exactly like a released one. The test build's
     * VERSION is still "dev"; the check no longer cares.
     */
    installMockPlatform({
      packageVersions: async () => [
        { current: "^0.1.0", latest: "0.4.0", name: "@jxsuite/runtime" },
      ],
    });
    expect(await checkJxsuiteUpdate()).toEqual([
      { current: "^0.1.0", dev: false, latest: "0.4.0", name: "@jxsuite/runtime" },
    ]);
  });

  test("applyJxsuiteUpdate without setPackageVersions is a silent no-op", async () => {
    installMockPlatform();
    await applyJxsuiteUpdate([
      { current: "^0.1.0", dev: false, latest: "0.4.0", name: "@jxsuite/runtime" },
    ]);
    expect(document.querySelector(".progress-modal")).toBeNull();
  });
});

// ─── Page params ─────────────────────────────────────────────────────────────

describe("page-params gaps", () => {
  beforeEach(() => {
    invalidateParamValues();
    refreshFormats();
    enableContentExtension();
  });

  afterEach(() => {
    refreshFormats();
  });

  test("resolveParamBoundState without doc state is a guarded no-op", async () => {
    let resolved = 0;
    installMockPlatform({
      resolveClass: async () => {
        resolved += 1;
        return {};
      },
    });
    await resolveParamBoundState({ tagName: "div" }, ["product"]);
    expect(resolved).toBe(0);
  });
});
