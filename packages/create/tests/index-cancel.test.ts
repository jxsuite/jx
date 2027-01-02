/** Ctrl+C at a question: no stack trace, exit 130, nothing written. */
import { expect, mock, test } from "bun:test";

void mock.module("node:readline/promises", () => ({
  createInterface: () => ({
    close: () => {},
    question: () => Promise.reject(Object.assign(new Error("Aborted"), { name: "AbortError" })),
  }),
}));

const generateProject = mock(() => Promise.resolve());
void mock.module("../generate", () => ({ generateProject }));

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
process.stdin.isTTY = true;
process.argv = [process.argv[0] ?? "bun", "index.ts", "cancelled-site"];

const cli = await import("../index");
await cli.ready;

test("says it was cancelled and exits 130", () => {
  expect(codes).toEqual([130]);
  expect(errors.join("\n")).toContain("Cancelled. Nothing was written.");
  expect(generateProject).not.toHaveBeenCalled();
});
