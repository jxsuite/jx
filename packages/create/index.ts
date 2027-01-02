#!/usr/bin/env node
/**
 * Scaffold a new Jx project.
 *
 * Usage: bun create @jxsuite my-site
 *
 * Published as `dist/cli.js`, which `bin/create-jxsuite.js` loads: Node refuses to strip types from
 * a file under `node_modules`, so a bin that names this source crashes wherever Node is installed.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { basename, resolve } from "node:path";
import { listStarters } from "@jxsuite/starters";
import { parseCliArgs } from "./cli-args";
import { generateProject } from "./generate";
import { isTemplateId, listTemplates } from "./templates";
import type { ProjectOptions } from "./generate";
import type { TemplateId } from "./templates";

// The first non-flag arg is the destination; --template <id> selects a starter (skips the prompt);
// --yes takes the default for everything else.
const {
  dest,
  template: templateFlag,
  yes = false,
  help,
  error: argsError,
} = parseCliArgs(process.argv.slice(2));
const USAGE = "Usage: bun create @jxsuite <directory> [--template <id>] [--yes]";
if (help) {
  console.log(USAGE);
  process.exit(0);
}
if (argsError !== undefined || !dest) {
  console.error(argsError === undefined ? USAGE : `${argsError}\n${USAGE}`);
  process.exit(1);
}

// Without a terminal the prompts read end-of-file, and the process used to exit 0 having written
// Nothing. A script or an agent has to be told instead.
if (!yes && !stdin.isTTY) {
  console.error(
    "Cannot ask for the project details: input is not a terminal. Pass --yes to accept the defaults.",
  );
  process.exit(1);
}

const destPath = resolve(dest);
const dirName = basename(destPath);

// Said before the questions rather than after all of them have been answered.
if (
  existsSync(destPath) &&
  !(statSync(destPath).isDirectory() && readdirSync(destPath).length === 0)
) {
  console.error(
    `${destPath} already exists and is not an empty folder, so nothing was written. Pick another name.`,
  );
  process.exit(1);
}

/** The production URL as typed, with `https://` added to a bare domain; blank when it is no URL. */
function siteUrl(typed: string): string {
  const text = typed.trim();
  if (!text) {
    return "";
  }
  const url = /^https?:\/\//iu.test(text) ? text : `https://${text}`;
  if (URL.canParse(url)) {
    return url;
  }
  console.log(
    `"${text}" is not a web address, so the default is used. Edit \`url\` in project.jxn.`,
  );
  return "";
}

/** A path as a shell takes it in `cd`. */
const shellPath = (path: string) => {
  // A backslash and a drive's colon are part of a Windows path, which takes double quotes.
  if (/^[\w./\\:~@-]+$/u.test(path)) {
    return path;
  }
  return process.platform === "win32" ? `"${path}"` : `'${path.replaceAll("'", String.raw`'\''`)}'`;
};

// The interactive flow runs inside an async function rather than via top-level await: when a test
// Pulls this entry in with a dynamic import(), Bun's test runtime drops the continuation after a
// Top-level await (it never resumes on Windows), leaving the prompts and generate step unexecuted.
// `ready` lets the test await the same sequence. The no-arg usage guard stays at module scope so a
// Bare invocation still exits during evaluation.
async function main() {
  const rl = yes ? null : createInterface({ input: stdin, output: stdout });
  /** One prompt's answer; blank, which every prompt reads as its default, under `--yes`. */
  const ask = async (prompt: string) => (rl ? rl.question(prompt) : "");

  const name = (await ask(`Project name (${dirName}): `)) || dirName;
  const description = await ask("Description: ");
  const url = siteUrl(await ask("Production URL (https://example.com): "));

  const starters = listStarters();
  const templates = listTemplates();
  let starter = "blank";
  let template: TemplateId = "blank";
  if (templateFlag !== undefined) {
    // Non-interactive: honor --template — built-in template ids win over starter ids, and an
    // Unknown id falls back to blank.
    if (isTemplateId(templateFlag)) {
      template = templateFlag;
    } else if (starters.some((s) => s.id === templateFlag)) {
      starter = templateFlag;
    }
  } else if (rl) {
    console.log("\nStart from a template:");
    for (const [i, t] of templates.entries()) {
      console.log(`  ${i + 1}) ${t.name}${i === 0 ? " (default)" : ""}`);
    }
    for (const [i, s] of starters.entries()) {
      console.log(`  ${i + templates.length + 1}) ${s.name} — ${s.tagline}`);
    }
    const templateChoice = await ask("Template [1]: ");
    const idx = Math.trunc(Number(templateChoice));
    if (idx >= 2 && idx <= templates.length) {
      template = templates[idx - 1]?.id ?? "blank";
    } else if (idx > templates.length && idx <= templates.length + starters.length) {
      starter = starters[idx - templates.length - 1]?.id ?? "blank";
    }
  }

  if (rl) {
    console.log(`
Deployment adapter:
  1) static (default)
  2) cloudflare-pages
  3) node
  4) bun
  5) cloudflare-workers
`);
  }
  const adapterChoice = await ask("Adapter [1]: ");
  rl?.close();

  const adapterMap = new Map<string, NonNullable<ProjectOptions["adapter"]>>([
    ["1", "static"],
    ["2", "cloudflare-pages"],
    ["3", "node"],
    ["4", "bun"],
    ["5", "cloudflare-workers"],
  ]);
  const adapter = adapterMap.get(adapterChoice) ?? "static";

  await generateProject(destPath, { adapter, description, name, starter, template, url });

  console.log(`
Project created at ${destPath}

Next steps:
  cd ${shellPath(dest!)}
  bun install
  bun run dev
`);
}

// oxlint-disable-next-line unicorn/prefer-top-level-await
export const ready = main().catch((error: Error) => {
  // Ctrl+C or Ctrl+D at a question.
  if (error.name === "AbortError") {
    console.error("\nCancelled. Nothing was written.");
    process.exit(130);
  } else {
    console.error(`Could not create the project: ${error.message}`);
    process.exit(1);
  }
});
