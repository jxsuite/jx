/** The connection test every provider answers with (specs/storage.md §9). */

import { randomUUID } from "node:crypto";
import { RESERVED_STORE_DIR, StoreError, encodeStorePath } from "@jxsuite/schema/asset-store";
import type { HostEnvironment, TestConnectionResult } from "@jxsuite/schema/format-registry";
import { errorMessage } from "@jxsuite/schema/parse";
import type { JsonObject } from "@jxsuite/schema/types";
import type { StorageProvider, StoreBackend, StoreConnection } from "./provider.ts";
import { settingsOf } from "./settings.ts";

const PUBLIC_MS = 15_000;

/**
 * Try what a definition asks for: read the store, add a file and remove it, and, when the store
 * serves visitors itself, read that file at its public address.
 *
 * A connection that can only read passes, and says so, because a gallery or a content folder needs
 * no more.
 *
 * @param {StorageProvider} provider
 * @param {JsonObject} definition - The section entry, with the `$name` its host adds
 * @param {HostEnvironment} env
 * @returns {Promise<TestConnectionResult>}
 */
export async function testStore(
  provider: StorageProvider,
  definition: JsonObject,
  env: HostEnvironment,
): Promise<TestConnectionResult> {
  const connection: StoreConnection = {
    ...definition,
    $name: String(definition.$name),
    provider: String(definition.provider),
  };
  try {
    const { publicUrl } = settingsOf(connection, provider);
    const backend = provider.open(connection, env);
    const { entries } = await backend.list("");
    const probe = await addProbe(backend);
    const detail = [
      probe.refused === null
        ? "Files can be read and added."
        : `Files can be read but not added: ${probe.refused}`,
    ];
    try {
      if (publicUrl !== null) {
        const path = probe.path ?? entries.find((entry) => entry.type === "file")?.path;
        if (path === undefined) {
          detail.push(`There was no file to try at ${publicUrl}.`);
        } else {
          const reason = await publicProblem(`${publicUrl}/${encodeStorePath(path)}`);
          if (reason !== null) {
            return {
              error:
                `${detail.join(" ")} But visitors cannot read them at ${publicUrl} (${reason}). Make ` +
                `the files publicly readable there, or set "delivery" to "site" to copy them into the site.`,
              ok: false,
            };
          }
          detail.push(`Visitors can read them at ${publicUrl}.`);
        }
      }
    } finally {
      if (probe.path !== null) {
        const left = await removeProbe(backend, probe.path);
        if (left !== null) {
          detail.push(left);
        }
      }
    }
    return { detail: detail.join(" "), ok: true };
  } catch (error) {
    return { error: errorMessage(error), ok: false };
  }
}

/** Add a small file in the reserved area, where no listing shows it. */
async function addProbe(
  backend: StoreBackend,
): Promise<{ path: string; refused: null } | { path: null; refused: string }> {
  const { write } = await backend.capabilities();
  if (!write) {
    return { path: null, refused: "this connection is read-only." };
  }
  const path = `${RESERVED_STORE_DIR}/connection-test-${randomUUID()}.txt`;
  try {
    await backend.write(path, new Blob(["A connection test. Safe to delete.\n"]), {
      cacheControl: "no-store",
      mediaType: "text/plain",
    });
    return { path, refused: null };
  } catch (error) {
    if (error instanceof StoreError && ["denied", "unsupported"].includes(error.code)) {
      return { path: null, refused: error.message };
    }
    throw error;
  }
}

async function removeProbe(backend: StoreBackend, path: string): Promise<string | null> {
  try {
    await backend.remove(path);
    return null;
  } catch (error) {
    return `The test file ${path} could not be removed: ${errorMessage(error)}`;
  }
}

/** Why a visitor cannot load an address, or null when one can. */
async function publicProblem(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(PUBLIC_MS) });
    await response.body?.cancel();
    return response.ok ? null : `HTTP ${response.status}`;
  } catch (error) {
    return errorMessage(error);
  }
}
