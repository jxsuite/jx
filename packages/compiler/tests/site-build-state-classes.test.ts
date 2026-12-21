/**
 * Site-build-state-classes.test.ts — a mount that lists `stateClasses` (extensions.md §11.2): it is
 * active only when a document declares an entry of one, and the bundled worker hands it every such
 * entry in `options.entries`, keyed by the document that declares it.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildSite } from "../src/site/site-build";

const TMP = resolve(import.meta.dir, "__test-site-state-classes__");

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
  const dir = mkdtempSync(join(tmpdir(), "jx-worker-state-classes-"));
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

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  write("package.json", JSON.stringify({ name: "state-classes-fixture", type: "module" }));
  write(
    "project.json",
    JSON.stringify({
      build: { adapter: "cloudflare-workers", outDir: "./dist" },
      extensions: ["./ext"],
      name: "State Classes",
      state: { mail: { $prototype: "Mailer", from: "site@example.com", tokenEnv: "MAIL_TOKEN" } },
      url: "https://test.com",
    }),
  );
  write(
    "ext/jx-extension.json",
    JSON.stringify({
      classes: {
        Letter: "./Letter.class.json",
        Mail: "./Mail.class.json",
        Mailer: "./Mailer.class.json",
      },
      name: "ext",
    }),
  );
  // The two state classes: configuration a page declares and the mount acts on.
  for (const title of ["Mailer", "Letter"]) {
    write(
      `ext/${title}.class.json`,
      JSON.stringify({ $implementation: "./state.js", $prototype: "Class", title }),
    );
  }
  write("ext/state.js", "export class Mailer {}\nexport class Letter {}\n");
  write(
    "ext/Mail.class.json",
    JSON.stringify({
      $defs: { methods: { mount: { identifier: "mount", role: "mount", scope: "static" } } },
      $implementation: "./mail.js",
      $prototype: "Class",
      server: {
        basePath: "/_jx/mail",
        module: "./ext/mail.js",
        order: 30,
        stateClasses: ["Mailer", "Letter"],
      },
      title: "Mail",
    }),
  );
  // The mount answers with the entries it was handed, so the test reads what the worker inlined.
  write(
    "ext/mail.js",
    "export class Mail {\n" +
      "  static async mount(options) {\n" +
      "    return () => Response.json(options.entries ?? null);\n" +
      "  }\n" +
      "}\n",
  );
  write(
    "pages/index.json",
    JSON.stringify({
      children: [{ state: { welcome: { $prototype: "Letter", subject: "Hi" } }, tagName: "form" }],
      tagName: "main",
    }),
  );
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("buildSite — a mount that serves state entries", () => {
  it("hands the bundled mount every entry of its classes, keyed by document", async () => {
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors).toEqual([]);
    const res = await getFromWorker("/_jx/mail/");
    expect(await res.json()).toEqual({
      "pages/index.json#/state/welcome": { $prototype: "Letter", subject: "Hi" },
      "project.json#/state/mail": {
        $prototype: "Mailer",
        from: "site@example.com",
        tokenEnv: "MAIL_TOKEN",
      },
    });
  });

  it("bundles the provider an entry names and inlines the content it points at", async () => {
    write(
      "project.json",
      JSON.stringify({
        build: { adapter: "cloudflare-workers", outDir: "./dist" },
        content: {
          products: {
            format: "Markdown",
            schema: { properties: { price: { type: "number" } }, type: "object" },
            source: "./content/products/",
          },
        },
        extensions: ["@jxsuite/parser", "./ext"],
        name: "State Classes",
        state: {
          mail: {
            $prototype: "Mailer",
            products: { $ref: "#/content/products" },
            provider: "pigeon",
          },
        },
        url: "https://test.com",
      }),
    );
    write("content/products/shed.md", "---\nprice: 4200\n---\n\nA shed with marmalade.\n");
    write(
      "ext/jx-extension.json",
      JSON.stringify({
        classes: {
          Letter: "./Letter.class.json",
          Mail: "./Mail.class.json",
          Mailer: "./Mailer.class.json",
          Pigeon: "./Pigeon.class.json",
        },
        name: "ext",
      }),
    );
    write(
      "ext/Pigeon.class.json",
      JSON.stringify({
        $implementation: "./pigeon.js",
        $prototype: "Class",
        connector: { kind: "commerce", module: "./ext/pigeon.js", provider: "pigeon" },
        title: "Pigeon",
      }),
    );
    write("ext/pigeon.js", 'export class Pigeon {\n  static coo = "coo";\n}\n');
    write(
      "ext/mail.js",
      "export class Mail {\n" +
        "  static async mount(options) {\n" +
        "    return () => Response.json({\n" +
        "      providers: Object.keys(options.connectors),\n" +
        "      references: options.references ?? null,\n" +
        "    });\n" +
        "  }\n" +
        "}\n",
    );
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors).toEqual([]);
    const res = await getFromWorker("/_jx/mail/");
    expect(await res.json()).toEqual({
      providers: ["pigeon"],
      references: { content: { products: [{ data: { price: 4200 }, id: "shed" }] } },
    });
  });

  it("is not mounted when no document declares an entry, so a static site needs no adapter", async () => {
    write(
      "project.json",
      JSON.stringify({ extensions: ["./ext"], name: "State Classes", url: "https://test.com" }),
    );
    write("pages/index.json", JSON.stringify({ tagName: "main" }));
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors).toEqual([]);
  });
});
