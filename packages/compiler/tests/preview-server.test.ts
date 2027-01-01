/** Tests for src/site/preview-server.ts — the `jx preview` static server. */

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Server } from "node:http";
import { resolvePreviewFile, startPreviewServer } from "../src/site/preview-server.ts";
import { isString } from "@jxsuite/schema/guards";

const TMP = resolve(import.meta.dir, "__test-preview__");
let server: Server;
let base: string;

/** The TCP port a started preview server is bound to (port 0 asks the OS to pick one). */
function portOf(listening: Server): number {
  const address = listening.address();
  if (address === null || isString(address)) {
    throw new Error("The preview server listens on TCP, so it must report an AddressInfo");
  }
  return address.port;
}

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  mkdirSync(join(TMP, "about"), { recursive: true });
  writeFileSync(join(TMP, "index.html"), "<h1>Home</h1>", "utf8");
  writeFileSync(join(TMP, "about/index.html"), "<h1>About</h1>", "utf8");
  writeFileSync(join(TMP, "flat.html"), "<h1>Flat</h1>", "utf8");
  writeFileSync(join(TMP, "style.css"), "body{}", "utf8");
  writeFileSync(join(TMP, "404.html"), "<h1>Missing</h1>", "utf8");
  writeFileSync(join(TMP, "readme.md"), "# Hi", "utf8");
  writeFileSync(join(TMP, "data.yaml"), "a: 1\n", "utf8");

  server = startPreviewServer(TMP, 0);
  base = `http://localhost:${portOf(server)}`;
});

afterAll(() => {
  server.close();
  rmSync(TMP, { force: true, recursive: true });
});

describe("resolvePreviewFile", () => {
  test("maps / and directory URLs to index.html", () => {
    expect(resolvePreviewFile(TMP, "/")).toBe(join(TMP, "index.html"));
    expect(resolvePreviewFile(TMP, "/about/")).toBe(join(TMP, "about/index.html"));
    expect(resolvePreviewFile(TMP, "/about")).toBe(join(TMP, "about/index.html"));
  });

  test("serves plain files and rejects traversal", () => {
    expect(resolvePreviewFile(TMP, "/style.css")).toBe(join(TMP, "style.css"));
    expect(resolvePreviewFile(TMP, "/../secret")).toBeNull();
    expect(resolvePreviewFile(TMP, "/missing")).toBeNull();
  });

  test("rejects candidates that escape the dist directory", () => {
    // A relative pathname normalizes to a parent-directory candidate outside dist.
    expect(resolvePreviewFile(TMP, "..")).toBeNull();
    expect(resolvePreviewFile(TMP, "../secret")).toBeNull();
    // Windows-style separators only turn into traversal AFTER the normalize step.
    expect(resolvePreviewFile(TMP, String.raw`/..\secret`)).toBeNull();
  });
});

describe("startPreviewServer", () => {
  test("serves pages with html content type", async () => {
    const res = await fetch(`${base}/about/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toBe("<h1>About</h1>");
  });

  test("redirects a directory route to its trailing slash, keeping the query", async () => {
    const first = await fetch(`${base}/about?x=1`, { redirect: "manual" });
    expect(first.status).toBe(307);
    expect(first.headers.get("location")).toBe("./about/?x=1");
    const res = await fetch(`${base}/about?x=1`);
    expect(res.url).toBe(`${base}/about/?x=1`);
    expect(await res.text()).toBe("<h1>About</h1>");
  });

  test("does not redirect /index, which is a file and not a directory", async () => {
    const res = await fetch(`${base}/index`, { redirect: "manual" });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<h1>Home</h1>");
  });

  test("does not serve a directory page at <dir>/index, where its module would not resolve", () => {
    expect(resolvePreviewFile(TMP, "/about/index")).toBeNull();
  });

  test("serves <route>.html, which a trailingSlash never build writes", async () => {
    const res = await fetch(`${base}/flat`, { redirect: "manual" });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<h1>Flat</h1>");
  });

  test("serves assets with their mime type", async () => {
    const res = await fetch(`${base}/style.css`);
    expect(res.headers.get("content-type")).toContain("text/css");
  });

  /*
   * The two extensions Jx has an opinion about. `text/markdown` alone does not say WHICH markdown
   * (RFC 7763/7764), and `text/yaml` is the spelling RFC 9512 §5 asks implementations to retire —
   * so neither the platform default nor "no entry, send octet-stream" is the right answer here.
   */
  test("serves markdown with the variant that names its flavour", async () => {
    const res = await fetch(`${base}/readme.md`);
    const type = res.headers.get("content-type") ?? "";
    expect(type).toContain("text/markdown");
    expect(type).toContain("variant=GFM");
  });

  test("serves yaml as application/yaml, not text/yaml or a download", async () => {
    const res = await fetch(`${base}/data.yaml`);
    const type = res.headers.get("content-type") ?? "";
    expect(type).toContain("application/yaml");
    expect(type).not.toContain("octet-stream");
  });

  test("falls back to 404.html", async () => {
    const res = await fetch(`${base}/nope/`);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("<h1>Missing</h1>");
  });

  test("answers a plain-text 404 when the build has no 404.html", async () => {
    const bare = resolve(import.meta.dir, "__test-preview-bare__");
    rmSync(bare, { force: true, recursive: true });
    mkdirSync(bare, { recursive: true });
    writeFileSync(join(bare, "index.html"), "<h1>Bare</h1>", "utf8");
    const bareServer = startPreviewServer(bare, 0);
    try {
      const res = await fetch(`http://localhost:${portOf(bareServer)}/nope/`);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("text/plain");
      expect(await res.text()).toBe("Not found");
    } finally {
      bareServer.close();
      rmSync(bare, { force: true, recursive: true });
    }
  });
});

describe("startPreviewServer with a project root", () => {
  const ROOT = resolve(import.meta.dir, "__test-preview-typed__");

  /** A project whose JSON-only extension claims `.note` as `text/vnd.acme.note`. */
  function writeTyped(mediaType: string) {
    rmSync(ROOT, { force: true, recursive: true });
    mkdirSync(join(ROOT, "dist"), { recursive: true });
    mkdirSync(join(ROOT, "note-ext"), { recursive: true });
    writeFileSync(
      join(ROOT, "note-ext/jx-extension.json"),
      JSON.stringify({ classes: { Note: "./Note.class.json" }, name: "note-ext" }),
    );
    writeFileSync(
      join(ROOT, "note-ext/Note.class.json"),
      JSON.stringify({
        $defs: { methods: { load: { identifier: "load", role: "load", scope: "static" } } },
        $implementation: "./note.js",
        $prototype: "Class",
        format: { extensions: [".note"], mediaType },
        title: "Note",
      }),
    );
    writeFileSync(join(ROOT, "dist/a.note"), "n");
    writeFileSync(join(ROOT, "dist/readme.md"), "# r");
  }

  async function typeOf(root: string | undefined, path: string): Promise<string | null> {
    const started = startPreviewServer(join(ROOT, "dist"), 0, root);
    try {
      const res = await fetch(`http://localhost:${portOf(started)}${path}`);
      return res.headers.get("content-type");
    } finally {
      started.close();
    }
  }

  afterAll(() => {
    rmSync(ROOT, { force: true, recursive: true });
  });

  test("a claimed extension carries its declared type", async () => {
    writeTyped("text/vnd.acme.note");
    writeFileSync(
      join(ROOT, "project.json"),
      JSON.stringify({ extensions: ["./note-ext"], name: "T" }),
    );
    expect(await typeOf(ROOT, "/a.note")).toBe("text/vnd.acme.note; charset=utf-8");
  });

  test("an extension no format claims keeps the core correction", async () => {
    writeFileSync(
      join(ROOT, "project.json"),
      JSON.stringify({ extensions: ["./note-ext"], name: "T" }),
    );
    expect(await typeOf(ROOT, "/readme.md")).toContain("variant=GFM");
  });

  test("no project.json starts silently with the core table", async () => {
    rmSync(join(ROOT, "project.json"), { force: true });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await typeOf(ROOT, "/a.note")).toBe("application/octet-stream");
      expect(await typeOf(ROOT, "/readme.md")).toContain("variant=GFM");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("a registry that cannot build warns once and falls back", async () => {
    writeTyped("textnote");
    writeFileSync(
      join(ROOT, "project.json"),
      JSON.stringify({ extensions: ["./note-ext"], name: "T" }),
    );
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const started = startPreviewServer(join(ROOT, "dist"), 0, ROOT);
      const port = portOf(started);
      await fetch(`http://localhost:${port}/a.note`);
      await fetch(`http://localhost:${port}/readme.md`);
      started.close();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("files are typed by the core table");
    } finally {
      warn.mockRestore();
    }
  });
});
