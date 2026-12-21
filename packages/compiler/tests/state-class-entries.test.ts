/**
 * State-class-entries.test.ts — the state entries a mount serves (extensions.md §11.2): which
 * documents are read, how an entry is keyed, which mount is active, and when a host collects
 * again.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseNativeDocument } from "@jxsuite/schema/jxn";
import type { FormatEntry } from "@jxsuite/schema/format-registry";
import type { JsonObject, ProjectConfig } from "@jxsuite/schema/types";
import {
  collectProjectServerEntries,
  collectStateClassEntries,
  documentsStamp,
  entriesFor,
  mountActive,
  stateClassNames,
} from "../src/site/state-class-entries.ts";

const ROOT = resolve(import.meta.dir, "__test-state-class-entries__");
const CLASSES = new Set(["EmailConnection", "SendEmail"]);

const mail: JsonObject = { $prototype: "EmailConnection", from: "site@example.com" };
const send: JsonObject = { $prototype: "SendEmail", connection: { $ref: "#/state/mail" } };

/** Write one project file, creating its directory. */
function write(path: string, text: string) {
  mkdirSync(dirname(resolve(ROOT, path)), { recursive: true });
  writeFileSync(resolve(ROOT, path), text, "utf8");
}

/** The build's reader for a native document. */
const read = async (path: string) => parseNativeDocument(readFileSync(path, "utf8"), path);

const config: ProjectConfig = {
  name: "t",
  state: { mail, other: { $prototype: "Request", url: "/x" } },
};

beforeAll(() => {
  rmSync(ROOT, { force: true, recursive: true });
  write(
    "pages/contact.json",
    JSON.stringify({
      children: [{ state: { sendLead: send }, tagName: "form" }, "text"],
      state: { sendLead: { ...send, subject: "page-level, kept" } },
      tagName: "main",
    }),
  );
  write("pages/blog/post.jxn", "main {\n  state {\n    notify $prototype=SendEmail\n  }\n}\n");
  write("pages/broken.json", "{ nope");
  write("pages/document.schema.json", JSON.stringify({ state: { x: send } }));
  write("layouts/base.json", JSON.stringify({ state: { footerMail: send }, tagName: "div" }));
  write("components/card.json", JSON.stringify({ tagName: "x-card" }));
  write("components/notes.txt", "not a document");
});

afterAll(() => {
  rmSync(ROOT, { force: true, recursive: true });
});

describe("collectProjectServerEntries", () => {
  test("every server entry, one per export, with the keys of the entries it serves", async () => {
    const fn = { $export: "record", $src: "./orders.server.js", timing: "server" };
    write("pages/shop.json", JSON.stringify({ state: { record: fn }, tagName: "main" }));
    write(
      "layouts/till.json",
      JSON.stringify({
        state: { log: { ...fn, $src: "../pages/orders.server.js" } },
        tagName: "div",
      }),
    );
    const project: ProjectConfig = {
      ...config,
      state: {
        ...config.state,
        ping: { $prototype: "Request", timing: "server", url: "https://ping.test/" },
      },
    };
    try {
      const entries = await collectProjectServerEntries(ROOT, project, "project.json", read);
      expect(entries).toEqual([
        {
          exportName: "ping",
          request: { $prototype: "Request", timing: "server", url: "https://ping.test/" },
          src: "",
          stateKeys: ["project.json#/state/ping"],
        },
        {
          exportName: "record",
          src: "./pages/orders.server.js",
          stateKeys: ["pages/shop.json#/state/record", "layouts/till.json#/state/log"],
        },
      ]);
      expect(
        await collectProjectServerEntries(ROOT, { name: "t" }, "project.json", read),
      ).toHaveLength(1);
    } finally {
      rmSync(resolve(ROOT, "pages/shop.json"));
      rmSync(resolve(ROOT, "layouts/till.json"));
    }
  });
});

describe("collectStateClassEntries", () => {
  test("reads the project file, then every page, layout and component, keyed by document", async () => {
    const entries = await collectStateClassEntries(ROOT, config, "project.json", CLASSES, read);
    expect(Object.keys(entries)).toEqual([
      "project.json#/state/mail",
      "pages/blog/post.jxn#/state/notify",
      "pages/contact.json#/state/sendLead",
      "layouts/base.json#/state/footerMail",
    ]);
    // The first entry a document holds under a name is the one kept: here the root's own.
    expect(entries["pages/contact.json#/state/sendLead"]?.subject).toBe("page-level, kept");
    expect(entries["project.json#/state/mail"]).toEqual(mail);
  });

  test("collects nothing when no mount lists a class, and reads no file to find that out", async () => {
    const failing = () => Promise.reject(new Error("read"));
    expect(
      await collectStateClassEntries(ROOT, config, "project.json", new Set(), failing),
    ).toEqual({});
  });

  test("a project with no document directories has its project state only", async () => {
    const empty = resolve(ROOT, "nowhere");
    const entries = await collectStateClassEntries(empty, {}, "project.jxn", CLASSES, read);
    expect(entries).toEqual({});
  });
});

describe("entriesFor and stateClassNames", () => {
  test("a mount receives the entries of its own classes only", () => {
    const all = { "a.json#/state/m": mail, "b.json#/state/s": send, "c.json#/state/x": {} };
    expect(entriesFor(all, ["SendEmail"])).toEqual({ "b.json#/state/s": send });
  });

  test("the names are every mount's stateClasses, deduplicated", () => {
    const mounts = [
      { server: { basePath: "/_jx/a", stateClasses: ["A", "B"] } },
      { server: { basePath: "/_jx/b", stateClasses: ["B"] } },
      { server: { basePath: "/_jx/c" } },
      { server: null },
    ];
    expect([...stateClassNames(mounts)]).toEqual(["A", "B"]);
  });
});

describe("mountActive", () => {
  type Mount = Pick<FormatEntry, "project" | "server">;
  const plain: Mount = { project: null, server: { basePath: "/_jx/plain" } };
  const mailMount: Mount = {
    project: null,
    server: { basePath: "/_jx/email", stateClasses: ["SendEmail"] },
  };
  const owner: Mount = {
    project: { key: "shop" },
    server: { basePath: "/_jx/shop", stateClasses: ["Checkout"] },
  };

  test("a mount with no stateClasses is active as before", () => {
    expect(mountActive(plain, {}, {})).toBe(true);
  });

  test("a mount listing stateClasses is active when an entry exists, or its section is set", () => {
    expect(mountActive(mailMount, {}, {})).toBe(false);
    expect(mountActive(mailMount, {}, { "p.json#/state/s": send })).toBe(true);
    expect(mountActive(owner, {}, {})).toBe(false);
    expect(mountActive(owner, { shop: { currency: "usd" } }, {})).toBe(true);
  });
});

describe("documentsStamp", () => {
  test("moves when a document changes, and not otherwise", () => {
    const before = documentsStamp(ROOT);
    expect(documentsStamp(ROOT)).toBe(before);
    utimesSync(resolve(ROOT, "layouts/base.json"), new Date(), new Date(Date.now() + 5000));
    expect(documentsStamp(ROOT)).not.toBe(before);
  });
});
