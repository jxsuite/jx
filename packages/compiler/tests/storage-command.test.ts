/** `jx storage optimize` and `jx storage prune` over a project's own stores (specs/storage.md §6). */

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@jxsuite/schema/types";
import { runStorage } from "../src/site/storage-command.ts";

const TMP = mkdtempSync(join(tmpdir(), "jx-storage-command-"));

/** Stores of one image each, whose behavior their definition names. */
const SHELF = `
const image = { modified: "", path: "deck.jpg", revision: "1", size: 1, type: "file" };
export class Shelf {
  static stores(section) {
    if (section.refused) throw new Error("refused: no bucket");
    return Object.entries(section).map(([name, def]) => ({
      name,
      variants: "add",
      capabilities: async () => ({ copy: true, move: true, write: !def.readOnly }),
      list: async () => ({ entries: [image] }),
      stat: async () => {
        if (def.corrupt) throw new Error("not an image");
        return null;
      },
      derived: {
        find: async () => null,
        prune: async ({ dryRun }) => {
          if (def.down) throw new Error("no answer");
          return def.unused ? [dryRun ? "_jx/would-go" : "_jx/gone"] : [];
        },
      },
    }));
  }
}
`;

function project(name: string, storage: JsonObject) {
  const root = join(TMP, name);
  mkdirSync(join(root, "shelf"), { recursive: true });
  const put = (path: string, content: string) => writeFileSync(join(root, path), content);
  put("project.json", JSON.stringify({ extensions: ["./shelf"], name, storage }));
  put(
    "shelf/jx-extension.json",
    JSON.stringify({ classes: { Shelf: "./Shelf.class.json" }, name: "shelf" }),
  );
  put(
    "shelf/Shelf.class.json",
    JSON.stringify({
      $defs: { methods: { stores: { identifier: "stores", role: "stores", scope: "static" } } },
      $implementation: "./shelf.js",
      $prototype: "Class",
      project: { key: "storage" },
      title: "Shelf",
    }),
  );
  put("shelf/shelf.js", SHELF);
}

beforeAll(() => {
  project("site", { photos: { unused: true }, tidy: {} });
  project("faulty", { bad: { corrupt: true }, down: { down: true }, fixed: { readOnly: true } });
  project("refused", { refused: {} });
  project("empty", {});
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

/** Run the command, and answer whether it succeeded and what it printed. */
async function run(...argv: string[]) {
  const said: string[] = [];
  const keep = (line: string) => {
    said.push(line);
  };
  const spies = [
    spyOn(console, "log").mockImplementation(keep),
    spyOn(console, "error").mockImplementation(keep),
  ];
  try {
    return { ok: await runStorage(TMP, argv), said };
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
}

test("prune lists what would go and removes it only with --yes", async () => {
  const listed = await run("prune", "site");
  expect(listed.ok).toBe(true);
  expect(listed.said[0]).toBe("  _jx/would-go");
  expect(listed.said[1]).toContain("photos: 1 size(s) would be removed.");
  expect(listed.said[1]).toContain("--yes");
  expect(listed.said[2]).toContain("tidy: no size is both unused and more than 30 days old.");
  const removed = await run("prune", "site", "--yes", "--store", "photos");
  expect(removed.said).toEqual(["  _jx/gone", "photos: removed 1 size(s)."]);
});

test("optimize goes over each store and says what it made", async () => {
  expect(await run("optimize", "site")).toEqual({
    ok: true,
    said: [
      "photos: made the sizes of 0 of 1 image(s).",
      "tidy: made the sizes of 0 of 1 image(s).",
    ],
  });
});

test("a store that fails is reported and the rest still run", async () => {
  const { ok, said } = await run("optimize", "faulty");
  expect(ok).toBe(false);
  expect(said).toContain("  deck.jpg: not an image");
  expect(said).toContain("down: made the sizes of 0 of 1 image(s).");
  expect(said.at(-1)).toContain("fixed: ");
  const pruned = await run("prune", "faulty", "--store=down");
  expect(pruned).toEqual({ ok: false, said: ["down: no answer"] });
});

test("what makes no command says so", async () => {
  await expect(run()).rejects.toThrow("Unknown storage subcommand: (none)");
  await expect(run("tidy")).rejects.toThrow("Usage: jx storage optimize");
  await expect(run("prune", "site", "--force")).rejects.toThrow("Usage: jx storage optimize");
  await expect(run("prune", "site", "--store", "x")).rejects.toThrow('no store named "x"');
  await expect(run("prune", "empty")).rejects.toThrow("declares no store.");
  await expect(run("prune", "refused")).rejects.toThrow("refused: no bucket");
});
