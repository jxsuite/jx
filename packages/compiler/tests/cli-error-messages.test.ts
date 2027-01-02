/** What the commands say when a run cannot go ahead: each message names the next step. */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { isString } from "@jxsuite/schema/guards";
import { resolveDevEntry } from "../src/site/dev-command.ts";
import { startPreviewServer } from "../src/site/preview-server.ts";
import { missingServerMessage } from "../src/site/server-command.ts";
import { buildSite } from "../src/site/site-build.ts";
import { loadProjectConfig } from "../src/site/site-loader.ts";

let root = "";

/** A folder under the temporary root holding `files`. */
function folder(name: string, files: Record<string, string> = {}): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    writeFileSync(join(dir, file), text, "utf8");
  }
  return dir;
}

const listening = (server: Server) =>
  new Promise<number>((done) => {
    server.once("listening", () => {
      const address = server.address();
      done(address === null || isString(address) ? 0 : address.port);
    });
  });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "jx-cli-messages-"));
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("outside a project", () => {
  test("says where to run the command and how to make a project", () => {
    const empty = folder("empty");
    expect(() => loadProjectConfig(empty)).toThrow("bun create @jxsuite");
    expect(() => resolveDevEntry(empty)).toThrow("no project.jxn or project.json");
  });

  test("tells a project that lists the server to install it", () => {
    const listed = folder("listed", {
      "package.json": '{"devDependencies":{"@jxsuite/server":"^10"}}',
      "project.json": "{}",
    });
    expect(missingServerMessage(listed)).toContain("Run `bun install`");
    const bare = folder("bare", { "project.json": "{}" });
    expect(missingServerMessage(bare)).toContain("bun add -d @jxsuite/server");
  });
});

describe("a url with no scheme", () => {
  test("is named, with the spelling that works", async () => {
    const project = folder("bare-url", { "project.json": '{"url":"example.com"}' });
    await expect(buildSite(project)).rejects.toThrow('as "https://example.com"');
  });
});

describe("jx preview", () => {
  test("answers a path that does not decode, and keeps serving", async () => {
    const dist = folder("dist", { "index.html": "<h1>Home</h1>" });
    const server = startPreviewServer(dist, 0);
    const base = `http://localhost:${await listening(server)}`;
    const broken = await fetch(`${base}/%ZZ`);
    expect(broken.status).toBe(400);
    const home = await fetch(`${base}/`);
    expect(home.status).toBe(200);
    server.close();
  });

  test("says a port is in use and fails the command", async () => {
    const dist = folder("dist-busy", { "index.html": "" });
    const first = startPreviewServer(dist, 0);
    const port = await listening(first);
    const error = spyOn(console, "error").mockImplementation(() => {});
    const before = process.exitCode;
    try {
      const second = startPreviewServer(dist, port);
      await new Promise((done) => {
        second.once("error", done);
      });
      expect(error.mock.calls.join("\n")).toContain(`Port ${port} is already in use`);
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = before ?? 0;
      error.mockRestore();
      first.close();
    }
  });

  test("says why when it cannot start for another reason", async () => {
    const server = startPreviewServer(folder("dist-other", { "index.html": "" }), 0);
    await listening(server);
    const error = spyOn(console, "error").mockImplementation(() => {});
    const before = process.exitCode;
    try {
      server.emit("error", new Error("no network"));
      expect(error.mock.calls.join("\n")).toContain("could not start: no network");
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = before ?? 0;
      error.mockRestore();
      server.close();
    }
  });

  test("refuses a number that is no port", () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    const exit = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit");
    });
    try {
      expect(() => startPreviewServer(root, 99_999)).toThrow("exit");
      expect(exit).toHaveBeenCalledWith(1);
      expect(error.mock.calls.join("\n")).toContain("not a port number");
    } finally {
      exit.mockRestore();
      error.mockRestore();
    }
  });
});
