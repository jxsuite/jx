/**
 * Site-build.test.ts — a site that sends email, built for Workers: the page ships a handler naming
 * its entry and nothing of the message, the build asks wrangler for the binding, the bundled worker
 * sends through it, and a message the mount would refuse fails the build (extensions.md §11.2,
 * §13.2, §13.3).
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildSite } from "@jxsuite/compiler/site";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";

const TMP = resolve(import.meta.dir, "__test-site-build-email__");

/** The environment the test runs the worker with: a stand-in `send_email` binding. */
interface WorkerEnv {
  EMAIL: { send: (message: JsonObject) => Promise<{ messageId: string }> };
}

/** The bundled worker's default export: a Hono app. */
interface WorkerModule {
  default: { fetch: (request: Request, env: WorkerEnv) => Promise<Response> };
}

function write(path: string, content: string | JsonObject) {
  const full = resolve(TMP, path);
  mkdirSync(resolve(full, ".."), { recursive: true });
  writeFileSync(full, isString(content) ? content : JSON.stringify(content, null, 2), "utf8");
}

const sendLead: JsonObject = {
  $prototype: "SendEmail",
  connection: { $ref: "#/state/mail" },
  fields: { email: { format: "email", required: true }, name: { required: true } },
  replyTo: "${args.email}",
  subject: "New lead from ${args.name}",
  text: "${args.name} <${args.email}> asked for a quote.",
  timing: "client",
  to: "owner@example.com",
};

/** Every file under a directory but `except`, as text. */
function filesUnder(dir: string, except: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).flatMap((entry) =>
    entry.isFile() && entry.name !== except
      ? [readFileSync(join(entry.parentPath, entry.name), "utf8")]
      : [],
  );
}

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  write("package.json", JSON.stringify({ name: "email-site", type: "module" }));
  write("wrangler.jsonc", '{\n  // The site\'s worker.\n  "name": "email-site"\n}\n');
  write("project.json", {
    build: { adapter: "cloudflare-workers", outDir: "./dist" },
    extensions: ["@jxsuite/email"],
    name: "Email Site",
    state: {
      mail: {
        $prototype: "EmailConnection",
        from: { email: "site@example.com", name: "Site" },
        timing: "client",
      },
      // Declared once for every page: it ships lowered under the project file's key.
      notifyOwner: {
        $prototype: "SendEmail",
        connection: { $ref: "#/state/mail" },
        subject: "Someone pressed the button",
        text: "Pressed.",
        timing: "client",
        to: "alerts@example.com",
      },
    },
    url: "https://example.com",
  });
  write("pages/index.json", {
    children: [
      {
        children: [
          { attributes: { name: "name" }, tagName: "input" },
          { attributes: { name: "email", type: "email" }, tagName: "input" },
          { tagName: "button", textContent: "Send" },
        ],
        onsubmit: { $ref: "#/state/sendLead" },
        tagName: "form",
      },
    ],
    state: { sendLead },
    tagName: "main",
  });
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("a site that sends email, built for Workers", () => {
  test("ships a handler naming its entry, and sends through the binding", async () => {
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors).toEqual([]);

    // The browser gets the route and the key. The message, its recipient and the sender stay in
    // The worker, which is the one file the browser is never sent.
    const shipped = filesUnder(resolve(TMP, "dist"), "worker.js").join("\n");
    expect(shipped).toContain("/_jx/email/send");
    expect(shipped).toContain("pages/index.json#/state/sendLead");
    expect(shipped).toContain("project.json#/state/notifyOwner");
    const secrets = [
      "owner@example.com",
      "New lead from",
      "site@example.com",
      "alerts@example.com",
    ];
    for (const secret of secrets) {
      expect(shipped).not.toContain(secret);
    }

    // The build asked wrangler for the binding the connection sends through, keeping the comment.
    const wrangler = readFileSync(resolve(TMP, "wrangler.jsonc"), "utf8");
    expect(wrangler).toContain("// The site's worker.");
    expect(wrangler).toContain('"send_email"');
    expect(wrangler).toContain('"EMAIL"');

    // The bundled worker sends the page's message through the binding.
    const dir = mkdtempSync(join(tmpdir(), "jx-email-worker-"));
    try {
      copyFileSync(resolve(TMP, "dist/worker.js"), join(dir, "worker.mjs"));
      // SAFETY: the copied file is the bundled site worker, whose default export is a Hono app.
      const mod = (await import(join(dir, "worker.mjs"))) as WorkerModule;
      const sent: JsonObject[] = [];
      const EMAIL = {
        send: async (message: JsonObject) => {
          sent.push(message);
          return { messageId: "m1" };
        },
      };
      const response = await mod.default.fetch(
        new Request("http://localhost/_jx/email/send", {
          body: JSON.stringify({
            args: { email: "ann@example.com", name: "Ann" },
            entry: "pages/index.json#/state/sendLead",
          }),
          headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
          method: "POST",
        }),
        { EMAIL },
      );
      expect(response.status).toBe(200);
      expect(sent).toEqual([
        {
          from: { email: "site@example.com", name: "Site" },
          replyTo: "ann@example.com",
          subject: "New lead from Ann",
          text: "Ann <ann@example.com> asked for a quote.",
          to: ["owner@example.com"],
        },
      ]);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("a message the mount would refuse fails the build, naming the entry and why", async () => {
    const unguarded = { ...sendLead, to: "${args.email}" };
    const page: unknown = JSON.parse(readFileSync(resolve(TMP, "pages/index.json"), "utf8"));
    if (!isJsonObject(page)) {
      throw new TypeError("the page was written as an object");
    }
    write("pages/index.json", { ...page, state: { sendLead: unguarded } });
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors.map(String).join("\n")).toContain(
      'a recipient read from a field needs a "guard"',
    );
  });
});

describe("a form inside a component", () => {
  const ROOT = resolve(import.meta.dir, "__test-site-build-email-component__");
  const form = { children: [], onsubmit: { $ref: "#/state/sendLead" }, tagName: "form" };

  /** Build a site whose one form is in a component, with the message where the test puts it. */
  async function build(projectState: JsonObject, componentState: JsonObject) {
    const files = {
      "components/lead-form.json": {
        children: [form],
        state: componentState,
        tagName: "lead-form",
      },
      "package.json": { name: "email-component-site", type: "module" },
      "pages/index.json": {
        $elements: [{ $ref: "../components/lead-form.json" }],
        children: [{ tagName: "lead-form" }],
        tagName: "main",
      },
      "project.json": {
        build: { adapter: "cloudflare-pages", outDir: "./dist" },
        extensions: ["@jxsuite/email"],
        name: "Email Component Site",
        state: {
          mail: {
            $prototype: "EmailConnection",
            accountIdEnv: "ACC",
            apiTokenEnv: "TOK",
            from: { email: "site@example.com" },
            timing: "client",
            transport: "api",
          },
          ...projectState,
        },
        url: "https://example.com",
      },
    } satisfies Record<string, JsonObject>;
    for (const [path, content] of Object.entries(files)) {
      write(resolve(ROOT, path), content);
    }
    return await buildSite(ROOT, { verbose: false });
  }

  afterEach(() => {
    rmSync(ROOT, { force: true, recursive: true });
  });

  test("sends a message the component declares, through the project's connection", async () => {
    const { errors } = await build({}, { sendLead });
    expect(errors).toEqual([]);
    const module = readFileSync(resolve(ROOT, "dist/components/lead-form.js"), "utf8");
    expect(module).toContain("components/lead-form.json#/state/sendLead");
  });

  test("fails the build when the message is the project's, naming the handler", async () => {
    const { errors } = await build({ sendLead }, {});
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain('/children/0/onsubmit: "#/state/sendLead"');
  });
});
