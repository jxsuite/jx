// oxlint-disable unicorn/no-thenable -- `then` is the JSON Schema conditional keyword, not a promise
export const BUILT_IN_PROTOTYPES = [
  "Function",
  "Request",
  "URLSearchParams",
  "FormData",
  "LocalStorage",
  "SessionStorage",
  "Cookie",
  "IndexedDB",
  "Array",
  "Set",
  "Map",
  "Blob",
  "ReadableStream",
] as const;

export const externalClassDefSchema = {
  description:
    'An external class / data source. $prototype is a constructor name (not "Function"). ' +
    "When $prototype is not in the built-in registry, $src is required. " +
    "All state entries are reactive by default. " +
    "Properties that one built-in alone reads are declared for that prototype only (allOf).",
  /* A name only one built-in reads is bound to that prototype here, not declared flat in
     `properties` below, which binds every `$prototype`: a flat declaration would constrain an
     extension class's parameter of the same name, as `filter` and `sort` do, and a `URLSearchParams`
     param or extension class parameter of the same name keeps its own shape (schema.md §3.1).
     `required` keeps each `if` from passing vacuously. One array holds every such entry, so no
     built-in's declarations shadow another's. */
  allOf: [
    {
      if: { properties: { $prototype: { const: "Request" } }, required: ["$prototype"] },
      // oxlint-disable-next-line unicorn/no-thenable -- `then` is the JSON Schema conditional keyword, not a promise
      then: {
        properties: {
          urlParams: {
            anyOf: [
              { $ref: "#/$defs/RefObject" },
              {
                additionalProperties: {
                  anyOf: [
                    { type: ["string", "number", "boolean", "null"] },
                    { $ref: "#/$defs/RefObject" },
                    { items: { type: ["string", "number", "boolean"] }, type: "array" },
                  ],
                },
                type: "object",
              },
            ],
            description:
              "Query parameters appended to url: a map of parameter names to literals, $refs or " +
              "${} templates, or one $ref to an object or query string.",
          },
        },
      },
    },
    {
      if: { properties: { $prototype: { const: "FormData" } }, required: ["$prototype"] },
      then: {
        properties: {
          fields: {
            additionalProperties: { type: ["boolean", "number", "string"] },
            description:
              "Initial fields, appended in key order. A number or boolean is sent as its text.",
            type: "object",
          },
        },
      },
    },
    {
      if: { properties: { $prototype: { const: "Blob" } }, required: ["$prototype"] },
      then: {
        properties: {
          parts: {
            description: "The Blob's text parts, concatenated in order.",
            items: { type: "string" },
            type: "array",
          },
          type: { description: 'The MIME type. Defaults to "text/plain".', type: "string" },
        },
      },
    },
    {
      /* A server `Request` (spec.md §11.3): sent by the site worker or the dev host, with
         `${env.X}`, `${args.x}` and `${steps.name…}` templates, and served as a route. */
      if: {
        properties: { $prototype: { const: "Request" }, timing: { const: "server" } },
        required: ["$prototype", "timing"],
      },
      then: {
        properties: {
          arguments: {
            description:
              "The arguments a caller sends, by name: literals or $ref bindings. Only these are " +
              "read from a call, as ${args.<name>}.",
            type: "object",
          },
          encoding: {
            description: 'How an object body is written: "json" (the default) or "form".',
            enum: ["json", "form"],
          },
          pick: {
            description: "A JSON Pointer into the answer; the entry's value is what it names.",
            pattern: "^(/.*)?$",
            type: "string",
          },
          steps: {
            additionalProperties: {
              properties: {
                body: {},
                cache: {
                  description: "Seconds this isolate reuses the step's answer.",
                  exclusiveMinimum: 0,
                  type: "number",
                },
                encoding: { enum: ["json", "form"] },
                headers: { additionalProperties: { type: "string" }, type: "object" },
                method: {
                  enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"],
                  type: "string",
                },
                pick: { pattern: "^(/.*)?$", type: "string" },
                url: { pattern: "^https?://", type: "string" },
              },
              required: ["url"],
              type: "object",
            },
            description:
              "Requests sent first, in key order, each read by the ones after it as " +
              "${steps.<name>.<path>}: an OAuth token, then the call that uses it.",
            type: "object",
          },
          url: {
            description:
              "An absolute http(s) URL. Its host may read only ${env.X}; every substituted " +
              "value is percent-encoded.",
            pattern: "^https?://",
            type: "string",
          },
        },
        required: ["url"],
      },
    },
  ],
  properties: {
    $export: {
      description: "Named export in $src module. Defaults to the $prototype value.",
      type: "string",
    },
    $prototype: {
      description: "Constructor name — built-in Web API class or external class name.",
      examples: [
        "Request",
        "URLSearchParams",
        "FormData",
        "LocalStorage",
        "SessionStorage",
        "Cookie",
        "IndexedDB",
        "Array",
        "Set",
        "Map",
        "Blob",
        "ReadableStream",
        "MarkdownCollection",
        "MyParser",
      ],
      not: { const: "Function" },
      type: "string",
    },
    $src: {
      description: "External module specifier. Required when $prototype is not a built-in.",
      examples: ["@jxsuite/md", "./lib/my-parser.js", "npm:@myorg/data"],
      type: "string",
    },
    autoIncrement: { type: "boolean" },
    body: {},
    database: { type: "string" },
    debounce: { minimum: 0, type: "integer" },
    default: {},
    description: { type: "string" },
    domain: { type: "string" },
    /* Widened to mirror `sort` below, because this one grab-bag of properties is shared by EVERY
       state `$prototype` with no discrimination on which prototype is in play. `filter` as a
       reactive `$ref` is what the built-in `Array` prototype wants; `@jxsuite/parser`'s
       ContentCollection and `@jxsuite/connector`'s TableQuery both declare their own `filter` as a
       rule ARRAY, and the core shape silently overrode the class's own declaration — so a document
       using a documented class parameter correctly failed `jx validate` with "must be object". */
    filter: {
      anyOf: [
        { $ref: "#/$defs/RefObject" },
        { description: "A single filter object, e.g. an equality shorthand.", type: "object" },
        {
          description: 'Ordered filter rules, e.g. [{ field: "Slug", op: "not empty" }].',
          items: { type: "object" },
          type: "array",
        },
      ],
      description:
        "Filter configuration: a reactive $ref binding, a single filter object, or an ordered " +
        "array of rules.",
    },
    headers: { additionalProperties: { type: "string" }, type: "object" },
    indexes: {
      items: {
        properties: {
          keyPath: {
            oneOf: [{ type: "string" }, { items: { type: "string" }, type: "array" }],
          },
          name: { type: "string" },
          unique: { type: "boolean" },
        },
        required: ["name", "keyPath"],
        type: "object",
      },
      type: "array",
    },
    items: {},
    key: { type: "string" },
    keyPath: { type: "string" },
    manual: { type: "boolean" },
    map: { $ref: "#/$defs/ElementDef" },
    maxAge: { type: "integer" },
    method: {
      enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
      type: "string",
    },
    name: { type: "string" },
    path: { type: "string" },
    responseType: {
      enum: ["json", "text", "blob", "arraybuffer", "document", ""],
      type: "string",
    },
    sameSite: { enum: ["strict", "lax", "none"], type: "string" },
    secure: { type: "boolean" },
    sort: {
      anyOf: [
        { $ref: "#/$defs/RefObject" },
        { description: "A single sort rule, e.g. { field, order }.", type: "object" },
        {
          description: 'Ordered sort rules, e.g. [{ field: "date", order: "desc" }].',
          items: { type: "object" },
          type: "array",
        },
      ],
      description:
        "Sort configuration: a reactive $ref binding, a single { field, order } rule, or an " +
        "ordered array of rules.",
    },
    src: {
      description: "Configuration property passed to external class constructor.",
      type: "string",
    },
    store: { type: "string" },
    timing: { enum: ["compiler", "server", "client"], type: "string" },
    url: { $ref: "#/$defs/StringOrRef" },
    version: { minimum: 1, type: "integer" },
  },
  required: ["$prototype"],
  type: "object",
} as const;
