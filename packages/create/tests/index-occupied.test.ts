/** A destination that already holds something is refused before any question is asked. */
import { expect, test } from "bun:test";
import { resolve } from "node:path";

const errors: string[] = [];
console.error = (...args: unknown[]) => {
  errors.push(args.join(" "));
};
process.exit = (code) => {
  throw new Error(`process.exit(${code})`);
};
process.stdin.isTTY = true;
// This package's own folder: it exists and holds files.
process.argv = [process.argv[0] ?? "bun", "index.ts", resolve(import.meta.dir, "..")];

test("says so and exits 1", async () => {
  let thrown: unknown;
  try {
    await import("../index");
  } catch (error) {
    thrown = error;
  }
  expect(String(thrown)).toContain("process.exit(1)");
  expect(errors.join("\n")).toContain("not an empty folder");
});
