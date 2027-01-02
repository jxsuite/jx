/**
 * Build-metafile.ts: the one unsplit studio bundle whose input graph the bundle-analysis workflow
 * uploads (`.github/workflows/bundle-analysis.yml`).
 *
 * A script and not `bun build` on the command line, because the command takes no plugin and every
 * surface is a `.jxn` document the plugin reads (spec.md §23.2).
 */

import { join } from "node:path";
import { documentScriptsPlugin } from "@jxsuite/schema/bun-plugin";
import { STUDIO_DIR } from "./build-config.ts";

const result = await Bun.build({
  entrypoints: [join(STUDIO_DIR, "src/studio.ts")],
  metafile: true,
  outdir: join(STUDIO_DIR, "dist-metafile"),
  plugins: [documentScriptsPlugin],
  sourcemap: "linked",
  target: "browser",
});

await Bun.write(join(STUDIO_DIR, "metafile.json"), JSON.stringify(result.metafile));
