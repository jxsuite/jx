/** Argument parsing for the create-jxsuite CLI, split out so it can be unit-tested in isolation. */

export interface CliArgs {
  /** Destination directory (first non-flag argument). */
  dest?: string;
  /** Starter template id from `--template <id>` / `--template=<id>`. */
  template?: string;
  /** `--yes` / `-y`: ask nothing, and take the default for whatever the flags leave unsaid. */
  yes?: boolean;
  /** `--help` / `-h`. */
  help?: boolean;
  /** Why the arguments could not be read, when they could not. */
  error?: string;
}

/**
 * Parse the create-jxsuite argument list: the first non-flag token is the destination directory;
 * `--template <id>` or `--template=<id>` selects a starter template; `--yes` or `-y` skips the
 * prompts. An option there is not, or a second positional, is an error: a misspelled flag would
 * otherwise become the directory, or be ignored.
 *
 * @param {string[]} argv - Arguments after the node/script path (i.e. process.argv.slice(2))
 * @returns {CliArgs}
 */
export function parseCliArgs(argv: string[]): CliArgs {
  const positional: string[] = [];
  let template: string | undefined;
  let yes = false;
  let help = false;
  let error: string | undefined;
  // One iterator drives the loop, so `--template` can consume its value token with next().
  const tokens = argv.values();
  for (const arg of tokens) {
    if (arg === "--template") {
      template = tokens.next().value;
      if (template === undefined || template.startsWith("-")) {
        error ??= "--template needs a template id";
      }
    } else if (arg.startsWith("--template=")) {
      template = arg.slice("--template=".length);
    } else if (arg === "--yes" || arg === "-y") {
      yes = true;
    } else if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg.startsWith("-")) {
      error ??= `Unknown option: ${arg}`;
    } else {
      positional.push(arg);
    }
  }
  const args: CliArgs = {};
  const [dest, extra] = positional;
  if (extra !== undefined) {
    error ??=
      `Unexpected argument: ${extra}. With \`npm create\`, put \`--\` before the options. ` +
      `Quote a folder name that has spaces.`;
  }
  if (dest !== undefined) {
    args.dest = dest;
  }
  if (template !== undefined) {
    args.template = template;
  }
  if (yes) {
    args.yes = true;
  }
  if (help) {
    args.help = true;
  }
  if (error !== undefined) {
    args.error = error;
  }
  return args;
}

/** The production URL as typed, with `https://` added to a bare domain; blank when it is no URL. */
export function siteUrl(typed: string): string {
  const text = typed.trim();
  if (!text) {
    return "";
  }
  const url = /^https?:\/\//iu.test(text) ? text : `https://${text}`;
  return URL.canParse(url) ? url : "";
}

/**
 * A path as a shell takes it in `cd`.
 *
 * @param path - The folder as it was typed
 * @param platform - `process.platform`: Windows shells take double quotes
 */
export function shellPath(path: string, platform: string = process.platform): string {
  // A backslash separates folders on Windows. To a POSIX shell it escapes, so there it is quoted.
  const plain = platform === "win32" ? /^[\w./\\:~@-]+$/u : /^[\w./:~@-]+$/u;
  if (plain.test(path)) {
    return path;
  }
  return platform === "win32" ? `"${path}"` : `'${path.replaceAll("'", String.raw`'\''`)}'`;
}
