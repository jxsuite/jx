/** A production URL typed as a bare domain is written with its scheme, so the project builds. */
import { expect, mock, test } from "bun:test";
import type { ProjectOptions } from "../generate";

const answers = ["", "", "example.com", "1", "1"];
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

console.log = () => {};
process.stdin.isTTY = true;
process.argv = [process.argv[0] ?? "bun", "index.ts", "url-site"];

const cli = await import("../index");
await cli.ready;

test("adds https:// to a bare domain", () => {
  expect(generateProject.mock.calls[0]?.[1].url).toBe("https://example.com");
});
