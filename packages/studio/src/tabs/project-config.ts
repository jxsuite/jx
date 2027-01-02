/// <reference lib="dom" />
/**
 * The project configuration document — `project.json` under the transaction log.
 *
 * `project.json` is the file that defines the project, and until now it was the one file Studio
 * edited with no document behind it. Twenty-nine call sites across eight modules each reached for
 * `platform.writeFile("project.json", …)` (directly or through `updateSiteConfig`), in two
 * different serialisations, with no history and no dirty flag — and twenty-one of them dropped a
 * rejected write on the floor, leaving the form showing a value that was never persisted.
 *
 * This module is the one door. Every configuration write is now a TRANSACTION on a real {@link Tab}
 * whose `documentPath` is `project.json`, which is what buys undo, the dirty flag and ⌘S from the
 * machinery every other document already uses (`tabs/transact.ts`). `tab.ts`'s `inferModes` has
 * always answered `["stylebook", "source"]` for this path, so the tab's editor kind is `config`
 * (see `editorKindForMode`) with no new wiring.
 *
 * **The document of record.** When the author has `project.json` open in the workspace, THAT tab is
 * the configuration document: the settings surfaces and the open tab edit one object, so neither
 * can silently clobber the other. When it is not open the module keeps a document of its own, with
 * the same log, and hands over the moment a tab appears. One rule, stated once:
 * `projectState.projectConfig` is always `toRaw(document.doc.document)`.
 *
 * **One object, and a handover that cannot lose an edit.** That rule is restored at the moment a
 * tab is adopted, and adoption is reached lazily — from inside a commit. So a `project.json` tab
 * opened from the Files tree (`files/files.ts` parses the file itself) arrives holding a SECOND
 * configuration object, and until the next commit the settings surfaces are still rendering, and
 * mutating in place, the one they were loaded with. {@link commitProjectConfig} therefore reads the
 * live configuration BEFORE it binds and commits THAT object's content, adopting it into the
 * document; the alternative — letting the tab's parse win because it happened to bind last —
 * dropped the first settings edit after the tab was opened, wrote the drop to disk, and reported
 * success. When the document holds unsaved authoring of its own the two cannot be reconciled, and
 * §16 gets a Problem instead of a silent winner. {@link adoptProjectConfig} is the same handover
 * from the other side: a config that reached disk without passing through here (the assistant's
 * `write_file`) is put INTO the document rather than left beside it as a rival.
 *
 * **One serialisation.** {@link serializeProjectConfig} is `@jxsuite/schema/json-layout`'s
 * serializer over the layout the file was read in — byte-for-byte what
 * `files/serialize-document.ts`'s native-JSON branch writes, so a ⌘S on the open tab and a settings
 * edit produce the same file. The predecessor had `null, 2` in `site-context.ts` and `"\t"` in both
 * `settings/contributed-section.ts` and `settings/defs-editor.ts`, so a settings edit re-indented
 * the entire file — every `project.json` in this repository is on disk with two spaces. It was then
 * `JSON.stringify(config, null, 2)`, which agreed with the tab's save and disagreed with the
 * formatter: a one-field edit re-laid every short array in the file (issue 308).
 *
 * **A no-op edit writes nothing.** A form that re-commits the value it already holds — and every
 * one of these surfaces has such a path — used to rewrite the whole file. A commit now compares the
 * serialised result against what the file itself says and returns without a transaction, without a
 * write, and therefore with an empty diff.
 *
 * **A real edit is a one-line diff.** The file's layout — which objects sit on one line, where a
 * blank line falls — is read once per binding ({@link seedCommitted}), replaced by the record of
 * whatever bytes reached the file another way ({@link adoptProjectConfig}), and every serialisation
 * here honours it, so what changes on disk is the field that changed.
 *
 * **Collaboration.** `project.json` is out of collab replication; the gate is in
 * `collab/collab-session.ts`'s `ensureCollab`, which is what would otherwise register the Yjs
 * history delegate over this tab.
 *
 * @docs studio/projects/settings
 */

import { errorMessage } from "@jxsuite/schema/parse";
import { effect, toRaw } from "../reactivity";
import { getPlatform } from "../platform";
import { clearProblems, notify } from "../services/notify";
import { noteBufferRead } from "../project-state/buffer";
import { projectState, requireProjectState, setProjectState } from "../state";
import { setWorkspaceProject, workspace } from "../workspace/workspace";
import { projectConfigPath, createTab, disposeTab } from "./tab";
import { rebaseHistory, transactDoc } from "./transact";
import { deriveJsonLayout, parseJsonDocument, serializeJson } from "@jxsuite/schema/json-layout";
import { isJxnPath } from "@jxsuite/schema/jxn";
import {
  parseProjectSource,
  projectFileConflict,
  serializeProjectFile,
} from "@jxsuite/schema/project-file";
import { hasProjectFileConflict } from "../files/project-file-name";
import type { JsonLayout } from "@jxsuite/schema/json-layout";

import type { Tab } from "./tab";
import type { JxMutableNode, ProjectConfig } from "@jxsuite/schema/types";

export { isProjectConfigPath, projectConfigPath } from "./tab";

/**
 * The project configuration, as a file.
 *
 * The ONE serialisation. Identical to the native-JSON branch of `files/serialize-document.ts`'s
 * `serializeDocument`, which is what ⌘S on the open `project.json` tab goes through — the two must
 * agree or every save would fight the last one. Both honour the layout the file was read in ({@link
 * configLayout}); with none known, the formatter's layout for fresh output.
 *
 * @param {ProjectConfig} config
 * @returns {string}
 */
export function serializeProjectConfig(config: ProjectConfig): string {
  const path = projectConfigPath();
  if (isJxnPath(path)) {
    // The file as last read or written, which is what keeps its comments (`spec.md` §22.4).
    return serializeProjectFile(config, configSource(), path);
  }
  return serializeJson(config, configLayout());
}

/**
 * The text a `project.jxn` was last read in or written as, which its save merges with: the open
 * tab's, when there is one, as {@link configLayout} prefers the tab's layout.
 */
function configSource(): string | null {
  return openConfigTab()?.doc.source ?? _source;
}

// ─── The document of record ───────────────────────────────────────────────────

/** The bound configuration document, or null before the first bind. */
let _bound: Tab | null = null;

/** The document this module owns while no `project.json` tab is open. */
let _detached: Tab | null = null;

/**
 * What the FILE says, re-serialised through {@link serializeProjectConfig}.
 *
 * Read from disk once per binding rather than assumed from the config in memory, because by the
 * time a commit arrives the caller has usually already mutated that config in place — the CSS
 * variables editor writes into `config.style` and then hands the same object over as a patch. A
 * value taken from memory would call every one of those edits a no-op.
 *
 * Comparing two renderings of the same key order through the same serializer is a SEMANTIC test,
 * not a textual one, which is the point: a `project.json` formatted some other way than the
 * serializer would lay it out — every array expanded, say — would otherwise look changed on every
 * commit, and a byte comparison against the file would rewrite it whole. This calls it unchanged
 * and writes nothing.
 *
 * `null` means "unknown" — no project file, or one that would not parse — and every commit writes.
 */
let _committed: string | null = null;

/**
 * The layout the file was read in ({@link seedCommitted}) or last written in ({@link
 * adoptProjectConfig}), for a binding with no open tab to carry it. Reset with the binding: a
 * different project is a different file.
 */
let _layout: JsonLayout | null = null;

/** For a `project.jxn`, the text {@link seedCommitted} read or a commit last wrote. */
let _source: string | null = null;
/** The file's text as the seed read it, the bytes a tab lent this record holds (§6.1's base). */
let _read: string | null = null;

/**
 * Why a `project.jxn` must not be written: it does not read, so a commit from what the app holds
 * would replace whatever the author was in the middle of. Null when it may be.
 */
let _unwritable: string | null = null;

/**
 * The layout a configuration write honours.
 *
 * The open tab's, when there is one — it read the file when it opened, or was lent the seed's
 * record ({@link lendProjectConfigLayout}), and a source-view commit or a reload from disk keeps it
 * current — and otherwise what the seed read. The two describe the same file, so the choice only
 * matters for freshness, and the tab is the fresher.
 */
function configLayout(): JsonLayout | null {
  return openConfigTab()?.doc.layout ?? _layout;
}

/** Whether {@link _committed} has been sought for the current binding. One read per project. */
let _seeding: Promise<void> | null = null;

/**
 * The `project.json` tab the author has open, if any.
 *
 * Unwrapped, because `workspace.tabs` is a reactive Map and hands out a proxy: identity is how this
 * module decides whether to rebind, and the raw object is the identity every other tab-keyed
 * structure in Studio uses (`collab-session.ts`'s `rawTab` for the same reason).
 */
function openConfigTab(): Tab | null {
  const tab = workspace.tabs.get(projectConfigPath());
  return tab ? toRaw(tab) : null;
}

/** Drop the current binding, disposing the detached document if that is what it was. */
function unbind(): void {
  if (_detached) {
    disposeTab(_detached);
    _detached = null;
  }
  _bound = null;
  _committed = null;
  _layout = null;
  _source = null;
  _read = null;
  _unwritable = null;
  _seeding = null;
}

/** Learn what the file holds, once per binding. Memoised on the promise so commits cannot race. */
function seedCommitted(): Promise<void> {
  _seeding ??= (async () => {
    const path = projectConfigPath();
    if (isJxnPath(path)) {
      await seedJxn(path);
      return;
    }
    let text: string;
    try {
      text = await getPlatform().readFile(path);
    } catch {
      // No file yet, or one the platform cannot read. "Unknown" is the honest answer, and an
      // Unknown file is one every commit must write.
      _committed = null;
      return;
    }
    _read = text;
    try {
      const { document, layout } = parseJsonDocument(text, path);
      _layout = layout;
      // {@link serializeProjectConfig}'s serialisation, over the file's parse rather than a config.
      _committed = serializeJson(document, configLayout());
    } catch (error) {
      // A file that does not parse is the author's, mid-edit: a commit would replace it.
      _unwritable = errorMessage(error);
      _committed = null;
    }
  })();
  return _seeding;
}

/** {@link seedCommitted} for a `project.jxn`, whose record is its text rather than a layout. */
async function seedJxn(path: string): Promise<void> {
  let text: string;
  try {
    text = await getPlatform().readFile(path);
  } catch {
    // No file yet: the first commit writes one, from the canonical form.
    _committed = null;
    return;
  }
  _read = text;
  try {
    parseProjectSource(text, path);
    _source = text;
    _committed = text;
  } catch (error) {
    _unwritable = errorMessage(error);
    _committed = null;
  }
}

/**
 * Lend the file's layout to `tab` when it has none of its own.
 *
 * The Settings door (`settings/settings-document.ts`) opens the `project.json` tab over the
 * configuration object the project was loaded with — an object the platform parsed, with no text
 * behind it — so that tab arrives with `doc.layout === null`. Left there, a ⌘S on it would write
 * the formatter's layout for fresh output while a settings commit on the SAME document wrote the
 * file's: every short object in the file blown open by the save the settings edit had just kept,
 * which is the one disagreement this module exists to make impossible. The file is read once per
 * binding anyway ({@link seedCommitted}); this hands the record that read made to the tab, and
 * {@link configLayout} then takes it back from the tab like every other writer. A tab that read the
 * file itself — the Files tree, a reload, a source-view commit — keeps the fresher record it has.
 *
 * @param {Tab} tab
 * @returns {Promise<void>}
 */
export async function lendProjectConfigLayout(tab: Tab): Promise<void> {
  await seedCommitted();
  if (tab.doc.layout === null && _layout !== null) {
    tab.doc.layout = _layout;
  }
  // A `project.jxn`'s record is its text, which is what its Code view shows and its save merges with.
  if (tab.doc.source === null && _source !== null) {
    tab.doc.source = _source;
  }
  // The text the tab's document was read as is its base, while the tab has nothing of its own.
  if (_read !== null && !tab.doc.dirty) {
    void noteBufferRead(tab, _read, projectConfigPath());
  }
}

/**
 * Forget the configuration document — the project-switch and test hook.
 *
 * Also reached implicitly: {@link projectConfigDocument} rebinds whenever the project state stops
 * pointing at the bound document, which is what a reload or a second project does.
 */
export function resetProjectConfigDocument(): void {
  unbind();
}

/**
 * Keep `projectState` and the workspace pointing at the document.
 *
 * Called from the bind effect rather than from the commit, so it is equally true after an undo: ⌘Z
 * on the open `project.json` tab replaces the document root, and the app's live configuration has
 * to follow it or the canvas would keep rendering the state the author just took back.
 *
 * @param {ProjectConfig} config
 */
function syncProjectState(config: ProjectConfig): void {
  const state = requireProjectState();
  if (state.projectConfig === config) {
    return;
  }
  setProjectState({ ...state, projectConfig: config });
  setWorkspaceProject(workspace.projectRoot, config);
}

/**
 * The configuration object the app is live on, unwrapped, or `null` before a project has one.
 *
 * Read at the TOP of a commit, before {@link projectConfigDocument} can rebind: this is the object
 * the settings surfaces rendered from and mutated in place, and after a rebind it may no longer be
 * the one `projectState` points at.
 *
 * @returns {ProjectConfig | null}
 */
function liveConfig(): ProjectConfig | null {
  const config = projectState?.projectConfig;
  return config ? toRaw(config) : null;
}

/**
 * The configuration a configuration document holds, unwrapped.
 *
 * @param {JxMutableNode} document - The bound tab's `doc.document`.
 * @returns {ProjectConfig}
 */
function configOf(document: JxMutableNode): ProjectConfig {
  /* SAFETY: every document this module reads is the `project.json` tab's root, and that root is
     only ever installed as a ProjectConfig: `createTab` below seeds it from `projectConfig`, an open
     tab parsed the file the schema gate wrote, and every transaction here assigns configuration
     keys. The Tab type calls every root a JxMutableNode; this is the one place that says which. */
  return toRaw(document) as ProjectConfig;
}

/**
 * Make `target` hold exactly `source`'s keys, in `source`'s ORDER.
 *
 * Every key goes, the ones `source` keeps included, before `source` is assigned over the empty
 * object. Assignment alone would leave the removals behind; deleting only the removals would leave
 * the ORDER behind, because a key that survives keeps the position it had and only a new one takes
 * `source`'s. Key order is what the serializer writes the file in, so a document holding the
 * assistant's configuration in the previous file's order re-lays the file the assistant just wrote
 * on the next commit — even a no-op one, which then disagrees with {@link _committed} (issue 331).
 * The rival handover in {@link commitProjectConfig} is the same case from the other side: the
 * object of record is the source, and its order is the file's.
 *
 * The transient — an observer of a single key would see it gone and back within the transaction —
 * is one the removals already had, and nothing observes the configuration document key by key: the
 * settings surfaces render from `projectState` and mutate it in place, and every reader of the
 * document follows the root reference {@link transactDoc} replaces when the transaction ends.
 *
 * @param {JxMutableNode} target
 * @param {ProjectConfig} source
 */
function replaceContents(target: JxMutableNode, source: ProjectConfig): void {
  for (const key of Object.keys(target)) {
    delete target[key];
  }
  Object.assign(target, source);
}

/**
 * Adopt `tab` as the configuration document and install the state-sync effect in its scope.
 *
 * @param {Tab} tab
 * @returns {Tab}
 */
function bind(tab: Tab): Tab {
  _bound = tab;
  tab.scope.run(() => {
    effect(() => {
      const doc = tab.doc.document;
      if (_bound !== tab || !projectState) {
        return;
      }
      syncProjectState(configOf(doc));
    });
  });
  return tab;
}

/**
 * The configuration document, bound on demand.
 *
 * Rebinding is driven by two observations rather than by a lifecycle callback nobody would remember
 * to call: the workspace's `project.json` tab appearing or going away, and the project state
 * ceasing to point at the bound document (a project switch, or a reload that re-parsed the file).
 *
 * @returns {Tab}
 */
export function projectConfigDocument(): Tab {
  const state = requireProjectState();
  const open = openConfigTab();
  if (
    _bound &&
    (_bound !== (open ?? _detached) || toRaw(_bound.doc.document) !== state.projectConfig)
  ) {
    unbind();
  }
  if (_bound) {
    return _bound;
  }
  if (open) {
    return bind(open);
  }
  _detached = createTab({
    document: state.projectConfig ?? {},
    documentPath: projectConfigPath(),
    id: projectConfigPath(),
  });
  return bind(_detached);
}

// ─── The chokepoint ───────────────────────────────────────────────────────────

/** What a commit did. A write failure is reported, never thrown — the caller decides the tier. */
export interface ProjectConfigCommit {
  ok: boolean;
  /** The platform's rejection, when the write failed. */
  error?: unknown;
}

/** Extensions, as a comparable value — the enabled-extension surface gate. */
function extensionsKey(config: ProjectConfig): string {
  return JSON.stringify(config.extensions ?? null);
}

/** Rebuild the format registry and the contributed settings sections after an `extensions` edit. */
async function refreshExtensionSurfaces(): Promise<void> {
  const { loadFormats, refreshExtensionUi, refreshFormats } = await import("../format/format-host");
  refreshFormats();
  void loadFormats();
  refreshExtensionUi(getPlatform());
}

/**
 * Commit the project configuration: one transaction, one serialisation, one error path.
 *
 * Two calling styles, because the surfaces have two shapes. Pass a `patch` and its top-level keys
 * are merged onto the document (a value of `undefined` CLEARS the key — `JSON.stringify` drops it,
 * which is how General Settings removes a production URL). Pass nothing and the caller has already
 * mutated the live configuration in place, which is what the master-detail editors do; the empty
 * transaction is what puts that mutation into the log.
 *
 * Either way the object committed is the one the CALLER was editing, read before the bind: a
 * `project.json` tab that appeared since the last commit is adopted here, and adopting it repoints
 * `projectState.projectConfig` at the tab's own parse of the file. Committing the document instead
 * would silently discard whatever the form had just written into the object it rendered from. The
 * two are one object again by the time this returns.
 *
 * A failed write leaves the document dirty and files a Problem (§16): it is about a named file and
 * it must be fixed, so it belongs in a list that keeps it rather than a toast that erases it. ⌘S on
 * the `project.json` tab is the retry, and it writes the same bytes this does. A commit that cannot
 * be applied at all — an edited configuration meeting a document with unsaved authoring of its own
 * — files the same kind of Problem and writes nothing, because picking a winner is what made the
 * loss silent in the first place.
 *
 * @param {Partial<ProjectConfig>} [patch]
 * @returns {Promise<ProjectConfigCommit>}
 */
export async function commitProjectConfig(
  patch?: Partial<ProjectConfig>,
): Promise<ProjectConfigCommit> {
  // Before the bind, not after it: adopting a `project.json` tab repoints `projectState` at the
  // Tab's own parse, and the caller has already mutated the object it rendered from.
  const live = liveConfig();
  const tab = projectConfigDocument();
  // The seed, and the record it read handed to the document — so the tab the Settings door opened
  // Writes the same bytes from ⌘S that this commit is about to.
  await lendProjectConfigLayout(tab);
  if (_unwritable !== null) {
    // It may have been fixed since it was read, in its own tab or anywhere else: read it again.
    _seeding = null;
    _unwritable = null;
    await seedCommitted();
  }
  const refusal = writeRefusal();
  if (refusal) {
    notify.error(`Could not save ${projectConfigPath()} — ${refusal}`, {
      key: `save:${projectConfigPath()}`,
      path: projectConfigPath(),
      source: "Settings",
    });
    return { error: new Error(refusal), ok: false };
  }
  const current = configOf(tab.doc.document);
  const currentText = serializeProjectConfig(current);

  // Two objects that disagree — whichever one loses, an edit written into it is lost. Null when
  // There is one object, or two saying the same thing, which is every commit after the first.
  const rival =
    live && live !== current && serializeProjectConfig(live) !== currentText ? live : null;

  if (rival && tab.doc.dirty) {
    /* The document holds unsaved authoring of its own — the source editor's, since a successful
       commit always leaves it clean — and the live configuration holds an edit the document has
       never seen. Applying either one discards the other, so neither is applied: §16 files the
       write that cannot be applied, which is the one outcome silence is not allowed to be.
       `ai-project-tools.ts`'s `write_file` refuses a dirty tab on exactly these grounds. */
    const error = new Error(`${projectConfigPath()} has unsaved changes in its editor tab`);
    notify.error(
      `Could not save ${projectConfigPath()} — the file is open with unsaved changes. Save or ` +
        `revert that tab, then make the settings change again.`,
      { key: `save:${projectConfigPath()}`, path: projectConfigPath(), source: "Settings" },
    );
    return { error, ok: false };
  }

  const base = rival ?? current;
  const next: ProjectConfig = patch ? { ...base, ...patch } : base;
  const text = serializeProjectConfig(next);

  // Nothing the file does not already say: no transaction, no write, and therefore no diff. The
  // Dirty conjunct is what makes a retry after a failed write always write; the rival conjunct is
  // What keeps the handover from being skipped when the file already agrees with the live config
  // But the DOCUMENT does not.
  if (!rival && !tab.doc.dirty && text === _committed) {
    return { ok: true };
  }

  const before = extensionsKey(current);
  transactDoc(tab, (t) => {
    const doc = t.doc.document;
    if (rival) {
      replaceContents(doc, rival);
    }
    for (const [key, value] of Object.entries(patch ?? {})) {
      doc[key] = value;
    }
  });

  // Serialised from what the transaction actually LANDED, not from the `next` computed above: a
  // Gate on `transactDoc` can refuse a mutation, and writing the value it refused would put the
  // File and the document into the one disagreement this module exists to make impossible.
  const config = configOf(tab.doc.document);
  const output = serializeProjectConfig(config);
  try {
    await getPlatform().writeFile(projectConfigPath(), output);
  } catch (error) {
    notify.error(`Could not save ${projectConfigPath()} — ${errorMessage(error)}`, {
      key: `save:${projectConfigPath()}`,
      path: projectConfigPath(),
      source: "Settings",
    });
    return { error, ok: false };
  }
  clearProblems((record) => record.key === `save:${projectConfigPath()}`);
  _committed = output;
  if (isJxnPath(projectConfigPath())) {
    _source = output;
    tab.doc.source = output;
  }
  tab.doc.dirty = false;
  // The commit wrote the tab's whole document: those bytes are its base now (§6.1).
  void noteBufferRead(tab, output, projectConfigPath());
  if (extensionsKey(config) !== before) {
    await refreshExtensionSurfaces();
  }
  return { ok: true };
}

/**
 * Adopt a configuration that is ALREADY on disk into the document.
 *
 * The other direction of the handover. `services/ai-project-tools.ts`'s `write_file` writes
 * `project.json` straight to the platform — it has to, the model authors the whole file as text —
 * and then has to tell the app what it wrote. Announcing it by constructing a fresh object and
 * assigning it to `projectState.projectConfig` is what left a rival beside the document: the next
 * settings commit read the document, which still held the PREVIOUS configuration, and persisted the
 * assistant's write back out of existence. Putting the bytes into the document instead keeps the
 * one-object rule true, and the state sync follows from the bind effect like every other change.
 *
 * **The layout record travels with the write.** The assistant authored the whole file, and the text
 * it wrote is the file now — so the record the next commit honours is derived from THAT text
 * (`json-layout.ts`'s `deriveJsonLayout`), exactly as a reload from disk would derive it, and it
 * replaces both the seed's record and the open tab's. Keeping the record the chokepoint read BEFORE
 * the write is what turned the settings edit after an assistant rewrite into a whole-file diff: the
 * file was on disk in the assistant's layout and the commit re-laid it in the previous one (issue
 * 331). The key order travels the same way: {@link replaceContents} installs `config`'s order on
 * the document, so a rewrite that moved a top-level key stays moved. Nothing here re-reads the file
 * to learn any of this: the caller just produced the bytes, and a second parse of `project.json` is
 * the rival object this door exists to prevent.
 *
 * `skipHistory`, because this is a RELOAD and not an edit: the file already says this, and
 * `write_file` tells the model in as many words that its disk writes are not undoable. A history
 * entry here would offer ⌘Z a change it could not take back from the file. A reload re-bases, so ⌘Z
 * cannot replay an entry recorded against the previous configuration (studio-ui-guidelines.md
 * §9.1).
 *
 * @param {ProjectConfig} config - The configuration as written — already past the schema gate.
 * @param {string} text - The bytes that reached the file, which `config` is the parse of.
 * @returns {Promise<void>}
 */
export async function adoptProjectConfig(config: ProjectConfig, text: string): Promise<void> {
  if (!projectState) {
    // No project state is no configuration document either ({@link projectConfigDocument} reads
    // One). The workspace copy is then the only thing there is to keep true.
    setWorkspaceProject(workspace.projectRoot, config);
    return;
  }
  const tab = projectConfigDocument();
  transactDoc(tab, (t) => replaceContents(t.doc.document, config), { skipHistory: true });
  rebaseHistory(tab);
  tab.doc.dirty = false;
  // Settle a read already in flight before saying what the file holds, or it would resolve after
  // These lines with the PREVIOUS bytes and record, and make the next real commit look like a
  // No-op — or re-lay the file the assistant just formatted.
  await seedCommitted();
  // The record of the bytes just written, on the tab as well as on the seed: `configLayout`
  // Prefers the open tab's, and the tab's is the record of the file it opened, which the write has
  // Just replaced. The tab holds the config now; it holds the config's layout too.
  if (isJxnPath(projectConfigPath())) {
    // The text is the record of a `project.jxn`, and it reads, or it would not have been written.
    _source = text;
    _unwritable = null;
    tab.doc.source = text;
    _committed = text;
    return;
  }
  _layout = deriveJsonLayout(text);
  tab.doc.layout = _layout;
  _committed = serializeProjectConfig(config);
}

/**
 * Read the project file again after the app's own refactor pass rewrote it.
 *
 * A rename repairs the references the project file holds (`defaults.layout` among them) on disk.
 * The configuration in memory still names the old path, and the next settings commit would write it
 * back. A tab with unsaved authoring is left alone and said so.
 */
export async function reloadProjectConfig(): Promise<void> {
  const path = projectConfigPath();
  if (openConfigTab()?.doc.dirty) {
    notify.error(
      `${path} was updated on disk, and its tab has unsaved changes. Revert the tab to take the ` +
        "new references.",
      { key: `save:${path}`, path, source: "Settings" },
    );
    return;
  }
  const text = await getPlatform().readFile(path);
  await adoptProjectConfig(parseProjectSource(text, path), text);
}

/**
 * Why the project file must not be written now, or null when it may be.
 *
 * A folder holding both project files has no file a save could go to without leaving the other
 * looking live, and a `project.jxn` that does not read would be replaced by the configuration the
 * app was loaded with, losing whatever the author was in the middle of (`site-architecture.md`
 * §2.3).
 */
function writeRefusal(): string | null {
  if (hasProjectFileConflict()) {
    return projectFileConflict("this project's folder");
  }
  return _unwritable === null
    ? null
    : `it does not read, so saving would replace it. Fix the file first: ${_unwritable}`;
}
