/** Text that is no web address is said so, and the default URL is used. */
import { expect, mock, test } from "bun:test";
import type { ProjectOptions } from "../generate";

const answers = ["", "", "my web site", "1", "1"];
void mock.module("node:readline/promises", () => ({
  createInterface: () => ({
    close: () => {},
    question: () => Promise.resolve(answers.shift() ?? ""),
  }),
}));

const generateProject = mock<(destPath: string, opts: ProjectOptions) => Promise<void>>(() =>
  Promise.resolve(),
);
void mock.module("../generate", () => ({ generateProject }));

const logs: string[] = [];
console.log = (...args: unknown[]) => {
  logs.push(args.join(" "));
};
process.stdin.isTTY = true;
process.argv = [process.argv[0] ?? "bun", "index.ts", "bad-url-site"];

const cli = await import("../index");
await cli.ready;

test("says so and leaves the url to its default", () => {
  expect(generateProject.mock.calls[0]?.[1].url).toBe("");
  expect(logs.join("\n")).toContain('"my web site" is not a web address');
});
