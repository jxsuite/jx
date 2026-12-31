// oxlint-disable typescript/await-thenable -- bun test .resolves/.rejects matchers are typed `void` but return real Promises at runtime; the await is required.
import { describe, expect, mock, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ComponentMeta, DirEntry } from "../src/shared/rpc-schema";
import type { StudioSchema } from "./_session";
import { expectStudioSchema } from "./_studio-schema";

const mockOpenExternal = mock((url: string) => url.startsWith("https://"));

void mock.module("../src/backend/open-external", () => ({ openExternal: mockOpenExternal }));

const {
  setProjectRoot,
  getProjectRoot,
  setFileDialog,
  setDirectoryDialog,
  listDirectory,
  handleReadFile,
  handleReadFileBytes,
  handleWriteFile,
  handleDeleteFile,
  handleRenameFile,
  findReferences,
  handleCreateDirectory,
  handleUploadFile,
  handleResolveSiteContext,
  discoverComponents,
  codeService,
  locateFile,
  searchFiles,
  fetchPluginSchema,
  openProject,
  createProject,
  openExternal,
} = await import("./_session");

// The folder picker lives on the session object (the legacy handlers shim does not re-export
// PickDirectory), so the picker tests below drive it through a session of their own.
// `pickProjectFile` is module-level for the same reason it exists: it belongs to no session.
const { createProjectSession, pickProjectFile } = await import("../src/backend/project-session");

const FIXTURES = join(import.meta.dir, "_fixtures_handlers");

const noDialog = () => setDirectoryDialog(null);

function setup() {
  mkdirSync(FIXTURES, { recursive: true });
  setProjectRoot(FIXTURES);
}

function cleanup() {
  rmSync(FIXTURES, { force: true, recursive: true });
  setProjectRoot(null);
}

// ─── State ──────────────────────────────────────────────────────────────────

describe("project root state", () => {
  test("setProjectRoot / getProjectRoot", () => {
    setProjectRoot("/tmp/test");
    expect(getProjectRoot()).toBe("/tmp/test");
    setProjectRoot(null);
    expect(getProjectRoot()).toBe(null);
  });
});

// ─── Guards ─────────────────────────────────────────────────────────────────

describe("guards", () => {
  test("throws when no project root is set", async () => {
    setProjectRoot(null);
    await expect(listDirectory({ dir: "." })).rejects.toThrow("No project open");
    await expect(handleReadFile({ path: "test.txt" })).rejects.toThrow("No project open");
  });

  test("throws for path traversal outside project root", async () => {
    setup();
    try {
      await expect(handleReadFile({ path: "../../etc/passwd" })).rejects.toThrow(
        "Path outside project root",
      );
    } finally {
      cleanup();
    }
  });

  /**
   * `assertUnderRoot`'s symlink-containment re-check realpaths the project root itself before
   * comparing. A root that has since vanished from disk (deleted out from under an open session, or
   * one that simply never existed) makes THAT realpath throw — the guard steps aside rather than
   * blocking a write the lexical check already allowed, so the write proceeds normally.
   */
  test("a root that no longer resolves on disk does not block the lexical guard", async () => {
    const missingRoot = join(import.meta.dir, "_fixtures_handlers_missing_root");
    rmSync(missingRoot, { force: true, recursive: true });
    setProjectRoot(missingRoot);
    try {
      await handleCreateDirectory({ path: "sub" });
      expect(existsSync(join(missingRoot, "sub"))).toBe(true);
    } finally {
      rmSync(missingRoot, { force: true, recursive: true });
      setProjectRoot(null);
    }
  });

  test.skipIf(process.platform === "win32")(
    "write-path realpath check blocks a symlinked dir that escapes the root",
    async () => {
      setup();
      const { mkdirSync: mkdir, symlinkSync, rmSync: rmTree } = await import("node:fs");
      const outside = join(import.meta.dir, "_fixtures_handlers_outside");
      rmTree(outside, { force: true, recursive: true });
      mkdir(outside, { recursive: true });
      try {
        // A symlink INSIDE the project that points to a directory OUTSIDE it. The lexical guard
        // Alone ("evil/x.txt" has no "..") would pass; the realpath re-check must catch it.
        symlinkSync(outside, join(FIXTURES, "evil"));
        await expect(handleWriteFile({ content: "x", path: "evil/x.txt" })).rejects.toThrow(
          "Path outside project root",
        );
        await expect(handleDeleteFile({ path: "evil/x.txt" })).rejects.toThrow(
          "Path outside project root",
        );
      } finally {
        rmTree(outside, { force: true, recursive: true });
        cleanup();
      }
    },
  );
});

// ─── listDirectory ──────────────────────────────────────────────────────────

describe("listDirectory", () => {
  test("lists files in directory", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "test.json"), '{"hello": true}');
      mkdirSync(join(FIXTURES, "subdir"), { recursive: true });

      const entries = await listDirectory({ dir: "." });
      const names = entries.map((e: DirEntry) => e.name);
      expect(names).toContain("test.json");
      expect(names).toContain("subdir");

      const file = entries.find((e: DirEntry) => e.name === "test.json")!;
      expect(file.type).toBe("file");

      const dir = entries.find((e: DirEntry) => e.name === "subdir")!;
      expect(dir.type).toBe("directory");
    } finally {
      cleanup();
    }
  });

  test("skips hidden files", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, ".hidden"), "secret");
      writeFileSync(join(FIXTURES, "visible.txt"), "hello");

      const entries = await listDirectory({ dir: "." });
      const names = entries.map((e: DirEntry) => e.name);
      expect(names).not.toContain(".hidden");
      expect(names).toContain("visible.txt");
    } finally {
      cleanup();
    }
  });

  test("includes file metadata", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "data.json"), '{"x": 1}');

      const entries = await listDirectory({ dir: "." });
      const file = entries.find((e: DirEntry) => e.name === "data.json")!;
      expect(file.size).toBeGreaterThan(0);
      expect(file.modified).toBeDefined();
      expect(file.path).toBe("data.json");
    } finally {
      cleanup();
    }
  });

  test("a collection declared outside the project root is reachable, and nothing else beside it", async () => {
    // `sites/jxsuite.com` keeps its docs at `../../docs`: the project and its collection are
    // Siblings here, `site/` and `docs/`, with `secret/` beside them undeclared.
    const base = join(import.meta.dir, "_fixtures_handlers_outside_collection");
    const site = join(base, "site");
    rmSync(base, { force: true, recursive: true });
    mkdirSync(join(base, "docs", "start"), { recursive: true });
    mkdirSync(join(base, "news", "fr"), { recursive: true });
    mkdirSync(join(base, "secret"), { recursive: true });
    mkdirSync(site, { recursive: true });
    writeFileSync(join(base, "docs", "start", "intro.md"), "# Intro\n");
    writeFileSync(join(base, "news", "fr", "a.md"), "# A\n");
    writeFileSync(join(base, "secret", "key.txt"), "no");
    writeFileSync(join(base, "prices.csv"), "a\n1\n");
    writeFileSync(
      join(site, "project.json"),
      JSON.stringify({
        content: {
          docs: { source: "../docs" },
          inside: { source: "./content/posts" },
          news: { source: "../news/{locale}/" },
          nosource: { format: "Markdown" },
          prices: { source: "../prices.csv" },
          stored: { source: "../secret", store: { $ref: "#/storage/media" } },
        },
      }),
    );
    setProjectRoot(site);
    try {
      const entries = await listDirectory({ dir: "../docs/start" });
      expect(entries.map((entry: DirEntry) => entry.path)).toEqual(["../docs/start/intro.md"]);
      expect(await handleReadFile({ path: "../docs/start/intro.md" })).toBe("# Intro\n");
      expect(await handleReadFile({ path: "../news/fr/a.md" })).toBe("# A\n");
      expect(await handleReadFile({ path: "../prices.csv" })).toBe("a\n1\n");
      await handleWriteFile({ content: "# New\n", path: "../docs/start/new.md" });
      expect(existsSync(join(base, "docs", "start", "new.md"))).toBe(true);
      await expect(handleReadFile({ path: "../secret/key.txt" })).rejects.toThrow(
        "Path outside project root",
      );
      await expect(listDirectory({ dir: ".." })).rejects.toThrow("Path outside project root");
      // A project whose `project.json` cannot be read reaches nothing beyond its root.
      writeFileSync(join(site, "project.json"), "{");
      await expect(handleReadFile({ path: "../docs/start/intro.md" })).rejects.toThrow(
        "Path outside project root",
      );
      writeFileSync(join(site, "project.json"), JSON.stringify({ content: "none" }));
      await expect(handleReadFile({ path: "../docs/start/intro.md" })).rejects.toThrow(
        "Path outside project root",
      );
    } finally {
      rmSync(base, { force: true, recursive: true });
      setProjectRoot(null);
    }
  });

  test("rejects directory outside project root", async () => {
    setup();
    try {
      await expect(listDirectory({ dir: "../../" })).rejects.toThrow("Path outside project root");
    } finally {
      cleanup();
    }
  });

  test("returns forward-slash relative paths for nested entries", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "content", "products"), { recursive: true });
      writeFileSync(join(FIXTURES, "content", "products", "widget.md"), "---\n---\n");

      const entries = await listDirectory({ dir: "content/products" });
      const file = entries.find((e: DirEntry) => e.name === "widget.md")!;
      // On Windows Node's relative() yields backslash paths.
      // Studio code such as findContentTypeSchema expects forward slashes, so the handler normalizes.
      expect(file.path).toBe("content/products/widget.md");
      expect(file.path).not.toContain("\\");
    } finally {
      cleanup();
    }
  });
});

// ─── handleReadFile ─────────────────────────────────────────────────────────

describe("handleReadFile", () => {
  test("reads file content", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "hello.txt"), "Hello World");
      const content = await handleReadFile({ path: "hello.txt" });
      expect(content).toBe("Hello World");
    } finally {
      cleanup();
    }
  });

  test("reads JSON files", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "data.json"), '{"count": 42}');
      const content = await handleReadFile({ path: "data.json" });
      expect(JSON.parse(content)).toEqual({ count: 42 });
    } finally {
      cleanup();
    }
  });
});

// ─── handleWriteFile ────────────────────────────────────────────────────────

describe("handleWriteFile", () => {
  test("writes file content", async () => {
    setup();
    try {
      await handleWriteFile({ content: "test content", path: "output.txt" });
      const content = await handleReadFile({ path: "output.txt" });
      expect(content).toBe("test content");
    } finally {
      cleanup();
    }
  });

  test("creates parent directories", async () => {
    setup();
    try {
      await handleWriteFile({ content: "deep", path: "a/b/c/deep.txt" });
      const content = await handleReadFile({ path: "a/b/c/deep.txt" });
      expect(content).toBe("deep");
    } finally {
      cleanup();
    }
  });
});

// ─── handleDeleteFile ───────────────────────────────────────────────────────

describe("handleDeleteFile", () => {
  test("deletes a file", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "temp.txt"), "temporary");
      await handleDeleteFile({ path: "temp.txt" });
      await expect(handleReadFile({ path: "temp.txt" })).rejects.toThrow();
    } finally {
      cleanup();
    }
  });

  test("removes an empty folder, refuses one that holds files, and ignores a missing path", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "emptied/inner"), { recursive: true });
      writeFileSync(join(FIXTURES, "emptied/kept.txt"), "kept");
      await handleDeleteFile({ path: "emptied/inner" });
      expect(existsSync(join(FIXTURES, "emptied/inner"))).toBe(false);
      await expect(handleDeleteFile({ path: "emptied" })).rejects.toThrow();
      expect(existsSync(join(FIXTURES, "emptied/kept.txt"))).toBe(true);
      await handleDeleteFile({ path: "never-there.txt" });
    } finally {
      cleanup();
    }
  });
});

// ─── handleRenameFile ───────────────────────────────────────────────────────

describe("handleRenameFile", () => {
  test("renames a file", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "old.txt"), "content");
      await handleRenameFile({ from: "old.txt", to: "new.txt" });
      const content = await handleReadFile({ path: "new.txt" });
      expect(content).toBe("content");
      await expect(handleReadFile({ path: "old.txt" })).rejects.toThrow();
    } finally {
      cleanup();
    }
  });

  test("creates target directory if needed", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "src.txt"), "data");
      await handleRenameFile({ from: "src.txt", to: "newdir/dest.txt" });
      const content = await handleReadFile({ path: "newdir/dest.txt" });
      expect(content).toBe("data");
    } finally {
      cleanup();
    }
  });

  test("rewrites project references and reports them (refactor)", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "pages"), { recursive: true });
      mkdirSync(join(FIXTURES, "components"), { recursive: true });
      writeFileSync(
        join(FIXTURES, "pages/index.json"),
        JSON.stringify({ children: [{ $ref: "../components/counter.json" }] }),
      );
      writeFileSync(
        join(FIXTURES, "components/counter.json"),
        JSON.stringify({ children: [], tagName: "my-counter" }),
      );

      const report = await handleRenameFile({
        from: "components/counter.json",
        to: "components/my-button.json",
      });

      expect(JSON.parse(await handleReadFile({ path: "pages/index.json" }))).toEqual({
        children: [{ $ref: "../components/my-button.json" }],
      });
      expect(report.references.refsUpdated).toBe(1);
      expect(report.tag).toMatchObject({ from: "my-counter", to: "my-button" });
    } finally {
      cleanup();
    }
  });
});

// ─── findReferences ─────────────────────────────────────────────────────────

describe("findReferences", () => {
  test("answers who refers to a component, as a file and as a tag", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "pages"), { recursive: true });
      mkdirSync(join(FIXTURES, "components"), { recursive: true });
      writeFileSync(
        join(FIXTURES, "components/card.json"),
        JSON.stringify({ children: [], tagName: "desk-card" }),
      );
      writeFileSync(
        join(FIXTURES, "pages/index.json"),
        JSON.stringify({
          children: [{ $ref: "../components/card.json" }, { tagName: "desk-card" }],
        }),
      );

      const result = await findReferences({ path: "components/card.json" });
      expect(result.tagName).toBe("desk-card");
      expect(result.files.map((f) => f.path)).toEqual(["pages/index.json"]);
      expect(result.refsTotal).toBe(2);
    } finally {
      cleanup();
    }
  });

  test("a tag-only query needs no path", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "pages"), { recursive: true });
      writeFileSync(
        join(FIXTURES, "pages/solo.json"),
        JSON.stringify({ children: [{ tagName: "desk-solo" }] }),
      );
      const result = await findReferences({ tagName: "desk-solo" });
      expect(result.path).toBeNull();
      expect(result.files.map((f) => f.path)).toEqual(["pages/solo.json"]);
    } finally {
      cleanup();
    }
  });

  test("refuses a path outside the project root", async () => {
    setup();
    try {
      await expect(findReferences({ path: "../../etc/passwd" })).rejects.toThrow();
    } finally {
      cleanup();
    }
  });
});

// ─── handleCreateDirectory ──────────────────────────────────────────────────

describe("handleCreateDirectory", () => {
  test("creates a directory", async () => {
    setup();
    try {
      await handleCreateDirectory({ path: "new-dir" });
      const entries = await listDirectory({ dir: "." });
      const names = entries.map((e: DirEntry) => e.name);
      expect(names).toContain("new-dir");
    } finally {
      cleanup();
    }
  });

  test("creates nested directories", async () => {
    setup();
    try {
      await handleCreateDirectory({ path: "a/b/c" });
      const entries = await listDirectory({ dir: "a/b" });
      const names = entries.map((e: DirEntry) => e.name);
      expect(names).toContain("c");
    } finally {
      cleanup();
    }
  });
});

// ─── discoverComponents ────────────────────────────────────────────────────

describe("discoverComponents", () => {
  test("discovers custom element JSON files", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "components"), { recursive: true });
      writeFileSync(
        join(FIXTURES, "components", "my-button.json"),
        JSON.stringify({
          $id: "btn-001",
          children: [],
          state: {
            count: { default: 0, type: "number" },
            label: { default: "Click", type: "string" },
            onClick: { $prototype: "Function", body: "state.count++" },
          },
          tagName: "my-button",
        }),
      );

      const components = await discoverComponents({ dir: "." });
      expect(components.length).toBeGreaterThanOrEqual(1);
      const btn = components.find((c: ComponentMeta) => c.tagName === "my-button")!;
      expect(btn).toBeDefined();
      expect(btn.$id).toBe("btn-001");
      expect(btn.path).toContain("my-button.json");
      expect(btn.props!.find((p) => p.name === "label")).toBeDefined();
      expect(btn.props!.find((p) => p.name === "onClick")).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("a component spelt decomposed is listed composed, and one repeating a key is not listed", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "components"), { recursive: true });
      writeFileSync(
        join(FIXTURES, "components", "x-nfd.json"),
        String.raw`{"tagName":"x-nfd","state":{"e\u0301tat":"x"}}`,
      );
      writeFileSync(
        join(FIXTURES, "components", "x-dup.json"),
        '{"tagName":"x-dup","state":{"a":1},"state":{"b":2}}',
      );
      const components = await discoverComponents({ dir: "." });
      expect(components.some((c: ComponentMeta) => c.tagName === "x-dup")).toBe(false);
      const nfd = components.find((c: ComponentMeta) => c.tagName === "x-nfd")!;
      expect(nfd.props!.map((p) => p.name)).toEqual(["\u00E9tat"]);
    } finally {
      cleanup();
    }
  });

  test("returns forward-slash paths for nested components", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "components", "widgets"), { recursive: true });
      writeFileSync(
        join(FIXTURES, "components", "widgets", "my-button.json"),
        JSON.stringify({ children: [], tagName: "my-button" }),
      );

      const components = await discoverComponents({ dir: "." });
      const btn = components.find((c: ComponentMeta) => c.tagName === "my-button")!;
      // Bun.Glob emits backslashes on Windows; the handler must normalize before returning.
      expect(btn.path).toBe("components/widgets/my-button.json");
      expect(btn.path).not.toContain("\\");
    } finally {
      cleanup();
    }
  });

  test("extracts slot definitions with fallback children", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "components"), { recursive: true });
      writeFileSync(
        join(FIXTURES, "components", "my-panel.json"),
        JSON.stringify({
          children: [
            {
              attributes: { name: "header" },
              children: [{ tagName: "h2", textContent: "Default title" }],
              tagName: "slot",
            },
            { children: ["Default body"], tagName: "slot" },
          ],
          tagName: "my-panel",
        }),
      );
      // A slotless component, to confirm the key is omitted
      writeFileSync(
        join(FIXTURES, "components", "my-plain.json"),
        JSON.stringify({ children: [{ tagName: "div" }], tagName: "my-plain" }),
      );

      const components = await discoverComponents({ dir: "." });
      const panel = components.find((c: ComponentMeta) => c.tagName === "my-panel")!;
      expect(panel.slots).toEqual([
        { fallback: [{ tagName: "h2", textContent: "Default title" }], name: "header" },
        { fallback: ["Default body"], name: "" },
      ]);
      const plain = components.find((c: ComponentMeta) => c.tagName === "my-plain")!;
      expect(plain.slots).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("skips non-component JSON files", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "config.json"), JSON.stringify({ name: "My Project" }));
      writeFileSync(join(FIXTURES, "page.json"), JSON.stringify({ children: [], tagName: "div" }));

      const components = await discoverComponents({ dir: "." });
      expect(components.find((c: ComponentMeta) => c.tagName === "div")).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("skips node_modules and dist directories", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "node_modules", "pkg"), { recursive: true });
      writeFileSync(
        join(FIXTURES, "node_modules", "pkg", "my-ext.json"),
        JSON.stringify({ children: [], tagName: "my-ext" }),
      );

      const components = await discoverComponents({ dir: "." });
      expect(components.find((c: ComponentMeta) => c.tagName === "my-ext")).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("reports hasElements correctly", async () => {
    setup();
    try {
      writeFileSync(
        join(FIXTURES, "with-elements.json"),
        JSON.stringify({
          $elements: [{ $ref: "./icon.json" }],
          children: [],
          tagName: "my-card",
        }),
      );
      writeFileSync(
        join(FIXTURES, "no-elements.json"),
        JSON.stringify({ children: [], tagName: "my-box" }),
      );

      const components = await discoverComponents({ dir: "." });
      const card = components.find((c: ComponentMeta) => c.tagName === "my-card");
      const box = components.find((c: ComponentMeta) => c.tagName === "my-box");
      expect(card?.hasElements).toBe(true);
      expect(box?.hasElements).toBe(false);
    } finally {
      cleanup();
    }
  });

  test("handles primitive state values", async () => {
    setup();
    try {
      writeFileSync(
        join(FIXTURES, "primitive-state.json"),
        JSON.stringify({
          children: [],
          state: {
            count: 5,
            label: "hello",
          },
          tagName: "my-counter",
        }),
      );

      const components = await discoverComponents({ dir: "." });
      const counter = components.find((c: ComponentMeta) => c.tagName === "my-counter")!;
      expect(counter).toBeDefined();
      const countProp = counter.props!.find((p) => p.name === "count")!;
      expect(countProp.type).toBe("number");
      expect(countProp.default).toBe(5);
      const labelProp = counter.props!.find((p) => p.name === "label")!;
      expect(labelProp.type).toBe("string");
      expect(labelProp.default).toBe("hello");
    } finally {
      cleanup();
    }
  });

  /** Install `fake-els` (one `fake-alert` element with a `variant` attribute) under `modulesRoot`. */
  function installFakeEls(modulesRoot: string) {
    const pkgDir = join(modulesRoot, "node_modules", "fake-els");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({ customElements: "custom-elements.json", name: "fake-els" }),
    );
    writeFileSync(
      join(pkgDir, "custom-elements.json"),
      JSON.stringify({
        modules: [
          {
            declarations: [
              {
                attributes: [{ name: "variant", type: { text: "string" } }],
                customElement: true,
                tagName: "fake-alert",
              },
            ],
            path: "dist/alert.js",
          },
        ],
      }),
    );
  }

  test("lists a dependency's Custom Elements Manifest elements as npm entries", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "components"), { recursive: true });
      writeFileSync(
        join(FIXTURES, "components", "my-card.json"),
        JSON.stringify({ children: [], tagName: "my-card" }),
      );
      writeFileSync(
        join(FIXTURES, "package.json"),
        JSON.stringify({ dependencies: { "fake-els": "1.0.0" } }),
      );
      installFakeEls(FIXTURES);

      const components = await discoverComponents({ dir: "." });
      expect(components[0]!.tagName).toBe("my-card");
      const alert = components.find((c: ComponentMeta) => c.tagName === "fake-alert")!;
      expect(alert.source).toBe("npm");
      expect(alert.package).toBe("fake-els");
      expect(alert.modulePath).toBe("dist/alert.js");
      expect(alert.props![0]!.name).toBe("variant");
    } finally {
      cleanup();
    }
  });

  test("finds a dependency hoisted to the session root when scanning a subdirectory", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "site"), { recursive: true });
      writeFileSync(
        join(FIXTURES, "site", "package.json"),
        JSON.stringify({ dependencies: { "fake-els": "1.0.0" } }),
      );
      installFakeEls(FIXTURES);

      const components = await discoverComponents({ dir: "site" });
      expect(components.map((c: ComponentMeta) => c.tagName)).toContain("fake-alert");
    } finally {
      cleanup();
    }
  });
});

// ─── codeService ───────────────────────────────────────────────────────────

describe("codeService", () => {
  test("format answers from the backend's own process", async () => {
    setProjectRoot(null);
    const result = await codeService({ action: "format", payload: { code: "const  a  =  1" } });
    expect(result).toEqual({ code: "const a = 1;", errors: [] });
  });

  test("lint reports a debugger statement", async () => {
    setProjectRoot(null);
    const result = await codeService({ action: "lint", payload: { code: "debugger;" } });
    expect(JSON.stringify(result)).toContain("no-debugger");
  });

  test("an unknown action, and no request at all, resolve null", async () => {
    setProjectRoot(null);
    expect(await codeService({ action: "minify", payload: { code: "x" } })).toBeNull();
    expect(await codeService({})).toBeNull();
  });
});

// ─── locateFile ────────────────────────────────────────────────────────────

describe("locateFile", () => {
  test("locates a file by name", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "deep", "nested"), { recursive: true });
      writeFileSync(join(FIXTURES, "deep", "nested", "target.json"), "{}");

      const result = await locateFile({ name: "target.json" });
      expect(result).toContain("target.json");
      expect(result).toContain("deep/nested");
    } finally {
      cleanup();
    }
  });

  test("returns null when file not found", async () => {
    setup();
    try {
      const result = await locateFile({ name: "nonexistent-xyz.json" });
      expect(result).toBeNull();
    } finally {
      cleanup();
    }
  });
});

// ─── searchFiles (Quick Access ⌘P) ─────────────────────────────────────────

describe("searchFiles", () => {
  function seed() {
    setup();
    mkdirSync(join(FIXTURES, "pages", "blog"), { recursive: true });
    mkdirSync(join(FIXTURES, "node_modules", "pkg"), { recursive: true });
    mkdirSync(join(FIXTURES, "dist"), { recursive: true });
    writeFileSync(join(FIXTURES, "pages", "about.json"), "{}");
    writeFileSync(join(FIXTURES, "pages", "blog", "about-us.md"), "# About");
    writeFileSync(join(FIXTURES, "pages", "contact.json"), "{}");
    writeFileSync(join(FIXTURES, "node_modules", "pkg", "about.json"), "{}");
    writeFileSync(join(FIXTURES, "dist", "about.json"), "{}");
  }

  test("matches .json files anywhere under the root, project-relative", async () => {
    seed();
    try {
      const hits = await searchFiles({ query: "about" });
      expect(hits.map((h) => h.path)).toEqual(["pages/about.json"]);
      const [hit] = hits;
      expect(hit!.name).toBe("about.json");
      expect(hit!.type).toBe("file");
      expect(hit!.size).toBe(2);
      // A timestamp Date can read, not merely some string.
      expect(Date.parse(hit!.modified ?? "")).not.toBeNaN();
    } finally {
      cleanup();
    }
  });

  test("widens the search with the format registry's extensions (leading dot tolerated)", async () => {
    seed();
    try {
      const hits = await searchFiles({ extensions: [".md"], query: "about" });
      expect(hits.map((h) => h.path).toSorted()).toEqual([
        "pages/about.json",
        "pages/blog/about-us.md",
      ]);
    } finally {
      cleanup();
    }
  });

  test("skips node_modules and dist, and returns [] for a query that matches nothing", async () => {
    seed();
    try {
      const all = await searchFiles({ query: "" });
      const paths = all.map((h) => h.path);
      expect(paths).toContain("pages/about.json");
      expect(paths).toContain("pages/contact.json");
      expect(paths.some((p) => p.includes("node_modules"))).toBe(false);
      expect(paths.some((p) => p.startsWith("dist/"))).toBe(false);

      expect(await searchFiles({ query: "no-such-document" })).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test("throws when no project is open", async () => {
    setProjectRoot(null);
    await expect(searchFiles({ query: "x" })).rejects.toThrow("No project open");
  });
});

// ─── fetchPluginSchema ─────────────────────────────────────────────────────

describe("fetchPluginSchema", () => {
  test("reads .class.json and extracts schema", async () => {
    setup();
    try {
      writeFileSync(
        join(FIXTURES, "Counter.class.json"),
        JSON.stringify({
          $defs: {
            constructor: {
              parameters: [{ $ref: "#/$defs/parameters/initial" }],
            },
            fields: {
              _internal: {
                access: "private",
                identifier: "_internal",
                role: "field",
                type: { type: "string" },
              },
              count: {
                default: 0,
                identifier: "count",
                role: "field",
                type: { type: "number" },
              },
            },
            parameters: {
              initial: {
                description: "Initial count value",
                identifier: "initial",
                type: { type: "number" },
              },
            },
          },
          description: "A counter component",
          title: "Counter",
        }),
      );

      const schema = await fetchPluginSchema({
        src: "./Counter.class.json",
      });
      expectStudioSchema(schema);
      expect(schema).not.toBeNull();
      expect(schema.description).toBe("A counter component");
      expect(schema.properties.initial).toBeDefined();
      expect(schema.properties.initial.type).toBe("number");
      expect(schema.properties.count).toBeDefined();
      expect(schema.properties.count.default).toBe(0);
      expect(schema.properties._internal).toBeUndefined();
      expect(schema.required).toContain("initial");
    } finally {
      cleanup();
    }
  });

  test("a class definition with a repeated key answers as a malformed one does", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "Dup.class.json"), '{"title":"A","title":"B"}');
      expect(await fetchPluginSchema({ src: "./Dup.class.json" })).toBeNull();
    } finally {
      cleanup();
    }
  });

  test("returns null for non-existent file", async () => {
    setup();
    try {
      const result = await fetchPluginSchema({ src: "./Missing.class.json" });
      expect(result).toBeNull();
    } finally {
      cleanup();
    }
  });

  test("resolves class.json with base path", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "components"), { recursive: true });
      writeFileSync(
        join(FIXTURES, "components", "Widget.class.json"),
        JSON.stringify({
          $defs: {
            fields: {
              size: {
                default: "md",
                identifier: "size",
                role: "field",
                type: { type: "string" },
              },
            },
            parameters: {},
          },
          title: "Widget",
        }),
      );

      const schema = await fetchPluginSchema({
        base: "file:///components/page.json",
        src: "./Widget.class.json",
      });
      expectStudioSchema(schema);
      expect(schema).not.toBeNull();
      expect(schema.properties.size.default).toBe("md");
    } finally {
      cleanup();
    }
  });

  test("resolves parent class via extends.$ref", async () => {
    setup();
    try {
      writeFileSync(
        join(FIXTURES, "Base.class.json"),
        JSON.stringify({
          $defs: {
            fields: {
              baseField: {
                identifier: "baseField",
                role: "field",
                type: { type: "string" },
              },
            },
            parameters: {},
          },
          title: "Base",
        }),
      );
      writeFileSync(
        join(FIXTURES, "Child.class.json"),
        JSON.stringify({
          $defs: {
            fields: {
              childField: {
                identifier: "childField",
                role: "field",
                type: { type: "number" },
              },
            },
            parameters: {},
          },
          extends: { $ref: "./Base.class.json" },
          title: "Child",
        }),
      );

      const schema = await fetchPluginSchema({
        src: "./Child.class.json",
      });
      expectStudioSchema(schema);
      expect(schema).not.toBeNull();
      expect(schema.properties.baseField).toBeDefined();
      expect(schema.properties.childField).toBeDefined();
    } finally {
      cleanup();
    }
  });

  test("resolves via prototype name to .class.json", async () => {
    setup();
    try {
      writeFileSync(
        join(FIXTURES, "Timer.class.json"),
        JSON.stringify({
          $defs: {
            fields: {
              interval: {
                default: 1000,
                identifier: "interval",
                role: "field",
                type: { type: "number" },
              },
            },
            parameters: {},
          },
          title: "Timer",
        }),
      );

      const schema = await fetchPluginSchema({
        prototype: "Timer",
        src: "./something.ts",
      });
      expectStudioSchema(schema);
      expect(schema).not.toBeNull();
      expect(schema.properties.interval.default).toBe(1000);
    } finally {
      cleanup();
    }
  });

  test("fetchPluginSchema surfaces a resolved returnType", async () => {
    setup();
    try {
      writeFileSync(
        join(FIXTURES, "Rows.class.json"),
        JSON.stringify({
          $defs: {
            methods: {
              resolve: { returnType: { $ref: "#/$defs/returnTypes/Rows" }, role: "method" },
            },
            returnTypes: { Rows: { type: "array" } },
          },
          $prototype: "Class",
          title: "Rows",
        }),
      );
      const schema = await fetchPluginSchema({ prototype: "Rows", src: "./something.ts" });
      expectStudioSchema(schema);
      expect(schema.returnType).toEqual({ type: "array" });
    } finally {
      cleanup();
    }
  });

  test("returns null for invalid base URL", async () => {
    setup();
    try {
      const result = await fetchPluginSchema({
        base: "not-a-url",
        src: "./Foo.class.json",
      });
      expect(result).toBeNull();
    } finally {
      cleanup();
    }
  });

  test("returns null when prototype .class.json is malformed", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "Broken.class.json"), "not valid json {{{");
      const schema = await fetchPluginSchema({
        prototype: "Broken",
        src: "./something.ts",
      });
      expect(schema).toBeNull();
    } finally {
      cleanup();
    }
  });

  test("returns null when module import fails", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "bad-module.ts"), "export syntax error %%%");
      const schema = await fetchPluginSchema({
        prototype: "BadModule",
        src: "./bad-module.ts",
      });
      expect(schema).toBeNull();
    } finally {
      cleanup();
    }
  });

  test("resolves JS module with static schema property", async () => {
    setup();
    try {
      writeFileSync(
        join(FIXTURES, "MyPlugin.ts"),
        `export class MyPlugin { static schema = { type: "object", properties: { x: { type: "number" } } }; }`,
      );

      /* SAFETY: a module export answers with its class's static `schema`, and MyPlugin's above is
         `{ type, properties }`, the StudioSchema members this test reads. */
      const schema = (await fetchPluginSchema({
        prototype: "MyPlugin",
        src: "./MyPlugin.ts",
      })) as StudioSchema;
      expect(schema).not.toBeNull();
      expect(schema.type).toBe("object");
    } finally {
      cleanup();
    }
  });

  test("returns null for module without schema", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "plain.ts"), `export function plain() { return 1; }`);
      const result = await fetchPluginSchema({
        prototype: "plain",
        src: "./plain.ts",
      });
      // Plain is a function without .schema, so returns null
      expect(result).toBeNull();
    } finally {
      cleanup();
    }
  });
});

// ─── handleReadFileBytes ────────────────────────────────────────────────────

/* The mirror of handleUploadFile, and the way a shell whose own origin differs from the loopback that
   serves project files can read a project image: the loopback is cross-origin, and CORS is
   banned repo-wide (server.md §4.2) — so an <img> taints a canvas and a fetch is refused. */
describe("handleReadFileBytes", () => {
  /* Bytes that are NOT valid UTF-8 — a JPEG's SOI/APP0 marker. This is the whole point: through
     `handleReadFile` these come back as U+FFFD replacement characters, irreversibly. */
  const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  test("answers base64 that round-trips to the exact bytes", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "pic.jpg"), JPEG_HEAD);
      const { data } = await handleReadFileBytes({ path: "pic.jpg" });
      expect([...Buffer.from(data, "base64")]).toEqual([...JPEG_HEAD]);
    } finally {
      cleanup();
    }
  });

  test("the text path would have destroyed those same bytes", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "pic.jpg"), JPEG_HEAD);
      const asText = await handleReadFile({ path: "pic.jpg" });
      expect([...Buffer.from(asText, "utf8")]).not.toEqual([...JPEG_HEAD]);
      expect(asText).toContain("\uFFFD");
    } finally {
      cleanup();
    }
  });

  test("throws when no project root is set", async () => {
    setProjectRoot(null);
    await expect(handleReadFileBytes({ path: "pic.jpg" })).rejects.toThrow("No project open");
  });

  test("rejects path traversal", async () => {
    setup();
    try {
      await expect(handleReadFileBytes({ path: "../../etc/passwd" })).rejects.toThrow(
        "Path outside project root",
      );
    } finally {
      cleanup();
    }
  });
});

// ─── handleUploadFile ──────────────────────────────────────────────────────

describe("handleUploadFile", () => {
  test("writes base64 data as binary", async () => {
    setup();
    try {
      const data = Buffer.from("hello binary").toString("base64");
      await handleUploadFile({ data, path: "upload.bin" });
      const content = await handleReadFile({ path: "upload.bin" });
      expect(content).toBe("hello binary");
    } finally {
      cleanup();
    }
  });

  test("creates parent directories", async () => {
    setup();
    try {
      const data = Buffer.from("deep upload").toString("base64");
      await handleUploadFile({ data, path: "a/b/upload.bin" });
      const content = await handleReadFile({ path: "a/b/upload.bin" });
      expect(content).toBe("deep upload");
    } finally {
      cleanup();
    }
  });

  test("rejects path traversal", async () => {
    setup();
    try {
      const data = Buffer.from("hack").toString("base64");
      await expect(handleUploadFile({ data, path: "../../evil.bin" })).rejects.toThrow(
        "Path outside project root",
      );
    } finally {
      cleanup();
    }
  });
});

// ─── handleResolveSiteContext ──────────────────────────────────────────────

describe("handleResolveSiteContext", () => {
  test("finds project.json in root", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "project.json"), '{"name": "test"}');
      const result = await handleResolveSiteContext({ filePath: "page.json" });
      expect(result.sitePath).toBe(".");
    } finally {
      cleanup();
    }
  });

  test("finds project.json in parent directory", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "site"), { recursive: true });
      writeFileSync(join(FIXTURES, "site", "project.json"), '{"name": "site"}');
      mkdirSync(join(FIXTURES, "site", "pages"), { recursive: true });
      const result = await handleResolveSiteContext({
        filePath: "site/pages/index.json",
      });
      expect(result.sitePath).toBe("site");
    } finally {
      cleanup();
    }
  });

  test("returns a forward-slash sitePath for a deeply nested site", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "sites", "blog", "pages"), { recursive: true });
      writeFileSync(join(FIXTURES, "sites", "blog", "project.json"), '{"name": "blog"}');
      const result = await handleResolveSiteContext({
        filePath: "sites/blog/pages/index.json",
      });
      // Node's relative() yields a backslash path on Windows; the handler must normalize.
      expect(result.sitePath).toBe("sites/blog");
      expect(result.sitePath).not.toContain("\\");
    } finally {
      cleanup();
    }
  });

  test("returns null when no project.json found", async () => {
    setup();
    try {
      mkdirSync(join(FIXTURES, "orphan"), { recursive: true });
      const result = await handleResolveSiteContext({
        filePath: "orphan/file.json",
      });
      expect(result.sitePath).toBeNull();
    } finally {
      cleanup();
    }
  });

  test("returns null for a file outside the project, without walking above it", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "project.json"), '{"name": "test"}');
      const result = await handleResolveSiteContext({ filePath: "../elsewhere/page.json" });
      expect(result.sitePath).toBeNull();
    } finally {
      cleanup();
    }
  });
});

// ─── openProject ──────────────────────────────────────────────────────────

describe("openProject", () => {
  test("throws when no file dialog configured", async () => {
    setup();
    try {
      await expect(openProject()).rejects.toThrow("No file dialog configured");
    } finally {
      cleanup();
    }
  });

  test("returns null when dialog is cancelled", async () => {
    setup();
    try {
      setFileDialog(async () => null);
      const result = await openProject();
      expect(result).toBeNull();
    } finally {
      setFileDialog(null);
      cleanup();
    }
  });

  test("throws when selected file is not project.json", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "other.json"), "{}");
      setFileDialog(async () => join(FIXTURES, "other.json"));
      await expect(openProject()).rejects.toThrow("not a project.jxn or project.json");
    } finally {
      setFileDialog(null);
      cleanup();
    }
  });

  test("opens project.json and sets root", async () => {
    setup();
    try {
      writeFileSync(
        join(FIXTURES, "project.json"),
        JSON.stringify({ name: "My Project", url: "http://localhost:3000" }),
      );
      setFileDialog(async () => join(FIXTURES, "project.json"));
      const result = await openProject();
      expect(result).not.toBeNull();
      expect(result!.config.name).toBe("My Project");
      expect(result!.handle.name).toBe("My Project");
      // The handle now carries the absolute project root (the re-openable recent-projects key).
      expect(result!.handle.root).toBe(FIXTURES);
      expect(getProjectRoot()).toBe(FIXTURES);
    } finally {
      setFileDialog(null);
      cleanup();
    }
  });

  test("uses directory basename when config has no name", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "project.json"), JSON.stringify({}));
      setFileDialog(async () => join(FIXTURES, "project.json"));
      const result = await openProject();
      expect(result).not.toBeNull();
      expect(result!.handle.name).toBe("_fixtures_handlers");
    } finally {
      setFileDialog(null);
      cleanup();
    }
  });
});

// ─── pickProjectFile ────────────────────────────────────────────────────────
// The same picker, minus the binding. `openProject` above IS this plus the bind, which is what
// Makes "open the project I'm about to choose somewhere ELSE" expressible: the window that asks
// The question must not be re-rooted by asking it.

describe("pickProjectFile", () => {
  test("names the project without binding any session to it", async () => {
    setup();
    setProjectRoot("/somewhere/else");
    try {
      writeFileSync(join(FIXTURES, "project.json"), JSON.stringify({ name: "My Project" }));
      setFileDialog(async () => join(FIXTURES, "project.json"));

      const picked = await pickProjectFile();

      expect(picked).toEqual({
        config: { name: "My Project" },
        name: "My Project",
        root: FIXTURES,
      });
      // THE POINT OF THE FUNCTION: the process-global root is where it was.
      expect(getProjectRoot()).toBe("/somewhere/else");
    } finally {
      setFileDialog(null);
      cleanup();
    }
  });

  test("falls back to the directory basename, and validates like openProject does", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "project.json"), JSON.stringify({}));
      setFileDialog(async () => join(FIXTURES, "project.json"));
      expect((await pickProjectFile())!.name).toBe("_fixtures_handlers");

      writeFileSync(join(FIXTURES, "other.json"), "{}");
      setFileDialog(async () => join(FIXTURES, "other.json"));
      await expect(pickProjectFile()).rejects.toThrow("not a project.jxn or project.json");

      // Named project.json, but Nx's: the name alone does not make it a project.
      writeFileSync(join(FIXTURES, "project.json"), '{ "name": "web", "targets": {} }');
      setFileDialog(async () => join(FIXTURES, "project.json"));
      await expect(pickProjectFile()).rejects.toThrow("not a project's configuration");
    } finally {
      setFileDialog(null);
      cleanup();
    }
  });

  test("a project.jxn is picked as one, and a folder holding both is refused", async () => {
    setup();
    try {
      writeFileSync(join(FIXTURES, "project.jxn"), 'project "Notation"\n');
      setFileDialog(async () => join(FIXTURES, "project.jxn"));
      expect(await pickProjectFile()).toEqual({
        config: { name: "Notation" },
        name: "Notation",
        root: FIXTURES,
      });

      writeFileSync(join(FIXTURES, "project.json"), JSON.stringify({ name: "Json" }));
      await expect(pickProjectFile()).rejects.toThrow("project.jxn and project.json");
    } finally {
      setFileDialog(null);
      cleanup();
    }
  });

  test("returns null when the picker is cancelled, and refuses without one", async () => {
    setup();
    try {
      setFileDialog(async () => null);
      expect(await pickProjectFile()).toBeNull();

      setFileDialog(null);
      await expect(pickProjectFile()).rejects.toThrow("No file dialog configured");
    } finally {
      cleanup();
    }
  });
});

// ─── pickDirectory ─────────────────────────────────────────────────────────
// The native folder picker is now the New Project modal's tool (the Browse… button next to the
// Location field) rather than something the backend triggers on its own, but the RPC is unchanged.

describe("pickDirectory", () => {
  const session = createProjectSession(null);

  test("throws when no directory dialog is configured", async () => {
    noDialog();
    await expect(session.pickDirectory()).rejects.toThrow("No directory dialog configured");
  });

  test("returns the folder the native dialog picked", async () => {
    setDirectoryDialog(async () => "/picked/parent");
    try {
      expect(await session.pickDirectory()).toEqual({ path: "/picked/parent" });
    } finally {
      noDialog();
    }
  });

  test("reports a cancelled picker as a null path", async () => {
    setDirectoryDialog(async () => null);
    try {
      expect(await session.pickDirectory()).toEqual({ path: null });
    } finally {
      noDialog();
    }
  });
});

// ─── createProject ─────────────────────────────────────────────────────────
// A new project is written only where the caller said (specs/desktop.md §4.5): the destination
// Arrives with the request and the backend never opens a folder picker of its own. Every test here
// Arms a directory dialog precisely so a stray backend-side picker would be observable.

describe("createProject", () => {
  const dialog = mock(async (): Promise<string | null> => FIXTURES);
  const armDialog = () => {
    dialog.mockClear();
    setDirectoryDialog(dialog);
  };

  test("throws when name or directory is missing", async () => {
    armDialog();
    try {
      await expect(
        createProject({
          destination: { kind: "path", parent: FIXTURES },
          directory: "",
          name: "",
        }),
      ).rejects.toThrow("name and directory are required");
    } finally {
      noDialog();
    }
  });

  test("throws when the request carries no usable path destination", async () => {
    // What a cloud client sends; the desktop request type has no repo members, so it is not a literal.
    const repoDestination = { kind: "repo", owner: "me", private: false, repo: "x" };
    armDialog();
    try {
      await expect(createProject({ directory: "x", name: "X" })).rejects.toThrow(
        "A destination folder is required.",
      );
      await expect(
        createProject({ destination: { kind: "path", parent: "" }, directory: "x", name: "X" }),
      ).rejects.toThrow("A destination folder is required.");
      // A repo destination belongs to the cloud platform; the desktop backend only writes to disk.
      await expect(
        createProject({ destination: repoDestination, directory: "x", name: "X" }),
      ).rejects.toThrow("A destination folder is required.");
      // The missing destination is reported, never papered over by opening a picker.
      expect(dialog).not.toHaveBeenCalled();
    } finally {
      noDialog();
    }
  });

  test("throws when the destination parent is a relative path", async () => {
    armDialog();
    try {
      await expect(
        createProject({
          destination: { kind: "path", parent: "relative/parent" },
          directory: "x",
          name: "X",
        }),
      ).rejects.toThrow("Destination folder must be an absolute path: relative/parent");
      expect(dialog).not.toHaveBeenCalled();
    } finally {
      noDialog();
    }
  });

  test("rejects a directory that is a path rather than a folder name", async () => {
    setup();
    armDialog();
    try {
      // The parent is fine, but joining a dot-segment onto it would land the project outside the
      // Folder the user actually chose.
      for (const directory of ["../escape", "nested/dir", ".."]) {
        await expect(
          createProject({
            destination: { kind: "path", parent: FIXTURES },
            directory,
            name: "Escape",
          }),
        ).rejects.toThrow("Directory must be a folder name, not a path");
      }
      expect(existsSync(join(FIXTURES, "..", "escape", "project.json"))).toBe(false);
      expect(dialog).not.toHaveBeenCalled();
    } finally {
      noDialog();
    }
  });

  test("scaffolds a blank project under the chosen destination without opening a dialog", async () => {
    setup();
    armDialog();
    try {
      const result = await createProject({
        description: "A new site",
        destination: { kind: "path", parent: FIXTURES },
        directory: "my-new-site",
        name: "My New Site",
        url: "https://new.example",
      });
      expect(result.root).toBe(join(FIXTURES, "my-new-site"));
      expect(result.config.name).toBe("My New Site");
      expect(existsSync(join(FIXTURES, "my-new-site", "project.jxn"))).toBe(true);
      expect(existsSync(join(FIXTURES, "my-new-site", "pages"))).toBe(true);
      // The freshly-scaffolded project becomes the active project.
      expect(getProjectRoot()).toBe(join(FIXTURES, "my-new-site"));
      // The caller supplied the destination, so the native picker stayed shut.
      expect(dialog).not.toHaveBeenCalled();
    } finally {
      noDialog();
      cleanup();
    }
  });

  test("forwards a built-in template id to the generator", async () => {
    setup();
    armDialog();
    try {
      const result = await createProject({
        destination: { kind: "path", parent: FIXTURES },
        directory: "my-app",
        name: "My App",
        template: "mobile-first",
      });
      const media = result.config.$media;
      expect(media?.["--"]).toBe("375px");
      expect(media?.["--lg"]).toBe("(min-width: 1024px)");
      expect(dialog).not.toHaveBeenCalled();
    } finally {
      noDialog();
      cleanup();
    }
  });

  test("forwards design quickstart options to the generator", async () => {
    setup();
    armDialog();
    try {
      const result = await createProject({
        design: { accent: "#ff5500" },
        destination: { kind: "path", parent: FIXTURES },
        directory: "my-designed-site",
        name: "My Designed Site",
      });
      const { style } = result.config;
      expect(style?.["--color-primary"]).toBe("#ff5500");
      expect(dialog).not.toHaveBeenCalled();
    } finally {
      noDialog();
      cleanup();
    }
  });
});

process.on("exit", () => {
  try {
    cleanup();
  } catch {}
});

// ─── openExternal ────────────────────────────────────────────────────────────

/* The shim's own function rather than a session method: opening a URL is an OS capability with no
   project state. Studio's Preview link handler is the only caller (specs/desktop.md §3.5). */
describe("openExternal", () => {
  test("forwards the url to the OS opener and wraps the result", async () => {
    expect(await openExternal({ url: "https://example.com/docs" })).toEqual({ ok: true });
    expect(mockOpenExternal).toHaveBeenCalledWith("https://example.com/docs");
  });

  test("reports ok: false when the opener refuses", async () => {
    expect(await openExternal({ url: "ftp://example.com" })).toEqual({ ok: false });
  });
});

describe("createProject's first commit", () => {
  test("a new project outside any repository starts with one commit", async () => {
    const parent = mkdtempSync(join(tmpdir(), "jx-create-commit-"));
    const saved = { ...process.env };
    Object.assign(process.env, {
      GIT_AUTHOR_EMAIL: "tester@example.com",
      GIT_AUTHOR_NAME: "Tester",
      GIT_COMMITTER_EMAIL: "tester@example.com",
      GIT_COMMITTER_NAME: "Tester",
    });
    try {
      await createProject({
        destination: { kind: "path", parent },
        directory: "site",
        name: "Site",
      });
      const log = Bun.spawnSync(["git", "log", "--format=%s"], { cwd: join(parent, "site") });
      expect(log.stdout.toString()).toBe("Initial commit\n");
    } finally {
      for (const name of Object.keys(process.env)) {
        if (!(name in saved)) {
          delete process.env[name];
        }
      }
      rmSync(parent, { force: true, recursive: true });
    }
  });
});
