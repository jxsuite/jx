/**
 * Converting on a host that takes a base with every write (`project-state.md` §5). The conversion
 * rewrites a file and renames it, so each write has to name the bytes just read: the store's
 * account of the file can be older than the disk when the host itself rewrote it in an earlier
 * rename.
 */
import { installMockPlatform, resetStudioState } from "./harness";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  answerSubscribe,
  contentHash,
  createMemoryEventLog,
} from "@jxsuite/protocol/project-state";
import type { SubscribeRequest, WriteRequest, WriteResult } from "@jxsuite/protocol/project-state";
import type { MockOutcome, MockPlatformState } from "./harness";

void mock.module("../src/services/jx-validate", () => ({
  validateDocOrNull: () => Promise.resolve([]),
}));

const { setFormats } = await import("../src/format/format-host");
const { closeAllTabs } = await import("../src/workspace/workspace");
const { startProjectStateSync, stopProjectStateSync } =
  await import("../src/project-state/subscription");
const { contentStore } = await import("../src/project-state/store");
const { plainWriteRoute } = await import("../src/files/based-writes");
const { routePlainWrites } = await import("../src/platform");
const { planProjectConversion, runProjectConversion } =
  await import("../src/format/convert-project");

const ABOUT = '{\n  "tagName": "article",\n  "textContent": "About"\n}\n';
const SITE = '{\n  "name": "Served"\n}\n';

/** A host whose index names older bytes than the disk, and which refuses any other base. */
async function serve(files: Record<string, string>, rename: MockOutcome) {
  const refused: string[] = [];
  let state: MockPlatformState | null = null;
  const log = createMemoryEventLog({ epoch: "e1" });
  const stale = await contentHash("what the store last heard of\n");
  const installed = installMockPlatform(
    {
      subscribeProjectState: async (request: SubscribeRequest) =>
        answerSubscribe(log, request, () => ({
          components: [],
          files: Object.keys(files).map((path) => ({
            docId: path,
            hash: stale,
            indexed: true,
            isDir: false,
            kind: "page" as const,
            path,
          })),
          formats: "f",
          readiness: "ready",
        })),
      writeProjectState: async (request: WriteRequest): Promise<WriteResult> => {
        const disk = state!.files.get(request.path);
        const held = disk === undefined ? null : await contentHash(disk);
        if (request.baseHash !== held) {
          refused.push(request.path);
          return {
            conflict: { diskHash: held, docId: request.path, path: request.path },
            ok: false,
          };
        }
        state!.files.set(request.path, String(request.contents));
        return { hash: await contentHash(request.contents), ok: true, rev: 9 };
      },
      ...(rename === "fails" && {
        renameFile: () => Promise.reject(new Error("locked")),
      }),
    },
    files,
  );
  ({ state } = installed);
  startProjectStateSync(installed.platform);
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resume) => {
      setTimeout(resume, 0);
    });
  }
  return { refused, state: installed.state };
}

// As the app boots: a plain write names the store's account of the file as its base.
beforeAll(() => {
  routePlainWrites(plainWriteRoute);
});

afterAll(() => {
  routePlainWrites(null);
});

beforeEach(() => {
  closeAllTabs();
  setFormats([]);
  resetStudioState({ dirs: new Map(), projectConfig: {}, projectDirs: ["pages"] });
});

afterEach(() => {
  stopProjectStateSync();
  contentStore.reset();
});

describe("a conversion on a host that checks the base of every write", () => {
  test("documents and the project file are written over the bytes just read", async () => {
    const host = await serve({ "pages/about.json": ABOUT, "project.json": SITE }, "works");
    const result = await runProjectConversion(await planProjectConversion(".jxn"));
    expect(host.refused).toEqual([]);
    expect(result.failed).toEqual([]);
    expect([...host.state.files.keys()].toSorted()).toEqual(["pages/about.jxn", "project.jxn"]);
  });

  test("a failed rename restores both, naming the converted text as the base", async () => {
    const host = await serve({ "pages/about.json": ABOUT, "project.json": SITE }, "fails");
    const result = await runProjectConversion(await planProjectConversion(".jxn"));
    expect(result.failed.map((failure) => failure.path)).toEqual([
      "pages/about.json",
      "project.json",
    ]);
    expect(host.refused).toEqual([]);
    expect(host.state.files.get("pages/about.json")).toBe(ABOUT);
    expect(host.state.files.get("project.json")).toBe(SITE);
  });
});
