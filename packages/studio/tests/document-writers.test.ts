/**
 * Studio-ui-guidelines.md §9.1: a tab's document is written only inside a transaction, so no module
 * but `src/tabs/transact.ts` may assign a tab's document root or its frontmatter object.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");
const ALLOWED = new Set(["tabs/transact.ts"]);
const WRITERS = [/\.doc\.document\s*=(?!=)/, /\.doc\.content\.frontmatter\s*=(?!=)/];

function withoutComments(source: string): string {
  return source.replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/^\s*\/\/.*$/gm, "");
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function writers(): string[] {
  const found: string[] = [];
  for (const file of walk(SRC)) {
    const text = withoutComments(readFileSync(file, "utf8"));
    if (WRITERS.some((pattern) => pattern.test(text))) {
      found.push(file.slice(SRC.length + 1).replaceAll("\\", "/"));
    }
  }
  return found.toSorted();
}

describe("document writers", () => {
  test("only src/tabs/transact.ts assigns a tab's document or frontmatter", () => {
    expect(writers().filter((file) => !ALLOWED.has(file))).toEqual([]);
  });

  test("the allowance still matches", () => {
    expect(writers()).toContain("tabs/transact.ts");
  });
});
