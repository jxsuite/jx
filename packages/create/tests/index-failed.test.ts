/** A project that cannot be written is reported in one line, with exit code 1. */
import { expect, mock, test } from "bun:test";

void mock.module("../generate", () => ({
  generateProject: () => Promise.reject(new Error("EACCES: permission denied")),
}));

const errors: string[] = [];
const codes: unknown[] = [];
console.error = (...args: unknown[]) => {
  errors.push(args.join(" "));
};
process.exit = (code) => {
  codes.push(code);
  // SAFETY: the double returns so the rejection handler finishes; nothing reads the value.
  return undefined as never;
};
process.argv = [process.argv[0] ?? "bun", "index.ts", "unwritable-site", "--yes"];

const cli = await import("../index");
await cli.ready;

test("names the failure and exits 1", () => {
  expect(codes).toEqual([1]);
  expect(errors).toEqual(["Could not create the project: EACCES: permission denied"]);
});
