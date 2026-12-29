/**
 * The `Storage` section-owner class: a project's named external stores (specs/storage.md §3).
 *
 * @docs framework/site/external-stores
 */

import { STORE_NAME, StoreError } from "@jxsuite/schema/asset-store";
import type { AssetStore } from "@jxsuite/schema/asset-store";
import type {
  EnvRequirement,
  ImplementationExport,
  StoresContext,
} from "@jxsuite/schema/format-registry";
import { isFunction, isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue, JxHeadEntry } from "@jxsuite/schema/types";
import type { StorageProvider, StoreConnection } from "./provider.ts";
import { settingsOf } from "./settings.ts";
import { ProviderStore } from "./store.ts";

/** What `stores` reads from its host's context. */
export type StorageContext = Pick<StoresContext, "root" | "env" | "connectors">;

/** The definitions of a section value, or none for a value that is not a map of them. */
function definitions(sectionValue: JsonValue | null): [name: string, def: JsonObject][] {
  return isJsonObject(sectionValue)
    ? Object.entries(sectionValue).flatMap(([name, def]) =>
        isJsonObject(def) ? [[name, def]] : [],
      )
    : [];
}

function providerOf(
  connection: StoreConnection,
  connectors: StorageContext["connectors"],
): StorageProvider {
  const candidate: ImplementationExport | null | undefined = connectors[connection.provider];
  if (!isFunction(candidate?.open)) {
    throw new StoreError(
      "config",
      `Store "${connection.$name}": no enabled extension provides "${connection.provider}" storage. ` +
        `Install the provider's package and add it to "extensions".`,
    );
  }
  /* SAFETY: `open` was just checked callable, and a class reaches this map only by declaring
     `connector.kind: "storage"`, which is its promise of StorageProvider (specs/storage.md §2). */
  return candidate as ImplementationExport & StorageProvider;
}

// oxlint-disable-next-line typescript/no-extraneous-class, unicorn/no-static-only-class -- the extension capability contract dispatches static methods on the class export named by the descriptor title (specs/extensions.md §6.1)
export class Storage {
  /**
   * Every declared store. A definition that is wrong throws, naming the store and the fix; nothing
   * is contacted and no secret is read until a store is used.
   *
   * @param {JsonValue | null} sectionValue - The project.json `storage` section value
   * @param {StorageContext} ctx - Host context (specs/extensions.md §8.7)
   * @returns {AssetStore[]}
   */
  static stores(sectionValue: JsonValue | null, ctx: StorageContext): AssetStore[] {
    const stores = definitions(sectionValue).map(([name, def]) => {
      if (!STORE_NAME.test(name)) {
        throw new StoreError(
          "config",
          `Store "${name}": a store's name is part of its URLs, so it may hold only lowercase ` +
            `letters, digits and "-", and starts with a letter or digit.`,
        );
      }
      const connection: StoreConnection = { ...def, $name: name, provider: String(def.provider) };
      const provider = providerOf(connection, ctx.connectors);
      return new ProviderStore(settingsOf(connection, provider), ctx.root, () =>
        provider.open(connection, ctx.env ?? {}),
      );
    });
    const first = stores.filter((store) => store.uploads).map((store) => `"${store.name}"`);
    if (first.length > 1) {
      throw new StoreError(
        "config",
        `Stores ${first.join(" and ")} both set "uploads". New media goes to one store first.`,
      );
    }
    return stores;
  }

  /**
   * A `preconnect` to each origin visitors load media from, so the first picture on a page does not
   * wait for the connection as well (§7).
   *
   * @param {JsonValue | null} sectionValue - The project.json `storage` section value
   * @returns {JxHeadEntry[]}
   */
  static head(sectionValue: JsonValue | null): JxHeadEntry[] {
    const origins = definitions(sectionValue).flatMap(([, { delivery, publicUrl }]) =>
      delivery !== "site" && isString(publicUrl) && URL.canParse(publicUrl)
        ? [new URL(publicUrl).origin]
        : [],
    );
    return [...new Set(origins)].map((href) => ({
      attributes: { href, rel: "preconnect" },
      tagName: "link",
    }));
  }

  /**
   * The variables the declared stores read: every definition key ending in `Env` (§3).
   *
   * @param {JsonValue | null} sectionValue - The project.json `storage` section value
   * @returns {EnvRequirement[]}
   */
  static env(sectionValue: JsonValue | null): EnvRequirement[] {
    return definitions(sectionValue).flatMap(([name, def]) =>
      Object.entries(def).flatMap(([key, value]) =>
        key.endsWith("Env") && isString(value) && value !== ""
          ? [{ description: `Store "${name}" (${key})`, name: value, secret: true }]
          : [],
      ),
    );
  }
}
