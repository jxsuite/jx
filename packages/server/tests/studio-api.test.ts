import { afterAll, describe, expect, test } from "bun:test";
import { handleStudioApi } from "../src/studio-api";
import { join, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

/**
 * Test helper — calls handleStudioApi and asserts a response was returned.
 *
 * @param {Request} req
 * @param {URL} url
 * @param {string} root
 * @param {string | null} [activeProjectRoot]
 * @returns {Promise<Response>}
 */
async function callApi(
  req: Request,
  url: URL,
  root: string,
  activeProjectRoot: string | null = null,
) {
  const res = await handleStudioApi(req, url, root, activeProjectRoot);
  if (!res) {
    throw new Error("handleStudioApi returned null");
  }
  return res;
}

const FIXTURES = resolve(import.meta.dir, "_studio_fixtures");
mkdirSync(FIXTURES, { recursive: true });

// Simple .class.json for direct path resolution
const simpleClass = {
  $defs: {
    constructor: {
      $prototype: "Function",
      parameters: [{ $ref: "#/$defs/parameters/url" }],
      role: "constructor",
    },
    fields: {
      cache: {
        access: "public",
        default: {},
        description: "Internal cache",
        identifier: "cache",
        role: "field",
        scope: "instance",
        type: { type: "object" },
      },
      secret: {
        access: "private",
        identifier: "secret",
        role: "field",
        scope: "instance",
      },
    },
    parameters: {
      debug: {
        description: "Enable debug mode",
        identifier: "debug",
        type: { default: false, type: "boolean" },
      },
      limit: {
        description: "Max results",
        identifier: "limit",
        type: { default: 10, type: "integer" },
      },
      url: {
        description: "API endpoint URL",
        examples: ["https://api.example.com"],
        identifier: "url",
        type: { type: "string" },
      },
    },
  },
  $prototype: "Class",
  description: "A test data source",
  title: "DataSource",
};
writeFileSync(join(FIXTURES, "DataSource.class.json"), JSON.stringify(simpleClass), "utf8");

// Parent .class.json for extends testing
const parentClass = {
  $defs: {
    constructor: {
      $prototype: "Function",
      parameters: [{ $ref: "#/$defs/parameters/src" }],
      role: "constructor",
    },
    parameters: {
      sortBy: {
        description: "Sort field",
        identifier: "sortBy",
        type: { type: "string" },
      },
      src: {
        description: "Source path",
        identifier: "src",
        type: { type: "string" },
      },
    },
  },
  $prototype: "Class",
  description: "Base collection class",
  title: "BaseCollection",
};
writeFileSync(join(FIXTURES, "BaseCollection.class.json"), JSON.stringify(parentClass), "utf8");

// Child .class.json extending parent
const childClass = {
  $defs: {
    parameters: {
      category: {
        description: "Filter by category",
        identifier: "category",
        type: { type: "string" },
      },
    },
  },
  $prototype: "Class",
  description: "Posts collection",
  extends: { $ref: "./BaseCollection.class.json" },
  title: "PostCollection",
};
writeFileSync(join(FIXTURES, "PostCollection.class.json"), JSON.stringify(childClass), "utf8");

// Class with `returnType` on resolve method
const classWithReturns = {
  $defs: {
    constructor: {
      $prototype: "Function",
      parameters: [{ $ref: "#/$defs/parameters/contentType" }],
      role: "constructor",
    },
    methods: {
      resolve: {
        $prototype: "Function",
        access: "public",
        description: "Query entries",
        identifier: "resolve",
        parameters: [],
        returnType: { type: "array" },
        role: "method",
        scope: "instance",
      },
    },
    parameters: {
      contentType: {
        description: "Content type to query",
        identifier: "contentType",
        type: { type: "string" },
      },
    },
  },
  $prototype: "Class",
  description: "A collection that returns an array",
  title: "ContentCollection",
};
writeFileSync(
  join(FIXTURES, "ContentCollection.class.json"),
  JSON.stringify(classWithReturns),
  "utf8",
);

// Class with resolve method but NO returnType annotation
const classWithoutReturns = {
  $defs: {
    methods: {
      resolve: {
        $prototype: "Function",
        access: "public",
        description: "Emit event",
        identifier: "resolve",
        parameters: [],
        role: "method",
        scope: "instance",
      },
    },
    parameters: {
      channel: {
        description: "Channel name",
        identifier: "channel",
        type: { type: "string" },
      },
    },
  },
  $prototype: "Class",
  description: "Emitter with no declared return type",
  title: "EventEmitter",
};
writeFileSync(
  join(FIXTURES, "EventEmitter.class.json"),
  JSON.stringify(classWithoutReturns),
  "utf8",
);

// Class with returnType on resolve that has a complex schema
const classWithComplexReturns = {
  $defs: {
    methods: {
      resolve: {
        $prototype: "Function",
        access: "public",
        identifier: "resolve",
        parameters: [],
        returnType: {
          items: { properties: { id: { type: "string" } }, type: "object" },
          type: "array",
        },
        role: "method",
        scope: "instance",
      },
    },
    parameters: {
      query: { identifier: "query", type: { type: "string" } },
    },
  },
  $prototype: "Class",
  description: "Returns items with a schema",
  title: "TypedQuery",
};
writeFileSync(
  join(FIXTURES, "TypedQuery.class.json"),
  JSON.stringify(classWithComplexReturns),
  "utf8",
);

// Parent class with returnType, to test inheritance
const parentWithReturns = {
  $defs: {
    constructor: {
      $prototype: "Function",
      parameters: [{ $ref: "#/$defs/parameters/src" }],
      role: "constructor",
    },
    methods: {
      resolve: {
        $prototype: "Function",
        identifier: "resolve",
        parameters: [],
        returnType: { type: "array" },
        role: "method",
      },
    },
    parameters: {
      src: { identifier: "src", type: { type: "string" } },
    },
  },
  $prototype: "Class",
  description: "Base query returning array",
  title: "BaseQuery",
};
writeFileSync(join(FIXTURES, "BaseQuery.class.json"), JSON.stringify(parentWithReturns), "utf8");

// Child that extends parent with returnType but has no own resolve method
const childNoResolve = {
  $defs: {
    parameters: {
      filter: { identifier: "filter", type: { type: "string" } },
    },
  },
  $prototype: "Class",
  description: "Child without own resolve",
  extends: { $ref: "./BaseQuery.class.json" },
  title: "ChildQuery",
};
writeFileSync(join(FIXTURES, "ChildQuery.class.json"), JSON.stringify(childNoResolve), "utf8");

// Class whose resolve returnType is a local $ref into $defs/returnTypes
writeFileSync(
  join(FIXTURES, "RefQuery.class.json"),
  JSON.stringify({
    $defs: {
      methods: {
        resolve: {
          $prototype: "Function",
          identifier: "resolve",
          returnType: { $ref: "#/$defs/returnTypes/Rows" },
          role: "method",
        },
      },
      returnTypes: { Rows: { type: "array" } },
    },
    $prototype: "Class",
    title: "RefQuery",
  }),
  "utf8",
);

// Class with format: "json-schema" type parameter
const parameterizedClass = {
  $defs: {
    constructor: {
      $prototype: "Function",
      parameters: [{ $ref: "#/$defs/parameters/src" }],
      role: "constructor",
    },
    parameters: {
      itemSchema: {
        description: "Schema for collection items",
        format: "json-schema",
        identifier: "itemSchema",
        type: { type: "object" },
      },
      src: { identifier: "src", type: { type: "string" } },
    },
  },
  $prototype: "Class",
  title: "TypedCollection",
};
writeFileSync(
  join(FIXTURES, "TypedCollection.class.json"),
  JSON.stringify(parameterizedClass),
  "utf8",
);

// Sibling JS module with a companion .class.json
writeFileSync(join(FIXTURES, "parser.js"), "export class Parser {}", "utf8");
const siblingClassJson = {
  $defs: {
    parameters: {
      input: {
        description: "Input text",
        identifier: "input",
        type: { type: "string" },
      },
    },
  },
  $prototype: "Class",
  description: "Sibling auto-discovered schema",
  title: "Parser",
};
writeFileSync(join(FIXTURES, "Parser.class.json"), JSON.stringify(siblingClassJson), "utf8");

// Helper: create a studio API request for plugin-schema
/**
 * @param {string} src
 * @param {string} [prototype]
 * @param {string} [base]
 */
function schemaRequest(src: string, prototype?: string, base?: string) {
  const params = new URLSearchParams({ src });
  if (prototype) {
    params.set("prototype", prototype);
  }
  if (base) {
    params.set("base", base);
  }
  const url = new URL(`http://localhost/__studio/plugin-schema?${params}`);
  return {
    req: new Request(url, { method: "GET" }),
    url,
  };
}

// ─── extractStudioSchema — direct .class.json path ──────────────────────────

describe("plugin-schema — direct .class.json path", () => {
  test("extracts parameters as properties", async () => {
    const { req, url } = schemaRequest(`./_studio_fixtures/DataSource.class.json`, "DataSource");
    const res = await callApi(req, url, import.meta.dir);
    expect(res).not.toBeNull();
    const { schema } = await res.json();
    expect(schema.properties.url).toEqual({
      description: "API endpoint URL",
      examples: ["https://api.example.com"],
      type: "string",
    });
    expect(schema.properties.limit).toEqual({
      default: 10,
      description: "Max results",
      type: "integer",
    });
    expect(schema.properties.debug).toEqual({
      default: false,
      description: "Enable debug mode",
      type: "boolean",
    });
  });

  test("includes public fields but excludes private fields", async () => {
    const { req, url } = schemaRequest(`./_studio_fixtures/DataSource.class.json`, "DataSource");
    const res = await callApi(req, url, import.meta.dir);
    const { schema } = await res.json();
    expect(schema.properties.cache).toBeDefined();
    expect(schema.properties.cache.description).toBe("Internal cache");
    expect(schema.properties.secret).toBeUndefined();
  });

  test("determines required from constructor parameters without defaults", async () => {
    const { req, url } = schemaRequest(`./_studio_fixtures/DataSource.class.json`, "DataSource");
    const res = await callApi(req, url, import.meta.dir);
    const { schema } = await res.json();
    expect(schema.required).toContain("url");
    expect(schema.required).not.toContain("limit"); // Has default: 10
    expect(schema.required).not.toContain("debug"); // Has default: false
  });
});

// ─── extractStudioSchema — extends inheritance ──────────────────────────────

describe("plugin-schema — extends inheritance", () => {
  test("child inherits parent parameters", async () => {
    const { req, url } = schemaRequest(
      `./_studio_fixtures/PostCollection.class.json`,
      "PostCollection",
    );
    const res = await callApi(req, url, import.meta.dir);
    const { schema } = await res.json();
    expect(schema.description).toBe("Posts collection");
    // Parent parameters
    expect(schema.properties.src).toBeDefined();
    expect(schema.properties.sortBy).toBeDefined();
    // Child parameter
    expect(schema.properties.category).toBeDefined();
  });

  test("child inherits parent required fields", async () => {
    const { req, url } = schemaRequest(
      `./_studio_fixtures/PostCollection.class.json`,
      "PostCollection",
    );
    const res = await callApi(req, url, import.meta.dir);
    const { schema } = await res.json();
    // Src is required from parent (no default)
    expect(schema.required).toContain("src");
  });
});

// ─── extractStudioSchema — format: "json-schema" passthrough ────────────────

describe("plugin-schema — format: json-schema", () => {
  test("preserves format: json-schema annotation", async () => {
    const { req, url } = schemaRequest(
      `./_studio_fixtures/TypedCollection.class.json`,
      "TypedCollection",
    );
    const res = await callApi(req, url, import.meta.dir);
    const { schema } = await res.json();
    expect(schema.properties.itemSchema.format).toBe("json-schema");
    expect(schema.properties.itemSchema.description).toBe("Schema for collection items");
  });
});

// ─── plugin-schema — sibling class file auto-discovery ──────────────────────

describe("plugin-schema — sibling auto-discovery", () => {
  test("discovers .class.json next to .js module", async () => {
    const { req, url } = schemaRequest(`./_studio_fixtures/parser.js`, "Parser");
    const res = await callApi(req, url, import.meta.dir);
    const { schema } = await res.json();
    expect(schema).not.toBeNull();
    expect(schema.description).toBe("Sibling auto-discovered schema");
    expect(schema.properties.input).toBeDefined();
  });

  test("a .class.jxn beside the module is found the same way", async () => {
    writeFileSync(join(FIXTURES, "reader.js"), "export class Reader {}\n", "utf8");
    writeFileSync(
      join(FIXTURES, "Reader.class.jxn"),
      'class Reader\n\ndescription "Found in Jx Notation"\n',
      "utf8",
    );
    const { req, url } = schemaRequest(`./_studio_fixtures/reader.js`, "Reader");
    const res = await callApi(req, url, import.meta.dir);
    const { schema } = await res.json();
    expect(schema?.description).toBe("Found in Jx Notation");
  });
});

// ─── plugin-schema — error handling ─────────────────────────────────────────

describe("plugin-schema — errors", () => {
  test("returns 400 when src param is missing", async () => {
    const url = new URL("http://localhost/__studio/plugin-schema");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    expect(res.status).toBe(400);
  });

  test("returns null schema for nonexistent .class.json", async () => {
    const { req, url } = schemaRequest(`./_studio_fixtures/Nonexistent.class.json`, "Nonexistent");
    const res = await callApi(req, url, import.meta.dir);
    const data = await res.json();
    expect(data.schema).toBeNull();
  });
});

// ─── project-info endpoint ───────────────────────────────────────────────────

// Set up a fake site-project fixture
const SITE_PROJECT = join(FIXTURES, "my-site");
mkdirSync(join(SITE_PROJECT, "pages"), { recursive: true });
mkdirSync(join(SITE_PROJECT, "layouts"), { recursive: true });
mkdirSync(join(SITE_PROJECT, "components"), { recursive: true });
writeFileSync(
  join(SITE_PROJECT, "project.json"),
  JSON.stringify({ name: "Test Site", url: "https://test.dev" }),
  "utf8",
);

// Non-site project fixture (just a plain directory)
const PLAIN_DIR = join(FIXTURES, "plain-dir");
mkdirSync(PLAIN_DIR, { recursive: true });
writeFileSync(join(PLAIN_DIR, "readme.txt"), "hello", "utf8");

// Component fixture inside site project
writeFileSync(
  join(SITE_PROJECT, "components", "my-card.json"),
  JSON.stringify({
    state: { title: { default: "", type: "string" } },
    tagName: "my-card",
  }),
  "utf8",
);

// Component fixture with named + default slots and fallback content
writeFileSync(
  join(SITE_PROJECT, "components", "my-panel.json"),
  JSON.stringify({
    children: [
      {
        attributes: { name: "header" },
        children: [{ tagName: "h2", textContent: "Default title" }],
        tagName: "slot",
      },
      { children: ["Default body"], tagName: "slot" },
    ],
    tagName: "my-panel",
  }),
  "utf8",
);

function projectInfoRequest(dir: string) {
  const params = new URLSearchParams();
  if (dir) {
    params.set("dir", dir);
  }
  const url = new URL(`http://localhost/__studio/project-info?${params}`);
  return { req: new Request(url, { method: "GET" }), url };
}

describe("project-info", () => {
  test("detects a site project with project.json", async () => {
    const { req, url } = projectInfoRequest("_studio_fixtures/my-site");
    const res = await callApi(req, url, import.meta.dir);
    expect(res).not.toBeNull();
    const data = await res.json();
    expect(data.isSiteProject).toBe(true);
    expect(data.projectConfig.name).toBe("Test Site");
    expect(data.directories).toContain("pages");
    expect(data.directories).toContain("layouts");
    expect(data.directories).toContain("components");
  });

  test("returns isSiteProject false for plain directory", async () => {
    const { req, url } = projectInfoRequest("_studio_fixtures/plain-dir");
    const res = await callApi(req, url, import.meta.dir);
    const data = await res.json();
    expect(data.isSiteProject).toBe(false);
    expect(data.projectConfig).toBeNull();
  });

  test("rejects directory traversal", async () => {
    const { req, url } = projectInfoRequest("../../etc");
    const res = await callApi(req, url, import.meta.dir);
    expect(res.status).toBe(400);
  });

  test("defaults to current dir when no dir param", async () => {
    const url = new URL("http://localhost/__studio/project-info");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    const data = await res.json();
    expect(data.projectRoot).toBe(import.meta.dir.replaceAll("\\", "/"));
  });
});

// ─── sites discovery endpoint ────────────────────────────────────────────────

describe("sites discovery", () => {
  test("discovers site projects with project.json", async () => {
    const url = new URL("http://localhost/__studio/sites");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    expect(res).not.toBeNull();
    const sites = await res.json();
    const testSite = sites.find((s: { config: { name: string } }) => s.config.name === "Test Site");
    expect(testSite).toBeDefined();
    expect(testSite.path).toBe(
      resolve(import.meta.dir, "_studio_fixtures/my-site").replaceAll("\\", "/"),
    );
    expect(testSite.config.url).toBe("https://test.dev");
  });

  test("does not include directories without project.json", async () => {
    const url = new URL("http://localhost/__studio/sites");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    const sites = await res.json();
    expect(sites.every((s: { path: string }) => s.path !== "_studio_fixtures/plain-dir")).toBe(
      true,
    );
  });
});

// ─── components?dir= scoped scan ─────────────────────────────────────────────

describe("components — scoped scan", () => {
  test("finds components under a specific directory", async () => {
    const url = new URL("http://localhost/__studio/components?dir=_studio_fixtures/my-site");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    expect(res).not.toBeNull();
    const components = await res.json();
    expect(components.length).toBeGreaterThanOrEqual(1);
    expect(components.some((c: { tagName: string }) => c.tagName === "my-card")).toBe(true);
  });

  test("returns empty for directory with no components", async () => {
    const url = new URL("http://localhost/__studio/components?dir=_studio_fixtures/plain-dir");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    const components = await res.json();
    expect(components).toEqual([]);
  });

  test("extracts slot definitions with fallback children", async () => {
    const url = new URL("http://localhost/__studio/components?dir=_studio_fixtures/my-site");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    const components = await res.json();
    const panel = components.find((c: { tagName: string }) => c.tagName === "my-panel");
    expect(panel).toBeDefined();
    expect(panel.slots).toEqual([
      {
        fallback: [{ tagName: "h2", textContent: "Default title" }],
        name: "header",
      },
      { fallback: ["Default body"], name: "" },
    ]);
    // Slotless components omit the key entirely
    const card = components.find((c: { tagName: string }) => c.tagName === "my-card");
    expect(card.slots).toBeUndefined();
  });

  test("rejects directory traversal on dir param", async () => {
    const url = new URL("http://localhost/__studio/components?dir=../../etc");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    expect(res.status).toBe(400);
  });
});

// ─── file read/write/delete endpoints ───────────────────────────────────────

describe("file — read", () => {
  test("reads a file within project root", async () => {
    writeFileSync(join(FIXTURES, "hello.txt"), "world", "utf8");
    const url = new URL(`http://localhost/__studio/file?path=${FIXTURES}/hello.txt`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.content).toBe("world");
  });

  test("returns 404 for nonexistent file", async () => {
    const url = new URL(`http://localhost/__studio/file?path=${FIXTURES}/nonexistent.txt`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(404);
  });

  test("optional=1 answers a missing file as a null body, uncached, instead of a 404", async () => {
    const url = new URL(
      `http://localhost/__studio/file?path=${FIXTURES}/nonexistent.txt&optional=1`,
    );
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ content: null, path: `${FIXTURES}/nonexistent.txt` });
  });

  test("optional=1 reads a present file exactly as a plain read does", async () => {
    writeFileSync(join(FIXTURES, "hello.txt"), "world", "utf8");
    const url = new URL(`http://localhost/__studio/file?path=${FIXTURES}/hello.txt&optional=1`);
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.content).toBe("world");
  });

  test("returns 400 when path param is missing", async () => {
    const url = new URL("http://localhost/__studio/file");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });

  test("rejects path outside project root", async () => {
    const url = new URL(`http://localhost/__studio/file?path=/etc/passwd`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });
});

/* The read side of `file/upload`, and a separate route from `file` because that one decodes UTF-8:
   the bytes below are a JPEG's SOI/APP0 marker, which `readFile(abs, "utf8")` turns into U+FFFD. */
describe("file — bytes", () => {
  const JPEG_HEAD = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  /* Removed here rather than in an afterAll, for the reason "stable order" gives below:
     `_studio_fixtures` holds COMMITTED fixtures, and the process-exit sweep does not run under
     `bun test`, so a file written into it and left behind is untracked output inside a tracked
     directory — which the next `git add -A` commits as though it were a fixture. */
  test("answers the raw bytes, undecoded", async () => {
    writeFileSync(join(FIXTURES, "pic.jpg"), JPEG_HEAD);
    const url = new URL(`http://localhost/__studio/file/bytes?path=${FIXTURES}/pic.jpg`);
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    /* Drained BEFORE the file goes: the response body is a lazy stream over the file on disk, so
       removing it first makes `arrayBuffer()` throw ENOENT rather than return the bytes. */
    const bytes = [...new Uint8Array(await res.arrayBuffer())];
    rmSync(join(FIXTURES, "pic.jpg"), { force: true });
    expect(res.status).toBe(200);
    expect(bytes).toEqual([...JPEG_HEAD]);
  });

  /* An editor is about to overwrite this file. `file`'s own `max-age=5` would mean an edit applied
     to bytes up to five seconds stale, which is a silently wrong file rather than a slow one. */
  test("is never cached", async () => {
    writeFileSync(join(FIXTURES, "pic2.jpg"), JPEG_HEAD);
    const url = new URL(`http://localhost/__studio/file/bytes?path=${FIXTURES}/pic2.jpg`);
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    rmSync(join(FIXTURES, "pic2.jpg"), { force: true });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  test("returns 404 for a nonexistent file", async () => {
    const url = new URL(`http://localhost/__studio/file/bytes?path=${FIXTURES}/nope.jpg`);
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    expect(res.status).toBe(404);
  });

  test("returns 400 when path param is missing", async () => {
    const url = new URL("http://localhost/__studio/file/bytes");
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    expect(res.status).toBe(400);
  });

  test("rejects a path outside the project root", async () => {
    const url = new URL("http://localhost/__studio/file/bytes?path=/etc/passwd");
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    expect(res.status).toBe(400);
  });
});

describe("file — write", () => {
  test("writes a file within project root", async () => {
    const url = new URL(`http://localhost/__studio/file?path=write-test.txt`);
    const req = new Request(url, { body: "new content", method: "PUT" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
  });

  test("creates parent directories as needed", async () => {
    const url = new URL(`http://localhost/__studio/file?path=sub/deep/new.txt`);
    const req = new Request(url, { body: "deep content", method: "PUT" });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.ok).toBe(true);
  });

  test("returns 400 when path is missing", async () => {
    const url = new URL("http://localhost/__studio/file");
    const req = new Request(url, { body: "x", method: "PUT" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });
});

describe("file — upload", () => {
  // Upload creates directories that are not part of the committed fixture tree; drop them so a test
  // Run leaves the working copy clean.
  afterAll(() => {
    for (const dir of ["public", "content", "nested-project"]) {
      rmSync(join(FIXTURES, dir), { force: true, recursive: true });
    }
  });

  /* §4.1's path space: parameters are server-root-relative, every reported path is relative to
     the ACTIVE PROJECT. The upload, write and delete replies reported the server-root path, so a
     project opened below the served folder got `<project>/public/media/a.png` back, a path that is
     not in its own listing: the Media library could not select what it had just uploaded. */
  test("upload, write and delete report the path in the active project's space", async () => {
    const project = join(FIXTURES, "nested-project");
    const target = "nested-project/public/media/a.png";
    const send = async (method: string, route: string): Promise<string | undefined> => {
      const url = new URL(`http://localhost/__studio/${route}?path=${encodeURIComponent(target)}`);
      const init: RequestInit = { method };
      if (method !== "DELETE") {
        init.body = new Uint8Array([1]);
      }
      const res = await callApi(new Request(url, init), url, FIXTURES, project);
      expect(res.status).toBe(200);
      const body: { path?: string } = await res.json();
      return body.path;
    };
    expect(await send("POST", "file/upload")).toBe("public/media/a.png");
    expect(await send("PUT", "file")).toBe("public/media/a.png");
    expect(await send("DELETE", "file")).toBe("public/media/a.png");
    expect(existsSync(join(project, "public/media/a.png"))).toBe(false);
  });

  test("writes raw binary bytes, not a text transcode", async () => {
    // PNG magic + a 0x00 byte: a text round-trip would mangle both.
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    const url = new URL("http://localhost/__studio/file/upload?path=public/hero.png");
    const req = new Request(url, { body: bytes, method: "POST" });

    const res = await callApi(req, url, FIXTURES);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect([...readFileSync(join(FIXTURES, "public/hero.png"))]).toEqual([...bytes]);
  });

  test("creates parent directories as needed", async () => {
    const url = new URL("http://localhost/__studio/file/upload?path=content/blog/images/a.png");
    const req = new Request(url, { body: new Uint8Array([1]), method: "POST" });

    const res = await callApi(req, url, FIXTURES);

    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(existsSync(join(FIXTURES, "content/blog/images/a.png"))).toBe(true);
  });

  test("returns 400 when path is missing", async () => {
    const url = new URL("http://localhost/__studio/file/upload");
    const req = new Request(url, { body: new Uint8Array([1]), method: "POST" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });

  test("rejects a path that escapes the project root", async () => {
    const url = new URL("http://localhost/__studio/file/upload?path=../escaped.png");
    const req = new Request(url, { body: new Uint8Array([1]), method: "POST" });

    const res = await callApi(req, url, FIXTURES);

    expect(res.status).toBe(400);
    expect(existsSync(resolve(FIXTURES, "../escaped.png"))).toBe(false);
  });
});

describe("file — delete", () => {
  test("deletes a file within project root", async () => {
    writeFileSync(join(FIXTURES, "to-delete.txt"), "bye", "utf8");
    const url = new URL(`http://localhost/__studio/file?path=to-delete.txt`);
    const req = new Request(url, { method: "DELETE" });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.ok).toBe(true);
  });

  test("removes an empty folder, and refuses a folder that still holds files", async () => {
    const dir = join(FIXTURES, "emptied-folder");
    mkdirSync(join(dir, "inner"), { recursive: true });
    writeFileSync(join(dir, "kept.txt"), "kept", "utf8");
    const remove = async (path: string): Promise<number> => {
      const url = new URL(`http://localhost/__studio/file?path=${encodeURIComponent(path)}`);
      const res = await callApi(new Request(url, { method: "DELETE" }), url, FIXTURES);
      return res.status;
    };
    try {
      expect(await remove("emptied-folder/inner")).toBe(200);
      expect(existsSync(join(dir, "inner"))).toBe(false);
      expect(await remove("emptied-folder")).toBe(409);
      expect(existsSync(join(dir, "kept.txt"))).toBe(true);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("returns 404 for nonexistent file", async () => {
    const url = new URL(`http://localhost/__studio/file?path=no-such-file.txt`);
    const req = new Request(url, { method: "DELETE" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(404);
  });

  test("returns 400 when path is missing", async () => {
    const url = new URL("http://localhost/__studio/file");
    const req = new Request(url, { method: "DELETE" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });
});

describe("file — rename", () => {
  test("renames a file within project root", async () => {
    writeFileSync(join(FIXTURES, "old-name.txt"), "content", "utf8");
    const url = new URL("http://localhost/__studio/file/rename");
    const req = new Request(url, {
      body: JSON.stringify({ from: "old-name.txt", to: "new-name.txt" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.to).toBe("new-name.txt");
  });

  test("returns 400 for invalid JSON", async () => {
    const url = new URL("http://localhost/__studio/file/rename");
    const req = new Request(url, { body: "not json", method: "POST" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });

  test("returns 400 when from/to missing", async () => {
    const url = new URL("http://localhost/__studio/file/rename");
    const req = new Request(url, {
      body: JSON.stringify({ from: "only-from.txt" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });
});

// ─── references endpoint ────────────────────────────────────────────────────

describe("references", () => {
  test("answers who refers to a path, as a file and as a tag", async () => {
    mkdirSync(join(FIXTURES, "refs-demo/components"), { recursive: true });
    mkdirSync(join(FIXTURES, "refs-demo/pages"), { recursive: true });
    writeFileSync(
      join(FIXTURES, "refs-demo/components/card.json"),
      JSON.stringify({ children: [], tagName: "ref-card" }),
      "utf8",
    );
    writeFileSync(
      join(FIXTURES, "refs-demo/pages/index.json"),
      JSON.stringify({ children: [{ $ref: "../components/card.json" }, { tagName: "ref-card" }] }),
      "utf8",
    );

    const root = join(FIXTURES, "refs-demo");
    const url = new URL("http://localhost/__studio/references?path=components%2Fcard.json");
    const res = await callApi(new Request(url, { method: "GET" }), url, root);
    const data = await res.json();
    expect(data.tagName).toBe("ref-card");
    expect(data.files.map((f: { path: string }) => f.path)).toEqual(["pages/index.json"]);
    expect(data.refsTotal).toBe(2);
  });

  test("returns 400 when neither path nor tag is given", async () => {
    const url = new URL("http://localhost/__studio/references");
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    expect(res.status).toBe(400);
  });

  test("rejects a path outside the project root", async () => {
    const url = new URL("http://localhost/__studio/references?path=..%2F..%2Fetc%2Fpasswd");
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    expect(res.status).toBe(400);
  });
});

/**
 * The path space, when the active project is not the server root.
 *
 * A client path parameter is SERVER-root-relative — that is what `serverPath()` in the devserver
 * adapter sends, and what every sibling route resolves against — while the sweep runs in the ACTIVE
 * PROJECT's space. Resolving the parameter against the project root doubles the prefix, and a
 * doubled prefix names a file that does not exist. `containedPath` returns a non-existent path as
 * contained (net-guard.ts:281-284, deliberately: the caller's existence check decides), so nothing
 * rejects it and the engine reports a confident **zero** instead of an error.
 *
 * This is invisible to the rest of this file: `callApi` defaults `activeProjectRoot` to null, so
 * `scanRoot ?? root` collapses and `resolve(scanRoot, p) === resolve(root, p)`. A fourth argument
 * merely EQUAL to `root` proves nothing either. The fixture below is the first in the suite where
 * the two roots genuinely differ on a references query.
 */
describe("references — server-root-relative in, project-relative out", () => {
  const SPACE = join(FIXTURES, "refs-space");
  const OUTSIDE = join(FIXTURES, "refs-space-sibling");

  mkdirSync(join(SPACE, "components"), { recursive: true });
  mkdirSync(join(SPACE, "pages"), { recursive: true });
  mkdirSync(OUTSIDE, { recursive: true });
  writeFileSync(
    join(SPACE, "components/card.json"),
    JSON.stringify({ children: [], tagName: "ref-space-card" }),
    "utf8",
  );
  writeFileSync(
    join(SPACE, "pages/index.json"),
    JSON.stringify({
      children: [{ $ref: "../components/card.json" }, { tagName: "ref-space-card" }],
    }),
    "utf8",
  );
  writeFileSync(join(OUTSIDE, "x.json"), JSON.stringify({ children: [] }), "utf8");

  /**
   * @param {string} path - As the client sends it: relative to the SERVER root.
   * @param {string | null} activeProjectRoot
   */
  async function refs(path: string, activeProjectRoot: string | null) {
    const url = new URL(`http://localhost/__studio/references?path=${encodeURIComponent(path)}`);
    return callApi(new Request(url, { method: "GET" }), url, FIXTURES, activeProjectRoot);
  }

  test("resolves a server-root-relative query against an activated project", async () => {
    const res = await refs("refs-space/components/card.json", SPACE);
    expect(res.status).toBe(200);
    const data = await res.json();
    // The zero this issue is about: today the target resolves to refs-space/refs-space/... .
    expect(data.tagName).toBe("ref-space-card");
    expect(data.files.map((f: { path: string }) => f.path)).toEqual(["pages/index.json"]);
    expect(data.refsTotal).toBe(2);
  });

  test("accepts the absolute form too — it is what deep links and the picker send", async () => {
    const res = await refs(join(SPACE, "components/card.json"), SPACE);
    const data = await res.json();
    expect(data.tagName).toBe("ref-space-card");
    expect(data.files.map((f: { path: string }) => f.path)).toEqual(["pages/index.json"]);
  });

  test("every path in the response is relative to the active project", async () => {
    const res = await refs("refs-space/components/card.json", SPACE);
    const data = await res.json();
    expect(data.path).toBe("components/card.json");
    const files: { path: string }[] = data.files;
    for (const f of files) {
      expect(f.path.startsWith("refs-space/")).toBe(false);
      expect(f.path.startsWith("/")).toBe(false);
    }
  });

  test("still resolves before activation, when the sweep root IS the server root", async () => {
    /* The `references` route is the only one with no `dir` parameter, so `scanRoot` comes solely
       from `activeProjectRoot`, and `set projectRoot` fires `activate()` fire-and-forget. A query
       landing in that window must not answer zero. */
    const res = await refs("refs-space/components/card.json", null);
    const data = await res.json();
    expect(data.tagName).toBe("ref-space-card");
    expect(data.files.map((f: { path: string }) => f.path)).toContain(
      "refs-space/pages/index.json",
    );
  });

  test("a target outside the active project is a 400, never a zero-result 200", async () => {
    /* The assertion that keeps this failure mode from ever being silent again: the path is inside
       the SERVER root, so `assertAccessible` passes, and project containment is what must reject. */
    const res = await refs("refs-space-sibling/x.json", SPACE);
    expect(res.status).toBe(400);
  });
});

// ─── files listing endpoint ─────────────────────────────────────────────────

describe("files — listing", () => {
  test("lists files in directory", async () => {
    writeFileSync(join(FIXTURES, "listed.txt"), "x", "utf8");
    const url = new URL(`http://localhost/__studio/files?dir=${FIXTURES}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(Array.isArray(data)).toBe(true);
    expect(data.some((f: { name: string }) => f.name === "listed.txt")).toBe(true);
  });

  test("lists files using glob pattern", async () => {
    const url = new URL(`http://localhost/__studio/files?dir=${FIXTURES}&glob=*.json`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(Array.isArray(data)).toBe(true);
    expect(data.every((f: { name: string }) => f.name.endsWith(".json"))).toBe(true);
  });

  test("leaves installed packages and build output out of a glob search", async () => {
    const dir = join(FIXTURES, "searched");
    rmSync(dir, { force: true, recursive: true });
    for (const path of ["pages/a.md", "node_modules/pkg/b.md", "dist/c.md", "redist/distance.md"]) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), "x", "utf8");
    }
    const search = async (glob: string) => {
      const url = new URL(`http://localhost/__studio/files?dir=${dir}&glob=${glob}`);
      const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
      const listed = await res.json();
      return listed.map((f: { name: string }) => f.name);
    };
    expect(await search("**/*.md")).toEqual(["a.md", "distance.md"]);
    // A file query that merely spells a skipped folder's name does not open that folder.
    expect(await search("**/*dist*.md")).toEqual(["distance.md"]);
    expect(await search("node_modules/**/*.md")).toEqual(["b.md"]);
    rmSync(dir, { force: true, recursive: true });
  });

  test("rejects directory traversal", async () => {
    const url = new URL("http://localhost/__studio/files?dir=../../etc");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });

  /*
   * Order is part of the answer, not a detail of it.
   *
   * `readdir` and `Bun.Glob.scan` both report in filesystem order, which varies with the history of
   * writes to the directory. `content-source.ts` inserts collection rows in listing order on
   * purpose — so that a concurrent read cannot decide it — which makes an unsorted listing reach
   * the user as a grid that reshuffles itself between opens, and reached the docs as
   * `blog-grid.png` rewriting itself 15 times in ten days.
   *
   * Written in an order no filesystem is likely to return, so a passing assertion means the sort
   * ran rather than that the directory happened to agree with it.
   */
  test("answers in a stable order, whatever order the filesystem reports", async () => {
    const dir = join(FIXTURES, "ordered");
    // Removed here rather than in an afterAll: `_studio_fixtures` holds COMMITTED fixtures, and the
    // Process-exit sweep that would otherwise clean this up takes the whole directory with it.
    rmSync(dir, { force: true, recursive: true });
    mkdirSync(dir, { recursive: true });
    for (const name of ["zulu.md", "alpha.md", "mike.md", "bravo.md"]) {
      writeFileSync(join(dir, name), "x", "utf8");
    }
    const read = async (query: string) => {
      const url = new URL(`http://localhost/__studio/files?dir=${dir}${query}`);
      const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
      const listed = await res.json();
      return listed.map((f: { name: string }) => f.name);
    };
    expect(await read("")).toEqual(["alpha.md", "bravo.md", "mike.md", "zulu.md"]);
    expect(await read("&glob=*.md")).toEqual(["alpha.md", "bravo.md", "mike.md", "zulu.md"]);
    rmSync(dir, { force: true, recursive: true });
  });
});

// ─── project endpoint ───────────────────────────────────────────────────────

describe("project endpoint", () => {
  test("returns project info from package.json", async () => {
    writeFileSync(join(FIXTURES, "package.json"), JSON.stringify({ name: "test-pkg" }), "utf8");
    const url = new URL("http://localhost/__studio/project");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.name).toBe("test-pkg");
    expect(data.root).toBe(FIXTURES);
  });

  test("falls back to directory basename when no package.json", async () => {
    const emptyDir = join(FIXTURES, "empty-proj");
    mkdirSync(emptyDir, { recursive: true });
    const url = new URL("http://localhost/__studio/project");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, emptyDir);
    const data = await res.json();
    expect(data.name).toBe("empty-proj");
  });
});

// ─── locate endpoint ────────────────────────────────────────────────────────

describe("locate endpoint", () => {
  test("locates a file by name", async () => {
    writeFileSync(join(FIXTURES, "findme.txt"), "found", "utf8");
    const url = new URL("http://localhost/__studio/locate");
    const req = new Request(url, {
      body: JSON.stringify({ name: "findme.txt" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.path).toContain("findme.txt");
  });

  test("returns null when file not found", async () => {
    const url = new URL("http://localhost/__studio/locate");
    const req = new Request(url, {
      body: JSON.stringify({ name: "nonexistent-xyz.txt" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.path).toBeNull();
  });

  test("returns 400 for invalid JSON", async () => {
    const url = new URL("http://localhost/__studio/locate");
    const req = new Request(url, { body: "bad", method: "POST" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });

  test("returns 400 when name is missing", async () => {
    const url = new URL("http://localhost/__studio/locate");
    const req = new Request(url, {
      body: JSON.stringify({}),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });
});

// ─── unmatched endpoint returns null ────────────────────────────────────────

describe("unmatched endpoint", () => {
  test("returns null for unknown path", async () => {
    const url = new URL("http://localhost/__studio/unknown-route");
    const req = new Request(url, { method: "GET" });
    const res = await handleStudioApi(req, url, FIXTURES);
    expect(res).toBeNull();
  });
});

// ─── resolve-site endpoint ───────────────────────────────────────────────────

describe("what a file named project.json has to be", () => {
  const resolveSite = async (path: string) => {
    const url = new URL(`http://localhost/__studio/resolve-site?path=${encodeURIComponent(path)}`);
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    return res.json();
  };

  test("a page by that name is walked past, and keeps its own path in the project", async () => {
    const root = resolve(FIXTURES, "named-page");
    mkdirSync(resolve(root, "pages"), { recursive: true });
    writeFileSync(resolve(root, "project.json"), JSON.stringify({ name: "Real" }), "utf8");
    const page = resolve(root, "pages/project.json");
    writeFileSync(page, JSON.stringify({ tagName: "main" }), "utf8");
    const data = await resolveSite(page);
    expect(data.sitePath).toBe(root);
    expect(data.projectConfig.name).toBe("Real");
    expect(data.fileRelPath).toBe("pages/project.json");
  });

  test("Nx's file by that name is walked past, to the project around it", async () => {
    const root = resolve(FIXTURES, "named-nx");
    mkdirSync(resolve(root, "apps/web"), { recursive: true });
    writeFileSync(resolve(root, "project.json"), JSON.stringify({ name: "Real" }), "utf8");
    const nx = resolve(root, "apps/web/project.json");
    writeFileSync(nx, JSON.stringify({ name: "web", targets: {} }), "utf8");
    const data = await resolveSite(resolve(root, "apps/web/data.json"));
    expect(data.sitePath).toBe(root);
  });

  test("the project list does not count a page by that name as a project", async () => {
    const url = new URL("http://localhost/__studio/sites");
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    const sites: { path: string }[] = await res.json();
    const paths = sites.map((site) => site.path);
    expect(paths.some((path) => path.endsWith("named-page"))).toBe(true);
    expect(paths.some((path) => path.endsWith("named-page/pages"))).toBe(false);
    expect(paths.some((path) => path.endsWith("named-nx/apps/web"))).toBe(false);
  });

  test("a project's info does not call a folder a site because of a page by that name", async () => {
    const dir = resolve(FIXTURES, "named-page/pages");
    const url = new URL(`http://localhost/__studio/project-info?dir=${encodeURIComponent(dir)}`);
    const res = await callApi(new Request(url, { method: "GET" }), url, dir);
    const data = await res.json();
    expect(data.isSiteProject).toBe(false);
  });
});

describe("a project declared by project.jxn", () => {
  const get = async (path: string) => {
    const url = new URL(`http://localhost${path}`);
    const res = await callApi(new Request(url, { method: "GET" }), url, FIXTURES);
    return { body: await res.json(), status: res.status };
  };
  const resolveSite = (path: string) =>
    get(`/__studio/resolve-site?path=${encodeURIComponent(path)}`);

  test("is found from a page, and from its folder, which answers with the file", async () => {
    const root = resolve(FIXTURES, "notation");
    mkdirSync(resolve(root, "pages"), { recursive: true });
    writeFileSync(resolve(root, "project.jxn"), 'project "Notation"\n', "utf8");
    writeFileSync(resolve(root, "pages/project.jxn"), 'h1 "About the project"\n', "utf8");

    const { body: fromPage } = await resolveSite(resolve(root, "pages/project.jxn"));
    expect(fromPage).toMatchObject({
      fileRelPath: "pages/project.jxn",
      projectConfig: { name: "Notation" },
      sitePath: root,
    });
    const { body: fromFolder } = await resolveSite(root);
    expect(fromFolder.fileRelPath).toBe("project.jxn");

    const { body: info } = await get(`/__studio/project-info?dir=${encodeURIComponent(root)}`);
    expect(info).toMatchObject({ isSiteProject: true, projectConfig: { name: "Notation" } });
  });

  test("beside a project.json, is refused by name, and listed once with the problem", async () => {
    const root = resolve(FIXTURES, "both-files");
    mkdirSync(resolve(root, "pages"), { recursive: true });
    writeFileSync(resolve(root, "project.jxn"), 'project "Both"\n', "utf8");
    writeFileSync(resolve(root, "project.json"), JSON.stringify({ name: "Both" }), "utf8");

    const refused = await resolveSite(resolve(root, "pages/index.json"));
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain("project.jxn and project.json");

    const listing = await get("/__studio/sites");
    const sites: { path: string; problem?: string }[] = listing.body;
    const listed = sites.filter((site) => site.path.endsWith("both-files"));
    expect(listed).toHaveLength(1);
    expect(listed[0]?.problem).toContain("project.jxn and project.json");
    expect(sites.some((site) => site.path.endsWith("notation"))).toBe(true);
    expect(sites.some((site) => site.path.endsWith("notation/pages"))).toBe(false);

    const { body: info } = await get(`/__studio/project-info?dir=${encodeURIComponent(root)}`);
    expect(info.isSiteProject).toBe(false);
  });
  test("that does not read is still the project, opened with no configuration and the reason", async () => {
    const root = resolve(FIXTURES, "typo");
    mkdirSync(resolve(root, "pages"), { recursive: true });
    writeFileSync(resolve(root, "project.jxn"), 'project "Typo"\ndefaults {\n', "utf8");

    const { body, status } = await resolveSite(resolve(root, "pages/index.json"));
    expect(status).toBe(200);
    expect(body).toMatchObject({ projectConfig: null, sitePath: root });
    expect(body.projectProblem).toContain("project.jxn");

    const { body: info } = await get(`/__studio/project-info?dir=${encodeURIComponent(root)}`);
    expect(info).toMatchObject({ isSiteProject: true, projectConfig: null });
    expect(info.projectProblem).toContain("project.jxn");
  });

  test("named so but holding a page is no project, readable or not", async () => {
    const root = resolve(FIXTURES, "typo-page");
    mkdirSync(root, { recursive: true });
    writeFileSync(resolve(root, "project.jxn"), 'h1 "About"\n', "utf8");
    const { body: info } = await get(`/__studio/project-info?dir=${encodeURIComponent(root)}`);
    expect(info.isSiteProject).toBe(false);
    expect(info.projectProblem).toBeUndefined();
  });
});

describe("resolve-site", () => {
  test("finds ancestor project.json for a file path", async () => {
    // SITE_PROJECT already has project.json at _studio_fixtures/my-site/project.json
    const filePath = resolve(FIXTURES, "my-site/pages/index.json");
    writeFileSync(filePath, JSON.stringify({ title: "test" }), "utf8");
    const url = new URL(
      `http://localhost/__studio/resolve-site?path=${encodeURIComponent(filePath)}`,
    );
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.sitePath).not.toBeNull();
    expect(data.projectConfig.name).toBe("Test Site");
  });

  test("accepts the project directory itself and targets its project.json", async () => {
    const dirPath = resolve(FIXTURES, "my-site");
    const url = new URL(
      `http://localhost/__studio/resolve-site?path=${encodeURIComponent(dirPath)}`,
    );
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.sitePath).toBe(dirPath);
    expect(data.fileRelPath).toBe("project.json");
    expect(data.projectConfig.name).toBe("Test Site");
  });

  test("accepts a subdirectory and walks up to the project root", async () => {
    const dirPath = resolve(FIXTURES, "my-site/pages");
    const url = new URL(
      `http://localhost/__studio/resolve-site?path=${encodeURIComponent(dirPath)}`,
    );
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.sitePath).toBe(resolve(FIXTURES, "my-site"));
    expect(data.fileRelPath).toBe("pages/project.json");
  });

  test("returns null when no project.json found", async () => {
    const filePath = "/tmp/no-project-here/somefile.json";
    const url = new URL(
      `http://localhost/__studio/resolve-site?path=${encodeURIComponent(filePath)}`,
    );
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.sitePath).toBeNull();
  });

  test("returns 400 when path is missing", async () => {
    const url = new URL("http://localhost/__studio/resolve-site");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });
});

// ─── components — markdown discovery ────────────────────────────────────────

describe("components — markdown discovery", () => {
  // Set up md fixtures before tests run
  const MD_DIR = join(FIXTURES, "md-components");
  mkdirSync(MD_DIR, { recursive: true });

  // .md discovery requires a Markdown-providing extension in project.json "extensions"
  writeFileSync(
    join(MD_DIR, "project.json"),
    JSON.stringify({
      extensions: ["@jxsuite/parser"],
      name: "MD Components",
    }),
    "utf8",
  );

  // Valid Jx component markdown
  writeFileSync(join(MD_DIR, "my-widget.md"), `---\ntagName: my-widget\n---\n# Widget\n`, "utf8");

  // Markdown with no frontmatter — should be skipped
  writeFileSync(join(MD_DIR, "plain.md"), "# Just a doc\nNo frontmatter here.\n", "utf8");

  // Markdown with frontmatter but no tagName — should be skipped
  writeFileSync(join(MD_DIR, "no-tag.md"), `---\ntitle: Something\n---\n# Content\n`, "utf8");

  // Markdown with tagName but no hyphen — should be skipped
  writeFileSync(join(MD_DIR, "nohyphen.md"), `---\ntagName: widget\n---\n# Content\n`, "utf8");

  test("discovers valid Jx component from .md file", async () => {
    const url = new URL(`http://localhost/__studio/components?dir=${MD_DIR}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, MD_DIR);
    const components = await res.json();
    const widget = components.find((c: { tagName: string }) => c.tagName === "my-widget");
    expect(widget).toBeDefined();
    expect(widget.source).toBe("jx");
  });

  test("skips .md without frontmatter", async () => {
    const url = new URL(`http://localhost/__studio/components?dir=${MD_DIR}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, MD_DIR);
    const components = await res.json();
    expect(components.every((c: { path: string }) => c.path !== "plain.md")).toBe(true);
  });
});

// ─── components — CEM npm discovery ─────────────────────────────────────────

describe("components — CEM npm discovery", () => {
  const CEM_DIR = join(FIXTURES, "cem-project");
  mkdirSync(join(CEM_DIR, "node_modules/test-elements"), { recursive: true });

  writeFileSync(
    join(CEM_DIR, "package.json"),
    JSON.stringify({
      dependencies: { "test-elements": "^1.0.0" },
      name: "cem-test",
    }),
    "utf8",
  );

  writeFileSync(
    join(CEM_DIR, "node_modules/test-elements/package.json"),
    JSON.stringify({
      customElements: "./custom-elements.json",
      name: "test-elements",
      version: "1.0.0",
    }),
    "utf8",
  );

  writeFileSync(
    join(CEM_DIR, "node_modules/test-elements/custom-elements.json"),
    JSON.stringify({
      modules: [
        {
          declarations: [
            {
              attributes: [
                {
                  default: "primary",
                  name: "variant",
                  type: { text: "string" },
                },
              ],
              cssProperties: [],
              customElement: true,
              description: "A test button",
              events: [{ name: "click" }],
              kind: "class",
              members: [{ kind: "field", name: "disabled", privacy: "public" }],
              slots: [{ description: "Default slot", name: "" }],
              tagName: "test-button",
            },
          ],
          path: "src/my-button.js",
        },
      ],
      schemaVersion: "1.0.0",
    }),
    "utf8",
  );

  test("discovers CEM components from node_modules", async () => {
    const url = new URL(`http://localhost/__studio/components?dir=${CEM_DIR}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, CEM_DIR);
    const components = await res.json();
    const btn = components.find((c: { tagName: string }) => c.tagName === "test-button");
    expect(btn).toBeDefined();
    expect(btn.source).toBe("npm");
    expect(btn.package).toBe("test-elements");
    expect(btn.props).toHaveLength(1);
    expect(btn.props[0].name).toBe("variant");
  });
});

// ─── packages endpoint ───────────────────────────────────────────────────────

describe("packages endpoint", () => {
  test("lists packages as PackageInfo", async () => {
    const CEM_DIR = join(FIXTURES, "cem-project");
    const url = new URL(`http://localhost/__studio/packages?dir=${CEM_DIR}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, CEM_DIR);
    expect(await res.json()).toEqual([{ name: "test-elements", version: "^1.0.0" }]);
  });

  test("returns empty when no package.json", async () => {
    const emptyDir = join(FIXTURES, "no-pkg");
    mkdirSync(emptyDir, { recursive: true });
    const url = new URL(`http://localhost/__studio/packages?dir=${emptyDir}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, emptyDir);
    const packages = await res.json();
    expect(packages).toEqual([]);
  });
});

// ─── cem endpoint ────────────────────────────────────────────────────────────

describe("cem endpoint", () => {
  test("returns CEM for a valid package", async () => {
    const CEM_DIR = join(FIXTURES, "cem-project");
    const url = new URL(`http://localhost/__studio/cem?pkg=test-elements&dir=${CEM_DIR}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, CEM_DIR);
    const data = await res.json();
    expect(data.cem).not.toBeNull();
    expect(data.cem.modules).toHaveLength(1);
  });

  test("returns null for missing package", async () => {
    const CEM_DIR = join(FIXTURES, "cem-project");
    const url = new URL(`http://localhost/__studio/cem?pkg=nonexistent&dir=${CEM_DIR}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, CEM_DIR);
    const data = await res.json();
    expect(data.cem).toBeNull();
  });

  test("returns 400 when pkg param missing", async () => {
    const url = new URL("http://localhost/__studio/cem");
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });
});

// ─── packages/add ────────────────────────────────────────────────────────────

describe("packages/add", () => {
  test("returns 400 when name is missing", async () => {
    const url = new URL("http://localhost/__studio/packages/add");
    const req = new Request(url, {
      body: JSON.stringify({}),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.error).toBe("Missing name");
  });

  test("returns 400 when name is not a string", async () => {
    const url = new URL("http://localhost/__studio/packages/add");
    const req = new Request(url, {
      body: JSON.stringify({ name: 123 }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.error).toBe("Missing name");
  });
});

// ─── packages/remove ─────────────────────────────────────────────────────────

describe("packages/remove", () => {
  test("returns 400 when name is missing", async () => {
    const url = new URL("http://localhost/__studio/packages/remove");
    const req = new Request(url, {
      body: JSON.stringify({}),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const res = await callApi(req, url, FIXTURES);
    const data = await res.json();
    expect(data.error).toBe("Missing name");
  });
});

// ─── file — upload ────────────────────────────────────────────────────────────

describe("file — upload", () => {
  test("uploads binary file", async () => {
    const url = new URL(`http://localhost/__studio/file/upload?path=uploaded.bin`);
    const data = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const req = new Request(url, { body: data, method: "POST" });
    const res = await callApi(req, url, FIXTURES);
    const result = await res.json();
    expect(result.ok).toBe(true);
  });

  test("returns 400 when path is missing", async () => {
    const url = new URL("http://localhost/__studio/file/upload");
    const req = new Request(url, { body: new Uint8Array([1]), method: "POST" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });

  test("returns 400 for path outside root", async () => {
    const url = new URL(`http://localhost/__studio/file/upload?path=/etc/evil`);
    const req = new Request(url, { body: new Uint8Array([1]), method: "POST" });
    const res = await callApi(req, url, FIXTURES);
    expect(res.status).toBe(400);
  });
});

// ─── plugin-schema — JS module fallback ─────────────────────────────────────

describe("plugin-schema — JS module fallback", () => {
  // Create a JS module with static schema
  writeFileSync(
    join(FIXTURES, "WithSchema.js"),
    `export class WithSchema { static schema = { type: "object", properties: { x: { type: "number" } } }; }`,
    "utf8",
  );

  // Create a JS module without function export
  writeFileSync(
    join(FIXTURES, "NotAClass.js"),
    `export const NotAClass = "not a function";`,
    "utf8",
  );

  test("returns static schema from JS class", async () => {
    const params = new URLSearchParams({
      prototype: "WithSchema",
      src: "./_studio_fixtures/WithSchema.js",
    });
    const url = new URL(`http://localhost/__studio/plugin-schema?${params}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    const data = await res.json();
    expect(data.schema).not.toBeNull();
    expect(data.schema.properties.x).toBeDefined();
  });

  test("returns null schema when export is not a function", async () => {
    const params = new URLSearchParams({
      prototype: "NotAClass",
      src: "./_studio_fixtures/NotAClass.js",
    });
    const url = new URL(`http://localhost/__studio/plugin-schema?${params}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    const data = await res.json();
    expect(data.schema).toBeNull();
    expect(data.error).toContain("not found");
  });

  test("returns error for module import failure", async () => {
    const params = new URLSearchParams({
      prototype: "X",
      src: "./_studio_fixtures/nonexistent-module.js",
    });
    const url = new URL(`http://localhost/__studio/plugin-schema?${params}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    const data = await res.json();
    expect(data.schema).toBeNull();
    expect(data.error).toBeDefined();
  });
});

// ─── plugin-schema — base resolution ─────────────────────────────────────────

describe("plugin-schema — base resolution", () => {
  test("resolves src relative to base URL", async () => {
    const params = new URLSearchParams({
      base: "http://localhost/_studio_fixtures/page.json",
      prototype: "DataSource",
      src: "./DataSource.class.json",
    });
    const url = new URL(`http://localhost/__studio/plugin-schema?${params}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    const data = await res.json();
    expect(data.schema).not.toBeNull();
    expect(data.schema.properties.url).toBeDefined();
  });

  test("returns error for malformed base URL", async () => {
    const params = new URLSearchParams({
      base: "not-a-url",
      src: "./Foo.class.json",
    });
    const url = new URL(`http://localhost/__studio/plugin-schema?${params}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, import.meta.dir);
    const data = await res.json();
    expect(data.schema).toBeNull();
    expect(data.error).toBeDefined();
  });
});

// ─── extractStudioSchema — returns from resolve method ──────────────────────

describe("plugin-schema — returnType annotation", () => {
  async function schemaOf(name: string) {
    const { req, url } = schemaRequest(`./_studio_fixtures/${name}.class.json`, name);
    const res = await callApi(req, url, import.meta.dir);
    const { schema } = await res.json();
    return schema;
  }

  async function returnTypeOf(name: string) {
    const { returnType } = await schemaOf(name);
    return returnType;
  }

  test("includes returnType when resolve method declares one", async () => {
    expect(await returnTypeOf("ContentCollection")).toEqual({ type: "array" });
  });

  test("omits returnType when resolve method has no returnType annotation", async () => {
    expect(await returnTypeOf("EventEmitter")).toBeUndefined();
  });

  test("preserves complex returnType schema", async () => {
    expect(await returnTypeOf("TypedQuery")).toEqual({
      items: { properties: { id: { type: "string" } }, type: "object" },
      type: "array",
    });
  });

  test("omits returnType when class has no methods at all", async () => {
    expect(await returnTypeOf("DataSource")).toBeUndefined();
  });

  test("child inherits the parent's returnType when it declares no resolve", async () => {
    expect(await returnTypeOf("ChildQuery")).toEqual({ type: "array" });
    const schema = await schemaOf("ChildQuery");
    expect(schema.properties.src).toBeDefined();
  });

  test("parent itself returns its resolve annotation", async () => {
    expect(await returnTypeOf("BaseQuery")).toEqual({ type: "array" });
  });

  test("a $ref into returnTypes arrives resolved", async () => {
    expect(await returnTypeOf("RefQuery")).toEqual({ type: "array" });
  });
});

// ─── assertAccessible via activeProjectRoot ───────────────────────────────────

describe("assertAccessible via activeProjectRoot", () => {
  test("allows file inside activeProjectRoot even if outside server root", async () => {
    const projectDir = join(FIXTURES, "active-project");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(join(projectDir, "test.txt"), "content", "utf8");

    // Use a server root that doesn't contain projectDir
    const serverRoot = join(FIXTURES, "server-root");
    mkdirSync(serverRoot, { recursive: true });

    const url = new URL(`http://localhost/__studio/file?path=${join(projectDir, "test.txt")}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, serverRoot, projectDir);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.content).toBe("content");
  });
});

// Cleanup
// ─── format registry endpoints ──────────────────────────────────────────────

describe("format endpoints", () => {
  const FMT_DIR = join(FIXTURES, "format-project");
  mkdirSync(FMT_DIR, { recursive: true });
  writeFileSync(
    join(FMT_DIR, "project.json"),
    JSON.stringify({
      extensions: ["@jxsuite/parser"],
      name: "Format Project",
    }),
    "utf8",
  );

  test("GET /__studio/formats lists registered format classes", async () => {
    const url = new URL(`http://localhost/__studio/formats?dir=${FMT_DIR}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FMT_DIR);
    const data = await res.json();
    const names = data.formats.map((f: { name: string }) => f.name);
    expect(names).toEqual(expect.arrayContaining(["Markdown", "Csv"]));
    const md = data.formats.find((f: { name: string }) => f.name === "Markdown");
    expect(md.extensions).toEqual([".md"]);
    expect(md.studio.elements.block).toContain("h1");
    expect(md.capabilities.parse.timing).toContain("client");
  });

  test("GET /__studio/formats carries the sibling extensions payload", async () => {
    const url = new URL(`http://localhost/__studio/formats?dir=${FMT_DIR}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FMT_DIR);
    const data = await res.json();
    expect(data.extensions).toHaveLength(1);
    const [parser] = data.extensions;
    expect(parser.specifier).toBe("@jxsuite/parser");
    expect(parser.name).toBe("@jxsuite/parser");
    expect(parser.title).toBe("Content & Markdown");
    expect(parser.contributions).toHaveLength(1);
    const [content] = parser.contributions;
    expect(content.className).toBe("Content");
    expect(content.project.key).toBe("content");
    expect(content.studio.settings.layout).toBe("map");
    expect(content.studio.settings.entry.ui.schema.control).toBe("schema-builder");
    // The entry schema is the fragment's properties.content section schema.
    expect(content.entrySchema.type).toBe("object");
    expect(content.entrySchema.additionalProperties.properties.source.type).toBe("string");
  });

  test("GET /__studio/catalog lists what this backend can offer, installed or not", async () => {
    const url = new URL(`http://localhost/__studio/catalog?dir=${FMT_DIR}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FMT_DIR);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data)).toBe(true);
    const parser = data.find((e: { name: string }) => e.name === "@jxsuite/parser");
    expect(parser.source).toBe("first-party");
    expect(parser.installed).toBe(true);
    expect(parser.title).toBe("Content & Markdown");
  });

  test("GET /__studio/project-schemas returns pre-bundled entry documents", async () => {
    const url = new URL(`http://localhost/__studio/project-schemas?dir=${FMT_DIR}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FMT_DIR);
    expect(res.status).toBe(200);
    const data = await res.json();
    /* Self-contained AND single-resource: the entry refs are root pointers into embeds. Monaco
       registers these as inline objects with schema requests disabled, so a canonical URI here
       would simply fail to resolve. */
    const refs = data.project.allOf.map((entry: { $ref: string }) => entry.$ref);
    expect(refs).toEqual(["#/$defs/project-core-v2", "#/$defs/ext-parser-project-v1"]);
    expect(data.project.$defs["ext-parser-project-v1"]).toBeDefined();
    expect(data.document.$ref).toBeUndefined();
    expect(data.document.allOf.map((entry: { $ref: string }) => entry.$ref)).toEqual([
      "#/$defs/v1",
    ]);
    expect(data.document.$defs.v1).toBeDefined();
    // The entry documents were regenerated into the fixture project root on demand.
    expect(existsSync(join(FMT_DIR, "project.schema.json"))).toBe(true);
    expect(existsSync(join(FMT_DIR, "document.schema.json"))).toBe(true);
    // Keep the committed fixture pristine (they regenerate on the next call anyway).
    rmSync(join(FMT_DIR, "project.schema.json"), { force: true });
    rmSync(join(FMT_DIR, "document.schema.json"), { force: true });
  });

  test("GET /__studio/project-schemas rejects a dir outside the roots", async () => {
    const url = new URL(
      `http://localhost/__studio/project-schemas?dir=${encodeURIComponent("../outside")}`,
    );
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FMT_DIR);
    expect(res.status).toBe(400);
  });

  test("GET /__studio/project-schemas surfaces generation failures as 500", async () => {
    const emptyDir = join(FIXTURES, "no-project-json");
    mkdirSync(emptyDir, { recursive: true });
    const url = new URL(`http://localhost/__studio/project-schemas?dir=${emptyDir}`);
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, emptyDir);
    expect(res.status).toBe(500);
    const data = await res.json();
    expect(data.error).toBeTypeOf("string");
  });

  test("POST /__studio/format parse dispatches through the format class", async () => {
    const url = new URL("http://localhost/__studio/format");
    const req = new Request(url, {
      body: JSON.stringify({
        action: "parse",
        dir: FMT_DIR,
        format: "Markdown",
        source: "---\ntitle: Hi\n---\n\n# Hello\n",
      }),
      method: "POST",
    });
    const res = await callApi(req, url, FMT_DIR);
    const data = await res.json();
    expect(data.result.title).toBe("Hi");
    expect(data.result.children[0].tagName).toBe("h1");
  });

  test("POST /__studio/format serialize round-trips a document", async () => {
    const url = new URL("http://localhost/__studio/format");
    const req = new Request(url, {
      body: JSON.stringify({
        action: "serialize",
        dir: FMT_DIR,
        doc: {
          children: [{ tagName: "h1", textContent: "Hello" }],
          title: "Hi",
        },
        format: "Markdown",
        options: { mode: "roundtrip" },
      }),
      method: "POST",
    });
    const res = await callApi(req, url, FMT_DIR);
    const data = await res.json();
    expect(data.result).toContain("title: Hi");
    expect(data.result).toContain("# Hello");
  });

  test("POST /__studio/format rejects unknown formats", async () => {
    const url = new URL("http://localhost/__studio/format");
    const req = new Request(url, {
      body: JSON.stringify({
        action: "parse",
        dir: FMT_DIR,
        format: "Toml",
        source: "",
      }),
      method: "POST",
    });
    const res = await callApi(req, url, FMT_DIR);
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(text).toContain(String.raw`Format \"Toml\" is not a registered format class`);
    expect(text).toContain(String.raw`project.json \"extensions\"`);
  });

  test("POST /__studio/paths answers the expanded entries", async () => {
    const url = new URL("http://localhost/__studio/paths");
    const req = new Request(url, {
      body: JSON.stringify({
        dir: FMT_DIR,
        page: "pages/blog/[slug].json",
        paths: { param: "slug", values: ["a"] },
      }),
      method: "POST",
    });
    const res = await callApi(req, url, FMT_DIR);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ entries: [{ slug: "a" }] });
  });

  test("POST /__studio/paths hands the working locale to the resolver", async () => {
    const url = new URL("http://localhost/__studio/paths");
    const req = new Request(url, {
      body: JSON.stringify({
        dir: FMT_DIR,
        locale: "xx",
        paths: { param: "slug", values: ["a"] },
      }),
      method: "POST",
    });
    const res = await callApi(req, url, FMT_DIR);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).toContain(
      String.raw`locale \"xx\" is not one of the project's declared locales`,
    );
  });

  test("POST /__studio/paths without paths is invalid-request", async () => {
    const url = new URL("http://localhost/__studio/paths");
    const req = new Request(url, { body: JSON.stringify({ dir: FMT_DIR }), method: "POST" });
    const res = await callApi(req, url, FMT_DIR);
    expect(res.status).toBe(400);
  });

  test("POST /__studio/paths answers a throwing source as internal-error with its message", async () => {
    const url = new URL("http://localhost/__studio/paths");
    const req = new Request(url, {
      body: JSON.stringify({ dir: FMT_DIR, paths: { $ref: "../x.json" } }),
      method: "POST",
    });
    const res = await callApi(req, url, FMT_DIR);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).toContain("$paths.$ref escapes the project");
  });

  test("plugin-schema surfaces format, $studio, and capabilities", async () => {
    const url = new URL(
      "http://localhost/__studio/plugin-schema?src=@jxsuite/parser/Markdown.class.jxn&prototype=Markdown",
    );
    const req = new Request(url, { method: "GET" });
    const res = await callApi(req, url, FMT_DIR);
    const data = await res.json();
    expect(data.schema.format.extensions).toEqual([".md"]);
    expect(data.schema.$studio.documentMode.default).toBe("content");
    expect(data.schema.capabilities.serialize.identifier).toBe("serialize");
  });
});

process.on("exit", () => {
  try {
    rmSync(FIXTURES, { recursive: true });
  } catch {}
});
