/** `--help` prints the usage and succeeds, before any question is asked. */
import { expect, test } from "bun:test";

const logs: string[] = [];
console.log = (...args: unknown[]) => {
  logs.push(args.join(" "));
};
process.exit = (code) => {
  throw new Error(`process.exit(${code})`);
};
process.argv = [process.argv[0] ?? "bun", "index.ts", "--help"];

test("prints the usage and exits 0", async () => {
  let thrown: unknown;
  try {
    await import("../index");
  } catch (error) {
    thrown = error;
  }
  expect(String(thrown)).toContain("process.exit(0)");
  expect(logs.join("\n")).toContain("Usage: bun create @jxsuite");
});
