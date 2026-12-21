/**
 * A format's declared `mediaType` is the `Content-Type` of its files on every server Jx runs
 * (specs/extensions.md §7): the dev server's static lanes and asset mounts, `jx dev`'s built pages,
 * the desktop project server and both preview origins.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createDistMiddleware } from "../src/dev.ts";
import { createProjectServer } from "../src/project-server.ts";
import type { ProjectServerHandle } from "../src/project-server.ts";
import { startLivePreview, stopLivePreviews } from "../src/live-preview.ts";
import { projectMediaType } from "../src/resolve.ts";
import { createDevServer } from "../src/server.ts";
import { startSitePreview, stopSitePreviews } from "../src/site-preview.ts";

const ROOT = resolve(import.meta.dir, "_declared_media_fixtures");
const PROJECT = join(ROOT, "typed");
const BAD = join(ROOT, "bad");
const BARE = join(ROOT, "bare");
const STUDIO = join(ROOT, "studio");
const NOTE = "text/vnd.acme.note; charset=utf-8";

/** Write a project whose one extension claims `.note` as `mediaType`, mounting `outside/` at /notes. */
function writeProject(root: string, mediaType: string) {
  const ext = join(root, "note-ext");
  mkdirSync(ext, { recursive: true });
  writeFileSync(
    join(ext, "jx-extension.json"),
    JSON.stringify({ classes: { Note: "./Note.class.json" }, name: "note-ext" }),
  );
  writeFileSync(
    join(ext, "Note.class.json"),
    JSON.stringify({
      $defs: {
        methods: {
          assets: { identifier: "assets", role: "assets", scope: "static", timing: ["compiler"] },
          load: { identifier: "load", role: "load", scope: "static" },
        },
      },
      $implementation: "./note.js",
      $prototype: "Class",
      format: { extensions: [".note"], mediaType },
      title: "Note",
    }),
  );
  writeFileSync(
    join(ext, "note.ts"),
    [
      "export const Note = {",
      "  assets() {",
      `    return [{ dir: ${JSON.stringify(join(root, "outside"))}, urlPrefix: "/notes" }];`,
      "  },",
      "  load() { return null; },",
      "};",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(root, "project.json"),
    JSON.stringify({ extensions: ["./note-ext"], name: "Typed" }),
  );
}

let dev: Awaited<ReturnType<typeof createDevServer>>;
let projectServer: ProjectServerHandle;

beforeAll(async () => {
  rmSync(ROOT, { force: true, recursive: true });
  mkdirSync(STUDIO, { recursive: true });
  writeProject(PROJECT, "text/vnd.acme.note");
  writeProject(BAD, "textnote");
  mkdirSync(join(PROJECT, "public"), { recursive: true });
  mkdirSync(join(PROJECT, "outside"), { recursive: true });
  mkdirSync(join(PROJECT, "dist", "about"), { recursive: true });
  writeFileSync(join(PROJECT, "a.note"), "a");
  writeFileSync(join(PROJECT, "public", "b.note"), "b");
  writeFileSync(join(PROJECT, "outside", "c.note"), "c");
  writeFileSync(join(PROJECT, "notes.md"), "# hi");
  writeFileSync(join(PROJECT, "dist", "index.html"), "<html></html>");
  writeFileSync(join(PROJECT, "dist", "about", "index.note"), "about");
  mkdirSync(BARE, { recursive: true });
  writeFileSync(join(BARE, "x.md"), "# x");

  dev = await createDevServer({ builds: [], port: 0, root: ROOT, studio: true, watch: false });
  const activated = await fetch(`http://localhost:${dev.port}/__studio/activate`, {
    body: JSON.stringify({ root: "typed" }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  expect(activated.status).toBe(200);
  projectServer = await createProjectServer({
    resolveSession: () => ({ handlers: {}, projectRoot: PROJECT }),
    studioDir: STUDIO,
  });
});

afterAll(async () => {
  await dev.stop();
  projectServer.stop();
  stopLivePreviews();
  await stopSitePreviews();
  rmSync(ROOT, { force: true, recursive: true });
});

describe("projectMediaType", () => {
  test("answers a claimed extension with the declared type", async () => {
    expect(await projectMediaType(PROJECT, "a.note")).toBe(NOTE);
  });

  test("falls back to the core table for .md", async () => {
    expect(await projectMediaType(PROJECT, "x.md")).toBe(
      "text/markdown; variant=GFM; charset=utf-8",
    );
  });

  test("null for an extension nobody corrects", async () => {
    expect(await projectMediaType(PROJECT, "a.png")).toBeNull();
  });

  test("a root with no project.json answers from the core table only", async () => {
    expect(await projectMediaType(BARE, "a.note")).toBeNull();
    expect(await projectMediaType(BARE, "x.md")).toContain("variant=GFM");
  });

  test("a project whose registry cannot build answers from the core table", async () => {
    expect(await projectMediaType(BAD, "a.note")).toBeNull();
    expect(await projectMediaType(BAD, "x.yaml")).toBe("application/yaml; charset=utf-8");
  });

  test("a project.json edit is picked up", async () => {
    const root = join(ROOT, "edited");
    writeProject(root, "text/vnd.acme.note");
    expect(await projectMediaType(root, "a.note")).toBe(NOTE);
    writeFileSync(join(root, "project.json"), JSON.stringify({ name: "Typed" }));
    const later = new Date(Date.now() + 5000);
    utimesSync(join(root, "project.json"), later, later);
    expect(await projectMediaType(root, "a.note")).toBeNull();
  });
});

describe("every lane sends the declared type", () => {
  test("the dev server, on each static lane and the asset mount", async () => {
    for (const path of ["/a.note", "/b.note", "/notes/c.note"]) {
      const res = await fetch(`http://localhost:${dev.port}${path}`);
      expect([path, res.status]).toEqual([path, 200]);
      expect(res.headers.get("Content-Type")).toBe(NOTE);
      expect(res.headers.get("Cache-Control")).toBe("no-cache");
    }
  });

  test("jx dev's built pages", async () => {
    const res = await createDistMiddleware(PROJECT)(
      new Request("http://localhost/about/index.note"),
      new URL("http://localhost/about/index.note"),
    );
    expect(res?.headers.get("Content-Type")).toBe(NOTE);
  });

  test("the project server", async () => {
    const note = await fetch(`${projectServer.url}/a.note`);
    expect(note.headers.get("Content-Type")).toBe(NOTE);
    const md = await fetch(`${projectServer.url}/notes.md`);
    expect(md.headers.get("Content-Type")).toBe("text/markdown; variant=GFM; charset=utf-8");
  });

  test("the built-site preview", async () => {
    const preview = await startSitePreview(PROJECT);
    const res = await fetch(`${preview?.origin}/about/index.note`);
    expect(res.headers.get("Content-Type")).toBe(NOTE);
  });

  test("the live preview", async () => {
    const preview = await startLivePreview(PROJECT);
    const res = await fetch(`${preview.origin}/public/b.note`);
    expect(res.headers.get("Content-Type")).toBe(NOTE);
    const direct = await fetch(`${preview.origin}/b.note`);
    expect(direct.headers.get("Content-Type")).toBe(NOTE);
  });
});
