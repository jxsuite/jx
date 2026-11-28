/**
 * Moving a Files-tree entry without a drag: the pending cut, the one predicate every move reads,
 * and the `file.cut` / `file.paste` records (studio-ui-guidelines.md §8.2, studio.md §9.1.1).
 *
 * The tree's drag was the only way to put a file into a folder short of typing a path into Rename,
 * and WCAG 2.2 SC 2.5.7 wants a route without one. That route is Cut, then Paste, which is the
 * model the Outline already has. Both are `context/file` records from the start, so the row menu,
 * the palette-less agent surface and the permission sheet all see them.
 *
 * DOM-free at module scope, because it joins `appCommandSet()`: the move itself is a dependency
 * (`files.ts` hands over `moveFileEntry`), so a bare Bun process can import this and list the
 * records.
 *
 * @docs studio/interface
 */

import { argsSchema, stringArg, stringProperty } from "../commands/command-args";
import { dismiss, notify } from "../services/notify";
import type { AnyCommand, CommandRegistry } from "../commands/registry";

/** The parent directory of a path, with either slash spelling; `.` for the project root. */
export function parentDir(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash === -1 ? "." : normalized.slice(0, lastSlash);
}

/**
 * Whether the tree will move `srcPath` into `targetDir` — the ONE predicate behind every answer a
 * move gives: which rows light up under a drag, which drops the monitor performs, whether the
 * background offers the project root, and where Paste is offered and allowed.
 *
 * Four refusals, and the third is the one nothing used to say. A directory is not a place inside
 * itself; an entry already in a directory (at any depth) has nowhere to go by being dropped on it;
 * a directory may not be moved into its own descendant, which is a rename onto a path underneath
 * the thing being renamed and which the tree happily offered until the server answered 500; and an
 * entry already directly in the target is a no-op — the case that spelled `.` for the root.
 *
 * Both sides are normalised first: `assets\logo.png` and `assets/logo.png` name one entry, and a
 * predicate that agreed with itself only on one of the two spellings is a predicate with a hole.
 */
export function canMoveInto(srcPath: string, targetDir: string): boolean {
  const src = srcPath.replaceAll("\\", "/");
  const dir = targetDir.replaceAll("\\", "/");
  if (!src || src === dir) {
    return false;
  }
  if (src.startsWith(`${dir}/`) || dir.startsWith(`${src}/`)) {
    return false;
  }
  return parentDir(src) !== dir;
}

/** Where `src` lands when moved into `dir`: its own name under the directory, never `./name`. */
export function movedPath(src: string, dir: string): string {
  const name = src.replaceAll("\\", "/").split("/").pop() ?? src;
  return dir === "." ? name : `${dir}/${name}`;
}

// ─── The pending cut ─────────────────────────────────────────────────────────

let cut: { path: string; toast: string } | null = null;

/** The path waiting for a Paste, or null. */
export function cutEntry(): string | null {
  return cut?.path ?? null;
}

/**
 * Set or clear the pending cut. Setting a new one replaces the old, and every way of clearing the
 * cut dismisses the toast that announced it, so the toast never outlives what it says.
 */
export function setCutEntry(path: string | null, toast?: string): void {
  if (cut) {
    dismiss(cut.toast);
  }
  cut = path === null ? null : { path, toast: toast ?? "" };
}

/** Forget the cut when it is `path` or lies under it: that entry is gone or has a new name. */
export function forgetCut(path: string): void {
  if (cut && (cut.path === path || cut.path.startsWith(`${path}/`))) {
    setCutEntry(null);
  }
}

// ─── The records ─────────────────────────────────────────────────────────────

/** What the two records need from the tree. */
export interface FileMoveDeps {
  /** Move an entry; resolves whether it landed. Reports its own outcome. */
  move: (from: string, to: string) => Promise<boolean>;
  repaint: () => void;
}

/** Deps for a caller that only lists the records. */
export function noopFileMoveDeps(): FileMoveDeps {
  return { move: () => Promise.resolve(false), repaint: () => {} };
}

/** `file.cut` and `file.paste`. */
export function fileMoveCommands(deps: FileMoveDeps): AnyCommand[] {
  return [
    {
      args: argsSchema({
        entry: stringProperty("Project-relative path of the file or folder to cut."),
      }),
      category: "File",
      group: "2_move",
      id: "file.cut",
      level: "project",
      // Not the palette: `paletteArgs` cannot prompt for a free-text path, as `file.convertFormat`
      // Records.
      menus: ["context/file"],
      requires: "an open project",
      run: (_ctx, args) => {
        const entry = stringArg("file.cut", args, "entry");
        const name = entry.split("/").pop() ?? entry;
        const record = notify.info(`Cut ${name}. Paste it into a folder to move it.`, {
          key: "file-clipboard",
          source: "Files",
        });
        setCutEntry(entry, record.id);
        deps.repaint();
      },
      title: "Cut",
      undo: "none",
      when: (ctx) => ctx.project.open,
    },
    {
      args: argsSchema({
        into: stringProperty("Project-relative folder to move the cut entry into."),
      }),
      category: "File",
      enablement: () => cutEntry() !== null,
      group: "2_move",
      id: "file.paste",
      level: "project",
      menus: ["context/file"],
      requires: "a file or folder cut in the Files tree",
      run: async (_ctx, args) => {
        const into = stringArg("file.paste", args, "into");
        // `enablement` keeps this from running with nothing cut; an empty source is refused below
        // Like any other impossible target.
        const source = cutEntry() ?? "";
        if (!canMoveInto(source, into)) {
          throw new RangeError(
            `command "file.paste" argument "into": "${source}" cannot be moved into "${into}".`,
          );
        }
        // Cleared only when the move landed, so a failed paste can be retried.
        if (await deps.move(source, movedPath(source, into))) {
          setCutEntry(null);
        }
      },
      title: "Paste",
      undo: "none",
      when: (ctx) => ctx.project.open,
    },
  ];
}

/** Register the pair. */
export function registerFileMoveCommands(registry: CommandRegistry, deps: FileMoveDeps): void {
  registry.registerAll(fileMoveCommands(deps));
}
