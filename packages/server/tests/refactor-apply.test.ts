import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildProjectExtensionRegistry, createNodeFormatIO } from "@jxsuite/compiler/format-host";
import { buildFormatRegistry, FormatEntry, FormatRegistry } from "@jxsuite/schema/format-registry";
import { applyRename, deriveTag, findReferences } from "../src/refactor/index";
import type { AssetMount } from "@jxsuite/schema/asset-paths";
import type { FormatHostIO } from "@jxsuite/schema/format-registry";
import type { JsonValue, ProjectConfig } from "@jxsuite/schema/types";
import { rewriteJson } from "@jxsuite/schema/json-layout";
import { serializeJxn } from "@jxsuite/schema/jxn";

let root = "";
const tmpRoots: string[] = [];

function write(rel: string, content: string): void {
  const fp = join(root, rel);
  mkdirSync(join(fp, ".."), { recursive: true });
  writeFileSync(fp, content);
}

const read = (rel: string) => readFileSync(join(root, rel), "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "jx-refactor-"));
  tmpRoots.push(root);
});

afterAll(() => {
  for (const dir of tmpRoots) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("deriveTag", () => {
  test.each([
    ["/p/my-counter.json", "my-counter"],
    ["/p/my-counter.class.json", "my-counter"],
    ["/p/my-counter.class.jxn", "my-counter"],
    ["/p/widget.md", "widget"],
  ])("%s -> %s", (input, out) => {
    expect(deriveTag(input)).toBe(out);
  });
});

describe("applyRename", () => {
  test("component rename rewrites path refs, auto-renames the tag, and reports errors", async () => {
    write(
      "pages/index.json",
      JSON.stringify({
        $layout: "layouts/base.json",
        children: [{ $ref: "../components/counter.json" }],
      }),
    );
    write("pages/about.json", JSON.stringify({ children: [{ tagName: "my-counter" }] }));
    write(
      "components/counter.json",
      JSON.stringify({ children: [{ tagName: "span" }], tagName: "my-counter" }),
    );
    write("broken.json", "{ not valid json ");

    renameSync(join(root, "components/counter.json"), join(root, "components/my-button.json"));
    const { formats: registry } = await buildProjectExtensionRegistry(root);
    const report = await applyRename({
      absFrom: join(root, "components/counter.json"),
      absTo: join(root, "components/my-button.json"),
      registry,
      root,
    });

    // Path reference updated.
    expect(JSON.parse(read("pages/index.json")).children[0]).toEqual({
      $ref: "../components/my-button.json",
    });
    expect(JSON.parse(read("pages/index.json")).$layout).toBe("layouts/base.json");
    // Tag renamed in the instance and in the component's own definition.
    expect(JSON.parse(read("pages/about.json")).children[0].tagName).toBe("my-button");
    expect(JSON.parse(read("components/my-button.json")).tagName).toBe("my-button");

    expect(report.references.refsUpdated).toBe(1);
    expect(report.tag).toMatchObject({ from: "my-counter", refsUpdated: 2, to: "my-button" });
    expect(report.errors.map((e) => e.path)).toContain("broken.json");
    expect(report.isDir).toBe(false);
  });

  test("page rename updates references without a tag pass", async () => {
    write("pages/home.json", JSON.stringify({ children: [{ $ref: "./detail.json" }] }));
    write("pages/detail.json", JSON.stringify({ children: [] }));

    renameSync(join(root, "pages/detail.json"), join(root, "pages/info.json"));
    const { formats: registry } = await buildProjectExtensionRegistry(root);
    const report = await applyRename({
      absFrom: join(root, "pages/detail.json"),
      absTo: join(root, "pages/info.json"),
      registry,
      root,
    });

    expect(JSON.parse(read("pages/home.json")).children[0]).toEqual({ $ref: "./info.json" });
    expect(report.references.refsUpdated).toBe(1);
    expect(report.tag).toBeUndefined();
  });

  test("rewrites asset references inside content-format files via the registry", async () => {
    // Use a tests/-local root so the throwaway format implementation (.js) is excluded from coverage.
    root = join(import.meta.dir, "_refactor_content_fix");
    rmSync(root, { force: true, recursive: true });
    tmpRoots.push(root);
    write(
      "toy-ext/jx-extension.json",
      JSON.stringify({ classes: { Toy: "./Toy.class.json" }, name: "toy-ext" }),
    );
    write(
      "toy-ext/Toy.class.json",
      JSON.stringify({
        $defs: {
          methods: {
            parse: {
              $prototype: "Function",
              identifier: "parse",
              parameters: [{ identifier: "source", type: { type: "string" } }],
              role: "parse",
              scope: "static",
              timing: ["compiler", "server", "client"],
            },
            serialize: {
              $prototype: "Function",
              identifier: "serialize",
              parameters: [{ identifier: "doc", type: { type: "object" } }],
              role: "serialize",
              scope: "static",
              timing: ["compiler", "server", "client"],
            },
          },
        },
        $implementation: "./toy-impl.js",
        $prototype: "Class",
        extends: "Object",
        format: { documentKinds: ["content"], extensions: [".toy"] },
        title: "Toy",
      }),
    );
    write(
      "toy-ext/toy-impl.js",
      [
        "export class Toy {",
        "  static parse(source) { return { children: [{ src: source.trim(), tagName: 'img' }] }; }",
        "  static serialize(doc) { return doc.children[0].src; }",
        "}",
        "",
      ].join("\n"),
    );
    write("img/old.png", "binary");
    write("content/banner.toy", "../img/old.png");

    const config: ProjectConfig = { extensions: ["./toy-ext"] };
    renameSync(join(root, "img/old.png"), join(root, "img/new.png"));
    const { formats: registry } = await buildProjectExtensionRegistry(root, config);
    const report = await applyRename({
      absFrom: join(root, "img/old.png"),
      absTo: join(root, "img/new.png"),
      registry,
      root,
    });

    expect(read("content/banner.toy")).toBe("../img/new.png");
    expect(report.references.files.some((f) => f.path === "content/banner.toy")).toBe(true);
  });

  test("a missing rename target is reported as a plain file rename", async () => {
    const { formats: registry } = await buildProjectExtensionRegistry(root);
    const report = await applyRename({
      absFrom: join(root, "ghost-old.json"),
      absTo: join(root, "ghost-new.json"),
      registry,
      root,
    });
    expect(report.isDir).toBe(false);
    expect(report.ok).toBe(true);
    expect(report.errors).toHaveLength(0);
  });

  test("skips the tag rename when the new name is not a valid custom-element name", async () => {
    write("my-counter.json", JSON.stringify({ children: [], tagName: "my-counter" }));
    write("pages/index.json", JSON.stringify({ children: [{ tagName: "my-counter" }] }));

    renameSync(join(root, "my-counter.json"), join(root, "button.json"));
    const { formats: registry } = await buildProjectExtensionRegistry(root);
    const report = await applyRename({
      absFrom: join(root, "my-counter.json"),
      absTo: join(root, "button.json"),
      registry,
      root,
    });

    expect(report.tagSkipped).toContain("not a valid custom-element name");
    expect(report.tag).toBeUndefined();
    // The instance keeps its original tag — no rename happened.
    expect(JSON.parse(read("pages/index.json")).children[0].tagName).toBe("my-counter");
  });

  test("reports files whose format can parse but not serialize", async () => {
    // A real registry whose one format declares `parse` and nothing to write back with.
    const parseOnlyIo: FormatHostIO = {
      importModule: () =>
        Promise.resolve({ ParseOnly: { parse: (raw: string): JsonValue => JSON.parse(raw) } }),
      loadJson: () => Promise.reject(new Error("The parse-only format loads no JSON")),
      resolvePath: (_base, ref) => ref,
    };
    const parseOnlyRegistry = new FormatRegistry([
      new FormatEntry(
        "ParseOnly",
        "/virtual/ParseOnly.class.json",
        {
          $defs: { methods: { parse: { identifier: "parse", role: "parse", scope: "static" } } },
          $implementation: "./parse-only.js",
          format: { extensions: [".toy"] },
        },
        parseOnlyIo,
      ),
    ]);

    write("old.json", "{}");
    write("content/card.toy", JSON.stringify({ $ref: "../old.json" }));
    renameSync(join(root, "old.json"), join(root, "new.json"));

    const report = await applyRename({
      absFrom: join(root, "old.json"),
      absTo: join(root, "new.json"),
      registry: parseOnlyRegistry,
      root,
    });

    const failure = report.errors.find((e) => e.path === "content/card.toy");
    expect(failure?.error).toContain("No serializer");
    // The unserializable file is left untouched on disk.
    expect(read("content/card.toy")).toBe(JSON.stringify({ $ref: "../old.json" }));
  });
});

describe("applyRename: a name the browser would not register", () => {
  test.each(["Hero-Card", "hero card-x", "hero-card!"])("%s keeps the old tag", async (name) => {
    write("components/site-card.json", JSON.stringify({ tagName: "site-card" }));
    write("pages/index.json", JSON.stringify({ children: [{ tagName: "site-card" }] }));

    const report = await move("components/site-card.json", `components/${name}.json`);

    expect(report.tag).toBeUndefined();
    expect(report.tagSkipped).toContain("not a valid custom-element name");
    expect(JSON.parse(read("pages/index.json")).children[0].tagName).toBe("site-card");
  });
});

describe("applyRename: a tag the filename never spelled", () => {
  test("a conversion or a move that keeps the name leaves the tag", async () => {
    write("pages/index.json", JSON.stringify({ children: [{ tagName: "x-card" }] }));
    write("components/card-view.json", JSON.stringify({ tagName: "x-card" }));
    const report = await move("components/card-view.json", "components/ui/card-view.json");
    expect(report.tag).toBeUndefined();
    expect(report.tagSkipped).toBeUndefined();
    expect(JSON.parse(read("pages/index.json")).children[0].tagName).toBe("x-card");
  });

  test("a conversion between notations rewrites the path and keeps the tag", async () => {
    write(
      "pages/index.json",
      JSON.stringify({
        children: [{ tagName: "x-card" }],
        imports: { $ref: "../components/card-view.json" },
      }),
    );
    // As Studio converts: the new notation's text is written to the old path, then renamed.
    write("components/card-view.json", serializeJxn({ tagName: "x-card" }));
    const report = await move("components/card-view.json", "components/card-view.jxn");
    expect(report.tag).toBeUndefined();
    expect(report.references.refsUpdated).toBe(1);
    const page = JSON.parse(read("pages/index.json"));
    expect(page.imports.$ref).toBe("../components/card-view.jxn");
    expect(page.children[0].tagName).toBe("x-card");
    expect(read("components/card-view.jxn")).toContain("x-card");
  });

  test("a move that keeps a one-word name reports no skipped tag", async () => {
    write("components/card.json", JSON.stringify({ tagName: "x-card" }));
    const report = await move("components/card.json", "components/ui/card.json");
    expect(report.tag).toBeUndefined();
    expect(report.tagSkipped).toBeUndefined();
  });
});

describe("applyRename's write half", () => {
  test("names a referrer it could not write, and leaves it as it was", async () => {
    write("old.json", "{}");
    write("pages/locked.json", JSON.stringify({ $ref: "../old.json" }));
    chmodSync(join(root, "pages/locked.json"), 0o444);
    try {
      renameSync(join(root, "old.json"), join(root, "new.json"));
      const report = await applyRename({
        absFrom: join(root, "old.json"),
        absTo: join(root, "new.json"),
        registry: new FormatRegistry([]),
        root,
      });
      expect(report.errors.map((entry) => entry.path)).toEqual(["pages/locked.json"]);
      expect(report.references.filesChanged).toBe(0);
      expect(read("pages/locked.json")).toContain("../old.json");
    } finally {
      chmodSync(join(root, "pages/locked.json"), 0o644);
    }
  });
});

describe("applyRename: the parse boundary", () => {
  test("a rename leaves a referring document with a repeated key unwritten and reports it", async () => {
    write("old.json", "{}");
    const text = '{"$ref":"../old.json","state":{"a":1},"state":{"b":2}}';
    write("pages/dup.json", text);
    renameSync(join(root, "old.json"), join(root, "new.json"));
    const report = await applyRename({
      absFrom: join(root, "old.json"),
      absTo: join(root, "new.json"),
      registry: new FormatRegistry([]),
      root,
    });
    expect(report.errors.map((entry) => entry.path)).toEqual(["pages/dup.json"]);
    expect(read("pages/dup.json")).toBe(text);
  });
});

/** Perform the filesystem move `applyRename` requires of its caller, then rewrite the project. */
async function move(from: string, to: string, mounts?: readonly AssetMount[]) {
  mkdirSync(join(root, to, ".."), { recursive: true });
  renameSync(join(root, from), join(root, to));
  const { formats: registry } = await buildProjectExtensionRegistry(root);
  const options: Parameters<typeof applyRename>[0] = {
    absFrom: join(root, from),
    absTo: join(root, to),
    registry,
    root,
  };
  if (mounts) {
    options.mounts = mounts;
  }
  return applyRename(options);
}

/*
 * The usage cache is otherwise dropped by a file watcher, which has not reported the move by the time
 * the route answers, and which never reports a path it ignores. No watcher runs here, which is the
 * point: the question a caller asks next has to be answered from the tree as the rename left it.
 */
describe("applyRename and the usage cache", () => {
  const usesOf = async (path: string) => {
    const { formats: registry } = await buildProjectExtensionRegistry(root);
    const { refsTotal } = await findReferences({ path, registry, root });
    return refsTotal;
  };

  test("the new name's usages are right straight after, with no watcher to drop the sweep", async () => {
    write("pages/index.json", JSON.stringify({ attributes: { src: "/media/hero.png" } }));
    write("public/media/hero.png", "bytes");
    expect(await usesOf("public/media/hero.png")).toBe(1);
    expect(await usesOf("public/media/banner.png")).toBe(0);

    await move("public/media/hero.png", "public/media/banner.png");

    expect(await usesOf("public/media/banner.png")).toBe(1);
    expect(await usesOf("public/media/hero.png")).toBe(0);
  });

  test("a pass that throws still drops the sweep: it may have written before it did", async () => {
    write("pages/index.json", JSON.stringify({ attributes: { src: "/media/hero.png" } }));
    write("public/media/hero.png", "bytes");
    expect(await usesOf("public/media/hero.png")).toBe(1);
    write("pages/index.json", JSON.stringify({ attributes: { alt: "no reference now" } }));

    const { formats: registry } = await buildProjectExtensionRegistry(root);
    const broken = spyOn(registry, "documentExtensions").mockImplementation(() => {
      throw new Error("registry unavailable");
    });
    // oxlint-disable-next-line typescript/await-thenable -- rejects.toThrow resolves a Promise at runtime.
    await expect(
      applyRename({
        absFrom: join(root, "public/media/hero.png"),
        absTo: join(root, "public/media/banner.png"),
        mounts: [],
        registry,
        root,
      }),
    ).rejects.toThrow("registry unavailable");
    broken.mockRestore();

    expect(await usesOf("public/media/hero.png")).toBe(0);
  });
});

/** The bytes `loadDoc`'s JSON serializer writes for `doc` (two-space, no trailing newline). */
/** A document as these fixtures write it, compact, and as a rename leaves it: still compact. */
const serialized = (doc: JsonValue) => rewriteJson(doc, JSON.stringify(doc));

/*
 * Issue 239, on the write side and asserted on the bytes.
 *
 * A rooted reference is a SITE URL, not a project path: `public/` publishes at the site root, so
 * `/images/hero.jpg` names `public/images/hero.jpg` and resolving it against the project root alone
 * matched nothing. These assert the rewritten TEXT rather than `refsUpdated`, because the count and
 * the rewrite shared the resolver and were therefore wrong in the same direction — a report
 * agreeing with itself is the one thing that failure mode guarantees.
 */
describe("applyRename — rooted references through the asset lanes", () => {
  test("a rename inside public/ re-emits the URL a build publishes", async () => {
    write("public/images/hero.jpg", "binary");
    write(
      "pages/index.json",
      JSON.stringify({ children: [{ src: "/images/hero.jpg", tagName: "img" }] }),
    );

    const report = await move("public/images/hero.jpg", "public/images/hero-2.jpg");

    /* The single most important byte in this file is the absent `public/`. `/public/images/...`
       is a URL the dev server answers and a deployed site 404s, so it is not a cosmetic
       difference — it is the rename silently breaking the page it promised to fix. */
    expect(read("pages/index.json")).toBe(
      serialized({ children: [{ src: "/images/hero-2.jpg", tagName: "img" }] }),
    );
    expect(report.references.refsUpdated).toBe(1);
  });

  test("a file leaving public/ falls back to the root lane", async () => {
    write("public/hero.jpg", "binary");
    write("pages/index.json", JSON.stringify({ children: [{ src: "/hero.jpg", tagName: "img" }] }));

    const report = await move("public/hero.jpg", "images/hero.jpg");

    /* Nothing publishes `<root>/images/hero.jpg` on a built site, so this reference is now
       build-broken — but it was build-broken the moment the file left `public/`, and the root lane
       at least keeps the preview working. The alternative is a URL pointing at a file that moved. */
    expect(read("pages/index.json")).toBe(
      serialized({ children: [{ src: "/images/hero.jpg", tagName: "img" }] }),
    );
    expect(report.references.refsUpdated).toBe(1);
  });

  test("a file entering public/ keeps the URL it already had", async () => {
    write("images/hero.jpg", "binary");
    const before = JSON.stringify({ children: [{ src: "/images/hero.jpg", tagName: "img" }] });
    write("pages/index.json", before);

    const report = await move("images/hero.jpg", "public/images/hero.jpg");

    /* Read through the root lane, re-emitted through the public lane, same URL — so the correct
       rewrite is none, and the file is never opened for writing. Byte identity says so exactly:
       the document is still the compact JSON `write` produced, not the two-space reserialization
       any rewrite would leave behind. */
    expect(read("pages/index.json")).toBe(before);
    expect(report.references.refsUpdated).toBe(0);
  });

  test("a cache-busting query survives the lane round trip", async () => {
    write("public/images/hero.jpg", "binary");
    write(
      "pages/index.json",
      JSON.stringify({ children: [{ src: "/images/hero.jpg?v=2", tagName: "img" }] }),
    );

    await move("public/images/hero.jpg", "public/images/hero-2.jpg");

    expect(read("pages/index.json")).toBe(
      serialized({ children: [{ src: "/images/hero-2.jpg?v=2", tagName: "img" }] }),
    );
  });
});

/*
 * The shape fallback, written back.
 *
 * `walkDocRefs` knows a handful of keys by name and offers everything else to the visitor when the
 * VALUE is shaped like a file. That is what reaches a schema-typed component prop and
 * `project.json`'s own defaults — neither of which any key list contained — and `PROSE_KEYS` is the
 * one place the fallback has to decline.
 */
describe("applyRename — references matched by shape rather than by key name", () => {
  test("a schema-typed component prop ($props.bg) is rewritten", async () => {
    write("public/images/hero.jpg", "binary");
    write(
      "pages/index.json",
      JSON.stringify({ children: [{ $props: { bg: "/images/hero.jpg" }, tagName: "my-hero" }] }),
    );

    const report = await move("public/images/hero.jpg", "public/images/hero-2.jpg");

    expect(read("pages/index.json")).toBe(
      serialized({ children: [{ $props: { bg: "/images/hero-2.jpg" }, tagName: "my-hero" }] }),
    );
    // `path`, not `attr`: the report names the shape fallback as the mechanism that found it.
    expect(report.references.files[0]!.changes).toEqual([
      { from: "/images/hero.jpg", refType: "path", to: "/images/hero-2.jpg" },
    ]);
  });

  test("a list-valued prop is rewritten in place, leaving its siblings alone", async () => {
    /* The array branch of the fallback. Walking the list as a plain object would visit nothing —
       a string leaf returns immediately — so each element is offered by index and written back by
       index. The siblings prove the rewrite is surgical rather than a whole-array replacement,
       and that element ORDER survives, which a set-based rewrite would not guarantee. */
    write("public/images/a.jpg", "binary");
    write(
      "pages/gallery.json",
      JSON.stringify({
        children: [
          {
            $props: { shots: ["/images/z.jpg", "/images/a.jpg", "/images/b.jpg"] },
            tagName: "pv-gallery",
          },
        ],
      }),
    );

    const report = await move("public/images/a.jpg", "public/images/a-2.jpg");

    expect(read("pages/gallery.json")).toBe(
      serialized({
        children: [
          {
            $props: { shots: ["/images/z.jpg", "/images/a-2.jpg", "/images/b.jpg"] },
            tagName: "pv-gallery",
          },
        ],
      }),
    );
    expect(report.references.refsUpdated).toBe(1);
    expect(report.references.files[0]!.changes).toEqual([
      { from: "/images/a.jpg", refType: "path", to: "/images/a-2.jpg" },
    ]);
  });

  test("project.json's defaults.layout follows the layout it names", async () => {
    write("project.json", JSON.stringify({ defaults: { layout: "layouts/base.json" }, name: "d" }));
    write("layouts/base.json", JSON.stringify({ children: [], tagName: "div" }));

    const report = await move("layouts/base.json", "layouts/main.json");

    expect(read("project.json")).toBe(
      serialized({ defaults: { layout: "layouts/main.json" }, name: "d" }),
    );
    expect(report.references.refsUpdated).toBe(1);
  });

  test("a file path written as prose is left byte-for-byte alone", async () => {
    write("public/images/hero.jpg", "binary");
    const before = JSON.stringify({
      children: [{ tagName: "code", textContent: "/images/hero.jpg" }],
    });
    write("pages/index.json", before);

    const report = await move("public/images/hero.jpg", "public/images/hero-2.jpg");

    /* This value resolves exactly like the `src` in the lane tests above — the only thing standing
       between it and a rewrite is `textContent` being a PROSE_KEY. Byte identity rather than a
       count, because a page whose body text was edited by a rename has been vandalised even if the
       report says nothing happened. */
    expect(read("pages/index.json")).toBe(before);
    expect(report.references.files).toEqual([]);
  });
});

/*
 * Asset mounts (extensions.md §8.5): an extension may serve a directory at a URL prefix of its own,
 * so "which file does this URL name?" cannot be answered from the project root alone.
 */
describe("applyRename — rooted references through an asset mount", () => {
  test("a reference into a mount follows a file moving inside it", async () => {
    write("content/x.png", "binary");
    write(
      "pages/index.json",
      JSON.stringify({ children: [{ src: "/content/x.png", tagName: "img" }] }),
    );

    const report = await move("content/x.png", "content/y.png", [
      { dir: "content", urlPrefix: "/content" },
    ]);

    expect(read("pages/index.json")).toBe(
      serialized({ children: [{ src: "/content/y.png", tagName: "img" }] }),
    );
    expect(report.references.refsUpdated).toBe(1);
  });

  test("a mount whose prefix is not its directory is reachable only through the mount lane", async () => {
    /* The test above passes with or without the mount list — `/content/x.png` is also `content/x.png`
       to the root lane, so it proves the reference is rewritten but not WHICH lane rewrote it. Here
       the URL prefix and the directory differ, so the mount lane is the only one that resolves it,
       and the same rename is run both ways to say so. */
    write("assets/media/x.png", "binary");
    const before = JSON.stringify({ children: [{ src: "/m/x.png", tagName: "img" }] });
    write("pages/index.json", before);

    renameSync(join(root, "assets/media/x.png"), join(root, "assets/media/y.png"));
    const { formats: registry } = await buildProjectExtensionRegistry(root);
    const opts = {
      absFrom: join(root, "assets/media/x.png"),
      absTo: join(root, "assets/media/y.png"),
      registry,
      root,
    };

    // With no mounts, `/m/x.png` names `m/x.png` and `public/m/x.png`, and neither of those moved.
    const blind = await applyRename(opts);
    expect(read("pages/index.json")).toBe(before);
    expect(blind.references.refsUpdated).toBe(0);

    const report = await applyRename({
      ...opts,
      mounts: [{ dir: "assets/media", urlPrefix: "/m" }],
    });
    expect(read("pages/index.json")).toBe(
      serialized({ children: [{ src: "/m/y.png", tagName: "img" }] }),
    );
    expect(report.references.refsUpdated).toBe(1);
  });
});

/*
 * The two write-back capabilities, driven through the parser extension's REAL class descriptors.
 *
 * A hand-written fake would assert that `applyRename` calls whatever it was handed; the point here
 * is that `Csv` declares `rewrite` and no `serialize`, `Markdown` declares `serialize`, and the
 * engine does the right thing with each. `refactor-parity.test.ts` cannot cover this: it stages
 * starters into a temp directory, where a bare `@jxsuite/parser` resolves to the PUBLISHED package
 * rather than to this workspace.
 */
describe("applyRename — write-back capabilities", () => {
  const PARSER_SRC = join(import.meta.dir, "../../../extensions/parser/src");

  const CSV_BEFORE =
    "Title,slug,image\r\n" +
    'Cedar Lane,"cedar-lane",/images/listing-1.jpg\r\n' +
    "Lakeview,lakeview,/images/listing-10.jpg\r\n";

  const CSV_AFTER =
    "Title,slug,image\r\n" +
    'Cedar Lane,"cedar-lane",/images/villa.jpg\r\n' +
    "Lakeview,lakeview,/images/listing-10.jpg\r\n";

  /** A registry built from the workspace's own class descriptors, by absolute path. */
  async function workspaceRegistry() {
    return buildFormatRegistry(
      {
        Csv: join(PARSER_SRC, "Csv.class.json"),
        Markdown: join(PARSER_SRC, "Markdown.class.json"),
      },
      createNodeFormatIO(root),
    );
  }

  test("Csv declares rewrite and no serialize; Markdown declares serialize", async () => {
    const registry = await workspaceRegistry();
    const csv = registry.byName("Csv")!;
    expect(csv.capabilities.rewrite).toBeDefined();
    expect(csv.capabilities.serialize).toBeUndefined();
    expect(registry.byName("Markdown")!.capabilities.serialize).toBeDefined();
  });

  test("a reference inside a CSV collection is rewritten, not reported as a remainder", async () => {
    write("project.json", JSON.stringify({ name: "p" }));
    write("content/listings.csv", CSV_BEFORE);
    write("public/images/listing-1.jpg", "jpg");
    write("public/images/listing-10.jpg", "jpg");

    renameSync(join(root, "public/images/listing-1.jpg"), join(root, "public/images/villa.jpg"));
    const report = await applyRename({
      absFrom: join(root, "public/images/listing-1.jpg"),
      absTo: join(root, "public/images/villa.jpg"),
      registry: await workspaceRegistry(),
      root,
    });

    expect(report.errors).toEqual([]);
    expect(report.references.refsUpdated).toBe(1);
    /* Byte-for-byte outside the one cell: the quoting, the padding and the CRLF line endings are
       the author's, and a rename has no business restyling any of them. The sibling row proves the
       match is on the whole cell — `/images/listing-1.jpg` is a prefix of `/images/listing-10.jpg`. */
    expect(read("content/listings.csv")).toBe(CSV_AFTER);
  });

  test("a tag rename in a format with rewrite but no serialize is still named in the report", async () => {
    /* `rewrite` replaces authored VALUES. A tag rename is a structural change no list of value
       edits can express, so the honest answer is the one the engine already gave: name the file
       rather than half-write it. */
    const rows = "tagName,image\r\nmy-counter,/hero.jpg\r\n";
    write("project.json", JSON.stringify({ name: "p" }));
    write("content/rows.csv", rows);
    write("components/counter.json", JSON.stringify({ children: [], tagName: "my-counter" }));

    renameSync(join(root, "components/counter.json"), join(root, "components/my-button.json"));
    const report = await applyRename({
      absFrom: join(root, "components/counter.json"),
      absTo: join(root, "components/my-button.json"),
      registry: await workspaceRegistry(),
      root,
    });

    expect(report.errors).toEqual([
      { error: 'No serializer for "content/rows.csv"', path: "content/rows.csv" },
    ]);
    expect(read("content/rows.csv")).toBe(rows);
  });
});

describe("applyRename keeps the formatting of what it repairs", () => {
  test("a formatted file changes only on the line holding the reference", async () => {
    const text = `{
  "tagName": "main",
  "$layout": "./layouts/base.json",
  "style": { "color": "red", "margin": "0" },

  "children": [{ "tagName": "p", "textContent": "Kept as it was" }]
}
`;
    write("pages/index.json", text);
    write("layouts/base.json", '{ "tagName": "main" }');
    await move("layouts/base.json", "layouts/main.json");
    expect(read("pages/index.json")).toBe(
      text.replace("./layouts/base.json", "./layouts/main.json"),
    );
  });

  test("a tab-indented file stays tab-indented", async () => {
    const value = { $layout: "./layouts/base.json", tagName: "main" };
    write("pages/index.json", `${JSON.stringify(value, null, "\t")}\n`);
    write("layouts/base.json", '{ "tagName": "main" }');
    await move("layouts/base.json", "layouts/main.json");
    expect(read("pages/index.json")).toBe(
      `${JSON.stringify({ ...value, $layout: "./layouts/main.json" }, null, "\t")}\n`,
    );
  });

  test("project.jxn keeps its comments, and a page by that name is a page", async () => {
    const project = [
      "/- kdl-version 2",
      'project "Site"',
      "",
      "// Every page inherits this layout.",
      'defaults layout="./layouts/base.json" lang=en',
      "",
    ].join("\n");
    write("project.jxn", project);
    write("pages/project.jxn", '$layout "./layouts/base.json"\n\nmain "About"\n');
    write("pages/about.jxn", '$layout "./layouts/base.json"\n\nmain "About"\n');
    write("layouts/base.json", '{ "tagName": "main" }');
    await move("layouts/base.json", "layouts/main.json");
    expect(read("project.jxn")).toBe(project.replace("base.json", "main.json"));
    expect(read("pages/about.jxn")).toContain('"./layouts/main.json"');
    expect(read("pages/project.jxn")).toContain('"./layouts/main.json"');
  });
});
