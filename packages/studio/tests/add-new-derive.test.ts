/**
 * Add new's derivation and refusal, `src/create/add-new.ts` — pure, so every kind is a table.
 *
 * The generated documents are held to the real schemas: a page, a template, a component and a
 * collection's own page each validate as a Jx document, and a collection's `project.json` entry
 * validates as project configuration. "What the dialog says is what it writes" is only worth
 * something if what it writes is a document the build will take.
 */
import { describe, expect, test } from "bun:test";
import {
  collectionPageBody,
  creationProblem,
  CREATION_KINDS,
  defaultTemplateChoice,
  deriveCreation,
  absentByParent,
  byDepth,
  directoriesToList,
  entryBody,
  itemNoun,
  KIND_INFO,
  layoutValueFor,
  presetSchema,
  schemaPresets,
  START_ARTICLE,
  START_BLANK,
  START_COPY,
  START_SELECTION,
  templateForLocale,
  urlSegments,
} from "../src/create/add-new";
import { installMockPlatform, resetStudioState } from "./harness";
import { isJsonObject } from "@jxsuite/schema/guards";
import { validateDocOrNull, validateProjectConfig } from "../src/services/jx-validate";
import { SAFE_CONTENT_TYPE_NAME } from "@jxsuite/schema/asset-paths";
import type { CreationContext, TakenLookup } from "../src/create/add-new";

const CTX: CreationContext = {
  article: { ext: ".md", name: "Markdown" },
  collections: [
    {
      dir: "content/posts",
      ext: ".md",
      formatName: "Markdown",
      name: "posts",
      schema: { properties: { title: { type: "string" } }, required: ["title"] },
    },
    { dir: "content/{locale}/news", ext: ".json", formatName: null, name: "news", schema: null },
  ],
  componentDocs: new Map([
    ["site-card", { children: [{ tagName: "slot" }], tagName: "site-card", $id: "x" }],
  ]),
  componentTags: ["site-card"],
  contentFormat: { ext: ".md", name: "Markdown" },
  declaredContent: ["posts", "news", "catalog"],
  defaultLayout: "./layouts/base.json",
  hasSelection: false,
  layouts: [
    { name: "Base", ref: "./layouts/base.json" },
    { name: "Post", ref: "./layouts/post.json" },
  ],
};

const NOTHING_TAKEN: TakenLookup = () => new Set();

describe("kinds", () => {
  test("six kinds, each with the board's copy", () => {
    expect([...CREATION_KINDS]).toEqual([
      "page",
      "collection",
      "template",
      "component",
      "media",
      "entry",
    ]);
    expect(KIND_INFO.page.cta).toBe("Create page");
    expect(KIND_INFO.media.cta).toBe("Upload");
  });
});

describe("pages", () => {
  test("a name derives a slugged page at its route, on the default template", () => {
    const page = deriveCreation("page", "Our Pricing", {}, CTX);
    expect(page.path).toBe("pages/our-pricing.jxn");
    expect(page.route).toBe("/our-pricing");
    expect(page.saved).toBe("Saved as pages/our-pricing.jxn · opens at /our-pricing");
    // The default template is the default, so the page says nothing and keeps following it.
    expect(page.content.doc.$layout).toBeUndefined();
    expect(page.content.doc).toMatchObject({ tagName: "main", title: "Our Pricing" });
  });

  test("another template is written; Blank opts out of the default", () => {
    expect(
      deriveCreation("page", "A", { startFrom: "./layouts/post.json" }, CTX).content.doc.$layout,
    ).toBe("./layouts/post.json");
    expect(deriveCreation("page", "A", { startFrom: START_BLANK }, CTX).content.doc.$layout).toBe(
      false,
    );
    expect(
      deriveCreation("page", "A", { startFrom: START_BLANK }, { ...CTX, defaultLayout: null })
        .content.doc.$layout,
    ).toBeUndefined();
  });

  test("an Article is Markdown, written by the format with a title in its frontmatter", () => {
    const article = deriveCreation("page", "Field Notes", { startFrom: START_ARTICLE }, CTX);
    expect(article.path).toBe("pages/field-notes.md");
    expect(article.content).toEqual({
      doc: { children: [{ tagName: "h1", textContent: "Field Notes" }], title: "Field Notes" },
      format: "Markdown",
      frontmatter: true,
    });
    // A project with no prose format has no Article: the choice falls back to a Jx Notation page.
    expect(
      deriveCreation("page", "X", { startFrom: START_ARTICLE }, { ...CTX, article: null }).ext,
    ).toBe(".jxn");
  });

  test("an edited URL places the file, and / is the index", () => {
    const nested = deriveCreation("page", "Pricing", { url: "/Docs/Getting Started" }, CTX);
    expect(nested.path).toBe("pages/docs/getting-started.jxn");
    expect(nested.route).toBe("/docs/getting-started");
    expect(deriveCreation("page", "Home", { url: "/" }, CTX).path).toBe("pages/index.jxn");
    expect(urlSegments("//a//b c/")).toEqual(["a", "b-c"]);
  });

  test("a blank name derives nothing to save", () => {
    const blank = deriveCreation("page", "  ", {}, CTX);
    expect(blank.fileName).toBe("");
    expect(blank.saved).toBe("");
    expect(creationProblem(blank, "  ", {}, CTX, NOTHING_TAKEN)).toBe("Enter a name.");
    expect(creationProblem(blank, "!!", {}, CTX, NOTHING_TAKEN)).toBe(
      "Enter at least one letter or number.",
    );
  });

  test("a URL that steps out or has no leading slash is refused", () => {
    const options = { url: "/../x" };
    const page = deriveCreation("page", "X", options, CTX);
    expect(creationProblem(page, "X", options, CTX, NOTHING_TAKEN)).toBe(
      "A URL cannot step outside the site.",
    );
    const relative = { url: "pricing" };
    expect(
      creationProblem(
        deriveCreation("page", "X", relative, CTX),
        "X",
        relative,
        CTX,
        NOTHING_TAKEN,
      ),
    ).toBe("A URL starts with a slash, such as /pricing.");
  });

  test("a collision is New File's refusal, case-insensitively", () => {
    const page = deriveCreation("page", "About", {}, CTX);
    const taken: TakenLookup = (dir) => (dir === "pages" ? new Set(["about.json"]) : new Set());
    expect(creationProblem(page, "About", {}, CTX, taken)).toBe(
      "pages/about.json already opens at /about.",
    );
    // A directory not listed yet is not judged free or taken.
    expect(
      creationProblem(page, "About", {}, CTX, (dir) => new Map<string, Set<string>>().get(dir)),
    ).toBe("");
  });
});

describe("templates", () => {
  test("always Jx Notation, one slot, wrapped in a layout or in nothing", () => {
    const plain = deriveCreation("template", "Landing", {}, CTX);
    expect(plain.path).toBe("layouts/landing.jxn");
    expect(plain.saved).toBe("Saved as layouts/landing.jxn with one slot.");
    expect(plain.content.doc).toEqual({
      children: [{ children: [{ tagName: "slot" }], tagName: "main" }],
      tagName: "div",
    });
    const wrapped = deriveCreation(
      "template",
      "Landing",
      { startFrom: "./layouts/base.json" },
      CTX,
    );
    expect(wrapped.content.doc.$layout).toBe("./layouts/base.json");
    expect(
      deriveCreation("template", "L", { startFrom: START_BLANK }, CTX).content.doc.$layout,
    ).toBeUndefined();
  });
});

describe("the other native spelling", () => {
  test("a template or component whose name the other spelling already holds is refused", () => {
    const template = deriveCreation("template", "Base", {}, CTX);
    const layouts: TakenLookup = (dir) => (dir === "layouts" ? new Set(["base.json"]) : new Set());
    expect(creationProblem(template, "Base", {}, CTX, layouts)).toBe(
      "layouts/base.json already exists.",
    );
    const component = deriveCreation("component", "Promo card", {}, CTX);
    const components: TakenLookup = (dir) =>
      dir === "components" ? new Set(["Promo-Card.JSON"]) : new Set();
    expect(creationProblem(component, "Promo card", {}, CTX, components)).toBe(
      "components/promo-card.json already exists.",
    );
    expect(creationProblem(template, "Base", {}, CTX, () => new Set())).toBe("");
  });
});

describe("components", () => {
  test("the tag derives from the name, with site- when it has no hyphen", () => {
    const card = deriveCreation("component", "Pricing table", {}, CTX);
    expect(card.tag).toBe("pricing-table");
    expect(card.path).toBe("components/pricing-table.jxn");
    expect(card.saved).toBe("Saved as components/pricing-table.jxn with tag <pricing-table>.");
    expect(card.content.doc).toEqual({ children: [], tagName: "pricing-table" });
    expect(deriveCreation("component", "Hero", {}, CTX).tag).toBe("site-hero");
  });

  test("a copy carries the source's body under the new tag, without its $id", () => {
    const copy = deriveCreation(
      "component",
      "Card two",
      { copyOf: "site-card", startFrom: START_COPY },
      CTX,
    );
    expect(copy.content.doc).toEqual({ children: [{ tagName: "slot" }], tagName: "card-two" });
  });

  test("refuses a taken tag, a selection that is not there, and a copy of nothing", () => {
    const taken = deriveCreation("component", "site card", {}, CTX);
    expect(creationProblem(taken, "site card", {}, CTX, NOTHING_TAKEN)).toBe(
      "A component named <site-card> already exists.",
    );
    const selection = { startFrom: START_SELECTION };
    expect(
      creationProblem(
        deriveCreation("component", "Hero", selection, CTX),
        "Hero",
        selection,
        CTX,
        NOTHING_TAKEN,
      ),
    ).toBe("Select an element on the canvas to make a component from it.");
    const copy = { copyOf: "nope-x", startFrom: START_COPY };
    expect(
      creationProblem(
        deriveCreation("component", "Hero", copy, CTX),
        "Hero",
        copy,
        CTX,
        NOTHING_TAKEN,
      ),
    ).toBe("Choose the component to copy.");
    const reserved = deriveCreation("component", "font face", {}, CTX);
    expect(creationProblem(reserved, "font face", {}, CTX, NOTHING_TAKEN)).toBe(
      "<font-face> is reserved by HTML.",
    );
  });
});

describe("collections", () => {
  test("a project.json entry, a first entry and the starter-shaped own page", () => {
    const recipes = deriveCreation("collection", "Recipes", {}, CTX);
    expect(recipes.config).toEqual({
      entry: {
        format: "Markdown",
        schema: {
          properties: { cover: { format: "image", type: "string" }, title: { type: "string" } },
          required: ["title"],
          type: "object",
        },
        source: "./content/recipes",
      },
      name: "recipes",
    });
    expect(recipes.path).toBe("content/recipes/first-recipe.md");
    expect(recipes.content).toEqual({
      doc: { children: [], title: "First recipe" },
      format: "Markdown",
      frontmatter: true,
    });
    expect(recipes.route).toBe("/recipes/:slug");
    expect(recipes.extraWrites.map((write) => write.path)).toEqual(["pages/recipes/[slug].jxn"]);
    expect(recipes.saved).toBe(
      "Adds a “recipes” collection to project.json, a content/recipes/ folder with a first entry, " +
        "and pages/recipes/[slug].jxn at /recipes/:slug.",
    );
  });

  test("binds an existing collection's own heading and picture fields", () => {
    const schema = {
      properties: { name: { type: "string" }, "menu-photo": { format: "image", type: "string" } },
      type: "object" as const,
    };
    const fields = schemaPresets(schema, false);
    expect(fields).toEqual(["title", "image"]);
    const page = collectionPageBody("menu", fields, undefined, { contentFormat: null }, schema);
    expect(page.title).toBe("${state.entry.data.name}");
    expect(page.children).toEqual([
      { tagName: "h1", textContent: "${state.entry.data.name}" },
      {
        attributes: {
          alt: "${state.entry.data.name}",
          loading: "lazy",
          src: '${state.entry.data["menu-photo"]}',
        },
        tagName: "img",
      },
    ]);
  });

  test("the own page is the blog starter's shape: $paths, a ContentEntry, the template, a bound body", () => {
    const page = collectionPageBody(
      "recipes",
      ["title", "image", "richText"],
      "./layouts/post.json",
      CTX,
    );
    expect(page.$paths).toEqual({ contentType: "recipes", field: "id", param: "slug" });
    expect(page.$layout).toBe("./layouts/post.json");
    expect(page.state).toEqual({
      entry: {
        $prototype: "ContentEntry",
        contentType: "recipes",
        field: "id",
        id: { $ref: "#/$params/slug" },
      },
    });
    expect(page.children).toEqual([
      { tagName: "h1", textContent: "${state.entry.data.title}" },
      {
        attributes: {
          alt: "${state.entry.data.title}",
          loading: "lazy",
          src: "${state.entry.data.cover}",
        },
        tagName: "img",
      },
      { children: "${state.entry.$children}", tagName: "div" },
    ]);
    // No title field: the page is called by its item, and an image has no alt to bind.
    const bare = collectionPageBody("recipes", ["image"], undefined, { contentFormat: null });
    expect(bare.title).toBe("recipe");
    expect(bare.$layout).toBeUndefined();
    expect(bare.children).toEqual([
      {
        attributes: { alt: "", loading: "lazy", src: "${state.entry.data.cover}" },
        tagName: "img",
      },
    ]);
  });

  test("a picture is bound through an image object, and a list of pictures is passed over", () => {
    const page = collectionPageBody("menu", ["image"], undefined, CTX, {
      properties: {
        gallery: { items: { format: "image", type: "string" }, type: "array" },
        photo: { properties: { src: { type: "string" } }, type: "object" },
      },
    });
    expect(JSON.stringify(page.children)).toContain("${state.entry.data.photo.src}");
  });

  test("own page off writes no page; a JSON project writes JSON entries", () => {
    const off = deriveCreation("collection", "Team", { ownPage: false }, CTX);
    expect(off.extraWrites).toEqual([]);
    expect(off.route).toBeUndefined();
    const json = deriveCreation(
      "collection",
      "Team",
      { fields: ["title", "date"] },
      { ...CTX, contentFormat: null },
    );
    expect(json.path).toBe("content/team/first-team.json");
    expect(json.config?.entry.format).toBe("json");
    expect(json.content).toEqual({ doc: { title: "First team" }, format: null });
  });

  test("refuses a declared name and an existing folder", () => {
    const posts = deriveCreation("collection", "Posts", {}, CTX);
    expect(creationProblem(posts, "Posts", {}, CTX, NOTHING_TAKEN)).toBe(
      "A collection named “posts” already exists.",
    );
    const fresh = deriveCreation("collection", "Recipes", {}, CTX);
    const taken: TakenLookup = (dir) => (dir === "content" ? new Set(["recipes"]) : new Set());
    expect(creationProblem(fresh, "Recipes", {}, CTX, taken)).toBe(
      "content/recipes/ already exists.",
    );
    const pageTaken: TakenLookup = (dir) =>
      dir === "pages/recipes" ? new Set(["[slug].json"]) : new Set();
    // The older spelling opens at the same route, so it refuses the new one too.
    expect(creationProblem(fresh, "Recipes", {}, CTX, pageTaken)).toBe(
      "pages/recipes/[slug].json already exists.",
    );
    const sameTaken: TakenLookup = (dir) =>
      dir === "pages/recipes" ? new Set(["[slug].jxn"]) : new Set();
    expect(creationProblem(fresh, "Recipes", {}, CTX, sameTaken)).toBe(
      "[slug].jxn already exists in pages/recipes/.",
    );
    expect(directoriesToList(fresh)).toEqual(["content", "pages/recipes"]);
  });

  test("presets add up to a schema; Title is required only when chosen", () => {
    expect(presetSchema(["date", "tags", "number", "link"])).toEqual({
      properties: {
        date: { format: "date", type: "string" },
        link: { format: "uri", type: "string" },
        number: { type: "number" },
        tags: { items: { type: "string" }, type: "array" },
      },
      type: "object",
    });
  });
});

describe("entries", () => {
  test("a seeded entry in the collection's root, titled with the name", () => {
    const entry = deriveCreation("entry", "Hello World", { collection: "posts" }, CTX);
    expect(entry.path).toBe("content/posts/hello-world.md");
    expect(entry.saved).toBe("Saved as content/posts/hello-world.md in posts.");
    expect(entry.content).toEqual({
      doc: { children: [], title: "Hello World" },
      format: "Markdown",
      frontmatter: true,
    });
  });

  test("refuses no collection, and a localized one with no language", () => {
    const none = deriveCreation("entry", "X", {}, CTX);
    expect(none.fileName).toBe("");
    expect(creationProblem(none, "X", {}, CTX, NOTHING_TAKEN)).toBe(
      "Choose the collection this entry belongs to.",
    );
    const options = { collection: "news" };
    const placeless = deriveCreation("entry", "X", options, CTX);
    // No hint naming a `{locale}` directory nobody has: there is nowhere to put it yet.
    expect(placeless.fileName).toBe("");
    expect(placeless.saved).toBe("");
    expect(creationProblem(placeless, "X", options, CTX, NOTHING_TAKEN)).toBe(
      "Choose the language this news is written in.",
    );
  });

  test("entryBody seeds nothing it was not asked for, and JSON has no frontmatter", () => {
    expect(entryBody({ ext: ".json", formatName: null, schema: null }, "X")).toEqual({
      doc: {},
      format: null,
    });
    expect(entryBody({ ext: ".md", formatName: "Markdown", schema: null })).toEqual({
      doc: { children: [] },
      format: "Markdown",
      frontmatter: false,
    });
  });
});

describe("media, for a project that sends its uploads to a store", () => {
  test("names the store", () => {
    const unused = () => Promise.reject(new Error("not asked"));
    installMockPlatform({
      mediaStoreFiles: {
        describe: unused,
        move: unused,
        read: unused,
        remove: unused,
        write: unused,
      },
    });
    resetStudioState({ projectConfig: { name: "Demo", storage: { photos: { uploads: true } } } });
    const creation = deriveCreation("media", "", {}, CTX);
    expect(creation.dir).toBe("storage/photos");
    expect(creation.saved).toBe("Saved in the store “photos”. No folder to choose.");
    resetStudioState();
  });
});

describe("media", () => {
  test("names no file and says where uploads go; refuses until files are chosen", () => {
    const empty = deriveCreation("media", "", {}, CTX);
    expect(empty.path).toBe("public/media");
    expect(empty.saved).toBe("Saved in public/media/. No folder to choose.");
    expect(creationProblem(empty, "", {}, CTX, NOTHING_TAKEN)).toBe(
      "Drop files here, or browse for them.",
    );
    expect(deriveCreation("media", "", { files: 1 }, CTX).saved).toBe(
      "1 file will be saved in public/media/.",
    );
    const two = deriveCreation("media", "", { files: 2 }, CTX);
    expect(two.saved).toBe("2 files will be saved in public/media/.");
    expect(creationProblem(two, "", { files: 2 }, CTX, NOTHING_TAKEN)).toBe("");
    expect(directoriesToList(two)).toEqual([]);
  });
});

describe("small derivations", () => {
  test("item nouns and the default template", () => {
    expect([itemNoun("recipes"), itemNoun("stories"), itemNoun("news"), itemNoun("glass")]).toEqual(
      ["recipe", "story", "news", "glass"],
    );
    expect(defaultTemplateChoice(CTX)).toBe("./layouts/base.json");
    expect(defaultTemplateChoice({ ...CTX, defaultLayout: null })).toBe("./layouts/base.json");
    expect(defaultTemplateChoice({ ...CTX, defaultLayout: null, layouts: [] })).toBe(START_BLANK);
    expect(defaultTemplateChoice({ ...CTX, defaultLayout: "./layouts/gone.json" })).toBe(
      "./layouts/gone.json",
    );
    expect(layoutValueFor("layouts/base.json", CTX)).toBeUndefined();
    expect(layoutValueFor("", CTX)).toBe(false);
  });
});

describe("what is written validates", () => {
  test("pages, templates, components and a collection's page are Jx documents", async () => {
    const docs = [
      deriveCreation("page", "Pricing", { startFrom: "./layouts/post.json" }, CTX).content.doc,
      deriveCreation("page", "Pricing", { startFrom: START_BLANK }, CTX).content.doc,
      deriveCreation("template", "Landing", { startFrom: "./layouts/base.json" }, CTX).content.doc,
      deriveCreation("component", "Pricing table", {}, CTX).content.doc,
      deriveCreation("collection", "Recipes", {}, CTX).extraWrites[0]!.body.doc,
    ];
    for (const doc of docs) {
      expect(await validateDocOrNull(doc)).toEqual([]);
    }
  }, 30_000);

  test("a collection's entry is valid project configuration", async () => {
    const { config } = deriveCreation(
      "collection",
      "Recipes",
      { fields: ["title", "tags", "date"] },
      CTX,
    );
    expect(
      await validateProjectConfig({ content: { [config!.name]: config!.entry }, name: "Demo" }),
    ).toEqual([]);
  }, 30_000);
});

describe("schemaPresets", () => {
  test("an existing collection's schema amounts to the presets whose keys it declares", () => {
    const schema = {
      properties: { cover: { type: "string" }, date: { type: "string" }, title: {} },
    };
    expect(schemaPresets(schema, true)).toEqual(["title", "image", "richText", "date"]);
    expect(schemaPresets(schema, false)).toEqual(["title", "image", "date"]);
  });

  test("it is presetSchema's inverse, and a collection with no schema has only its body", () => {
    expect(schemaPresets(presetSchema(["title", "tags"]), false)).toEqual(["title", "tags"]);
    expect(schemaPresets(null, true)).toEqual(["richText"]);
  });
});

describe("languages (site-architecture.md §13)", () => {
  const I18N_CTX: CreationContext = {
    ...CTX,
    collections: [
      ...CTX.collections,
      {
        dir: "content/exhibitions/{locale}",
        ext: ".md",
        formatName: "Markdown",
        localeDirs: { "fr-CA": "content/exhibitions/fr-CA" },
        name: "exhibitions",
        schema: { properties: { title: { type: "string" } } },
      },
    ],
    i18n: { defaultLocale: "en", locales: ["en", "fr-CA", "ar"], routing: "prefix-except-default" },
  };

  test("an entry goes in the folder of the language it is written in", () => {
    const french = deriveCreation(
      "entry",
      "Night Tide",
      { collection: "exhibitions", locale: "fr-CA" },
      I18N_CTX,
    );
    // The folder as it is spelled on disk, not a second lowercase one beside it.
    expect(french.path).toBe("content/exhibitions/fr-CA/night-tide.md");
    expect(french.saved).toBe("Saved as content/exhibitions/fr-CA/night-tide.md in exhibitions.");
    const options = { collection: "exhibitions", locale: "ar" };
    const arabic = deriveCreation("entry", "Night Tide", options, I18N_CTX);
    // A language with no folder yet gets the lowercase spelling Studio writes everywhere else.
    expect(arabic.path).toBe("content/exhibitions/ar/night-tide.md");
    expect(creationProblem(arabic, "Night Tide", options, I18N_CTX, NOTHING_TAKEN)).toBe("");
    // A tag the project does not declare is no language at all.
    const german = { collection: "exhibitions", locale: "de" };
    expect(deriveCreation("entry", "X", german, I18N_CTX).fileName).toBe("");
    // A collection that is not localized ignores the language: it is served in every one.
    const post = deriveCreation("entry", "Hi", { collection: "posts", locale: "ar" }, I18N_CTX);
    expect(post.path).toBe("content/posts/hi.md");
  });

  test("a page in another language is saved in its tree and opens under its prefix", () => {
    const page = deriveCreation("page", "Opening Hours", { locale: "fr-CA" }, I18N_CTX);
    expect(page.path).toBe("pages/fr-ca/opening-hours.jxn");
    expect(page.dir).toBe("pages/fr-ca");
    expect(page.route).toBe("/fr-ca/opening-hours");
    expect(page.saved).toBe(
      "Saved as pages/fr-ca/opening-hours.jxn · opens at /fr-ca/opening-hours",
    );
    // The default language owns the unprefixed URL space.
    expect(deriveCreation("page", "Opening Hours", { locale: "en" }, I18N_CTX).path).toBe(
      "pages/opening-hours.jxn",
    );
    // An edited URL is moved into the language's tree too.
    const nested = deriveCreation("page", "X", { locale: "ar", url: "/visit/hours" }, I18N_CTX);
    expect(nested.path).toBe("pages/ar/visit/hours.jxn");
    expect(directoriesToList(nested)).toContain("pages/ar/visit");
    // Without a name there is nothing to move.
    expect(deriveCreation("page", "", { locale: "ar" }, I18N_CTX).dir).toBe("pages");
  });

  test("a collection keeps one folder per language, its first entry in the default one", () => {
    const events = deriveCreation("collection", "Events", {}, I18N_CTX);
    expect(events.config?.entry.source).toBe("./content/events/{locale}");
    expect(events.path).toBe("content/events/en/first-event.md");
    // A template page in every language, the default language's first (it names the route).
    expect(events.extraWrites.map((write) => write.path)).toEqual([
      "pages/events/[slug].jxn",
      "pages/fr-ca/events/[slug].jxn",
      "pages/ar/events/[slug].jxn",
    ]);
    expect(events.route).toBe("/events/:slug");
    expect(events.saved).toContain("one folder per language under content/events/");
    expect(events.saved).toContain("a page in each language");
    const flat = deriveCreation("collection", "Events", { localized: false }, I18N_CTX);
    expect(flat.config?.entry.source).toBe("./content/events");
    expect(flat.path).toBe("content/events/first-event.md");
    // A project with no languages has nothing to localize over.
    expect(
      deriveCreation("collection", "Events", { localized: true }, CTX).config?.entry.source,
    ).toBe("./content/events");
  });

  test("each language's template page is framed in that language's own layout", () => {
    const framed: CreationContext = {
      ...I18N_CTX,
      layouts: [
        { name: "Base", ref: "./layouts/base.json" },
        { name: "Fr ca", ref: "./layouts/fr-ca.json" },
        { name: "Ar", ref: "./layouts/ar/site.json" },
      ],
    };
    const layouts = deriveCreation("collection", "Events", {}, framed).extraWrites.map(
      (write) => isJsonObject(write.body.doc) && write.body.doc["$layout"],
    );
    // The default's page names no $layout: it is drawn in the project's default, as every page is.
    expect(layouts).toEqual([undefined, "./layouts/fr-ca.json", "./layouts/ar/site.json"]);
    // A template chosen other than the default is every language's.
    const chosen = deriveCreation(
      "collection",
      "Events",
      { pageTemplate: "./layouts/fr-ca.json" },
      framed,
    ).extraWrites.map((write) => isJsonObject(write.body.doc) && write.body.doc["$layout"]);
    expect(new Set(chosen)).toEqual(new Set(["./layouts/fr-ca.json"]));
    // A page is started in its language's frame; a language with none, in the default.
    expect(templateForLocale(framed, "fr-CA")).toBe("./layouts/fr-ca.json");
    expect(templateForLocale(framed, "ar")).toBe("./layouts/ar/site.json");
    expect(templateForLocale(framed, "en")).toBe("./layouts/base.json");
    expect(templateForLocale(framed, "")).toBe("./layouts/base.json");
    // A language's frame written in Jx Notation is found by the same name.
    const notation = {
      ...framed,
      layouts: [
        { name: "Base", ref: "./layouts/base.jxn" },
        { name: "Fr Ca", ref: "./layouts/fr-ca.jxn" },
      ],
    };
    expect(templateForLocale(notation, "fr-CA")).toBe("./layouts/fr-ca.jxn");
  });

  test("prefix-always puts even the default language's page under its prefix", () => {
    const always: CreationContext = {
      ...I18N_CTX,
      i18n: { defaultLocale: "en", locales: ["en", "ar"], routing: "prefix-always" },
    };
    expect(deriveCreation("page", "Hours", { locale: "en" }, always).route).toBe("/en/hours");
    const events = deriveCreation("collection", "Events", {}, always);
    expect(events.extraWrites[0]?.path).toBe("pages/en/events/[slug].jxn");
  });
});

/* Typing a page's name probed the folder its index would live in once per keystroke
   (`pages/pri`, `pages/pric`, …), and every one of those folders was missing: a failed request per
   key. A folder the parent's listing does not name is known to be absent without asking. */
describe("which directories need asking about", () => {
  test("byDepth lists the shallowest first, so a parent is listed before its children", () => {
    expect(byDepth(["pages/a/b", ".", "pages", "layouts", "pages/a"])).toEqual([
      ["."],
      ["pages", "layouts"],
      ["pages/a"],
      ["pages/a/b"],
    ]);
    expect(byDepth([])).toEqual([]);
  });

  test("absentByParent answers only from a listed parent, and only for a name it lacks", () => {
    const taken = new Map([
      [".", new Set(["pages"])],
      ["pages", new Set(["about.json", "blog"])],
    ]);
    expect(absentByParent(".", taken)).toBe(false);
    expect(absentByParent("pages", taken)).toBe(false);
    expect(absentByParent("layouts", taken)).toBe(true);
    expect(absentByParent("pages/pricing-plans", taken)).toBe(true);
    // A name in the listing may be a folder: it is listed as usual.
    expect(absentByParent("pages/Blog", taken)).toBe(false);
    // A parent nobody has listed says nothing.
    expect(absentByParent("content/posts", taken)).toBe(false);
  });
});

describe("a project that defaults to JSON", () => {
  test("every native kind is written as .json, and unset stays .jxn", () => {
    resetStudioState({ projectConfig: { defaults: { format: "json" } } });
    expect(deriveCreation("page", "About", {}, CTX).path).toBe("pages/about.json");
    expect(deriveCreation("template", "Wide", {}, CTX).path).toBe("layouts/wide.json");
    expect(deriveCreation("component", "Fancy Card", {}, CTX).path).toBe(
      "components/fancy-card.json",
    );
    resetStudioState({ projectConfig: {} });
    expect(deriveCreation("page", "About", {}, CTX).path).toBe("pages/about.jxn");
  });
});

describe("names with accents, symbols and other scripts", () => {
  test("a page's accents fold and & reads as and", () => {
    const page = deriveCreation("page", "Café & Menu!", {}, CTX);
    expect(page.path).toBe("pages/cafe-and-menu.jxn");
    expect(page.route).toBe("/cafe-and-menu");
  });

  test("a typed URL is slugged the same way", () => {
    expect(urlSegments("/Élan Vital/Crème brûlée")).toEqual(["elan-vital", "creme-brulee"]);
  });

  test("a name in another script keeps its own letters", () => {
    expect(deriveCreation("page", "Меню 2", {}, CTX).path).toBe("pages/меню-2.jxn");
    expect(deriveCreation("template", "記事", {}, CTX).path).toBe("layouts/記事.jxn");
  });

  test("a collection's name is URL-safe, which its asset mount needs", () => {
    const streets = deriveCreation("collection", "Straße Café", {}, CTX);
    expect(streets.config?.name).toBe("strasse-cafe");
    expect(SAFE_CONTENT_TYPE_NAME.test(streets.config!.name)).toBe(true);
    for (const name of ["Новости", "東京"]) {
      const none = deriveCreation("collection", name, {}, CTX);
      expect(none.fileName).toBe("");
      expect(creationProblem(none, name, {}, CTX, NOTHING_TAKEN)).toBe(
        "A collection name is written in Latin letters: use at least one, or a number.",
      );
    }
  });

  test("a name of emoji alone is refused, never written as an invisible file name", () => {
    const page = deriveCreation("page", "❤️", {}, CTX);
    expect(page.fileName).toBe("");
    expect(creationProblem(page, "❤️", {}, CTX, NOTHING_TAKEN)).toBe(
      "Enter at least one letter or number.",
    );
    expect(deriveCreation("page", "❤️ Love", {}, CTX).path).toBe("pages/love.jxn");
  });

  test("a component's tag is Latin, the only letters the document schema takes", () => {
    expect(deriveCreation("component", "Café card", {}, CTX).tag).toBe("cafe-card");
    expect(deriveCreation("component", "Smørrebrød", {}, CTX).tag).toBe("site-smorrebrod");
    const none = deriveCreation("component", "カード", {}, CTX);
    expect(none.fileName).toBe("");
    expect(creationProblem(none, "カード", {}, CTX, NOTHING_TAKEN)).toBe(
      "A tag name is written in Latin letters: use at least one, or a number.",
    );
  });
});
