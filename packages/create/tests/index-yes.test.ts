/** `--yes` asks nothing, prints no menu and takes every default. */
import { expect, mock, test } from "bun:test";
import { resolve } from "node:path";

const createInterface = mock(() => ({}));
void mock.module("node:readline/promises", () => ({ createInterface }));

const generateProject = mock(() => Promise.resolve());
void mock.module("../generate", () => ({ generateProject }));

const logs: string[] = [];
console.log = (...args: unknown[]) => {
  logs.push(args.join(" "));
};

process.stdin.isTTY = false;
process.argv = [process.argv[0] ?? "bun", "index.ts", "yes-site", "--yes"];

const cliModule = await import("../index");
await cliModule.ready;

test("scaffolds with the defaults and never opens a prompt", () => {
  expect(createInterface).not.toHaveBeenCalled();
  expect(generateProject).toHaveBeenCalledWith(resolve("yes-site"), {
    adapter: "static",
    description: "",
    name: "yes-site",
    starter: "blank",
    template: "blank",
    url: "",
  });
  expect(logs.join("\n")).not.toContain("Deployment adapter:");
});
