/** What a build says about its progress: a large one counts its pages, a small one stays quiet. */
import { afterAll, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSite } from "../src/site/site-build.ts";

const DIR = resolve(import.meta.dir, "__test-site-progress__");

/** Build a site of `pages` pages and return every line it printed about pages. */
async function progressOf(pages: number): Promise<string[]> {
  rmSync(DIR, { force: true, recursive: true });
  mkdirSync(resolve(DIR, "pages"), { recursive: true });
  writeFileSync(resolve(DIR, "project.json"), JSON.stringify({ name: "Progress" }));
  for (let i = 0; i < pages; i++) {
    writeFileSync(resolve(DIR, `pages/p${i}.json`), JSON.stringify({ tagName: "main" }));
  }
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const { errors } = await buildSite(DIR);
    expect(errors).toEqual([]);
    return log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("pages"));
  } finally {
    log.mockRestore();
  }
}

afterAll(() => rmSync(DIR, { force: true, recursive: true }));

describe("build progress", () => {
  it("counts the pages of a large build, every hundred", async () => {
    expect(await progressOf(201)).toEqual([
      "Building 201 pages...",
      "  100 of 201 pages built",
      "  200 of 201 pages built",
    ]);
  });

  it("says nothing extra for a small one", async () => {
    expect(await progressOf(100)).toEqual([]);
  });
});
