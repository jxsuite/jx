/**
 * The entry form of a section whose entries name a provider (specs/extensions.md §9.1, §12).
 *
 * The section's owner knows the keys every entry has; each provider, from an extension of its own,
 * knows the rest. The form is the two together for the provider the entry names now, which is what
 * the composed project schema checks the entry against.
 */

import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { SectionProvider } from "@jxsuite/schema/format-registry";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import type { JsonSchema, RenderFormOptions } from "../ui/schema-form";

type FieldUi = NonNullable<RenderFormOptions["ui"]>;

/** What an entry's form is drawn from. */
export interface EntryForm {
  schema: JsonSchema;
  ui: FieldUi;
}

function named(
  providers: readonly SectionProvider[],
  name: JsonValue | undefined,
): SectionProvider | undefined {
  return providers.find(({ provider }) => provider === name);
}

/** The keys a provider declares. */
function propertiesOf(provider: SectionProvider | undefined): JsonObject {
  const properties = provider?.entrySchema.properties;
  return isJsonObject(properties) ? properties : {};
}

/**
 * One entry's form: the provider as a choice, that provider's keys, then the section's own.
 *
 * @param {JsonSchema} schema - The section's schema for an entry
 * @param {FieldUi} ui - The section's control overrides
 * @param {readonly SectionProvider[]} providers - Every enabled provider; none leaves both as given
 * @param {JsonValue | undefined} current - The entry's `provider`
 */
export function providerForm(
  schema: JsonSchema,
  ui: FieldUi,
  providers: readonly SectionProvider[],
  current: JsonValue | undefined,
): EntryForm {
  if (providers.length === 0) {
    return { schema, ui };
  }
  const chosen = named(providers, current);
  const { provider, ...shared } = schema.properties ?? {};
  const required = chosen?.entrySchema.required;
  const enumLabels = Object.fromEntries(providers.map((item) => [item.provider, item.label]));
  /* SAFETY: a provider's `entrySchema` and `ui` come from its class descriptor, whose vocabulary
     (extensions.md §9.1, §12) is the one the section's own descriptor is read with; the form engine
     degrades a member it cannot read to its default control. */
  const own = propertiesOf(chosen) as Record<string, JsonSchema>;
  // SAFETY: as above.
  const ownUi = (chosen?.ui ?? {}) as FieldUi;
  return {
    schema: {
      ...schema,
      properties: { provider: provider ?? { type: "string" }, ...own, ...shared },
      required: [
        ...(schema.required ?? []),
        ...(Array.isArray(required) ? required.filter((key) => isString(key)) : []),
      ],
    },
    ui: { ...ui, ...ownUi, provider: { enum: Object.keys(enumLabels), enumLabels } },
  };
}

/**
 * The keys an entry holds only for the provider it stops naming. They mean nothing to the next one,
 * and the project schema refuses a key nobody declares.
 *
 * @param {JsonObject} entry - The entry as it stands
 * @param {JsonValue | undefined} next - The provider it is about to name
 * @param {JsonSchema} schema - The section's schema for an entry
 * @param {readonly SectionProvider[]} providers
 * @returns {string[]}
 */
export function leftoverKeys(
  entry: JsonObject,
  next: JsonValue | undefined,
  schema: JsonSchema,
  providers: readonly SectionProvider[],
): string[] {
  const kept = { ...schema.properties, ...propertiesOf(named(providers, next)) };
  return Object.keys(propertiesOf(named(providers, entry.provider))).filter(
    (key) => key in entry && !(key in kept),
  );
}
