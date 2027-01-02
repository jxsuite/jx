/** Every first-party `moved` entry leads from a path the package dropped to one it exports. */
import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const EXTENSIONS = resolve(import.meta.dir, "../extensions");

for (const name of readdirSync(EXTENSIONS)) {
  const manifestPath = join(EXTENSIONS, name, "jx-extension.json");
  if (!existsSync(manifestPath)) {
    continue;
  }
  test(name, async () => {
    const { moved = {} } = await Bun.file(manifestPath).json();
    const { exports } = await Bun.file(join(EXTENSIONS, name, "package.json")).json();
    for (const [from, to] of Object.entries<string>(moved)) {
      expect(exports).not.toHaveProperty([from]);
      expect(exports).toHaveProperty([to]);
    }
  });
}
