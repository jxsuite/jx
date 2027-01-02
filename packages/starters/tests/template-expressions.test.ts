import { describe, expect, it } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";

const sites = join(import.meta.dir, "..", "sites");

describe("starter template expressions", () => {
  it("carry no escaped underscores, which would reach the built script", async () => {
    const escaped: string[] = [];
    for await (const file of new Glob("*/{pages,layouts,components,content}/**/*.{md,jxn}").scan(
      sites,
    )) {
      const text = await Bun.file(join(sites, file)).text();
      for (const [expression] of text.matchAll(/\$\{[^}\n]*\}/g)) {
        if (expression.includes(String.raw`\_`)) {
          escaped.push(`${file}: ${expression}`);
        }
      }
    }
    expect(escaped).toEqual([]);
  });
});
