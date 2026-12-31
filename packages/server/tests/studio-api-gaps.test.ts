import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { discoverNpmComponents } from "@jxsuite/schema/npm-components";
import { assertCreatableParent, handleStudioApi, isOwnedProjectDir } from "../src/studio-api";
import type { StudioApiOptions } from "../src/studio-api";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import { join, relative, resolve } from "node:path";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";

const FIXTURES = resolve(import.meta.dir, "_studio_gaps_fixtures");
const ROOT = join(FIXTURES, "root");
const EXTERNAL = join(FIXTURES, "external");
/** Parent for projects created outside the server root; reachable only via allowedRoots. */
const OUTSIDE_PARENT = join(FIXTURES, "elsewhere");
/**
 * A parent under neither the server root, an allowed root, nor the home directory — a sibling of
 * the home directory, so the relationship holds wherever the checkout happens to live.
 */
const UNPERMITTED_PARENT = resolve(homedir(), "..", "jx-unpermitted-destination");

async function callApi(
  req: Request,
  url: URL,
  root: string = ROOT,
  activeProjectRoot: string | null = null,
  opts: StudioApiOptions = {},
) {
  const res = await handleStudioApi(req, url, root, activeProjectRoot, opts);
  if (!res) {
    throw new Error("handleStudioApi returned null");
  }
  return res;
}

function getReq(pathAndQuery: string) {
  const url = new URL(`http://localhost${pathAndQuery}`);
  return { req: new Request(url, { method: "GET" }), url };
}

function jsonReq(path: string, method: string, body: JsonValue) {
  const url = new URL(`http://localhost${path}`);
  return {
    req: new Request(url, { body: JSON.stringify(body), method }),
    url,
  };
}

beforeAll(() => {
  rmSync(FIXTURES, { force: true, recursive: true });
  mkdirSync(ROOT, { recursive: true });

  // External project (outside server root) for activeProjectRoot access checks
  mkdirSync(EXTERNAL, { recursive: true });
  writeFileSync(join(EXTERNAL, "ext.txt"), "external file");

  // Destination parent outside the server root, for create-project's chosen-location path
  mkdirSync(OUTSIDE_PARENT, { recursive: true });

  // Home dir for ~ expansion
  mkdirSync(join(FIXTURES, "home", "my-site"), { recursive: true });
  writeFileSync(join(FIXTURES, "home", "my-site", "project.json"), JSON.stringify({ name: "s" }));
  writeFileSync(join(FIXTURES, "home", "my-site", "page.json"), "{}");

  // Broken project.json for resolve-site error path
  mkdirSync(join(ROOT, "broken-site"), { recursive: true });
  writeFileSync(join(ROOT, "broken-site", "project.json"), "{broken!");
  writeFileSync(join(ROOT, "broken-site", "page.json"), "{}");

  // Component with shorthand / null / computed / full state entries
  mkdirSync(join(ROOT, "comp-proj"), { recursive: true });
  writeFileSync(
    join(ROOT, "comp-proj", "widget.json"),
    JSON.stringify({
      $elements: [],
      $id: "widget",
      state: {
        computed: { $compute: "1+1" },
        full: { default: "x", type: "string" },
        label: "hi",
        nothing: null,
      },
      tagName: "x-widget",
    }),
  );

  // CEM-bearing dependency hoisted to the server root's node_modules
  mkdirSync(join(ROOT, "node_modules", "cem-dep"), { recursive: true });
  writeFileSync(
    join(ROOT, "node_modules", "cem-dep", "package.json"),
    JSON.stringify({ customElements: "custom-elements.json", name: "cem-dep" }),
  );
  writeFileSync(
    join(ROOT, "node_modules", "cem-dep", "custom-elements.json"),
    JSON.stringify({
      modules: [
        {
          declarations: [
            {
              attributes: [{ name: "color", type: { text: "string" } }],
              customElement: true,
              tagName: "cem-button",
            },
          ],
          path: "button.js",
        },
      ],
    }),
  );
  mkdirSync(join(ROOT, "node_modules", "no-cem-dep"), { recursive: true });
  writeFileSync(
    join(ROOT, "node_modules", "no-cem-dep", "package.json"),
    JSON.stringify({ name: "no-cem-dep" }),
  );
  mkdirSync(join(ROOT, "node_modules", "ghost-cem"), { recursive: true });
  writeFileSync(
    join(ROOT, "node_modules", "ghost-cem", "package.json"),
    JSON.stringify({ customElements: "missing.json", name: "ghost-cem" }),
  );
  mkdirSync(join(ROOT, "node_modules", "bad-cem"), { recursive: true });
  writeFileSync(
    join(ROOT, "node_modules", "bad-cem", "package.json"),
    JSON.stringify({ customElements: "cem.json", name: "bad-cem" }),
  );
  writeFileSync(join(ROOT, "node_modules", "bad-cem", "cem.json"), "{nope");

  // Project whose extension registers a component-kind document format
  mkdirSync(join(ROOT, "comp-ext-proj", "widget-ext"), { recursive: true });
  writeFileSync(
    join(ROOT, "comp-ext-proj", "project.json"),
    JSON.stringify({ extensions: ["./widget-ext"], name: "Comp Ext" }),
  );
  writeFileSync(
    join(ROOT, "comp-ext-proj", "widget-ext", "jx-extension.json"),
    JSON.stringify({ classes: { Widget: "./Widget.class.json" }, name: "widget-ext" }),
  );
  writeFileSync(
    join(ROOT, "comp-ext-proj", "widget-ext", "Widget.class.json"),
    JSON.stringify({
      $defs: {
        methods: {
          parse: {
            identifier: "parse",
            role: "parse",
            scope: "static",
            timing: ["compiler", "server"],
          },
        },
      },
      $implementation: "./widget-impl.js",
      $prototype: "Class",
      extends: "Object",
      format: { documentKinds: ["component"], extensions: [".wgt"] },
      title: "Widget",
    }),
  );
  writeFileSync(
    join(ROOT, "comp-ext-proj", "widget-ext", "widget-impl.js"),
    "export class Widget { static parse() { return { tagName: 'x-wgt' }; } }",
  );
  writeFileSync(
    join(ROOT, "comp-ext-proj", "card.json"),
    JSON.stringify({ $elements: [], state: {}, tagName: "x-card" }),
  );

  // Subproject without its own node_modules (forces root fallback)
  mkdirSync(join(ROOT, "sub"), { recursive: true });
  writeFileSync(
    join(ROOT, "sub", "package.json"),
    JSON.stringify({
      dependencies: { "bad-cem": "1.0.0", "cem-dep": "1.0.0", "no-cem-dep": "1.0.0" },
      name: "sub",
    }),
  );

  // Declares a dependency that resolves through the root, one that resolves nowhere, and a dev one
  mkdirSync(join(ROOT, "decl-proj"), { recursive: true });
  writeFileSync(
    join(ROOT, "decl-proj", "package.json"),
    JSON.stringify({
      dependencies: { "cem-dep": "1.0.0", "never-installed": "^2.0.0" },
      devDependencies: { "dev-only": "~1.0.0" },
      name: "decl-proj",
    }),
  );

  // Project with invalid package.json for /packages error path
  mkdirSync(join(ROOT, "bad-pkg-proj"), { recursive: true });
  writeFileSync(join(ROOT, "bad-pkg-proj", "package.json"), "{invalid");

  mkdirSync(join(ROOT, "pkg-proj"), { recursive: true });
  writeFileSync(
    join(ROOT, "pkg-proj", "package.json"),
    JSON.stringify({ name: "pkg-proj", version: "1.0.0" }),
  );

  // Directory + blocking file for file endpoint error paths
  mkdirSync(join(ROOT, "a-directory"), { recursive: true });
  writeFileSync(join(ROOT, "blocker.txt"), "i am a file");

  // Plugin-schema fixtures
  writeFileSync(
    join(ROOT, "Schema.class.json"),
    JSON.stringify({
      $defs: {
        parameters: {
          src: { identifier: "src", type: { type: "string" } },
        },
      },
      $prototype: "Class",
      title: "Schema",
    }),
  );
  // Boundary fixtures: a class and a component that repeat a key, and one spelt decomposed.
  writeFileSync(join(ROOT, "Repeat.class.json"), '{"title":"A","title":"B"}');
  writeFileSync(
    join(ROOT, "comp-proj", "repeat.json"),
    '{"$id":"x-repeat","tagName":"x-repeat","state":{"a":1},"state":{"b":2}}',
  );
  writeFileSync(
    join(ROOT, "comp-proj", "decomposed.json"),
    String.raw`{"tagName":"x-decomposed","state":{"e\u0301tat":"x"}}`,
  );
  writeFileSync(
    join(ROOT, "Init.class.json"),
    JSON.stringify({
      $defs: {
        fields: {
          count: {
            access: "public",
            examples: [1, 2, 3],
            identifier: "count",
            initializer: 7,
            role: "field",
            scope: "instance",
            type: { type: "number" },
          },
          fixed: {
            access: "public",
            default: "abc",
            identifier: "fixed",
            initializer: "ignored",
            role: "field",
            scope: "instance",
            type: { type: "string" },
          },
        },
      },
      $prototype: "Class",
      title: "Init",
    }),
  );
  writeFileSync(
    join(ROOT, "WithBadSibling.js"),
    "export class Widget { static schema = { properties: { live: { type: 'boolean' } } }; }",
  );
  writeFileSync(join(ROOT, "Widget.class.json"), "{not valid json");
});

afterAll(() => {
  rmSync(FIXTURES, { force: true, recursive: true });
});

// ─── assertAccessible via activeProjectRoot ──────────────────────────────────

describe("activeProjectRoot access", () => {
  test("allows file reads under the active project root", async () => {
    const fp = join(EXTERNAL, "ext.txt");
    const { req, url } = getReq(`/__studio/file?path=${encodeURIComponent(fp)}`);
    const res = await callApi(req, url, ROOT, EXTERNAL);
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.content).toBe("external file");
  });

  test("rejects paths outside both roots", async () => {
    const fp = join(FIXTURES, "home", "my-site", "page.json");
    const { req, url } = getReq(`/__studio/file?path=${encodeURIComponent(fp)}`);
    const res = await callApi(req, url, ROOT, EXTERNAL);
    expect(res.status).toBe(400);
  });
});

// ─── resolve-site ────────────────────────────────────────────────────────────

describe("resolve-site — gaps", () => {
  test("expands ~ against HOME", async () => {
    const originalHome = process.env.HOME;
    process.env.HOME = join(FIXTURES, "home");
    try {
      const { req, url } = getReq(
        `/__studio/resolve-site?path=${encodeURIComponent("~/my-site/page.json")}`,
      );
      const res = await callApi(req, url);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.sitePath).toBe(join(FIXTURES, "home", "my-site"));
      expect(body.fileRelPath).toBe("page.json");
    } finally {
      process.env.HOME = originalHome;
    }
  });

  test("relays a project.json that does not parse with no configuration, and why", async () => {
    const fp = join(ROOT, "broken-site", "page.json");
    const { req, url } = getReq(`/__studio/resolve-site?path=${encodeURIComponent(fp)}`);
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.projectConfig).toBeNull();
    expect(payload.projectProblem).toContain("project.json");
  });
});

// ─── assertCreatableParent ───────────────────────────────────────────────────

describe("assertCreatableParent", () => {
  test("rejects a relative parent", () => {
    expect(() => assertCreatableParent("sites/mine", ROOT)).toThrow(
      "Destination folder must be an absolute path",
    );
  });

  test("rejects an empty parent", () => {
    expect(() => assertCreatableParent("", ROOT)).toThrow(
      "Destination folder must be an absolute path",
    );
  });

  test("rejects a parent outside the root, the allowed roots, and home", () => {
    expect(() => assertCreatableParent(UNPERMITTED_PARENT, ROOT, [EXTERNAL])).toThrow(
      "Destination folder is outside the permitted roots",
    );
  });

  test("accepts a parent under the server root", () => {
    expect(() => assertCreatableParent(join(ROOT, "nested", "deep"), ROOT)).not.toThrow();
  });

  test("accepts a parent under an allowedRoots entry", () => {
    expect(() => assertCreatableParent(join(EXTERNAL, "sites"), ROOT, [EXTERNAL])).not.toThrow();
  });

  test("accepts a parent under the home directory", () => {
    expect(() => assertCreatableParent(join(homedir(), "jx-sites"), ROOT)).not.toThrow();
  });
});

// ─── isOwnedProjectDir ───────────────────────────────────────────────────────

describe("isOwnedProjectDir", () => {
  /** A real project of the account's own, which is what Studio deep links point at. */
  const ownedHome = mkdtempSync(join(homedir(), "jx-owned-project-"));
  const ownedProject = join(ownedHome, "my-site");

  beforeAll(() => {
    mkdirSync(ownedProject, { recursive: true });
    writeFileSync(join(ownedProject, "project.json"), JSON.stringify({ name: "My Site" }));
  });

  afterAll(() => {
    rmSync(ownedHome, { force: true, recursive: true });
  });

  test("accepts a project directory under the home directory", () => {
    expect(isOwnedProjectDir(ownedProject)).toBe(true);
  });

  test("rejects a home directory that holds no project.json", () => {
    expect(isOwnedProjectDir(ownedHome)).toBe(false);
  });

  test("rejects a directory outside the home directory", () => {
    expect(isOwnedProjectDir(UNPERMITTED_PARENT)).toBe(false);
  });

  test("rejects a relative or empty path", () => {
    expect(isOwnedProjectDir("my-site")).toBe(false);
    expect(isOwnedProjectDir("")).toBe(false);
  });
});

// ─── create-project ──────────────────────────────────────────────────────────

/** A create-project body pointed at `parent`, which the modal always supplies. */
function createReq(body: JsonObject, parent: string = ROOT) {
  return jsonReq("/__studio/create-project", "POST", {
    destination: { kind: "path", parent },
    ...body,
  });
}

describe("create-project", () => {
  test("requires name and directory", async () => {
    const { req, url } = createReq({ name: "x" });
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload.error).toBe("name and directory are required");
  });

  test("requires a destination — the project never lands somewhere the user did not choose", async () => {
    const { req, url } = jsonReq("/__studio/create-project", "POST", {
      directory: "nowhere-site",
      name: "Nowhere",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload.error).toBe("A destination folder is required.");
    expect(existsSync(join(ROOT, "nowhere-site"))).toBe(false);
  });

  test("rejects a repo destination — the dev server only scaffolds on disk", async () => {
    const { req, url } = jsonReq("/__studio/create-project", "POST", {
      destination: { kind: "repo", owner: "acme", private: false, repo: "site" },
      directory: "repo-site",
      name: "Repo Site",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload.error).toBe("A destination folder is required.");
  });

  test("rejects a relative destination parent", async () => {
    const { req, url } = createReq({ directory: "escape", name: "Escape" }, "relative/parent");
    const res = await callApi(req, url);
    // A bad destination is client input, so it answers 400 like the other destination refusals —
    // Not the catch-all 500.
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload.error).toContain("must be an absolute path");
  });

  test("rejects a directory that is a path rather than a folder name", async () => {
    // The parent passes the creatable check, but joining a "../" directory onto it would land the
    // Project outside the folder the user actually chose.
    const { req, url } = createReq({ directory: "../../escape", name: "Escape" }, ROOT);
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload.error).toContain("folder name, not a path");
    // Nothing was scaffolded at the escaped path (which may itself already exist as a plain dir).
    expect(existsSync(resolve(ROOT, "../../escape/project.json"))).toBe(false);
  });

  test("rejects a destination parent outside the permitted roots", async () => {
    const { req, url } = createReq({ directory: "escape", name: "Escape" }, UNPERMITTED_PARENT);
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload.error).toContain("outside the permitted roots");
  });

  test("generates a new project and returns its config", async () => {
    const { req, url } = createReq({
      description: "A test site",
      directory: "generated-site",
      name: "Generated Site",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.root).toBe("generated-site");
    expect(body.config.name).toBe("Generated Site");
    expect(readFileSync(join(ROOT, "generated-site", "project.jxn"), "utf8")).toContain(
      "Generated Site",
    );
  });

  test("scaffolds under the chosen parent and returns an absolute root when it is outside the server root", async () => {
    const { req, url } = createReq({ directory: "away-site", name: "Away Site" }, OUTSIDE_PARENT);
    const res = await callApi(req, url, ROOT, null, { allowedRoots: [FIXTURES] });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.root).toBe(join(OUTSIDE_PARENT, "away-site"));
    expect(body.config.name).toBe("Away Site");
    expect(existsSync(join(OUTSIDE_PARENT, "away-site", "project.jxn"))).toBe(true);
    // Nothing was written under the server root.
    expect(existsSync(join(ROOT, "away-site"))).toBe(false);
  });

  test("notifies onProjectCreated with the absolute root even when the response root is relative", async () => {
    const created: string[] = [];
    const { req, url } = createReq({ directory: "notified-site", name: "Notified Site" });
    const res = await callApi(req, url, ROOT, null, {
      onProjectCreated: (projectRoot) => created.push(projectRoot),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.root).toBe("notified-site");
    expect(created).toEqual([join(ROOT, "notified-site")]);
  });

  test("clones a starter template when one is selected", async () => {
    const { req, url } = createReq({
      directory: "from-starter",
      name: "My Cafe",
      starter: "restaurant",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.root).toBe("from-starter");
    expect(body.config.name).toBe("My Cafe");
    // The starter's menu content collection came along with the clone.
    expect(existsSync(join(ROOT, "from-starter", "content", "menu"))).toBe(true);
  });

  test("drops a falsy adapter so a starter keeps its static build section", async () => {
    const { req, url } = createReq({
      adapter: null,
      directory: "starter-null-adapter",
      name: "Null Adapter",
      starter: "restaurant",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.config.build).toEqual({
      format: "directory",
      outDir: "./dist",
      trailingSlash: "always",
    });
  });

  test("writes a non-static adapter into a starter's build section", async () => {
    const { req, url } = createReq({
      adapter: "cloudflare-pages",
      directory: "starter-pages-adapter",
      name: "Pages Adapter",
      starter: "restaurant",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.config.build).toEqual({
      adapter: "cloudflare-pages",
      format: "directory",
      outDir: "./dist",
      trailingSlash: "always",
    });
  });

  test("applies a built-in template variant", async () => {
    const { req, url } = createReq({
      directory: "from-template",
      name: "My App",
      template: "mobile-first",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.config.$media["--"]).toBe("375px");
    expect(body.config.$media["--lg"]).toBe("(min-width: 1024px)");
  });

  test("applies design quickstart options to the generated project", async () => {
    const { req, url } = createReq({
      design: {
        accent: "#ff5500",
        media: { "--": "1440px", "--sm": "(max-width: 600px)" },
      },
      directory: "designed-site",
      name: "Designed Site",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.config.style["--color-primary"]).toBe("#ff5500");
    expect(body.config.$media).toEqual({ "--": "1440px", "--sm": "(max-width: 600px)" });
  });

  test("rejects an unknown template id", async () => {
    const { req, url } = createReq({
      directory: "bad-template",
      name: "Bad",
      template: "spaceship",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload.error).toContain("Unknown template");
    expect(existsSync(join(ROOT, "bad-template"))).toBe(false);
  });

  test("a generator failure is reported as an internal error, not a client one", async () => {
    // The destination itself is valid input — it is `generateProject` refusing to scaffold into a
    // Directory that already holds something that must fall to the catch-all 500, not a 400.
    mkdirSync(join(ROOT, "occupied-dest"), { recursive: true });
    writeFileSync(join(ROOT, "occupied-dest", "stray.txt"), "already here");
    const { req, url } = createReq({ directory: "occupied-dest", name: "Occupied" });
    const res = await callApi(req, url);
    expect(res.status).toBe(500);
    const payload = await res.json();
    expect(payload.error).toContain("occupied-dest");
    expect(payload.error).toContain("not empty");
  });
});

describe("starters", () => {
  test("lists the available starter templates", async () => {
    const { req, url } = getReq("/__studio/starters");
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "restaurant" })]),
    );
  });
});

// ─── files ───────────────────────────────────────────────────────────────────

describe("files — gaps", () => {
  test("reports paths relative to the active project root", async () => {
    const { req, url } = getReq("/__studio/files?glob=*.txt");
    const res = await callApi(req, url, ROOT, EXTERNAL);
    expect(res.status).toBe(200);
    const files = await res.json();
    const names = files.map((f: { path: string }) => f.path);
    expect(names).toContain("ext.txt");
  });

  test("returns 404 for a nonexistent directory", async () => {
    const { req, url } = getReq("/__studio/files?dir=does-not-exist");
    const res = await callApi(req, url);
    expect(res.status).toBe(404);
  });

  test("reports files outside the active project relative to the project root", async () => {
    // Listing the SERVER root while an external project is active: the entries are beside the
    // Project, and a `../` path is the spelling the client can hand straight back (§4.1).
    const { req, url } = getReq(`/__studio/files?dir=${encodeURIComponent(ROOT)}&glob=*.txt`);
    const res = await callApi(req, url, ROOT, EXTERNAL);
    expect(res.status).toBe(200);
    const expected = relative(EXTERNAL, join(ROOT, "blocker.txt")).replaceAll("\\", "/");
    expect(expected.startsWith("..")).toBe(true);
    expect(await res.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: expected })]),
    );
  });
});

// ─── components ──────────────────────────────────────────────────────────────

describe("components — gaps", () => {
  test("handles shorthand, null, and computed state entries", async () => {
    const { req, url } = getReq("/__studio/components?dir=comp-proj");
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const components = await res.json();
    const widget = components.find((c: { tagName: string }) => c.tagName === "x-widget");
    expect(widget).toBeDefined();
    expect(widget.hasElements).toBe(false);
    const propNames = widget.props.map((p: { name: string }) => p.name);
    expect(propNames).toContain("label");
    expect(propNames).toContain("full");
    expect(propNames).not.toContain("nothing");
    expect(propNames).not.toContain("computed");
    const label = widget.props.find((p: { name: string }) => p.name === "label");
    expect(label.default).toBe("hi");
    expect(label.type).toBe("string");
  });

  test("a component with a repeated key is not listed, and one spelt decomposed is listed composed", async () => {
    const { req, url } = getReq("/__studio/components?dir=comp-proj");
    const res = await callApi(req, url);
    const components = await res.json();
    const tags = components.map((c: { tagName: string }) => c.tagName);
    expect(tags).not.toContain("x-repeat");
    const decomposed = components.find((c: { tagName: string }) => c.tagName === "x-decomposed");
    expect(decomposed.props.map((p: { name: string }) => p.name)).toEqual(["\u00E9tat"]);
  });

  test("includes extension-declared component formats in the scan", async () => {
    const { req, url } = getReq("/__studio/components?dir=comp-ext-proj");
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ tagName: "x-card" })]),
    );
  });

  test("discovers CEM components via root node_modules fallback", async () => {
    const { req, url } = getReq("/__studio/components?dir=sub");
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const components = await res.json();
    const btn = components.find((c: { tagName: string }) => c.tagName === "cem-button");
    expect(btn).toBeDefined();
    expect(btn.source).toBe("npm");
    expect(btn.package).toBe("cem-dep");
    expect(btn.props[0].name).toBe("color");
  });

  test("the components route answers the shared scan's npm entries", async () => {
    const { req, url } = getReq("/__studio/components?dir=sub");
    const res = await callApi(req, url);
    const components: { source?: string }[] = await res.json();
    const sub = join(ROOT, "sub");
    expect(components.filter((c) => c.source === "npm")).toEqual(
      await discoverNpmComponents(sub, { roots: [sub, ROOT] }),
    );
  });
});

// ─── packages ────────────────────────────────────────────────────────────────

describe("packages — gaps", () => {
  test("lists every declared dependency, installed or not", async () => {
    const { req, url } = getReq("/__studio/packages?dir=decl-proj");
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { name: "cem-dep", version: "1.0.0" },
      { name: "never-installed", version: "^2.0.0" },
      { dev: true, name: "dev-only", version: "~1.0.0" },
    ]);
  });

  test("returns 500 for an unparseable package.json", async () => {
    const { req, url } = getReq("/__studio/packages?dir=bad-pkg-proj");
    const res = await callApi(req, url);
    expect(res.status).toBe(500);
  });
});

describe("packages routes contain dir (server.md §4.2)", () => {
  const OUTSIDE = resolve(ROOT, "..", "outside-root");
  const q = encodeURIComponent(OUTSIDE);

  test("every packages route refuses a dir outside the server root and the active project", async () => {
    const calls = [
      getReq(`/__studio/packages?dir=${q}`),
      getReq(`/__studio/packages/needs-install?dir=${q}`),
      getReq(`/__studio/packages/versions?dir=${q}`),
      jsonReq("/__studio/packages/add", "POST", { dir: OUTSIDE, name: "x" }),
      jsonReq("/__studio/packages/remove", "POST", { dir: OUTSIDE, name: "x" }),
      jsonReq("/__studio/packages/install", "POST", { dir: OUTSIDE }),
      jsonReq("/__studio/packages/set-versions", "POST", { dir: OUTSIDE, updates: [] }),
    ];
    for (const { req, url } of calls) {
      const res = await callApi(req, url);
      expect(`${url.pathname} ${res.status}`).toBe(`${url.pathname} 400`);
    }
  });
});

// ─── cem ─────────────────────────────────────────────────────────────────────

describe("cem — gaps", () => {
  test("requires pkg param", async () => {
    const { req, url } = getReq("/__studio/cem");
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
  });

  test("returns null for uninstalled package", async () => {
    const { req, url } = getReq("/__studio/cem?pkg=not-installed-pkg");
    const res = await callApi(req, url);
    const payload = await res.json();
    expect(payload.cem).toBeNull();
  });

  test("returns null when the package has no customElements field", async () => {
    const { req, url } = getReq("/__studio/cem?pkg=no-cem-dep&dir=sub");
    const res = await callApi(req, url);
    const payload = await res.json();
    expect(payload.cem).toBeNull();
  });

  test("returns null when the manifest file is missing", async () => {
    const { req, url } = getReq("/__studio/cem?pkg=ghost-cem");
    const res = await callApi(req, url);
    const payload = await res.json();
    expect(payload.cem).toBeNull();
  });

  test("returns the manifest for a valid CEM package", async () => {
    const { req, url } = getReq("/__studio/cem?pkg=cem-dep&dir=sub");
    const res = await callApi(req, url);
    const body = await res.json();
    expect(body.cem.modules[0].declarations[0].tagName).toBe("cem-button");
  });

  test("returns 500 for an unparseable manifest", async () => {
    const { req, url } = getReq("/__studio/cem?pkg=bad-cem");
    const res = await callApi(req, url);
    expect(res.status).toBe(500);
  });
});

// ─── packages add/remove ─────────────────────────────────────────────────────

describe("packages add/remove — gaps", () => {
  test("add requires a name", async () => {
    const { req, url } = jsonReq("/__studio/packages/add", "POST", {});
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
  });

  test("remove requires a name", async () => {
    const { req, url } = jsonReq("/__studio/packages/remove", "POST", {});
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
  });
});

// ─── file CRUD error paths ───────────────────────────────────────────────────

describe("file endpoints — error paths", () => {
  test("GET returns 500 when path is a directory", async () => {
    const fp = join(ROOT, "a-directory");
    const { req, url } = getReq(`/__studio/file?path=${encodeURIComponent(fp)}`);
    const res = await callApi(req, url);
    expect(res.status).toBe(500);
  });

  test("PUT rejects traversal outside root", async () => {
    const url = new URL(`http://localhost/__studio/file?path=${encodeURIComponent("../esc.txt")}`);
    const req = new Request(url, { body: "x", method: "PUT" });
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
  });

  test("PUT returns 500 when a parent path component is a file", async () => {
    const url = new URL(
      `http://localhost/__studio/file?path=${encodeURIComponent("blocker.txt/child.txt")}`,
    );
    const req = new Request(url, { body: "x", method: "PUT" });
    const res = await callApi(req, url);
    expect(res.status).toBe(500);
  });

  test("upload returns 500 when a parent path component is a file", async () => {
    const url = new URL(
      `http://localhost/__studio/file/upload?path=${encodeURIComponent("blocker.txt/bin.dat")}`,
    );
    const req = new Request(url, { body: new Uint8Array([1, 2, 3]), method: "POST" });
    const res = await callApi(req, url);
    expect(res.status).toBe(500);
  });

  test("DELETE rejects traversal outside root", async () => {
    const url = new URL(`http://localhost/__studio/file?path=${encodeURIComponent("../esc.txt")}`);
    const req = new Request(url, { method: "DELETE" });
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
  });

  test("DELETE removes an empty directory (server.md §4.1)", async () => {
    mkdirSync(join(ROOT, "an-empty-directory"), { recursive: true });
    const url = new URL(`http://localhost/__studio/file?path=an-empty-directory`);
    const req = new Request(url, { method: "DELETE" });
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    expect(existsSync(join(ROOT, "an-empty-directory"))).toBe(false);
  });

  test("DELETE returns 500 for a path through a file", async () => {
    const url = new URL(`http://localhost/__studio/file?path=blocker.txt/child`);
    const req = new Request(url, { method: "DELETE" });
    const res = await callApi(req, url);
    expect(res.status).toBe(500);
  });

  test("rename rejects traversal outside root", async () => {
    const { req, url } = jsonReq("/__studio/file/rename", "POST", {
      from: "../esc.txt",
      to: "fine.txt",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
  });

  test("rename returns 500 for a missing source", async () => {
    const { req, url } = jsonReq("/__studio/file/rename", "POST", {
      from: "does-not-exist.txt",
      to: "still-nothing.txt",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(500);
  });

  /**
   * A live collaboration room is keyed by PATH, and a rename moves the file out from under it. Left
   * alone, the room survives holding pre-rename content and the next save from anyone in it writes
   * that back, recreating the file the rename deleted.
   */
  test("a successful rename tells the host the OLD path moved", async () => {
    writeFileSync(join(ROOT, "moved-src.json"), "{}");
    const moved: string[] = [];
    const { req, url } = jsonReq("/__studio/file/rename", "POST", {
      from: "moved-src.json",
      to: "moved-dst.json",
    });
    const res = await callApi(req, url, ROOT, null, { onFileMoved: (p) => moved.push(p) });
    expect(res.status).toBe(200);
    expect(moved).toEqual([join(ROOT, "moved-src.json")]);
  });

  test("a rename that never happened tells it nothing", async () => {
    const moved: string[] = [];
    const { req, url } = jsonReq("/__studio/file/rename", "POST", {
      from: "not-here-at-all.json",
      to: "nor-here.json",
    });
    await callApi(req, url, ROOT, null, { onFileMoved: (p) => moved.push(p) });
    expect(moved).toEqual([]);
  });
});

// ─── format endpoints — error paths ──────────────────────────────────────────

describe("format endpoints — error paths", () => {
  test("format requires format and action", async () => {
    const { req, url } = jsonReq("/__studio/format", "POST", { action: "parse" });
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload.error).toContain("Missing format or action");
  });

  test("format rejects unsupported actions", async () => {
    const { req, url } = jsonReq("/__studio/format", "POST", {
      action: "transmogrify",
      format: "Markdown",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload.error).toContain("Unsupported action");
  });

  test("format returns 500 for a dir outside root", async () => {
    const { req, url } = jsonReq("/__studio/format", "POST", {
      action: "parse",
      dir: "../outside",
      format: "Markdown",
      source: "# hi",
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(500);
  });

  test("formats returns 400 for a dir outside root", async () => {
    const { req, url } = getReq(`/__studio/formats?dir=${encodeURIComponent("../outside")}`);
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
  });

  test("catalog returns 400 for a dir outside root", async () => {
    const { req, url } = getReq(`/__studio/catalog?dir=${encodeURIComponent("../outside")}`);
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload.error).toBeDefined();
  });
});

// ─── plugin-schema — gaps ────────────────────────────────────────────────────

describe("plugin-schema — gaps", () => {
  test("falls back to server root when src is missing under active project", async () => {
    const { req, url } = getReq("/__studio/plugin-schema?src=./Schema.class.json");
    const res = await callApi(req, url, ROOT, EXTERNAL);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.schema.properties.src).toBeDefined();
  });

  test("never resolves a bare specifier from the server's own graph", async () => {
    const { req, url } = getReq(
      "/__studio/plugin-schema?src=%40jxsuite%2Fparser%2FContentEntry.class.json",
    );
    // Root outside the repo: the server resolves @jxsuite/parser, and must not answer for a
    // Project that has not installed it (specs/extensions.md §3).
    const tmpRoot = mkdtempSync(join(tmpdir(), "jx-plugin-schema-"));
    try {
      const res = await callApi(req, url, tmpRoot, null);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.schema).toBeNull();
      expect(body.error).toContain("Cannot find");
    } finally {
      rmSync(tmpRoot, { force: true, recursive: true });
    }
  });

  test("reads a class file written in Jx Notation (spec.md §22.7)", async () => {
    writeFileSync(join(ROOT, "Noted.class.jxn"), 'class Noted\ndescription "Written in KDL"\n');
    try {
      const { req, url } = getReq("/__studio/plugin-schema?src=./Noted.class.jxn");
      const res = await callApi(req, url);
      const body = await res.json();
      expect(body.schema.description).toBe("Written in KDL");
    } finally {
      rmSync(join(ROOT, "Noted.class.jxn"), { force: true });
    }
  });

  test("a class definition with a repeated key answers as a malformed one does", async () => {
    const { req, url } = getReq("/__studio/plugin-schema?src=./Repeat.class.json");
    const res = await callApi(req, url);
    const body = await res.json();
    expect(body.schema).toBeNull();
    expect(body.error).toContain("duplicate key");
  });

  test("falls through to JS import when the sibling .class.json is invalid", async () => {
    const { req, url } = getReq("/__studio/plugin-schema?src=./WithBadSibling.js&prototype=Widget");
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.schema.properties.live.type).toBe("boolean");
  });

  test("uses a field initializer as the default when no explicit default exists", async () => {
    const { req, url } = getReq("/__studio/plugin-schema?src=./Init.class.json");
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      schema: {
        properties: {
          count: { default: 7, examples: [1, 2, 3] },
          // An explicit default always wins over the initializer.
          fixed: { default: "abc" },
        },
      },
    });
  });
});

// ─── error paths reached through a vanished server root ──────────────────────

describe("vanished server root — scan error paths", () => {
  const GHOST = join(FIXTURES, "ghost-root");

  test("sites returns 500 when the scan root cannot be read", async () => {
    const { req, url } = getReq("/__studio/sites");
    const res = await callApi(req, url, GHOST);
    expect(res.status).toBe(500);
  });

  test("locate returns 500 when the scan root cannot be read", async () => {
    const { req, url } = jsonReq("/__studio/locate", "POST", { name: "page.json" });
    const res = await callApi(req, url, GHOST);
    expect(res.status).toBe(500);
  });

  test("components returns 500 when the scan root cannot be read", async () => {
    const { req, url } = getReq("/__studio/components");
    const res = await callApi(req, url, GHOST);
    expect(res.status).toBe(500);
  });
});

// ─── data-api delegation ─────────────────────────────────────────────────────

describe("data-api delegation", () => {
  test("data routes are answered by the data-api delegate", async () => {
    const { req, url } = getReq("/__studio/data/connections");
    const res = await callApi(req, url);
    // The delegate answered: an unconfigured data surface is a problem document, not a result.
    expect(res.headers.get("Content-Type")).toContain("json");
  });
});

describe("environment-api delegation", () => {
  test("a method the environment route refuses is answered by its delegate", async () => {
    const url = new URL("http://localhost/__studio/environment");
    const res = await callApi(new Request(url, { method: "DELETE" }), url);
    expect(res.status).toBe(405);
  });
});

// ─── packages install / needs-install / outdated / set-versions ────────────────

describe("packages — install/needs/outdated/set-versions", () => {
  test("needs-install reflects node_modules presence", async () => {
    mkdirSync(join(ROOT, "needs-proj"), { recursive: true });
    writeFileSync(join(ROOT, "needs-proj", "package.json"), JSON.stringify({ name: "needs" }));
    const missingReq = getReq("/__studio/packages/needs-install?dir=needs-proj");
    const missingRes = await callApi(missingReq.req, missingReq.url);
    const missingBody = await missingRes.json();
    expect(missingBody.needsInstall).toBe(true);

    mkdirSync(join(ROOT, "needs-proj", "node_modules"), { recursive: true });
    const presentReq = getReq("/__studio/packages/needs-install?dir=needs-proj");
    const presentRes = await callApi(presentReq.req, presentReq.url);
    const presentBody = await presentRes.json();
    expect(presentBody.needsInstall).toBe(false);
  });

  test("install runs bun install in the project", async () => {
    mkdirSync(join(ROOT, "install-proj"), { recursive: true });
    writeFileSync(
      join(ROOT, "install-proj", "package.json"),
      JSON.stringify({ dependencies: {}, name: "install-proj", version: "1.0.0" }),
    );
    const { req, url } = jsonReq("/__studio/packages/install", "POST", { dir: "install-proj" });
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBeTypeOf("boolean");
  });

  test("versions reports each dependency's latest, behind or not (registry mocked)", async () => {
    mkdirSync(join(ROOT, "versions-proj"), { recursive: true });
    writeFileSync(
      join(ROOT, "versions-proj", "package.json"),
      JSON.stringify({
        dependencies: { "current-pkg": "^3.0.0", "fake-pkg": "^1.0.0" },
        name: "versions-proj",
      }),
    );
    const origFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request) =>
        Response.json({
          version: (input instanceof Request ? input.url : input.toString()).includes("current-pkg")
            ? "3.0.0"
            : "2.0.0",
        }),
      { preconnect: origFetch.preconnect },
    );
    try {
      const { req, url } = getReq("/__studio/packages/versions?dir=versions-proj");
      const res = await callApi(req, url);
      expect(res.status).toBe(200);
      const list = await res.json();
      expect(list).toContainEqual({ current: "^1.0.0", latest: "2.0.0", name: "fake-pkg" });
      // The up-to-date one is a row too — the Latest column has something to show for it.
      expect(list).toContainEqual({ current: "^3.0.0", latest: "3.0.0", name: "current-pkg" });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("set-versions requires an updates array", async () => {
    const { req, url } = jsonReq("/__studio/packages/set-versions", "POST", { dir: "pkg-proj" });
    const res = await callApi(req, url);
    expect(res.status).toBe(400);
  });

  test("set-versions rewrites package.json then reinstalls", async () => {
    mkdirSync(join(ROOT, "setver-proj"), { recursive: true });
    writeFileSync(
      join(ROOT, "setver-proj", "package.json"),
      JSON.stringify({ dependencies: {}, name: "setver-proj", version: "1.0.0" }),
    );
    const { req, url } = jsonReq("/__studio/packages/set-versions", "POST", {
      dir: "setver-proj",
      updates: [{ name: "local-dep", version: "file:../local-dep" }],
    });
    const res = await callApi(req, url);
    expect(res.status).toBe(200);
    const pkg = JSON.parse(readFileSync(join(ROOT, "setver-proj", "package.json"), "utf8"));
    expect(pkg.dependencies["local-dep"]).toBe("file:../local-dep");
  });
});

describe("create-project's first commit", () => {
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
      const { req, url } = createReq({ directory: "site", name: "Site" }, parent);
      const res = await callApi(req, url, ROOT, null, { allowedRoots: [parent] });
      expect(res.status).toBe(200);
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
