import "./harness";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { CODE_DEBOUNCE, GIT_REFRESH_DEBOUNCE, INPUT_DEBOUNCE, POLL_GIT } from "../src/ui/timing";
import { debouncedStyleCommit } from "../src/store";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// ─── Local helpers ───────────────────────────────────────────────────────────

const realSetTimeout = globalThis.setTimeout;

/**
 * Swap `setTimeout` for a recorder so a delay can be asserted without waiting for it. Returns the
 * list the delays land in; the scheduled callback never runs (the handle returned belongs to an
 * inert no-op timer), and the real timer is restored by the afterEach below.
 */
function recordDelays(): number[] {
  const delays: number[] = [];
  const recorder = (_callback: () => void, ms?: number) => {
    delays.push(ms ?? 0);
    return realSetTimeout(() => {}, 0);
  };
  /* SAFETY: The recorder implements the one call shape the code under test makes,
     `setTimeout(callback, delay)` in `debouncedStyleCommit`, and answers it with a real timer
     handle; the overloads it lacks (extra callback arguments, a string handler, `__promisify__`)
     are never reached before the afterEach restores the real function. */
  spyOn(globalThis, "setTimeout").mockImplementation(recorder as typeof setTimeout);
  return delays;
}

afterEach(() => {
  mock.restore();
});

// ─── The constants themselves ────────────────────────────────────────────────

describe("timing constants", () => {
  test("the two debounces match the specs/studio-ui-guidelines.md §4.4 contract", () => {
    expect(INPUT_DEBOUNCE).toBe(400);
    expect(CODE_DEBOUNCE).toBe(500);
  });

  test("the remaining constants hold their shipped values", () => {
    expect(POLL_GIT).toBe(30_000);
    expect(GIT_REFRESH_DEBOUNCE).toBe(400);
  });

  test("the ordering invariants hold", () => {
    // Code waits longer than text, and the git poll outlasts both.
    expect(INPUT_DEBOUNCE).toBeLessThan(CODE_DEBOUNCE);
    // The git poll must outlive every input debounce: a tick mid-edit buys nothing and costs I/O.
    expect(CODE_DEBOUNCE).toBeLessThan(POLL_GIT);
    // The watcher's trigger is the primary path; the poll is only its fallback.
    expect(GIT_REFRESH_DEBOUNCE).toBeLessThan(POLL_GIT);
  });
});

// ─── The migrated call sites ─────────────────────────────────────────────────

describe("migrated consumers", () => {
  test("debouncedStyleCommit falls back to INPUT_DEBOUNCE when no delay is given", () => {
    const delays = recordDelays();
    debouncedStyleCommit("timing:default", undefined, () => {})();
    expect(delays).toEqual([INPUT_DEBOUNCE]);
  });

  test("debouncedStyleCommit still honours an explicit delay", () => {
    const delays = recordDelays();
    debouncedStyleCommit("timing:explicit", 42, () => {})();
    expect(delays).toEqual([42]);
  });
});

// ─── One source for every form delay ─────────────────────────────────────────

const srcDir = join(import.meta.dir, "..", "src");

/** Every `src/**` TypeScript file as `[relative path, text]`; read as text because a few hold NUL. */
function sources(): [string, string][] {
  return [...new Bun.Glob("**/*.ts").scanSync(srcDir)].map((file) => [
    file,
    readFileSync(join(srcDir, file), "utf8"),
  ]);
}

/** The delays that pace something other than a form field's write, by the module that owns each. */
const NOT_FORM_WRITES = {
  COMMIT_IDLE_MS: "canvas/iframe-editable-root.ts",
  LIVE_PREVIEW_DEBOUNCE_MS: "services/live-preview.ts",
  MIRROR_DEBOUNCE_MS: "collab/collab-session.ts",
  PUBLISH_DEBOUNCE_MS: "preview/preview-overlay.ts",
} satisfies Record<string, string>;

/** Every module-scope delay constant by name, where it is declared. */
function declaredDelays(): Map<string, string> {
  const found = new Map<string, string>();
  const declaration = /^\s*(export\s+)?const\s+([A-Z_]*(DEBOUNCE|COMMIT)[A-Z_]*_MS)\s*=/gm;
  for (const [file, text] of sources()) {
    for (const match of text.matchAll(declaration)) {
      found.set(match[2]!, file);
    }
  }
  return found;
}

describe("one source for every form delay", () => {
  test("no module declares its own debounce or commit delay", () => {
    expect([...declaredDelays().keys()].toSorted()).toEqual(
      Object.keys(NOT_FORM_WRITES).toSorted(),
    );
  });

  test("every allowance still matches", () => {
    const declared = declaredDelays();
    for (const [name, file] of Object.entries(NOT_FORM_WRITES)) {
      expect(declared.get(name)).toBe(file);
    }
  });

  test("no delay is passed as a number", () => {
    const literal = /(debouncedStyleCommit|scheduleDraftCommit)\([^,)]+,\s*\d/;
    expect(
      sources()
        .filter(([, text]) => literal.test(text))
        .map(([file]) => file),
    ).toEqual([]);
  });
});
