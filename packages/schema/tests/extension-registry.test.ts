import { describe, expect, test } from "bun:test";
import {
  EXTENSION_MANIFEST,
  buildExtensionRegistry,
  isReferenceableSection,
} from "../src/extension-registry";
import type { FormatHostIO } from "../src/extension-registry";
import { isString } from "../src/guards";
import type { JsonObject } from "../types";

const MD_CLASS = {
  $defs: {
    methods: {
      load: { identifier: "load", role: "load", scope: "static" },
      parse: { identifier: "parse", role: "parse", scope: "static" },
    },
  },
  $implementation: "./md.js",
  format: { documentKinds: ["content"], extensions: [".md"] },
  title: "Md",
};

const TABLES_CLASS = {
  $defs: {
    methods: {
      emit: { identifier: "emit", role: "emit", scope: "static", timing: ["compiler"] },
      projectData: { identifier: "projectData", role: "projectData", scope: "static" },
      resolvePaths: {
        discriminator: "table",
        identifier: "resolvePaths",
        role: "resolvePaths",
        scope: "static",
      },
    },
  },
  $implementation: "./tables.js",
  project: { key: "data", referenceable: true, title: "Tables" },
  title: "Tables",
};

const D1_CLASS = {
  $defs: {
    methods: {
      dialect: { identifier: "dialect", role: "dialect", scope: "static", timing: ["server"] },
      testConnection: { identifier: "testConnection", role: "testConnection", scope: "static" },
    },
  },
  $implementation: "./d1.js",
  connector: { kind: "sqlite", local: "sqlite", provider: "d1" },
  title: "D1",
};

const DATA_MOUNT_CLASS = {
  $defs: {
    methods: {
      mount: { identifier: "mount", role: "mount", scope: "static", timing: ["server"] },
    },
  },
  $implementation: "./mount.js",
  server: { basePath: "/_jx/data", module: "@acme/data/worker", order: 20 },
  title: "DataMount",
};

const AUTH_MOUNT_CLASS = {
  $defs: {
    methods: {
      mount: { identifier: "mount", role: "mount", scope: "static", timing: ["server"] },
    },
  },
  $implementation: "./auth.js",
  server: { basePath: "/_jx/auth", order: 10 },
  title: "AuthMount",
};

const MD_MANIFEST = {
  classes: { Md: "./src/Md.class.json" },
  name: "@acme/md",
  schemas: { project: "./schemas/project.fragment.schema.json" },
};

const DATA_MANIFEST = {
  classes: {
    D1: "./src/D1.class.json",
    DataMount: "./src/Mount.class.json",
    Tables: "./src/Tables.class.json",
  },
  name: "@acme/data",
  schemas: {
    document: "./schemas/document.fragment.schema.json",
    project: "./schemas/project.fragment.schema.json",
  },
};

const AUTH_MANIFEST = {
  classes: { AuthMount: "./src/Auth.class.json" },
  name: "@acme/auth",
};

const BASE = "/proj/project.json";

/**
 * The virtual filesystem behind `makeIO`: a path maps to a parsed JSON file, a `bare:<specifier>`
 * key maps to the path a bare specifier resolves to, and any other string is file content that does
 * not parse as JSON.
 */
type VirtualFiles = Map<string, JsonObject | string>;

function makeIO(files: VirtualFiles): FormatHostIO {
  return {
    importModule: () => Promise.reject(new Error("not needed")),
    loadJson: (path) => {
      const found = files.get(path);
      if (found === undefined) {
        return Promise.reject(new Error(`ENOENT: ${path}`));
      }
      if (isString(found)) {
        // oxlint-disable-next-line eslint/prefer-promise-reject-errors -- Deliberate non-Error rejection to exercise errorMessage()'s String() branch.
        return Promise.reject("bad file");
      }
      return Promise.resolve(structuredClone(found));
    },
    resolvePath: (base, ref) => {
      if (ref.startsWith("./") || ref.startsWith("../")) {
        const dir = base.slice(0, base.lastIndexOf("/"));
        return `${dir}/${ref.replace(/^\.\//, "")}`;
      }
      const bare = files.get(`bare:${ref}`);
      if (isString(bare)) {
        return bare;
      }
      throw new Error(`Cannot find module '${ref}'`);
    },
  };
}

function standardFiles(): VirtualFiles {
  return new Map(
    Object.entries({
      "/nm/@acme/auth/jx-extension.json": AUTH_MANIFEST,
      "/nm/@acme/auth/src/Auth.class.json": AUTH_MOUNT_CLASS,
      "/nm/@acme/data/jx-extension.json": DATA_MANIFEST,
      "/nm/@acme/data/src/D1.class.json": D1_CLASS,
      "/nm/@acme/data/src/Mount.class.json": DATA_MOUNT_CLASS,
      "/nm/@acme/data/src/Tables.class.json": TABLES_CLASS,
      "/proj/local-ext/jx-extension.json": MD_MANIFEST,
      "/proj/local-ext/schemas/project.fragment.schema.json": {},
      "/proj/local-ext/src/Md.class.json": MD_CLASS,
      [`bare:@acme/auth/${EXTENSION_MANIFEST}`]: "/nm/@acme/auth/jx-extension.json",
      [`bare:@acme/data/${EXTENSION_MANIFEST}`]: "/nm/@acme/data/jx-extension.json",
    }),
  );
}

describe("buildExtensionRegistry", () => {
  test("builds from bare and relative specifiers, in declaration order", async () => {
    const reg = await buildExtensionRegistry(
      ["./local-ext", "@acme/data", "@acme/auth"],
      makeIO(standardFiles()),
      BASE,
    );
    expect(reg.extensions.map((e) => e.specifier)).toEqual([
      "./local-ext",
      "@acme/data",
      "@acme/auth",
    ]);
    expect(reg.classes.map((c) => c.name)).toEqual([
      "Md",
      "D1",
      "DataMount",
      "Tables",
      "AuthMount",
    ]);
    expect(reg.extensions[0]!.manifestPath).toBe("/proj/local-ext/jx-extension.json");
  });

  test("a manifest class written as .class.jxn is read through the host's class reader", async () => {
    const files = standardFiles();
    files.set("/proj/jxn-ext/jx-extension.json", {
      classes: { Pager: "./src/Pager.class.jxn" },
      name: "jxn-ext",
    });
    const classFiles = new Map<string, JsonObject>([
      [
        "/proj/jxn-ext/src/Pager.class.jxn",
        {
          $defs: { methods: { mount: { identifier: "mount", role: "mount", scope: "static" } } },
          $prototype: "Class",
          children: [
            {
              attributes: { type: "module" },
              tagName: "script",
              textContent: "",
              timing: "server",
            },
          ],
          server: { basePath: "/_jx/pager", module: "jxn-ext/pager", order: 50 },
          title: "Pager",
        },
      ],
    ]);
    const imported: string[] = [];
    const io: FormatHostIO = {
      ...makeIO(files),
      importModule: (path) => {
        imported.push(path);
        return Promise.resolve({ Pager: { mount: () => null } });
      },
      loadClass: (path) => {
        const found = classFiles.get(path);
        return found ? Promise.resolve(structuredClone(found)) : makeIO(files).loadJson(path);
      },
    };
    const reg = await buildExtensionRegistry(["./jxn-ext"], io, BASE);
    const [pager] = reg.classes;
    expect(pager?.name).toBe("Pager");
    expect(pager?.server?.basePath).toBe("/_jx/pager");
    // Its implementation is its own module, imported by the specifier every loader reads it by.
    await pager?.implementation();
    expect(imported).toEqual(["jx-script:/proj/jxn-ext/src/Pager.class.jxn#server"]);
  });

  test("a host with no class reader reads class files as JSON", async () => {
    const reg = await buildExtensionRegistry(["./local-ext"], makeIO(standardFiles()), BASE);
    expect(reg.classes.map((c) => c.name)).toEqual(["Md"]);
  });

  test("empty and undefined extension lists build empty registries", async () => {
    const io = makeIO(new Map());
    const fromEmpty = await buildExtensionRegistry([], io, BASE);
    const fromUndefined = await buildExtensionRegistry(undefined, io, BASE);
    expect(fromEmpty.classes).toHaveLength(0);
    expect(fromUndefined.extensions).toHaveLength(0);
  });

  test("a format that reads stores is found by name, claiming no extension", async () => {
    const files = standardFiles();
    files.set("/nm/@acme/albums/jx-extension.json", {
      classes: { Albums: "./Albums.class.json" },
      name: "@acme/albums",
    });
    files.set("/nm/@acme/albums/Albums.class.json", {
      ...MD_CLASS,
      format: { documentKinds: ["content"], extensions: [], store: true },
      title: "Albums",
    });
    files.set(`bare:@acme/albums/${EXTENSION_MANIFEST}`, "/nm/@acme/albums/jx-extension.json");
    const reg = await buildExtensionRegistry(["@acme/albums"], makeIO(files), BASE);
    expect(reg.formats.byName("Albums")?.store).toBe(true);
  });

  test("format view dispatches by extension and enforces format conflicts", async () => {
    const files = standardFiles();
    const reg = await buildExtensionRegistry(["./local-ext"], makeIO(files), BASE);
    expect(reg.formats.byExtension(".md", "parse")?.name).toBe("Md");
    expect(reg.formats.byExtension(".csv")).toBeUndefined();

    const rivalManifest = { classes: { Md2: "./src/Md2.class.json" }, name: "@acme/md2" };
    files.set("/nm/@acme/md2/jx-extension.json", rivalManifest);
    files.set("/nm/@acme/md2/src/Md2.class.json", { ...MD_CLASS, title: "Md2" });
    files.set(`bare:@acme/md2/${EXTENSION_MANIFEST}`, "/nm/@acme/md2/jx-extension.json");
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(
      buildExtensionRegistry(["./local-ext", "@acme/md2"], makeIO(files), BASE),
    ).rejects.toThrow(/Format conflict/);
  });

  test("unresolvable bare specifier names the exports requirement", async () => {
    const io = makeIO(new Map());
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(buildExtensionRegistry(["@acme/missing"], io, BASE)).rejects.toThrow(
      /must export jx-extension\.json/,
    );
  });

  test("unreadable manifest and class files are loud errors, not silent skips", async () => {
    const files = standardFiles();
    files.delete("/nm/@acme/data/src/Tables.class.json");
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(buildExtensionRegistry(["@acme/data"], makeIO(files), BASE)).rejects.toThrow(
      /cannot read class "Tables"/,
    );

    const broken = standardFiles().set("/proj/local-ext/jx-extension.json", "not-json");
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(buildExtensionRegistry(["./local-ext"], makeIO(broken), BASE)).rejects.toThrow(
      /cannot read manifest .*bad file/,
    );
  });

  test("manifest must declare a name matching a bare specifier", async () => {
    const files = standardFiles();
    files.set("/nm/@acme/data/jx-extension.json", { ...DATA_MANIFEST, name: "@acme/other" });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(buildExtensionRegistry(["@acme/data"], makeIO(files), BASE)).rejects.toThrow(
      /does not match the specifier/,
    );

    files.set("/nm/@acme/data/jx-extension.json", { classes: {} });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(buildExtensionRegistry(["@acme/data"], makeIO(files), BASE)).rejects.toThrow(
      /must declare a "name"/,
    );
  });

  test("duplicate class names across extensions conflict", async () => {
    const files = standardFiles();
    files.set("/nm/@acme/auth/jx-extension.json", {
      classes: { Md: "./src/Auth.class.json" },
      name: "@acme/auth",
    });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(
      buildExtensionRegistry(["./local-ext", "@acme/auth"], makeIO(files), BASE),
    ).rejects.toThrow(/both provide a class named "Md"/);
  });

  test("duplicate project section keys conflict", async () => {
    const files = standardFiles();
    files.set("/nm/@acme/auth/src/Auth.class.json", {
      ...TABLES_CLASS,
      title: "Tables2",
    });
    files.set("/nm/@acme/auth/jx-extension.json", {
      classes: { Tables2: "./src/Auth.class.json" },
      name: "@acme/auth",
    });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(
      buildExtensionRegistry(["@acme/data", "@acme/auth"], makeIO(files), BASE),
    ).rejects.toThrow(/both claim the project section "data"/);
  });

  test("server basePaths must live under /_jx/ and be unique", async () => {
    const files = standardFiles();
    files.set("/nm/@acme/auth/src/Auth.class.json", {
      ...AUTH_MOUNT_CLASS,
      server: { basePath: "/api/auth" },
    });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(buildExtensionRegistry(["@acme/auth"], makeIO(files), BASE)).rejects.toThrow(
      /must be under \/_jx\//,
    );

    const dupes = standardFiles();
    dupes.set("/nm/@acme/auth/src/Auth.class.json", {
      ...AUTH_MOUNT_CLASS,
      server: { basePath: "/_jx/data" },
    });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(
      buildExtensionRegistry(["@acme/data", "@acme/auth"], makeIO(dupes), BASE),
    ).rejects.toThrow(/both mount "\/_jx\/data"/);
  });
});

describe("ExtensionRegistry accessors", () => {
  async function standardRegistry() {
    return await buildExtensionRegistry(
      ["./local-ext", "@acme/data", "@acme/auth"],
      makeIO(standardFiles()),
      BASE,
    );
  }

  test("project contributions, key and discriminator lookups", async () => {
    const reg = await standardRegistry();
    expect(reg.projectContributions().map((e) => e.name)).toEqual(["Tables"]);
    expect(reg.byProjectKey("data")?.project?.referenceable).toBe(true);
    expect(reg.byProjectKey("nope")).toBeUndefined();
    expect(reg.byPathsDiscriminator("table")?.name).toBe("Tables");
    expect(reg.byPathsDiscriminator("contentType")).toBeUndefined();
    expect(reg.byName("D1")?.connector?.kind).toBe("sqlite");
    expect(reg.byName("missing")).toBeUndefined();
  });

  test("referenceableSections lists only sections declaring referenceable: true", async () => {
    const files = standardFiles();
    files.set("/nm/@acme/data/jx-extension.json", {
      ...DATA_MANIFEST,
      classes: {
        Conns: "./src/Conns.class.json",
        Odd: "./src/Odd.class.json",
        Tables: "./src/Tables.class.json",
      },
    });
    files.set("/nm/@acme/data/src/Conns.class.json", {
      $implementation: "./conns.js",
      project: { key: "connections" },
      title: "Conns",
    });
    files.set("/nm/@acme/data/src/Odd.class.json", {
      $implementation: "./odd.js",
      project: { key: "odd", referenceable: "yes" },
      title: "Odd",
    });
    const reg = await buildExtensionRegistry(["@acme/data"], makeIO(files), BASE);
    expect(reg.projectContributions().map((e) => e.name)).toEqual(["Conns", "Odd", "Tables"]);
    expect(reg.referenceableSections().map((e) => e.project?.key)).toEqual(["data"]);
  });

  test("isReferenceableSection is true only for a literal true", () => {
    expect(isReferenceableSection({ key: "k", referenceable: true })).toBe(true);
    expect(isReferenceableSection({ key: "k" })).toBe(false);
    expect(isReferenceableSection({ key: "k", referenceable: false })).toBe(false);
    expect(isReferenceableSection({ key: "k", referenceable: "true" })).toBe(false);
    expect(isReferenceableSection(null)).toBe(false);
    expect(isReferenceableSection()).toBe(false);
  });

  test("server mounts sort by order then name; connectors filter", async () => {
    const reg = await standardRegistry();
    expect(reg.serverMounts().map((e) => e.name)).toEqual(["AuthMount", "DataMount"]);
    expect(reg.connectors().map((e) => e.name)).toEqual(["D1"]);
  });

  test("emitters filters to classes with an emit capability", async () => {
    const reg = await standardRegistry();
    expect(reg.emitters().map((e) => e.name)).toEqual(["Tables"]);
    expect(reg.byName("Tables")?.capabilities.emit?.timing).toEqual(["compiler"]);
  });

  test("assetProviders filters to classes with an assets capability (§8.5)", async () => {
    const files = standardFiles();
    // Give the auth mount an `assets` capability method (static asset mount).
    files.set("/nm/@acme/auth/src/Auth.class.json", {
      ...AUTH_MOUNT_CLASS,
      $defs: {
        methods: {
          ...AUTH_MOUNT_CLASS.$defs.methods,
          assets: { identifier: "assets", role: "assets", scope: "static", timing: ["server"] },
        },
      },
    });
    const reg = await buildExtensionRegistry(["@acme/data", "@acme/auth"], makeIO(files), BASE);
    // Only the auth mount declares `assets`; the emit-only Tables class is not an asset provider.
    expect(reg.assetProviders().map((e) => e.name)).toEqual(["AuthMount"]);
    expect(reg.byName("AuthMount")?.capabilities.assets?.timing).toEqual(["server"]);
    expect(reg.emitters().map((e) => e.name)).toEqual(["Tables"]);
  });

  test("storeProviders and providerEntrySchemas read what a store owner and its provider declare", async () => {
    const files = standardFiles();
    files.set("/nm/@acme/auth/src/Auth.class.json", {
      ...AUTH_MOUNT_CLASS,
      $defs: {
        methods: {
          ...AUTH_MOUNT_CLASS.$defs.methods,
          stores: { identifier: "stores", role: "stores", scope: "static", timing: ["server"] },
        },
      },
      connector: {
        entrySchema: { properties: { bucket: { type: "string" } } },
        kind: "storage",
        provider: "acme",
        section: "storage",
      },
    });
    const reg = await buildExtensionRegistry(["@acme/data", "@acme/auth"], makeIO(files), BASE);
    expect(reg.storeProviders().map((e) => e.name)).toEqual(["AuthMount"]);
    // The database connector declares neither key, so it adds no entry schema.
    expect(reg.providerEntrySchemas()).toEqual([
      {
        provider: "acme",
        schema: { properties: { bucket: { type: "string" } } },
        section: "storage",
      },
    ]);
  });

  /*
   * `head` is separate from `emit` because the two answer different questions at different times:
   * `emit` derives files from loaded content, long after every page was written, while `head`
   * derives `<head>` entries from configuration and must run before the first page is built. A
   * feed needs both, which is why declaring one must not imply the other.
   */
  test("headProviders filters to classes with a head capability (§8.6)", async () => {
    const files = standardFiles();
    files.set("/nm/@acme/auth/src/Auth.class.json", {
      ...AUTH_MOUNT_CLASS,
      $defs: {
        methods: {
          ...AUTH_MOUNT_CLASS.$defs.methods,
          head: { identifier: "head", role: "head", scope: "static", timing: ["compiler"] },
        },
      },
    });
    const reg = await buildExtensionRegistry(["@acme/data", "@acme/auth"], makeIO(files), BASE);

    expect(reg.headProviders().map((e) => e.name)).toEqual(["AuthMount"]);
    // The emit-only class is not a head provider, and the head provider is not an emitter.
    expect(reg.emitters().map((e) => e.name)).toEqual(["Tables"]);
  });

  test("headProviders is empty when nothing declares one", async () => {
    const reg = await standardRegistry();
    expect(reg.headProviders()).toEqual([]);
  });

  test("mounts without an order default to 100 and tie-break by name", async () => {
    const files = standardFiles();
    files.set("/nm/@acme/auth/src/Auth.class.json", {
      ...AUTH_MOUNT_CLASS,
      server: { basePath: "/_jx/auth" },
    });
    const reg = await buildExtensionRegistry(["@acme/data", "@acme/auth"], makeIO(files), BASE);
    expect(reg.serverMounts().map((e) => e.name)).toEqual(["DataMount", "AuthMount"]);
  });

  test("schema fragments resolve in extension declaration order", async () => {
    const reg = await standardRegistry();
    expect(reg.schemaFragments("project")).toEqual([
      "/proj/local-ext/schemas/project.fragment.schema.json",
      "/nm/@acme/data/schemas/project.fragment.schema.json",
    ]);
    expect(reg.schemaFragments("document")).toEqual([
      "/nm/@acme/data/schemas/document.fragment.schema.json",
    ]);
  });

  test("schemas.fields fragments resolve like the other kinds (field-union extras)", async () => {
    const files = standardFiles();
    files.set("/nm/@acme/data/jx-extension.json", {
      ...DATA_MANIFEST,
      schemas: {
        ...DATA_MANIFEST.schemas,
        fields: "./schemas/fields.fragment.schema.json",
      },
    });
    const reg = await buildExtensionRegistry(["@acme/data"], makeIO(files), BASE);
    expect(reg.schemaFragments("fields")).toEqual([
      "/nm/@acme/data/schemas/fields.fragment.schema.json",
    ]);
    expect(reg.extensions[0]!.schemas.fields).toBe(
      "/nm/@acme/data/schemas/fields.fragment.schema.json",
    );
  });
});
