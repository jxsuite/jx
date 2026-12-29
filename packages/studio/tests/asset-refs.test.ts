/**
 * Asset resolution for the canvas.
 *
 * The `"site"` block below is a CHARACTERISATION suite, carried over from `content-assets.test.ts`
 * unchanged in what it asserts: `"site"` is what desktop and `jx dev` have always done, so every
 * one of these answers must survive the rebuild byte for byte. It is expressed against
 * `resolveAssetRef` rather than against the document walk it used to run through, because the walk
 * is gone — a walk sees only LITERAL values, and the canvas now resolves every reference at render
 * time, bound ones included. The rules mirror `rewriteEntryRefs` in
 * extensions/parser/src/content-loader.ts, and the cases are written against the CONTRACT (relative
 * and inside the collection → mounted; everything else untouched) so a divergence shows up here.
 *
 * The `"repo"` block is the new space — a host that serves PROJECT PATHS because nothing answers a
 * site URL on its origin.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { resetStudioState, resetWorkspaceWithTab } from "./harness";
import { closeAllTabs } from "../src/workspace/workspace";
import {
  assetContextFor,
  contentMountFor,
  mountedRefFor,
  previewAssetSrc,
  previewAssetSrcFor,
  resolveAssetRef,
} from "../src/canvas/asset-refs";
import { withVersion } from "../src/canvas/asset-resolve";
import { beginListing, noteListing, resetAssetVersions } from "../src/files/asset-versions";
import { BUILD_LANES } from "@jxsuite/schema/asset-paths";
import type { AssetContext } from "../src/canvas/asset-refs";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import { POSTS } from "./shared-fixtures";

const MOUNT = { dir: "content/posts", urlPrefix: "/content/posts" };

/*
 * Version values arrive unchecked: the map is parsed from a listing and structured-cloned into the
 * canvas frame, and nothing validates its values on the way. These two present such values under
 * the types the resolvers declare, so a case can pin the runtime refusal.
 */

/** A version value as an unchecked map can hold it, under `withVersion`'s declared type. */
function uncheckedVersion(value: JsonValue | (() => void)): string {
  // SAFETY: withVersion re-checks with isString before it reads the value, which is what is tested.
  return value as string;
}

/** A version map as a listing can deliver it, under `AssetContext.versions`'s declared type. */
function uncheckedVersions(value: JsonObject): Readonly<Record<string, string>> {
  // SAFETY: ownVersion re-checks each own value with isString before it reads it as a version.
  return value as Readonly<Record<string, string>>;
}

/** The context the canvas builds for an entry in POSTS, in whichever space. */
function ctxFor(documentDir: string, over: Partial<AssetContext> = {}): AssetContext {
  return { documentDir, lanes: BUILD_LANES, mounts: [MOUNT], space: "site", ...over };
}

beforeEach(() => {
  // `assetContextFor` reads the open project's content sections, so seed them.
  resetStudioState({ projectConfig: { content: POSTS, name: "Demo" } });
  closeAllTabs();
});

// ─── Mounts ─────────────────────────────────────────────────────────────────

describe("contentMountFor", () => {
  test("maps an entry to its content type's mount", () => {
    expect(contentMountFor("content/posts/hello.md", POSTS)).toEqual(MOUNT);
    // A nested entry belongs to the same collection.
    expect(contentMountFor("content/posts/2026/hello.md", POSTS)).toEqual(MOUNT);
  });

  test("tolerates a ./-prefixed document path and a source without a trailing slash", () => {
    expect(
      contentMountFor("./content/posts/hello.md", { posts: { source: "content/posts" } }),
    ).toEqual(MOUNT);
  });

  test("a collection in an external store has no mount", () => {
    const stored = { posts: { source: "content/posts", store: { $ref: "#/storage/media" } } };
    expect(contentMountFor("content/posts/hello.md", stored)).toBeNull();
  });

  test("a document outside every collection has no mount", () => {
    expect(contentMountFor("pages/index.json", POSTS)).toBeNull();
    // The collection directory itself is not an entry in it.
    expect(contentMountFor("content/posts", POSTS)).toBeNull();
  });

  test("no document, or no content section, has no mount", () => {
    expect(contentMountFor(null, POSTS)).toBeNull();
    expect(contentMountFor("content/posts/hello.md", null)).toBeNull();
    expect(contentMountFor("content/posts/hello.md", {})).toBeNull();
  });

  test("a single-file source is not a collection directory", () => {
    expect(
      contentMountFor("content/posts.json/x.md", { posts: { source: "./content/posts.json" } }),
    ).toBeNull();
  });

  test("an out-of-project source never matches a project-relative entry path", () => {
    // Sites/jxsuite.com does exactly this (`content.docs.source = "../../docs"`); those entries are
    // Not reachable through the project-relative file tree, so there is nothing to map.
    expect(contentMountFor("docs/start/install.md", { docs: { source: "../../docs" } })).toBeNull();
  });

  test("a type name that is not URL-safe is skipped, matching the loader's warning path", () => {
    expect(
      contentMountFor("content/my posts/hello.md", {
        "my posts": { source: "./content/my posts" },
      }),
    ).toBeNull();
  });

  test("the most specific collection wins when two nest", () => {
    const nested = {
      all: { source: "./content" },
      posts: { source: "./content/posts" },
    };
    expect(contentMountFor("content/posts/hello.md", nested)?.urlPrefix).toBe("/content/posts");
    expect(contentMountFor("content/other/hello.md", nested)?.urlPrefix).toBe("/content/all");
  });
});

// ─── Ref mapping ─────────────────────────────────────────────────────────────

describe("mountedRefFor", () => {
  test("maps a relative ref inside the collection onto the mount", () => {
    expect(mountedRefFor("./images/hero.png", "content/posts", MOUNT)).toBe(
      "/content/posts/images/hero.png",
    );
    expect(mountedRefFor("images/hero.png", "content/posts", MOUNT)).toBe(
      "/content/posts/images/hero.png",
    );
  });

  test("preserves a query or hash suffix", () => {
    expect(mountedRefFor("./images/hero.png?v=2", "content/posts", MOUNT)).toBe(
      "/content/posts/images/hero.png?v=2",
    );
    expect(mountedRefFor("./doc.pdf#page=3", "content/posts", MOUNT)).toBe(
      "/content/posts/doc.pdf#page=3",
    );
  });

  test("percent-encodes segments so the URL survives an HTML attribute", () => {
    expect(mountedRefFor("./images/my photo.png", "content/posts", MOUNT)).toBe(
      "/content/posts/images/my%20photo.png",
    );
  });

  test("leaves alone anything that already has a meaning", () => {
    for (const value of [
      "",
      "/logo.png", // Project-root absolute — public/, not collection media.
      "#anchor",
      "https://cdn.example.com/a.png",
      "data:image/png;base64,AAAA",
      "${state.hero}", // A bound template, not a path.
      "./images/${name}.png",
    ]) {
      expect(mountedRefFor(value, "content/posts", MOUNT)).toBeNull();
    }
  });

  test("a ref that escapes the collection is not the mount's to publish", () => {
    expect(mountedRefFor("../../public/logo.png", "content/posts", MOUNT)).toBeNull();
    expect(mountedRefFor("../../../outside.png", "content/posts", MOUNT)).toBeNull();
  });

  test("undecodable input is left as authored rather than throwing", () => {
    expect(mountedRefFor("./%E0%A4%A.png", "content/posts", MOUNT)).toBeNull();
  });
});

// ─── Document rewrite ────────────────────────────────────────────────────────

// ─── Parent-realm previews ───────────────────────────────────────────────────

describe("previewAssetSrc", () => {
  test("maps a content-relative value against the active entry", () => {
    resetStudioState({ projectConfig: { content: POSTS, name: "Demo" } });
    resetWorkspaceWithTab(undefined, { documentPath: "content/posts/hello.md" });
    expect(previewAssetSrc("./images/hero.png")).toBe("/content/posts/images/hero.png");
  });

  test("passes through when the active document is not a content entry", () => {
    resetStudioState({ projectConfig: { content: POSTS, name: "Demo" } });
    resetWorkspaceWithTab(undefined, { documentPath: "pages/index.json" });
    expect(previewAssetSrc("./images/hero.png")).toBe("./images/hero.png");
  });

  test("previewAssetSrcFor resolves against the document it names, not the focused one", () => {
    resetStudioState({ projectConfig: { content: POSTS, name: "Demo" } });
    resetWorkspaceWithTab(undefined, { documentPath: "pages/index.json" });
    expect(previewAssetSrcFor("./images/hero.png", "content/posts/hello.md")).toBe(
      "/content/posts/images/hero.png",
    );
    expect(previewAssetSrcFor("", "project.json")).toBe("");
  });

  test("passes through an already-absolute value and an empty one", () => {
    resetStudioState({ projectConfig: { content: POSTS, name: "Demo" } });
    resetWorkspaceWithTab(undefined, { documentPath: "content/posts/hello.md" });
    expect(previewAssetSrc("/logo.png")).toBe("/logo.png");
    expect(previewAssetSrc("https://cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
    expect(previewAssetSrc("")).toBe("");
  });

  test("a repo-space value carries the version a listing vouched for", async () => {
    const { installMockPlatform } = await import("./harness");
    /* SAFETY: the harness registers happy-dom's GlobalRegistrator, which copies the window's members
       onto globalThis, `happyDOM` (the DetachedWindowAPI that owns setURL) among them. */
    const { happyDOM } = globalThis as typeof globalThis & {
      happyDOM?: { setURL: (u: string) => void };
    };
    happyDOM?.setURL("https://studio.example.com/");
    installMockPlatform({
      assetSpace: "repo",
      canvasUrl: "https://studio.example.com/canvas.html",
      documentBaseUrl: "https://studio.example.com/p/o/r/main/raw/",
    });
    resetWorkspaceWithTab(undefined, { documentPath: "content/posts/hello.md" });
    resetAssetVersions();
    noteListing(
      [
        {
          name: "hero.png",
          path: "content/posts/images/hero.png",
          type: "file",
          version: "abc123",
        },
      ],
      beginListing(),
    );
    try {
      expect(previewAssetSrc("./images/hero.png")).toBe(
        "https://studio.example.com/p/o/r/main/raw/content/posts/images/hero.png?v=abc123",
      );
    } finally {
      resetAssetVersions();
      // Back to a host that declares nothing, which is what every other case here assumes.
      installMockPlatform();
    }
  });

  test("passes through with no tab open", () => {
    resetStudioState({ projectConfig: { content: POSTS, name: "Demo" } });
    expect(previewAssetSrc("./images/hero.png")).toBe("./images/hero.png");
  });
});

describe("withVersion", () => {
  test("no version leaves the URL exactly as given", () => {
    const versions: Record<string, string> = {};
    expect(withVersion("https://h/raw/a.png?x=1#f", versions["a.png"])).toBe(
      "https://h/raw/a.png?x=1#f",
    );
    expect(withVersion("https://h/raw/a.png", "")).toBe("https://h/raw/a.png");
  });

  test("adds a query where there was none", () => {
    expect(withVersion("https://h/raw/a.png", "abc")).toBe("https://h/raw/a.png?v=abc");
  });

  test("merges into an existing query", () => {
    expect(withVersion("https://h/raw/a.png?w=100&h=50", "abc")).toBe(
      "https://h/raw/a.png?w=100&h=50&v=abc",
    );
  });

  test("goes before the fragment, with or without a query", () => {
    expect(withVersion("https://h/raw/a.pdf#page=3", "abc")).toBe(
      "https://h/raw/a.pdf?v=abc#page=3",
    );
    expect(withVersion("https://h/raw/a.pdf?x=1#page=3", "abc")).toBe(
      "https://h/raw/a.pdf?x=1&v=abc#page=3",
    );
    // A `?` inside the fragment is the fragment's, not a query.
    expect(withVersion("https://h/raw/a.svg#icon?x", "abc")).toBe(
      "https://h/raw/a.svg?v=abc#icon?x",
    );
  });

  test("replaces a v the URL already carried, and tidies an empty query", () => {
    expect(withVersion("https://h/raw/a.png?v=2&w=1", "abc")).toBe("https://h/raw/a.png?w=1&v=abc");
    expect(withVersion("https://h/raw/a.png?v&w=1", "abc")).toBe("https://h/raw/a.png?w=1&v=abc");
    expect(withVersion("https://h/raw/a.png?", "abc")).toBe("https://h/raw/a.png?v=abc");
    // `vv=` is a different parameter.
    expect(withVersion("https://h/raw/a.png?vv=1", "abc")).toBe("https://h/raw/a.png?vv=1&v=abc");
  });

  /* The host reads `v` through `URLSearchParams`, which decodes keys and returns the FIRST match,
     so an authored key that DECODES to `v` would win over Studio's. */
  test("replaces a percent-encoded v too, the way the host decodes it", () => {
    const url = withVersion("https://h/raw/a.png?%76=bad&w=1&%2576=kept", "good");
    expect(url).toBe("https://h/raw/a.png?w=1&%2576=kept&v=good");
    expect(new URL(url).searchParams.get("v")).toBe("good");
    // A malformed escape is no `v`, and survives untouched.
    expect(withVersion("https://h/raw/a.png?%7=1", "abc")).toBe("https://h/raw/a.png?%7=1&v=abc");
  });

  /* Unversioned URLs keep working exactly as before versions existed — an authored cache-buster
     included. A host answers a `v` immutably only when it is the file's CURRENT version, so an
     authored one naming anything else gets the ordinary revalidating response. */
  test("with no version, the URL comes back exactly, an authored v included", () => {
    const oldBlob = "c".repeat(40);
    const none = new Map<string, string>().get("a.png");
    expect(withVersion(`https://h/raw/a.png?v=${oldBlob}`, none)).toBe(
      `https://h/raw/a.png?v=${oldBlob}`,
    );
    expect(withVersion("https://h/raw/a.png?w=1&%76=2#f", none)).toBe(
      "https://h/raw/a.png?w=1&%76=2#f",
    );
    expect(withVersion("https://h/raw/a.png?w=1&&x#f", none)).toBe("https://h/raw/a.png?w=1&&x#f");
  });

  test("a version that is not a non-empty string is no version", () => {
    expect(
      withVersion(
        "https://h/raw/a.png",
        uncheckedVersion(() => {}),
      ),
    ).toBe("https://h/raw/a.png");
    expect(withVersion("https://h/raw/a.png", uncheckedVersion({}))).toBe("https://h/raw/a.png");
  });

  test("encodes the opaque version", () => {
    expect(withVersion("/raw/a.png", "a b&c")).toBe("/raw/a.png?v=a%20b%26c");
  });
});

// ─── The resolver itself ─────────────────────────────────────────────────────

/**
 * `resolveAssetRef` is the whole of the resolution — the walk above and the runtime hook the canvas
 * installs both call this and nothing else. Testing it directly is what keeps the two honest: a
 * bound `{"$ref": …}` src never reaches the walk, so the walk's tests can only ever cover half of
 * what the canvas does.
 */
describe("resolveAssetRef", () => {
  test("no context resolves nothing at all", () => {
    expect(resolveAssetRef("./images/hero.png", null)).toBeNull();
  });

  test("an empty reference resolves to nothing", () => {
    expect(resolveAssetRef("", ctxFor("content/posts"))).toBeNull();
  });

  describe("site space — the origin already answers site URLs", () => {
    test("a content-relative ref takes its collection's mount", () => {
      expect(resolveAssetRef("./images/hero.png", ctxFor("content/posts"))).toBe(
        "/content/posts/images/hero.png",
      );
    });

    /* The origin serves these correctly already, so touching them would be the bug. */
    test("a site URL is left exactly as written", () => {
      expect(resolveAssetRef("/hero.jpg", ctxFor("content/posts"))).toBeNull();
      expect(resolveAssetRef("https://cdn.example.com/a.png", ctxFor("content/posts"))).toBeNull();
    });

    test("a nested entry resolves against its OWN directory", () => {
      expect(resolveAssetRef("./images/a.png", ctxFor("content/posts/2026"))).toBe(
        "/content/posts/2026/images/a.png",
      );
    });

    test("poster and src are the same question — the KEY is the runtime's business", () => {
      // This module never sees a key: it answers about a value, and the runtime decides which
      // Attributes and properties carry one. That split is why `srcset` and `url()` came for free.
      expect(resolveAssetRef("./images/thumb.png", ctxFor("content/posts"))).toBe(
        "/content/posts/images/thumb.png",
      );
    });

    test("outside any mount, nothing resolves", () => {
      expect(resolveAssetRef("./images/hero.png", ctxFor("pages", { mounts: [] }))).toBeNull();
    });
  });

  /**
   * Repo space — nothing on the canvas origin answers a site URL, so every reference resolves to
   * the project file it names and is rebased onto the host's file base.
   *
   * The mount detour disappears here: a content entry's `./images/hero.png` IS
   * `content/posts/images/hero.png`, a real path the host already serves. That is what keeps this
   * cheap — no `public/`→root mapping on the host, no asset-mount mapping, no new route.
   */
  describe("repo space — the host serves project paths", () => {
    const repo = (documentDir: string): AssetContext =>
      ctxFor(documentDir, {
        fileBaseUrl: "https://studio.example.com/p/o/r/main/raw/",
        space: "repo",
      });

    test("a site URL resolves to the file the BUILD would publish there", () => {
      expect(resolveAssetRef("/hero.jpg", repo("pages"))).toBe(
        "https://studio.example.com/p/o/r/main/raw/public/hero.jpg",
      );
    });

    test("a content-relative ref resolves against its own entry, with no mount in between", () => {
      expect(resolveAssetRef("./images/hero.png", repo("content/posts"))).toBe(
        "https://studio.example.com/p/o/r/main/raw/content/posts/images/hero.png",
      );
      expect(resolveAssetRef("../images/a.png", repo("content/posts/2026"))).toBe(
        "https://studio.example.com/p/o/r/main/raw/content/posts/images/a.png",
      );
    });

    test("a mounted site URL resolves back through the mount", () => {
      expect(resolveAssetRef("/content/posts/images/a.png", repo("pages"))).toBe(
        "https://studio.example.com/p/o/r/main/raw/content/posts/images/a.png",
      );
    });

    test("the query and hash survive, and the path is encoded", () => {
      expect(resolveAssetRef("./images/my photo.png?w=2", repo("content/posts"))).toBe(
        "https://studio.example.com/p/o/r/main/raw/content/posts/images/my%20photo.png?w=2",
      );
      // An authored `v` included: an unversioned file resolves exactly as it always did.
      expect(resolveAssetRef("./images/my photo.png?v=2", repo("content/posts"))).toBe(
        "https://studio.example.com/p/o/r/main/raw/content/posts/images/my%20photo.png?v=2",
      );
      expect(resolveAssetRef("./doc.pdf#page=3", repo("content/posts"))).toBe(
        "https://studio.example.com/p/o/r/main/raw/content/posts/doc.pdf#page=3",
      );
    });

    test("a value that names no project file is left as written", () => {
      for (const value of [
        "https://cdn.example.com/a.png",
        "data:image/png;base64,AA==",
        "#anchor",
        "${state.hero}",
        "../../../outside.png",
      ]) {
        expect(resolveAssetRef(value, repo("content/posts"))).toBeNull();
      }
    });

    /* The version map is the backend vouching for a file's bytes; a host may then cache the
       versioned URL immutably. Only a path IN the map is versioned — everything else resolves
       exactly as it did before versions existed, which is what keeps unversioned URLs working. */
    test("a versioned file resolves to its URL with ?v=, keeping the authored suffix", () => {
      const versioned: AssetContext = {
        ...repo("content/posts"),
        versions: {
          "content/posts/doc.pdf": "d0c",
          "content/posts/images/hero.png": "abc123",
          "public/hero.jpg": "f00",
        },
      };
      expect(resolveAssetRef("./images/hero.png", versioned)).toBe(
        "https://studio.example.com/p/o/r/main/raw/content/posts/images/hero.png?v=abc123",
      );
      expect(resolveAssetRef("/hero.jpg", versioned)).toBe(
        "https://studio.example.com/p/o/r/main/raw/public/hero.jpg?v=f00",
      );
      expect(resolveAssetRef("./doc.pdf#page=3", versioned)).toBe(
        "https://studio.example.com/p/o/r/main/raw/content/posts/doc.pdf?v=d0c#page=3",
      );
      // Not in the map: unversioned, exactly as before.
      expect(resolveAssetRef("./images/other.png", versioned)).toBe(
        "https://studio.example.com/p/o/r/main/raw/content/posts/images/other.png",
      );
    });

    /* The map is a plain object (a structured clone of one in the frame), so a path that happens to
       be an `Object.prototype` member name must not read the prototype's member as its version. */
    test("only the map's OWN keys are versions", () => {
      const root = { ...repo(""), versions: Object.freeze({ "a.png": "abc" }) };
      const base = "https://studio.example.com/p/o/r/main/raw/";
      expect(resolveAssetRef("constructor", root)).toBe(`${base}constructor`);
      expect(resolveAssetRef("./toString", root)).toBe(`${base}toString`);
      expect(resolveAssetRef("__proto__", root)).toBe(`${base}__proto__`);
      expect(resolveAssetRef("pages/../valueOf", root)).toBe(`${base}valueOf`);
      expect(
        resolveAssetRef("constructor", { ...root, versions: structuredClone(root.versions) }),
      ).toBe(`${base}constructor`);
      // An inherited STRING is still not this map's to vouch for.
      /* SAFETY: Object.create returns `any`; this object has no own keys and a prototype holding one
         string, so every key it reads is a string or undefined, as a Record<string, string> reads. */
      const inheritedMap = Object.create({ "b.png": "inherited" }) as Readonly<
        Record<string, string>
      >;
      const inherited = { ...root, versions: inheritedMap };
      expect(resolveAssetRef("b.png", inherited)).toBe(`${base}b.png`);
      // And a non-string own value is no version either.
      const odd = { ...root, versions: uncheckedVersions({ "c.png": 7 }) };
      expect(resolveAssetRef("c.png", odd)).toBe(`${base}c.png`);
    });

    test("a version replaces an authored v; an unversioned file keeps it", () => {
      const versioned = { ...repo("content/posts"), versions: { "content/posts/a.png": "abc" } };
      const base = "https://studio.example.com/p/o/r/main/raw/content/posts/";
      expect(resolveAssetRef("./a.png?%76=bad", versioned)).toBe(`${base}a.png?v=abc`);
      expect(resolveAssetRef("./a.png?v=2&w=1", versioned)).toBe(`${base}a.png?w=1&v=abc`);
      expect(resolveAssetRef("./b.png?v=2&w=1", versioned)).toBe(`${base}b.png?v=2&w=1`);
    });

    /* A host that declares repo space and no base has said its site URLs are wrong without saying
       what is right. Inventing an answer there would be worse than leaving the ref alone. */
    test("with NO file base, every value is untouched", () => {
      const inert = ctxFor("content/posts", { space: "repo" });
      for (const value of ["/hero.jpg", "./images/hero.png", "/content/posts/images/a.png"]) {
        expect(resolveAssetRef(value, inert)).toBeNull();
      }
    });
  });
});

/**
 * Localized collections — `content/posts/{locale}`.
 *
 * A localized content type is N directories, not N content types, and each publishes separately at
 * `/content/<type>/<locale>` so a French post's `./hero.png` and its English translation's cannot
 * collide at one URL. The mount lookup normalized the source and then tested
 * `path.startsWith("content/posts/{locale}/")` — a prefix no real path has ever begun with — so a
 * translated entry matched NO mount at all and every one of its images resolved against
 * `canvas.html`. Silent, and worse on the platform where nothing answers there either.
 */
describe("localized collections", () => {
  const LOCALIZED = { posts: { format: "Markdown", source: "./content/posts/{locale}/" } };

  test("an entry's locale directory becomes its own mount", () => {
    expect(contentMountFor("content/posts/fr/hello.md", LOCALIZED, ["en", "fr"])).toEqual({
      dir: "content/posts/fr",
      urlPrefix: "/content/posts/fr",
    });
  });

  /* Two writers name that directory and they differ: a project that declared `fr-CA` most likely
     typed `fr-CA/`, while Studio creates `fr-ca/` because a page directory becomes a URL and the
     site's URLs are lowercase. The mount's `dir` is what is on disk; its prefix is the canonical
     tag, exactly as the content loader publishes it. */
  test("the directory matches case-insensitively, and the URL keeps the canonical tag", () => {
    expect(contentMountFor("content/posts/fr-ca/hello.md", LOCALIZED, ["en", "fr-CA"])).toEqual({
      dir: "content/posts/fr-ca",
      urlPrefix: "/content/posts/fr-CA",
    });
  });

  test("a directory the project does not declare as a locale is not a mount", () => {
    expect(contentMountFor("content/posts/de/hello.md", LOCALIZED, ["en", "fr"])).toBeNull();
    // And with no locales declared at all, a `{locale}` source publishes nothing.
    expect(contentMountFor("content/posts/fr/hello.md", LOCALIZED, [])).toBeNull();
  });

  test("a nested entry inside a locale directory belongs to the same mount", () => {
    expect(contentMountFor("content/posts/fr/2026/hello.md", LOCALIZED, ["fr"])).toEqual({
      dir: "content/posts/fr",
      urlPrefix: "/content/posts/fr",
    });
  });

  test("the collection root itself is not an entry", () => {
    expect(contentMountFor("content/posts/hello.md", LOCALIZED, ["en", "fr"])).toBeNull();
  });

  test("a document nowhere near the source is not one either", () => {
    // Nothing to read a locale OUT of: the path does not begin with the source's fixed part.
    expect(contentMountFor("pages/index.md", LOCALIZED, ["en", "fr"])).toBeNull();
  });

  test("a French entry's relative image resolves inside its own locale", () => {
    const mount = contentMountFor("content/posts/fr/hello.md", LOCALIZED, ["fr"])!;
    expect(
      resolveAssetRef("./images/hero.png", ctxFor("content/posts/fr", { mounts: [mount] })),
    ).toBe("/content/posts/fr/images/hero.png");
  });

  test("and in repo space it names the real file, locale directory and all", () => {
    const mount = contentMountFor("content/posts/fr/hello.md", LOCALIZED, ["fr"])!;
    expect(
      resolveAssetRef(
        "./images/hero.png",
        ctxFor("content/posts/fr", {
          fileBaseUrl: "https://studio.example.com/p/o/r/main/raw/",
          mounts: [mount],
          space: "repo",
        }),
      ),
    ).toBe("https://studio.example.com/p/o/r/main/raw/content/posts/fr/images/hero.png");
  });

  test("a locale segment that is not URL-safe is refused", () => {
    expect(contentMountFor("content/posts/a b/hello.md", LOCALIZED, ["a b"])).toBeNull();
  });
});

describe("assetContextFor", () => {
  test("site space needs a mount to have anything to do", () => {
    expect(assetContextFor("pages/index.json")).toBeNull();
    expect(assetContextFor("content/posts/hello.md")).toMatchObject({
      documentDir: "content/posts",
      mounts: [MOUNT],
      space: "site",
    });
  });

  test("repo space always has work, mount or not", () => {
    const ctx = assetContextFor("pages/index.json", {
      fileBaseUrl: "/raw/",
      space: "repo",
    });
    expect(ctx).toMatchObject({
      documentDir: "pages",
      fileBaseUrl: "/raw/",
      mounts: [],
      space: "repo",
    });
  });

  /* With no filesystem to probe, a lane list has to collapse to ONE candidate — and the candidate
     that makes the preview agree with the deployed site is the build's, not the dev server's. */
  test("resolves site URLs the way a BUILD would", () => {
    expect(assetContextFor("content/posts/hello.md")?.lanes).toBe(BUILD_LANES);
  });

  test("reads the project's canonical locales, so a localized entry gets its mount", () => {
    resetStudioState({
      projectConfig: {
        content: { posts: { format: "Markdown", source: "./content/posts/{locale}/" } },
        i18n: { locales: ["EN-us", "fr"] },
      },
      name: "Demo",
    });
    // `EN-us` canonicalizes to `en-US`, so the directory matches case-insensitively either way.
    expect(assetContextFor("content/posts/en-us/hello.md")).toMatchObject({
      documentDir: "content/posts/en-us",
      mounts: [{ dir: "content/posts/en-us", urlPrefix: "/content/posts/en-US" }],
    });
  });
});
