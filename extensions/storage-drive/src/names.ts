/** The path segment each file of a Drive folder has (specs/storage.md §4, §10.2). */

import { FOLDER } from "./client.ts";
import type { DriveFile } from "./client.ts";

/** A file with its name in the store. */
export interface NamedFile {
  file: DriveFile;
  name: string;
  /** The name with the file's id, which it has while an older file has the plain one. */
  longName: string;
}

/** What Google makes for its own applications: documents, shortcuts, maps. They hold no bytes. */
const GOOGLE = "application/vnd.google-apps.";

/** By name, with the numbers in names counted: `photo 2` is before `photo 10`. */
const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

const isFolder = ({ mimeType }: DriveFile) => mimeType === FOLDER;
const age = ({ createdTime, id }: DriveFile) => `${createdTime} ${id}`;

/** A name as one path segment. Drive allows every character, and `Kitchen/Bath` is a common name. */
function segmentOf(name: string): string {
  // oxlint-disable-next-line eslint/no-control-regex -- control characters are what is replaced
  const safe = name.replaceAll(/[/\\\u0000-\u001F\u007F]|%(?=2[ef])/giu, "-");
  return /^\.{0,2}$/.test(safe) ? "-" : safe;
}

/** A name with the file's id before its extension. */
function withId(name: string, id: string, folder: boolean): string {
  const extension = folder ? "" : (/\.[a-z0-9]{1,8}$/i.exec(name)?.[0] ?? "");
  return `${name.slice(0, name.length - extension.length)}~${id}${extension}`;
}

/**
 * Name the files of one folder: folders first, then files, each by name.
 *
 * Of several with one name the oldest keeps it, so a file added later never takes the address of
 * one a page already uses.
 *
 * @param {readonly DriveFile[]} files - Everything in the folder
 * @returns {NamedFile[]}
 */
export function nameFiles(files: readonly DriveFile[]): NamedFile[] {
  const taken = new Set<string>();
  const named: NamedFile[] = [];
  for (const file of files.toSorted((a, b) => (age(a) < age(b) ? -1 : 1))) {
    if (file.mimeType.startsWith(GOOGLE) && !isFolder(file)) {
      continue;
    }
    const plain = segmentOf(file.name);
    const longName = withId(plain, file.id, isFolder(file));
    const name = taken.has(plain) ? longName : plain;
    taken.add(name);
    named.push({ file, longName, name });
  }
  return named.toSorted(
    (a, b) => Number(isFolder(b.file)) - Number(isFolder(a.file)) || byName.compare(a.name, b.name),
  );
}
