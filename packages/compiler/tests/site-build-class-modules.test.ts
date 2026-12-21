/**
 * Site-build-class-modules.test.ts — a mount and a connector whose classes carry their own modules
 * (spec.md §22.7) and name no `module`: the worker imports each by its `jx-script:` specifier, and
 * a class module's import of another class file is that file's module.
 */

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildSite } from "../src/site/site-build";

const TMP = resolve(import.meta.dir, "__test-site-class-modules__");

/** The bundled worker's default export: a Hono app. */
interface WorkerModule {
  default: { fetch: (req: Request, env: Record<string, string>) => Promise<Response> };
}

function write(path: string, content: string) {
  const full = resolve(TMP, path);
  mkdirSync(resolve(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

/** Copy the built worker out of the workspace and GET a path from it. */
async function getFromWorker(path: string): Promise<Response> {
  const dir = mkdtempSync(join(tmpdir(), "jx-worker-class-modules-"));
  try {
    const portable = join(dir, "worker.mjs");
    copyFileSync(resolve(TMP, "dist/worker.js"), portable);
    // SAFETY: the copied file is the bundled site worker, whose default export is a Hono app.
    const mod = (await import(portable)) as WorkerModule;
    return await mod.default.fetch(new Request(`http://localhost${path}`), {});
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

/** A class file in Jx Notation, with its module when it has one. */
function classFile(title: string, members: string, script?: string): string {
  const module =
    script === undefined
      ? ""
      : `script type=module${script.startsWith("server:") ? " timing=server" : ""} #"""\n` +
        `${script.replace(/^server:/, "")}\n"""#\n`;
  return `/- kdl-version 2\nclass ${title}\n${members}\n${module}`;
}

const MOUNT = `$defs {
  methods {
    mount identifier=mount role=mount scope=static
  }
}
server basePath="/_jx/mail" order=30 {
  stateClasses Mailer
}`;

const CONNECTOR = `connector provider=pigeon kind=mail`;

/** Write the fixture: a project whose one state entry names the pigeon provider. */
function fixture(mount: string, connector: string): void {
  rmSync(TMP, { force: true, recursive: true });
  write("package.json", JSON.stringify({ name: "class-modules-fixture", type: "module" }));
  write(
    "project.json",
    JSON.stringify({
      build: { adapter: "cloudflare-workers", outDir: "./dist" },
      extensions: ["./ext"],
      name: "Class Modules",
      state: { mail: { $prototype: "Mailer", provider: "pigeon" } },
      url: "https://test.com",
    }),
  );
  write(
    "ext/jx-extension.json",
    JSON.stringify({
      classes: {
        Mail: "./Mail.class.jxn",
        Mailer: "./Mailer.class.jxn",
        Pigeon: "./Pigeon.class.jxn",
        Words: "./Words.class.jxn",
      },
      name: "ext",
    }),
  );
  write("pages/index.json", JSON.stringify({ tagName: "main", textContent: "Mail" }));
  write("ext/Mailer.class.jxn", classFile("Mailer", 'description "Who sends"'));
  write(
    "ext/Words.class.jxn",
    classFile(
      "Words",
      'description "Shared helpers"',
      "export const greet = (name: string): string => `hello ${name}`;\nexport class Words {}",
    ),
  );
  write(
    "ext/Pigeon.class.jxn",
    classFile(
      "Pigeon",
      connector,
      'server:import { greet } from "./Words.class.jxn";\n' +
        'export class Pigeon {\n  static send(): string {\n    return greet("pigeon");\n  }\n}',
    ),
  );
  write(
    "ext/Mail.class.jxn",
    classFile(
      "Mail",
      mount,
      'server:import { greet } from "./Words.class.jxn";\n' +
        "export class Mail {\n" +
        "  static async mount(options: { connectors: Record<string, { send(): string }> }) {\n" +
        '    return () => Response.json([greet("mount"), options.connectors.pigeon?.send()]);\n' +
        "  }\n" +
        "}",
    ),
  );
}

beforeEach(() => {
  rmSync(TMP, { force: true, recursive: true });
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("buildSite — classes that carry their own modules", () => {
  it("bundles the mount and the provider from their class files", async () => {
    fixture(MOUNT, CONNECTOR);
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors).toEqual([]);
    const res = await getFromWorker("/_jx/mail/");
    expect(await res.json()).toEqual(["hello mount", "hello pigeon"]);
  });

  it("refuses a mount with neither a server.module nor a module of its own", async () => {
    fixture(MOUNT, CONNECTOR);
    write("ext/Mail.class.jxn", classFile("Mail", MOUNT));
    // oxlint-disable-next-line typescript/await-thenable -- rejects.toThrow resolves a Promise at runtime.
    await expect(buildSite(TMP, { verbose: false })).rejects.toThrow("declares no server.module");
  });

  it("refuses a provider with neither a connector.module nor a module of its own", async () => {
    fixture(MOUNT, CONNECTOR);
    write("ext/Pigeon.class.jxn", classFile("Pigeon", CONNECTOR));
    // oxlint-disable-next-line typescript/await-thenable -- rejects.toThrow resolves a Promise at runtime.
    await expect(buildSite(TMP, { verbose: false })).rejects.toThrow(
      "connector.module (a bare import specifier)",
    );
  });
});
