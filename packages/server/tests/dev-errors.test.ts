/** `jx dev` when a save does not read, and when the server cannot start. */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describeStartError } from "../src/dev.ts";

const DEV = resolve(import.meta.dir, "../src/dev.ts");
let root = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "jx-dev-errors-"));
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

test("names a port that is in use", () => {
  const busy = Object.assign(new Error("Failed to start server"), { code: "EADDRINUSE" });
  expect(describeStartError(busy, 3000)).toContain("Port 3000 is already in use");
  expect(describeStartError(new Error("Invalid project.json"), 3000)).toBe(
    "The dev server could not start: Invalid project.json",
  );
});

test("a busy port stops the start and says so", async () => {
  const project = join(root, "busy");
  mkdirSync(project);
  const holder = Bun.serve({ fetch: () => new Response(""), hostname: "127.0.0.1", port: 0 });
  try {
    const run = Bun.spawn(["bun", DEV, "--root", project, "--port", String(holder.port)], {
      stderr: "pipe",
    });
    const err = await new Response(run.stderr).text();
    expect(await run.exited).toBe(1);
    expect(err).toContain(`Port ${holder.port} is already in use`);
  } finally {
    await holder.stop(true);
  }
});

test("a project that does not read stops the start with its message and no stack", async () => {
  const project = join(root, "broken");
  mkdirSync(project);
  writeFileSync(join(project, "project.json"), "{", "utf8");
  const run = Bun.spawn(["bun", DEV, "--root", project, "--port", "0"], { stderr: "pipe" });
  const err = await new Response(run.stderr).text();
  expect(await run.exited).toBe(1);
  expect(err).toContain("The dev server could not start: Invalid project.json");
  expect(err).not.toContain("    at ");
});

test("says where the server is, or why it did not start", async () => {
  const project = join(root, "in-process");
  mkdirSync(project);
  const log = spyOn(console, "log").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  const exit = spyOn(process, "exit").mockImplementation(() => {
    throw new Error("exit");
  });
  const { runDev } = await import("../src/dev.ts");
  try {
    expect(await runDev([], false)).toBeNull();
    const server = await runDev(["--root", project, "--port", "0"], true);
    if (!server) {
      throw new Error("no server");
    }
    server.stop();
    expect(log.mock.calls.join("\n")).toContain(`running at http://localhost:${server.port}`);

    writeFileSync(join(project, "project.json"), "{", "utf8");
    await expect(runDev(["--root", project, "--port", "0"], true)).rejects.toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join("\n")).toContain("The dev server could not start");
  } finally {
    exit.mockRestore();
    error.mockRestore();
    log.mockRestore();
  }
});

test("keeps rebuilding after a save that does not read", async () => {
  const project = join(root, "live");
  mkdirSync(join(project, "pages"), { recursive: true });
  const good = JSON.stringify({ name: "Live" });
  writeFileSync(join(project, "project.json"), good, "utf8");
  const page = (text: string) =>
    writeFileSync(
      join(project, "pages/index.json"),
      JSON.stringify({ children: [{ tagName: "h1", textContent: text }] }),
      "utf8",
    );
  page("first");

  const log = spyOn(console, "log").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  const { startDev } = await import("../src/dev.ts");
  const server = await startDev({ port: 0, root: project });
  const shows = async (text: string) => {
    for (let tries = 0; tries < 100; tries += 1) {
      const res = await fetch(`http://127.0.0.1:${server.port}/`);
      const html = await res.text();
      if (html.includes(text)) {
        return true;
      }
      await Bun.sleep(100);
    }
    return false;
  };
  // The watcher reports a rebuild that failed, which is how the test knows the broken save was read.
  // The save is repeated because a watcher that has only just started can miss the first one.
  const reported = async () => {
    for (let tries = 0; tries < 100; tries += 1) {
      if (tries % 10 === 0) {
        writeFileSync(join(project, "project.json"), "{", "utf8");
      }
      if (error.mock.calls.join(" ").includes("preReload failed")) {
        return true;
      }
      await Bun.sleep(100);
    }
    return false;
  };
  try {
    expect(await reported()).toBe(true);
    writeFileSync(join(project, "project.json"), good, "utf8");
    page("second");
    expect(await shows("second")).toBe(true);
  } finally {
    server.stop();
    log.mockRestore();
    error.mockRestore();
  }
}, 30_000);
