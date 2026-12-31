/**
 * Jx-mounts — registry-driven `/_jx/*` dispatch for the dev server (specs/extensions.md §11).
 *
 * Extension classes with a `server` block mount the same fetch-style handlers here that the
 * generated site worker mounts in production: one shared context object per project, handlers built
 * once via the static `mount(options, ctx)` capability and dispatched by basePath prefix.
 *
 * Dev conveniences over the production worker:
 *
 * - `env` is process.env merged under the project's `.dev.vars` plus `JX_PROJECT_ROOT`
 *   (`projectDevEnv`, which the server-function proxy shares);
 * - Connector classes with `local: "<provider>"` are stood in by the registry's class for that
 *   provider (e.g. D1 → sqlite at `<project>/.jx/data/<connection>.sqlite`);
 * - Mount options set `autoSync: true`, so table schemas sync additively on first touch.
 *
 * The data mount's `references` option reads the entries its section points at from the resolve
 * proxy's project context (specs/relationships.md §2).
 *
 * Mounts are activated by the site build's section gate (specs/extensions.md §8.4), so `jx dev`
 * serves the set the worker would.
 *
 * The runtime is cached per project root and invalidated when project.json changes on disk.
 */

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { buildProjectExtensionRegistry } from "@jxsuite/compiler/format-host";
import {
  collectProjectServerEntries,
  collectStateClassEntries,
  entriesFor,
  mountActive,
  documentsStamp,
  stateClassNames,
} from "@jxsuite/compiler/state-class-entries";
import { parseNativeDocument } from "@jxsuite/schema/jxn";
import { resolveConnectorClasses } from "@jxsuite/compiler/section-push";
import { projectDevEnv } from "./dev-vars.ts";
import { projectContext, runSiteServerExport } from "./resolve.ts";
import { runServerRequest } from "@jxsuite/compiler/server-request";
import type { SiteServerEntry } from "@jxsuite/compiler/server-request";
import { publishAction } from "@jxsuite/schema/server-actions";
import type { JxServerContext, ServerAction } from "@jxsuite/schema/server-actions";
import type { ProjectDevEnv } from "./dev-vars.ts";
import type { ProjectSections } from "@jxsuite/compiler/project-sections";
import type { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
import type {
  ImplementationExport,
  MountHandler,
  MountOptions,
  ProjectSectionData,
} from "@jxsuite/schema/format-registry";
import type { ContentLoaderEntry, JxDocumentValue, ProjectConfig } from "@jxsuite/schema/types";
import { parseProjectSource } from "@jxsuite/schema/project-file";
import { isFunction, isNonNullObject } from "@jxsuite/schema/guards";
import { buildReferenceView, relationshipTargets } from "@jxsuite/schema/reference-view";
import type { RefTarget, ReferenceView } from "@jxsuite/schema/reference-view";
import { isSameStamp, projectFileStamp } from "@jxsuite/schema/project-file/node";

interface MountRuntime {
  handlers: { basePath: string; handler: MountHandler }[];
  env: ProjectDevEnv;
  /** Whether a mount was handed state entries, so a document edit must rebuild it (§11.2). */
  readsDocuments: boolean;
}

/**
 * Per-project runtime cache, invalidated when project.json's mtime moves, and when a document moves
 * for a runtime whose mounts were handed state entries.
 */
const runtimeCache = new Map<
  string,
  { mtime: number; path: string; documents: string; runtime: Promise<MountRuntime | null> }
>();

/** Reset the runtime cache (test hook). */
export function resetJxMounts(): void {
  runtimeCache.clear();
}

/**
 * Dispatch a `/_jx/*` request to the project's extension mounts.
 *
 * @param {Request} req
 * @param {URL} url
 * @param {string} projectRoot - Absolute project root (the active studio project, or the server
 *   root)
 * @returns {Promise<Response | null>} A response, or null when no mount claims the path
 */
export async function handleJxMounts(
  req: Request,
  url: URL,
  projectRoot: string,
): Promise<Response | null> {
  if (!url.pathname.startsWith("/_jx/")) {
    return null;
  }
  const runtime = await getRuntime(projectRoot);
  if (!runtime) {
    return null;
  }
  /*
   * Pin the dev server's own origin, once, unless the project already set one.
   *
   * This is what makes "is this deployment served over HTTPS" answerable rather than guessed. The
   * auth mount derives its cookie prefix and `Secure` flag from the scheme and defaults to secure,
   * because on Cloudflare Workers there is no other signal — so the plain-HTTP case has to say so,
   * and the dev server is the only host that is one. Setting it here rather than in `buildRuntime`
   * is deliberate: the port is not known until a request arrives. It also pins social-provider
   * callbacks to the right origin in dev, which they were previously deriving per request.
   */
  runtime.env["BETTER_AUTH_URL"] ??= url.origin;
  for (const { basePath, handler } of runtime.handlers) {
    if (url.pathname === basePath || url.pathname.startsWith(`${basePath}/`)) {
      return handler(req, runtime.env);
    }
  }
  return null;
}

/** Load (or reuse) the mount runtime for a project root. */
async function getRuntime(projectRoot: string): Promise<MountRuntime | null> {
  const stamp = projectFileStamp(projectRoot);
  if (!stamp) {
    return null;
  }
  const cached = runtimeCache.get(projectRoot);
  const documents = documentsStamp(projectRoot);
  if (cached && isSameStamp(cached, stamp)) {
    const runtime = await cached.runtime;
    if (!runtime?.readsDocuments || cached.documents === documents) {
      return runtime;
    }
  }
  const runtime: Promise<MountRuntime | null> = buildRuntime(projectRoot, stamp.path).catch(
    (error) => {
      console.warn(
        `jx-mounts: failed to build extension mounts for ${projectRoot}:`,
        error instanceof Error ? error.message : String(error),
      );
      /* A failed build is not kept: the usual one is a project whose install has not finished, and
         an install leaves `project.json` as it was. */
      if (runtimeCache.get(projectRoot)?.runtime === runtime) {
        runtimeCache.delete(projectRoot);
      }
      return null;
    },
  );
  runtimeCache.set(projectRoot, { ...stamp, documents, runtime });
  return runtime;
}

/** Build the runtime: registry, sections, connector stand-ins, and the ordered mount handlers. */
async function buildRuntime(
  projectRoot: string,
  projectFile: string,
): Promise<MountRuntime | null> {
  /* Trust boundary. The project file is the project's own config, held to its per-project schema
     by the editor and `jx validate`; the sections are only relayed to the mounts that own them,
     and any throw lands in getRuntime's catch, which disables the mounts with a warning. */
  const config = parseProjectSource(readFileSync(projectFile, "utf8"), projectFile);
  const registry = await buildProjectExtensionRegistry(projectRoot, config);
  const candidates = registry.serverMounts();
  const classes = stateClassNames(candidates);
  const stateEntries = await collectStateClassEntries(
    projectRoot,
    config,
    basename(projectFile),
    classes,
    async (path) => parseNativeDocument(readFileSync(path, "utf8"), path),
  );
  const mounts = candidates.filter((entry) => mountActive(entry, config, stateEntries));
  /* A mount that serves state entries may become active when a document gains one, so a runtime
     with none is still kept, to be rebuilt when the documents move. */
  if (mounts.length === 0 && classes.size === 0) {
    return null;
  }

  const sections: Record<string, JxDocumentValue | undefined> = {};
  for (const contribution of registry.projectContributions()) {
    const { key } = contribution.project!;
    if (key in config) {
      sections[key] = config[key];
    }
  }

  const connectors = await resolveConnectorStandins(registry);
  const env = projectDevEnv(projectRoot);

  /* One shared mutable context, passed to every mount in order (specs/extensions.md §11). Its
     members belong to the mounts; this host never reads them. It publishes the project's server
     entries on it as actions first, as the site worker does, so a mount can run one by its key. */
  const ctx: JxServerContext = {};
  if (classes.size > 0) {
    const serverEntries = await collectProjectServerEntries(
      projectRoot,
      config,
      basename(projectFile),
      async (path) => parseNativeDocument(readFileSync(path, "utf8"), path),
    );
    publishServerEntries(ctx, projectRoot, serverEntries);
  }
  const handlers: MountRuntime["handlers"] = [];
  for (const entry of mounts) {
    const { basePath, stateClasses = [] } = entry.server!;
    const options: MountOptions = { autoSync: true, basePath, connectors, sections };
    if (stateClasses.length > 0) {
      options.entries = entriesFor(stateEntries, stateClasses);
    }
    // Its section and the state entries it serves both point into content (§11.2).
    const targets = relationshipTargets([
      entry.project ? (config[entry.project.key] ?? null) : null,
      options.entries ?? null,
    ]);
    if (targets.length > 0) {
      options.references = referencesFor(projectRoot, targets, config);
    }
    const handler = await entry.call("mount", options, ctx);
    handlers.push({ basePath, handler });
  }
  return { env, handlers, readsDocuments: classes.size > 0 };
}

/**
 * Publish each server entry under the keys of the state entries it serves, run as `jx dev` runs it,
 * with the project's development environment (extensions.md §11).
 */
function publishServerEntries(
  ctx: JxServerContext,
  projectRoot: string,
  entries: readonly SiteServerEntry[],
): void {
  for (const entry of entries) {
    const action: ServerAction = async (args) => {
      const env = projectDevEnv(projectRoot);
      if (entry.request) {
        await runServerRequest(entry.request, args, env);
        return;
      }
      const result = await runSiteServerExport(projectRoot, entry, args, env);
      if (!result.ok) {
        throw new Error(`server function ${entry.exportName}: ${result.message}`);
      }
    };
    for (const key of entry.stateKeys ?? []) {
      publishAction(ctx, key, action);
    }
  }
}

/**
 * The mount's `references` option: a function building the view of every entry its section points
 * at from the project context the resolve proxy loads. Memoized per context object, which the proxy
 * replaces exactly when it reloads, so a view is never older than the context it came from.
 */
function referencesFor(
  projectRoot: string,
  targets: RefTarget[],
  config: ProjectConfig,
): () => Promise<ReferenceView> {
  const views = new WeakMap<object, Promise<ReferenceView>>();
  return async () => {
    // No context (the project file vanished mid-request) reads as an empty view.
    const context = (await projectContext(projectRoot)) ?? {};
    let view = views.get(context);
    if (!view) {
      view = loadTargets(context, targets).then(() =>
        buildReferenceView(targets, { ...context }, config),
      );
      views.set(context, view);
    }
    return view;
  };
}

/** A section loaded on demand: `load(name)` loads one type, with the types it relates to. */
interface LazySection {
  load: (name: string) => Promise<ContentLoaderEntry[] | undefined>;
}

function isLazySection(
  value: ProjectSectionData | undefined,
): value is ProjectSectionData & LazySection {
  return isNonNullObject(value) && "load" in value && isFunction(value.load);
}

/** Load each target type of a lazily loaded section, so the view finds its entries. */
async function loadTargets(context: ProjectSections, targets: RefTarget[]): Promise<void> {
  for (const { name, section } of targets) {
    const value = context[section];
    if (isLazySection(value)) {
      await value.load(name);
    }
  }
}

/**
 * Resolve connector implementation classes keyed by provider id, applying the dev-server `local`
 * stand-in rule (specs/extensions.md §12). The mounts and the studio push (section-owner
 * deploySchema, e.g. auth) receive the same stand-ins; the one resolver lives in the compiler's
 * section-push module so every host picks the implementation export identically.
 *
 * @param {ExtensionRegistry} registry
 * @returns {Promise<Record<string, ImplementationExport | null | undefined>>}
 */
export function resolveConnectorStandins(
  registry: ExtensionRegistry,
): Promise<Record<string, ImplementationExport | null | undefined>> {
  return resolveConnectorClasses(registry, { standins: true });
}
