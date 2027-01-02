/**
 * Site-loader.js — Load and validate project.json configuration
 *
 * Parses the project root's project.json file and provides normalized configuration with sensible
 * defaults for all project-level properties.
 */

import { existsSync, readFileSync } from "node:fs";
import { DEFAULT_CHARSET } from "@jxsuite/schema/defs";
import type {
  ImageConfig,
  ImageService,
  JxDocumentValue,
  ProjectConfig,
} from "@jxsuite/schema/types";
import { errorMessage } from "@jxsuite/schema/parse";
import { parseProjectSource } from "@jxsuite/schema/project-file";
import { basename, resolve } from "node:path";
import { projectFilePath } from "@jxsuite/schema/project-file/node";

/**
 * Default project configuration. All properties are optional in project.json; these defaults fill
 * in anything the author omits.
 */
/** A project config after merging with DEFAULTS — the option groups are always present. */
export interface ResolvedProjectConfig extends ProjectConfig {
  name: string;
  url: string;
  defaults: NonNullable<ProjectConfig["defaults"]>;
  images: ImageConfig & { service: ImageService };
  build: {
    adapter?: string;
    outDir: string;
    format: string;
    /** `null` when project.json writes it so explicitly: the merge below keeps an author's null. */
    trailingSlash: string | null;
    provider?: string | null;
    [key: string]: JxDocumentValue | undefined;
  };
}

const DEFAULTS = {
  $head: [],
  $media: {},
  build: {
    format: "directory",
    outDir: "./dist",
    provider: null,
    trailingSlash: "always",
  },
  defaults: {
    charset: DEFAULT_CHARSET,
    lang: "en",
    layout: null,
  },
  images: {
    formats: ["avif", "jpeg"],
    lazyLoad: true,
    optimize: true,
    picture: true,
    quality: { avif: 65, jpeg: 80 },
    service: "build",
    sizes: "(max-width: 768px) 100vw, 50vw",
    socialWidth: 1200,
    widths: [320, 640, 960, 1280, 1920],
  },
  imports: {},
  name: "Jx Site",
  redirects: {},
  state: {},
  style: {},
  url: "",
} satisfies Partial<ResolvedProjectConfig>;

/**
 * Load and validate the project file, `project.jxn` or `project.json`, from a project root.
 *
 * @param {string} projectRoot - Absolute path to the project directory
 * @returns {{ config: ProjectConfig; configPath: string; projectRoot: string }}
 * @throws {Error} If there is no project file, there are two, or it does not read
 */
export function loadProjectConfig(projectRoot: string) {
  const configPath = projectFilePath(projectRoot);

  if (!existsSync(configPath)) {
    throw new Error(
      `No project.jxn or project.json in ${projectRoot}. Run the command in your project folder ` +
        `or give it that folder's path. \`bun create @jxsuite <folder>\` makes a new project.`,
    );
  }

  let raw: ProjectConfig;
  try {
    raw = parseProjectSource(readFileSync(configPath, "utf8"), configPath);
  } catch (error) {
    throw new Error(
      `Invalid ${basename(configPath)}: ${errorMessage(error)}\nFix that file and run the command again.`,
      { cause: error },
    );
  }

  // Deep merge with defaults. The `...raw` spread carries every author-declared key through
  // Untouched — including `extensions` and extension-contributed sections (`content`, ...), which
  // Are opaque to the loader (specs/extensions.md §3.1).
  const config: ResolvedProjectConfig = {
    ...DEFAULTS,
    ...raw,
    build: { ...DEFAULTS.build, ...raw.build },
    defaults: { ...DEFAULTS.defaults, ...raw.defaults },
    images: { ...DEFAULTS.images, ...raw.images },
    // An explicit JSON `null` url means no site URL, which every consumer reads as "". A trailing
    // Slash is dropped so `${$site.url}/og.png` does not double it (site-architecture.md §3.1).
    url: (raw.url ?? DEFAULTS.url).replace(/\/+$/u, ""),
  };

  // Preserve arrays and objects that shouldn't be shallow-merged
  if (raw.$head) {
    config.$head = raw.$head;
  }
  if (raw.$media) {
    config.$media = raw.$media;
  }
  if (raw.style) {
    config.style = raw.style;
  }
  if (raw.state) {
    config.state = raw.state;
  }
  if (raw.redirects) {
    config.redirects = raw.redirects;
  }
  if (raw.imports) {
    config.imports = raw.imports;
  }

  // Validate adapter
  const VALID_ADAPTERS = ["cloudflare-workers", "cloudflare-pages", "node", "bun"];
  // "static" is the Settings UI's explicit no-adapter choice; normalize it away.
  if (config.build.adapter === "static") {
    delete config.build.adapter;
  }
  if (config.build.adapter && !VALID_ADAPTERS.includes(config.build.adapter)) {
    throw new Error(
      `Unknown build adapter "${config.build.adapter}" in project.json. ` +
        `Valid adapters: ${VALID_ADAPTERS.join(", ")}`,
    );
  }

  // Validate image service. The "cloudflare" service emits /cdn-cgi/image transform URLs,
  // Which work on any zone served through Cloudflare regardless of the build adapter.
  const VALID_IMAGE_SERVICES = ["build", "cloudflare"];
  if (!VALID_IMAGE_SERVICES.includes(config.images.service)) {
    throw new Error(
      `Unknown images.service "${config.images.service}" in project.json. ` +
        `Valid services: ${VALID_IMAGE_SERVICES.join(", ")}`,
    );
  }

  return {
    config,
    configPath,
    projectRoot: resolve(projectRoot),
  };
}

/**
 * Whether `JX_IMAGES_OPTIMIZE` turns image optimization off for this build. Only a plain "no" does:
 * unset, empty or anything else leaves the project's own `images.optimize` in charge, so the
 * variable can switch a build off and can never switch one on that the project switched off.
 */
export function imagesOptimizeOff(value: string | undefined): boolean {
  return ["0", "false", "no", "off"].includes((value ?? "").trim().toLowerCase());
}
