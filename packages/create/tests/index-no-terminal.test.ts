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
  // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
  await expect(import("../index")).rejects.toThrow("process.exit(1)");
  expect(errors.join("\n")).toContain("--yes");
});
