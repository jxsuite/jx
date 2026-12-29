/**
 * The `drive` storage provider: a Google Drive folder shared with a service account
 * (specs/storage.md §10.2).
 *
 * Drive keys files by id and lets two in one folder share a name, so a path is found by listing the
 * folders on the way to it.
 */

import { eachStoreRequest } from "@jxsuite/schema/asset-store";
import type { HostEnvironment, TestConnectionResult } from "@jxsuite/schema/format-registry";
import type { JsonObject } from "@jxsuite/schema/types";
import {
  StoreError,
  bodyOf,
  requireSecret,
  requireSetting,
  testStore,
} from "@jxsuite/storage/provider";
import type {
  BackendWriteOptions,
  ByteRange,
  StoreBackend,
  StoreCapabilities,
  StoreConnection,
  StoreEntry,
  StoreErrorCode,
  StoreListing,
} from "@jxsuite/storage/provider";
import { DriveClient, FILE_FIELDS, FOLDER } from "./client.ts";
import type { DriveFile } from "./client.ts";
import { nameFiles } from "./names.ts";
import type { NamedFile } from "./names.ts";
import { readServiceAccount } from "./service-account.ts";

/** How long a folder's listing is used again. It covers a burst: a page's images, a build. */
const LISTING_MS = 10_000;

/** How long what the root folder is, and what it allows, is used again. */
const ROOT_MS = 60_000;

/** How long a change made here is trusted over a listing, which can be a moment behind it. */
const SETTLE_MS = 30_000;

/** How many folders one request lists. */
const FOLDERS_AT_ONCE = 40;

const PAGE = "1000";

/** The folder a definition names, as the API answers it. */
interface RootFolder {
  mimeType: string;
  /** The Shared Drive it is on; absent for a folder in a person's own Drive. */
  driveId?: string;
  capabilities?: { canAddChildren?: boolean };
}

interface Listing {
  read: number;
  files: Promise<DriveFile[]>;
}

/** A change made here: the file as it now is, or null when it was removed. */
interface Change {
  file: DriveFile | null;
  made: number;
}

const joined = (dir: string, name: string) => (dir === "" ? name : `${dir}/${name}`);

/** A path as its folder and its last segment. */
function split(path: string) {
  const slash = path.lastIndexOf("/");
  return { dir: path.slice(0, Math.max(slash, 0)), name: path.slice(slash + 1) };
}

function entryOf(file: DriveFile, path: string): StoreEntry {
  const folder = file.mimeType === FOLDER;
  const entry: StoreEntry = {
    modified: file.modifiedTime,
    path,
    // Every file with bytes has a checksum; the time stands in for one Drive has yet to make.
    revision: folder ? "" : (file.md5Checksum ?? file.modifiedTime),
    size: Number(file.size ?? 0),
    sourceId: file.id,
    type: folder ? "directory" : "file",
  };
  if (file.description) {
    entry.description = file.description;
  }
  if (!folder) {
    entry.mediaType = file.mimeType;
    if (file.md5Checksum !== undefined) {
      entry.digest = file.md5Checksum;
    }
  }
  return entry;
}

class DriveBackend implements StoreBackend {
  readonly #store: string;
  readonly #email: string;
  readonly #client: DriveClient;
  /** The id of the folder the store is. */
  readonly #folder: string;
  readonly #listings = new Map<string, Listing>();
  readonly #changes = new Map<string, Change>();
  #root: { asked: number; answer: Promise<RootFolder> } | null = null;
  /** Set once Drive has refused to search several of the folders in one request. */
  #oneByOne = false;
  /** The last folder being made. One at a time, because Drive would make two of one name. */
  #making: Promise<void> = Promise.resolve();

  constructor(store: string, email: string, client: DriveClient, folder: string) {
    this.#store = store;
    this.#email = email;
    this.#client = client;
    this.#folder = folder;
  }

  async capabilities(): Promise<StoreCapabilities> {
    const write = (await this.readOnlyReason()) === null;
    return { copy: write, move: write, write };
  }

  /** Why nothing can be added to the folder, as a sentence, or null when it can be. */
  async readOnlyReason(): Promise<string | null> {
    const { capabilities, driveId } = await this.#rootFolder();
    if (driveId === undefined) {
      return (
        "The folder is in a personal Drive, and a service account has no storage of its own to add " +
        "files with. To add files from here, use a folder on a Shared Drive."
      );
    }
    return capabilities?.canAddChildren === true
      ? null
      : `To add files from here, give ${this.#email} the Content manager role on the Shared Drive.`;
  }

  async list(dir: string): Promise<StoreListing> {
    // A name can depend on every other in its folder, so a folder is always answered whole.
    const named = await this.#named(await this.#folderId(dir));
    return { entries: named.map(({ file, name }) => entryOf(file, joined(dir, name))) };
  }

  async walk(dir: string): Promise<StoreEntry[]> {
    const top = await this.#find(dir);
    const entries: StoreEntry[] = [];
    let folders = top?.mimeType === FOLDER ? [{ id: top.id, path: dir }] : [];
    while (folders.length > 0) {
      const listed = await this.#children(folders.map(({ id }) => id));
      const below: typeof folders = [];
      for (const { id, path } of folders) {
        for (const { file, name } of nameFiles(listed.get(id) ?? [])) {
          const entry = entryOf(file, joined(path, name));
          if (entry.type === "directory") {
            below.push({ id: file.id, path: entry.path });
          } else {
            entries.push(entry);
          }
        }
      }
      folders = below;
    }
    return entries;
  }

  async stat(path: string): Promise<StoreEntry | null> {
    const file = await this.#find(path);
    return file && entryOf(file, path);
  }

  async read(path: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    const file = await this.#find(path);
    if (!file || file.mimeType === FOLDER) {
      throw this.#missing(path);
    }
    const headers: Record<string, string> = {};
    if (range) {
      headers.range = `bytes=${range.first}-${range.last}`;
    }
    const response = await this.#orMissing(path, () => this.#client.download(file.id, headers));
    if (response.status === 416) {
      // Nothing of the file is in the range, which is no bytes and not a failure.
      await response.body?.cancel();
      return new Blob([]).stream();
    }
    return bodyOf(response);
  }

  async write(path: string, body: Blob, options: BackendWriteOptions): Promise<StoreEntry> {
    await this.#requireWrite();
    const { dir, name } = split(path);
    const parent = await this.#makeFolder(dir);
    const found = await this.#child(parent, name, true);
    if (found && (options.ifAbsent || found.mimeType === FOLDER)) {
      throw this.#used(path);
    }
    const upload = { body, mediaType: options.mediaType ?? "application/octet-stream" };
    const file = found
      ? await this.#client.replace(found.id, upload)
      : await this.#client.create({ mimeType: upload.mediaType, name, parents: [parent] }, upload);
    return entryOf(this.#changed(file), path);
  }

  async move(from: string, to: string): Promise<StoreEntry> {
    await this.#requireWrite();
    const source = split(from);
    const target = split(to);
    const sourceParent = await this.#find(source.dir);
    const file = sourceParent && (await this.#child(sourceParent.id, source.name, true));
    if (!file || file.mimeType === FOLDER) {
      throw this.#missing(from);
    }
    const parent = await this.#makeFolder(target.dir);
    if ((await this.#child(parent, target.name, true)) !== null) {
      throw this.#used(to);
    }
    const folders =
      parent === sourceParent.id ? {} : { addParents: parent, removeParents: sourceParent.id };
    const moved = await this.#orMissing(from, () =>
      this.#client.update(file.id, { name: target.name }, folders),
    );
    return entryOf(this.#changed(moved), to);
  }

  /** Into the trash, where Drive keeps it for 30 days: a role that may add files may do that too. */
  async remove(path: string): Promise<void> {
    await this.#requireWrite();
    const { dir, name } = split(path);
    const parent = await this.#find(dir);
    const file = parent && (await this.#child(parent.id, name, true));
    if (!file || file.mimeType === FOLDER) {
      return;
    }
    try {
      await this.#client.update(file.id, { trashed: true });
    } catch (error) {
      if (!(error instanceof StoreError && error.code === "not-found")) {
        throw error;
      }
    }
    this.#changes.set(file.id, { file: null, made: Date.now() });
  }

  async #requireWrite(): Promise<void> {
    const reason = await this.readOnlyReason();
    if (reason !== null) {
      throw this.#error("unsupported", `files can only be read. ${reason}`);
    }
  }

  /** The folder the store is, which also says whether it is shared with the account at all. */
  async #rootFolder(): Promise<RootFolder> {
    if (this.#root === null || Date.now() - this.#root.asked > ROOT_MS) {
      this.#root = { answer: this.#askRoot(), asked: Date.now() };
    }
    try {
      return await this.#root.answer;
    } catch (error) {
      this.#root = null;
      throw error;
    }
  }

  async #askRoot(): Promise<RootFolder> {
    const fields = "mimeType,driveId,capabilities(canAddChildren)";
    let folder: RootFolder;
    try {
      folder = await this.#client.get<RootFolder>(`/${this.#folder}`, { fields });
    } catch (error) {
      if (error instanceof StoreError && error.code === "not-found") {
        throw this.#error(
          "config",
          `${this.#email} cannot see the folder. Check "folder", and share it with that address`,
        );
      }
      throw error;
    }
    if (folder.mimeType !== FOLDER) {
      throw this.#error("config", '"folder" names a file. Use the address of a folder');
    }
    return folder;
  }

  /** The file or folder at a path, or null. `""` is the store's own folder. */
  async #find(path: string): Promise<DriveFile | null> {
    await this.#rootFolder();
    let found: DriveFile | null = {
      createdTime: "",
      id: this.#folder,
      mimeType: FOLDER,
      modifiedTime: "",
      name: "",
    };
    for (const segment of path === "" ? [] : path.split("/")) {
      if (found?.mimeType !== FOLDER) {
        return null;
      }
      found = await this.#child(found.id, segment);
    }
    return found;
  }

  async #folderId(dir: string): Promise<string> {
    const folder = await this.#find(dir);
    if (folder?.mimeType !== FOLDER) {
      throw this.#missing(dir);
    }
    return folder.id;
  }

  /**
   * One name in a folder. A file still answers to its longer name once the other of the same name
   * has gone, so a page that uses it keeps working.
   */
  async #child(folder: string, name: string, fresh = false): Promise<DriveFile | null> {
    const named = await this.#named(folder, fresh);
    const found =
      named.find((entry) => entry.name === name) ?? named.find((entry) => entry.longName === name);
    return found?.file ?? null;
  }

  async #named(folder: string, fresh = false): Promise<NamedFile[]> {
    const listed = await this.#children([folder], fresh);
    return nameFiles(listed.get(folder) ?? []);
  }

  /** The files in each folder, from a recent listing unless `fresh`, with the changes made here. */
  async #children(ids: string[], fresh = false): Promise<Map<string, DriveFile[]>> {
    const now = Date.now();
    const wanted = ids.filter((id) => {
      const listing = this.#listings.get(id);
      return fresh || !listing || now - listing.read > LISTING_MS;
    });
    for (let start = 0; start < wanted.length; start += FOLDERS_AT_ONCE) {
      const some = wanted.slice(start, start + FOLDERS_AT_ONCE);
      const answer = this.#ask(some);
      for (const id of some) {
        this.#listings.set(id, { files: this.#ofFolder(answer, id, some.length === 1), read: now });
      }
    }
    const files = await Promise.all(
      ids.map(async (id) => (await this.#listings.get(id)?.files) ?? []),
    );
    return new Map(ids.map((id, i) => [id, this.#withChanges(id, files[i] ?? [])]));
  }

  async #ofFolder(answer: Promise<DriveFile[]>, id: string, alone: boolean): Promise<DriveFile[]> {
    try {
      const files = await answer;
      return alone ? files : files.filter((file) => file.parents?.includes(id));
    } catch (error) {
      // A failed listing is not kept, and the next ask tries again.
      this.#listings.delete(id);
      throw error;
    }
  }

  /**
   * What several folders hold. Drive refuses to search some folders together that it lists one by
   * one, so a refusal is asked again that way before it is believed.
   */
  async #ask(folders: string[]): Promise<DriveFile[]> {
    if (folders.length > 1 && !this.#oneByOne) {
      try {
        return await this.#search(folders);
      } catch (error) {
        if (!(error instanceof StoreError && error.code === "denied")) {
          throw error;
        }
      }
    }
    const lists = await eachStoreRequest(folders, (folder) => this.#search([folder]));
    this.#oneByOne ||= folders.length > 1;
    return lists.flat();
  }

  /** Every page of one search. */
  async #search(folders: string[]): Promise<DriveFile[]> {
    const within = folders.map((id) => `'${id}' in parents`).join(" or ");
    const query = {
      fields: `nextPageToken,files(${FILE_FIELDS})`,
      includeItemsFromAllDrives: "true",
      pageSize: PAGE,
      q: `(${within}) and trashed = false`,
    };
    const files: DriveFile[] = [];
    let next: string | undefined;
    do {
      const page: { files: DriveFile[]; nextPageToken?: string } = await this.#client.get(
        "",
        next === undefined ? query : { ...query, pageToken: next },
      );
      files.push(...page.files);
      next = page.nextPageToken;
    } while (next !== undefined);
    return files;
  }

  /** A folder's files as they are once the changes made here have reached its listing. */
  #withChanges(folder: string, listed: DriveFile[]): DriveFile[] {
    const oldest = Date.now() - SETTLE_MS;
    const files = new Map(listed.map((file) => [file.id, file]));
    for (const [id, { file, made }] of this.#changes) {
      if (made < oldest) {
        this.#changes.delete(id);
      } else if (!file?.parents?.includes(folder)) {
        files.delete(id);
      } else if ((files.get(id)?.modifiedTime ?? "") <= file.modifiedTime) {
        files.set(id, file);
      }
    }
    return [...files.values()];
  }

  #changed(file: DriveFile): DriveFile {
    this.#changes.set(file.id, { file, made: Date.now() });
    return file;
  }

  /** The id of a folder, made with those above it when it is not there. */
  async #makeFolder(dir: string): Promise<string> {
    const there = await this.#find(dir);
    if (there?.mimeType === FOLDER) {
      return there.id;
    }
    const before = this.#making;
    const making = (async () => {
      await before;
      return await this.#makeMissing(dir);
    })();
    this.#making = (async () => {
      try {
        await making;
      } catch {
        // Its own caller hears of it; the next folder is made all the same.
      }
    })();
    return await making;
  }

  async #makeMissing(dir: string): Promise<string> {
    let parent = this.#folder;
    for (const name of dir.split("/")) {
      const found = await this.#child(parent, name, true);
      if (found && found.mimeType !== FOLDER) {
        throw this.#used(dir);
      }
      const folder =
        found ??
        this.#changed(await this.#client.create({ mimeType: FOLDER, name, parents: [parent] }));
      parent = folder.id;
    }
    return parent;
  }

  /** A file that went after its folder was listed is missing, and the listing is out of date. */
  async #orMissing<T>(path: string, action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (error instanceof StoreError && error.code === "not-found") {
        this.#listings.clear();
        throw this.#missing(path);
      }
      throw error;
    }
  }

  #missing(path: string): StoreError {
    return new StoreError("not-found", `Store "${this.#store}" has nothing at "${path}".`);
  }

  #used(path: string): StoreError {
    return new StoreError("exists", `Store "${this.#store}" already has "${path}".`);
  }

  #error(code: StoreErrorCode, problem: string): StoreError {
    return new StoreError(
      code,
      `Store "${this.#store}": ${problem}${problem.endsWith(".") ? "" : "."}`,
    );
  }
}

/** The folder a definition names, by its address in a browser or by its id. */
function folderOf(connection: StoreConnection): string {
  const value = requireSetting(connection, "folder").trim();
  const id = /\/folders\/([\w-]+)/.exec(value)?.[1] ?? value;
  if (!/^[\w-]+$/.test(id)) {
    throw new StoreError(
      "config",
      `Store "${connection.$name}": "folder" is a folder's address in Google Drive, such as ` +
        `https://drive.google.com/drive/folders/<id>, or its id.`,
    );
  }
  return id;
}

/**
 * The connections open in this process. An editing host opens its stores for every request, and a
 * new connection would sign in and list every folder again for each image on a page.
 */
const open = new Map<string, DriveBackend>();

function connect(connection: StoreConnection, env: HostEnvironment): DriveBackend {
  const folder = folderOf(connection);
  const key = requireSecret(connection, "serviceAccountKeyEnv", env);
  const id = JSON.stringify([connection.$name, folder, key]);
  const held = open.get(id);
  if (held) {
    return held;
  }
  const account = readServiceAccount(key);
  if (account === null) {
    throw new StoreError(
      "config",
      `Store "${connection.$name}": ${String(connection.serviceAccountKeyEnv)} does not hold a ` +
        `service account's key. Set it to the whole contents of the JSON key file from Google, on ` +
        `one line, or to that file as Base64.`,
    );
  }
  const client = new DriveClient(connection.$name, account);
  const backend = new DriveBackend(connection.$name, account.email, client, folder);
  open.set(id, backend);
  return backend;
}

// oxlint-disable-next-line typescript/no-extraneous-class, unicorn/no-static-only-class -- the extension capability contract dispatches static methods on the class export named by the descriptor title (specs/extensions.md §6.1)
export class Drive {
  /** Drive has no address fit to serve a public site, so its files are always copied into it. */
  static readonly publicUrls = false;

  /** Read the definition and its secret. Contacts nothing. */
  static open(connection: StoreConnection, env: HostEnvironment): StoreBackend {
    return connect(connection, env);
  }

  /** @returns {Promise<TestConnectionResult>} What works, in a sentence, and why the rest does not */
  static async testConnection(
    connection: JsonObject,
    env: HostEnvironment,
  ): Promise<TestConnectionResult> {
    const result = await testStore(Drive, connection, env);
    if (!result.ok) {
      return result;
    }
    const definition = { ...connection, $name: String(connection.$name), provider: "drive" };
    const reason = await connect(definition, env).readOnlyReason();
    return reason === null ? result : { ...result, detail: `${result.detail} ${reason}` };
  }
}
