/*
 * Migrated examples render the same DOM as their template form (spec.md §5.3, §7.1).
 *
 * Each example document that moved a typed value from a `${…}` template to a pointer (`{ "$ref" }`,
 * or a named `$expression` state entry bound by one) is mounted twice: once from the pre-migration
 * file kept beside this test (`examples-template-form/`, the template form as it shipped on
 * origin/main) and once from `examples/components/`. Both are driven through the same sequence of
 * state writes, and the rendered DOM must agree after every step. A whole-value template that does
 * not keep its output under the pointer form fails here, not in a reader's browser.
 *
 * A custom-element tag is defined once per realm, so each form renames its tags (`task-item-tpl`,
 * `task-item-ptr`) before it mounts, and the comparison takes the suffix back off.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { loadModule } from "@jxsuite/erase/browser";
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import { mount, resetDocumentStyles, setModuleLoader, setRootMedia } from "../src/runtime";
import type { DocumentResolver, JxMount, JxScopeValue } from "../src/types";
import { isNonNullObject, isString } from "@jxsuite/schema/guards";
import { parseNativeDocument } from "@jxsuite/schema/jxn";
import type { JxDocument } from "@jxsuite/schema/types";

try {
  GlobalRegistrator.register();
} catch {
  /* Already registered */
}

type Form = "template" | "pointer";

/** The examples directory, as the migrated documents are read. */
const EXAMPLES = resolve(import.meta.dir, "../../../examples/components");

/** The documents as they were before the pointer migration, copied verbatim from origin/main. */
const TEMPLATE_FORM = resolve(import.meta.dir, "examples-template-form");

/**
 * The documents the pointer migration changed. Every other component is read from `examples/` in
 * both forms.
 */
const MIGRATED = new Set(["task-item.jxn", "user-card.jxn", "dynamic-list.jxn", "fetch-demo.jxn"]);

/** Every custom-element tag the examples name, so each form can rename its own copy. */
const TAGS = ["task-item", "task-stats", "task-manager", "user-card", "dynamic-list", "fetch-demo"];

/**
 * Each mount names its tags with its form and a run number. A custom element is defined once per
 * realm, so a tag a previous scenario defined would render in place of this mount's own scope.
 */
const SUFFIX: Record<Form, string> = { template: "tpl", pointer: "ptr" };

const baseOf = (form: Form) => `https://examples.test/${form}/components/`;

/** A JSON value, as the examples hold it: the walk below only renames, so it never inspects one. */
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Rename every `tagName` the examples name, so one form's definitions never meet the other's. */
function renameTags(node: Json, suffix: string): Json {
  if (Array.isArray(node)) {
    return node.map((child) => renameTags(child, suffix));
  }
  if (isNonNullObject(node)) {
    const out: Record<string, Json> = {};
    for (const [key, value] of Object.entries(node)) {
      const renamed =
        key === "tagName" && isString(value) && TAGS.includes(value)
          ? `${value}-${suffix}`
          : renameTags(value, suffix);
      out[key] = renamed;
    }
    return out;
  }
  return node;
}

/** The document a form reads for `file`, with its tags renamed to `suffix`. */
function load(form: Form, file: string, suffix: string): JxDocument {
  // The copies are verbatim, so they are still the JSON the examples were before the migration.
  const path =
    form === "template" && MIGRATED.has(file)
      ? join(TEMPLATE_FORM, file.replace(/\.jxn$/u, ".json"))
      : join(EXAMPLES, file);
  /* SAFETY: a document read from its file is JSON by construction. */
  const source = parseNativeDocument(readFileSync(path, "utf8"), path) as Json;
  /* SAFETY: renaming changes only `tagName` strings, so the result is still a document. */
  return renameTags(source, suffix) as JxDocument;
}

/** Serves `$elements` entries of one form from that form's files, under that mount's suffix. */
function resolverFor(form: Form, suffix: string): DocumentResolver {
  return (url) => {
    const { href, pathname } = new URL(url);
    if (!href.startsWith(baseOf(form))) {
      return;
    }
    return load(form, basename(pathname), suffix);
  };
}

/**
 * The rendered DOM with a mount's tag suffix taken off, so two forms compare equal. A form
 * control's `value` is a property rather than markup, so the controls' values are read too.
 */
function snapshot(form: Form, target: HTMLElement): string {
  const tags = TAGS.join("|");
  const pattern = new RegExp(`(<\\/?(?:${tags}))-${SUFFIX[form]}\\d+(?=[\\s>])`, "g");
  const markup = target.innerHTML.replaceAll(pattern, "$1");
  const controls = [
    ...target.querySelectorAll<HTMLInputElement>("input"),
    ...target.querySelectorAll<HTMLSelectElement>("select"),
  ].map((control) => `${control.tagName}=${control.value}`);
  return `${markup}\n${controls.join("\n")}`;
}

/** Mounts so far, so every mount names its custom elements afresh. */
let mounts = 0;

const tick = () =>
  new Promise((done) => {
    setTimeout(done, 0);
  });

/** Wait until `done()` holds, or fail after `limit` ms: a fetch that never lands is a failure. */
async function settle(done: () => boolean, limit = 2000): Promise<void> {
  const start = Date.now();
  while (!done()) {
    if (Date.now() - start > limit) {
      throw new Error(`did not settle within ${limit}ms`);
    }
    await new Promise((r) => {
      setTimeout(r, 5);
    });
  }
}

/** The fixtures the fetch-demo's two `Request` entries read, so its rows and options render. */
const POSTS = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1,
  userId: (i % 3) + 1,
  title: `post ${i + 1} ${i % 2 ? "sunt" : "dolor"}`,
  body: `body of post ${i + 1}`,
}));
const USERS = [
  { id: 1, name: "Leanne Graham" },
  { id: 2, name: "Ervin Howell" },
  { id: 3, name: "Clementine Bauch" },
];

const originalFetch = globalThis.fetch;

beforeAll(() => {
  setModuleLoader(loadModule);
  const { preconnect } = fetch;
  const handler = mock(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/posts")) {
      return Response.json(POSTS);
    }
    if (url.endsWith("/users")) {
      return Response.json(USERS);
    }
    return new Response("not found", { status: 404 });
  });
  globalThis.fetch = Object.assign(handler, { preconnect });
});

afterAll(() => {
  setModuleLoader(null);
  globalThis.fetch = originalFetch;
});

afterEach(() => {
  resetDocumentStyles();
  setRootMedia({});
});

/**
 * Mount `file` in `form` and drive it. `frame` records the DOM at that moment; `drive` decides
 * when, so each scenario reads as the sequence of writes a reader makes.
 */
async function record(form: Form, file: string, drive: Drive): Promise<string[]> {
  mounts += 1;
  const suffix = `${SUFFIX[form]}${mounts}`;
  const target = document.createElement("div");
  document.body.append(target);
  const frames: string[] = [];
  const frame = () => {
    frames.push(snapshot(form, target));
  };
  localStorage.clear();
  try {
    const m = await mount(load(form, file, suffix), target, {
      base: baseOf(form) + file,
      resolver: resolverFor(form, suffix),
    });
    try {
      await drive(m, frame, target);
    } finally {
      m.dispose();
    }
  } finally {
    target.remove();
  }
  return frames;
}

/** The list a scope holds under `key`: a state entry a scenario writes to as an array. */
function listOf(m: JxMount, key: string): JxScopeValue[] {
  const value = m.scope[key];
  if (!Array.isArray(value)) {
    throw new TypeError(`${key} is not a list`);
  }
  return value;
}

/** The button under `target` whose label is `text`. */
function button(target: HTMLElement, text: string): HTMLElement {
  const found = [...target.querySelectorAll("button")].find((b) => b.textContent === text);
  if (!(found instanceof HTMLElement)) {
    throw new TypeError(`no button labelled "${text}"`);
  }
  return found;
}

/** What a scenario does once its document is mounted: the writes it makes, and when it looks. */
type Drive = (m: JxMount, frame: () => void, target: HTMLElement) => Promise<void>;

const scenarios = {
  "user-card": {
    file: "user-card.jxn",
    async drive(m, frame) {
      frame();
      m.scope.score = 45;
      await tick();
      frame();
      m.scope.score = 95;
      await tick();
      frame();
    },
  },
  "dynamic-list": {
    file: "dynamic-list.jxn",
    async drive(m, frame) {
      frame();
      void listOf(m, "items").splice(0, 2);
      await tick();
      frame();
      listOf(m, "items").push("Kiwi");
      await tick();
      frame();
    },
  },
  "fetch-demo": {
    file: "fetch-demo.jxn",
    async drive(m, frame, target) {
      await settle(() => target.querySelectorAll("option").length > USERS.length);
      await settle(() => target.textContent.includes("post 1 dolor"));
      frame();
      m.scope.currentPage = 2;
      await tick();
      frame();
      m.scope.selectedUserId = "2";
      await tick();
      frame();
      m.scope.searchTerm = "sunt";
      m.scope.currentPage = 1;
      await tick();
      frame();
    },
  },
  "task-item": {
    file: "task-item.jxn",
    async drive(m, frame) {
      const task = { id: 1, text: "Read the spec", done: false };
      m.scope.tasks = [task];
      m.scope.task = task;
      await tick();
      frame();
      m.scope.task = { ...task, done: true };
      await tick();
      frame();
      m.scope.task = task;
      await tick();
      frame();
    },
  },
  "task-manager": {
    file: "task-manager.jxn",
    async drive(_m, frame, target) {
      frame();
      button(target, "Active").click();
      await tick();
      frame();
      button(target, "Done").click();
      await tick();
      frame();
      button(target, "All").click();
      await tick();
      frame();
    },
  },
} satisfies Record<string, { file: string; drive: Drive }>;

describe("migrated examples render the template form's DOM", () => {
  for (const [name, { file, drive }] of Object.entries(scenarios)) {
    test(`${name}: pointer form matches the template form at every step`, async () => {
      const template = await record("template", file, drive);
      const pointer = await record("pointer", file, drive);
      expect(template.length).toBeGreaterThan(0);
      expect(pointer).toEqual(template);
    });
  }

  test("user-card: the attribute and the style bindings follow the score", async () => {
    const [start, low, high] = await record(
      "pointer",
      "user-card.jxn",
      scenarios["user-card"].drive,
    );
    expect(start).toContain('data-level="advanced"');
    expect(start).toContain("85%");
    expect(low).toContain('data-level="beginner"');
    expect(low).toContain("45%");
    expect(high).toContain('data-level="expert"');
    expect(high).toContain("95%");
  });

  test("dynamic-list: the plural and singular label come from the same expression", async () => {
    const [start, one, two] = await record(
      "pointer",
      "dynamic-list.jxn",
      scenarios["dynamic-list"].drive,
    );
    expect(start).toContain("3 items");
    expect(one).toContain("1 item");
    expect(one).not.toContain("1 items");
    expect(two).toContain("2 items");
  });

  test("task-item: a done task is checked, struck through and greyed", async () => {
    const [open, done, reopened] = await record(
      "pointer",
      "task-item.jxn",
      scenarios["task-item"].drive,
    );
    expect(open).not.toContain("checked");
    expect(open).not.toContain("line-through");
    expect(done).toContain("checked");
    expect(done).toContain("line-through");
    expect(done).toContain("#999");
    expect(reopened).not.toContain("checked");
    expect(reopened).toContain("#333");
  });

  test("task-manager: the active filter takes the highlight", async () => {
    const [all, active] = await record(
      "pointer",
      "task-manager.jxn",
      scenarios["task-manager"].drive,
    );
    expect(all).toContain("#e7f1ff");
    expect(active).toContain("#e7f1ff");
    expect(active).not.toEqual(all);
  });
});
