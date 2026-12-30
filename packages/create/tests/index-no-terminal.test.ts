/** Without a terminal and without `--yes`, the CLI refuses rather than exiting 0 with nothing done. */
import { expect, test } from "bun:test";

const errors: string[] = [];
console.error = (...args: unknown[]) => {
  errors.push(args.join(" "));
};
process.exit = (code) => {
  throw new Error(`process.exit(${code})`);
};
process.stdin.isTTY = false;
process.argv = [process.argv[0] ?? "bun", "index.ts", "piped-site"];

test("names --yes and exits with code 1", async () => {
  let thrown: unknown;
  try {
    await import("../index");
  } catch (error) {
    thrown = error;
  }
  expect(String(thrown)).toContain("process.exit(1)");
  expect(errors.join("\n")).toContain("--yes");
});
