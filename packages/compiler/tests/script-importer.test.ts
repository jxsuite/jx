/**
 * Script-importer.test.ts — importing a document's or a class's own module in-process (spec.md
 * §22.7, §23.2): either side, once per text, and again after a failure.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { scriptModuleImporter } from "../src/site/script-importer";

const TMP = resolve(import.meta.dir, "__test-script-importer__");

function write(path: string, content: string): string {
  const full = resolve(TMP, path);
  mkdirSync(resolve(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
  return full;
}

/** The exports the fixture modules below have between them. */
interface FixtureModule {
  n?: number;
  side?: string;
  y?: number;
}

/** An importer that counts how often it really imports. */
function counting() {
  let imports = 0;
  const importScript = scriptModuleImporter<FixtureModule>(async (path) => {
    imports += 1;
    /* SAFETY: import() resolves to a module namespace, and each fixture exports only members
       FixtureModule names, each optional. */
    return (await import(pathToFileURL(path).href)) as FixtureModule;
  });
  return { count: () => imports, importScript };
}

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  write("package.json", JSON.stringify({ name: "script-importer-fixture", type: "module" }));
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("scriptModuleImporter", () => {
  test("imports a class's client module and a document's server module", async () => {
    const cls = write(
      "Two.class.jxn",
      'class Two\nscript type=module "export const side = \\"client\\";"\n',
    );
    const doc = write(
      "page.jxn",
      'div {\n    script type=module timing=server "export const side = \\"server\\";"\n}\n',
    );
    const { importScript } = counting();
    const client = await importScript(cls, TMP, "client");
    const server = await importScript(doc, TMP, "server");
    expect(client.side).toBe("client");
    expect(server.side).toBe("server");
  });

  test("imports a module once for as long as its text stays the same", async () => {
    const cls = write("Once.class.jxn", 'class Once\nscript type=module "export const n = 1;"\n');
    const { count, importScript } = counting();
    await importScript(cls, TMP, "client");
    await importScript(cls, TMP, "client");
    expect(count()).toBe(1);
    write("Once.class.jxn", 'class Once\nscript type=module "export const n = 2;"\n');
    const changed = await importScript(cls, TMP, "client");
    expect(changed.n).toBe(2);
    expect(count()).toBe(2);
  });

  test("a module that failed is tried again on the next call", async () => {
    const cls = write(
      "Broken.class.jxn",
      'class Broken\nscript type=module "import { x } from \\"./missing.ts\\"; export const y = x;"\n',
    );
    const { importScript } = counting();
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(importScript(cls, TMP, "client")).rejects.toThrow();
    write("missing.ts", "export const x = 3;\n");
    const retried = await importScript(cls, TMP, "client");
    expect(retried.y).toBe(3);
  });

  test("a file with no module for that side is refused", async () => {
    const cls = write("None.class.jxn", "class None\n");
    const { importScript } = counting();
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(importScript(cls, TMP, "server")).rejects.toThrow("no server module script");
  });
});
