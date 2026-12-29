/** The keys of a definition that belong to no provider, checked and with their defaults (§3). */

import { StoreError } from "@jxsuite/schema/asset-store";
import { storeAddress } from "./provider.ts";
import type { StorageProvider, StoreConnection } from "./provider.ts";
import type { StoreSettings } from "./store.ts";

/** A key that takes one of a few values, or its default when absent. */
function choice<T extends string>(
  connection: StoreConnection,
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const value = connection[key];
  if (value === undefined) {
    return fallback;
  }
  const found = allowed.find((option) => option === value);
  if (found === undefined) {
    throw new StoreError(
      "config",
      `Store "${connection.$name}": "${key}" must be ${allowed.map((o) => `"${o}"`).join(" or ")}.`,
    );
  }
  return found;
}

/** A definition's shared settings, or a `config` error naming the store and the fix. */
export function settingsOf(connection: StoreConnection, provider: StorageProvider): StoreSettings {
  const { $name: name, maxWidth } = connection;
  const siteOnly = provider.publicUrls === false;
  const delivery = choice(
    connection,
    "delivery",
    siteOnly ? ["site"] : ["store", "site"],
    siteOnly ? "site" : "store",
  );
  if (delivery === "store" && connection.publicUrl === undefined) {
    throw new StoreError(
      "config",
      `Store "${name}" is served from the store, which needs "publicUrl", the address its files are ` +
        `publicly readable at. Set it, or set "delivery" to "site" to copy the files into the site.`,
    );
  }
  const settings: StoreSettings = {
    delivery,
    name,
    publicUrl: delivery === "store" ? storeAddress(connection, "publicUrl") : null,
    uploads: connection.uploads === true,
    variants: choice(connection, "variants", ["add", "build", "site"], "add"),
  };
  if (maxWidth !== undefined) {
    if (!Number.isInteger(maxWidth) || Number(maxWidth) < 1) {
      throw new StoreError(
        "config",
        `Store "${name}": "maxWidth" must be a whole number of pixels.`,
      );
    }
    settings.maxWidth = Number(maxWidth);
  }
  return settings;
}
