/**
 * Component-contract.ts — what a component's root says a page may reach from outside
 *
 * Pure reads over a document for the Logic tab's Observed Attributes section (studio.md §6.5). An
 * observed attribute writes the state entry its camel-cased name spells (spec.md §16.5), coerced by
 * the value the entry holds and not by its declared `type`, so every question here is asked of the
 * held value. The rules it inverts live in `@jxsuite/schema/guards`; the writers that keep the root
 * list and a typed entry's `attribute` in step are in `tabs/transact.ts`.
 *
 * @license MIT
 * @docs studio/logic/events
 */

import {
  attributeStateKey,
  isBoolean,
  isExpandedSignal,
  isJsonObject,
  isNumber,
  isPrivateStateKey,
  isString,
  isTemplateString,
  isObservedAttributeName,
  observedAttributeFor,
} from "@jxsuite/schema/guards";
import type { JxStateDefinition } from "@jxsuite/schema/types";

/** How an attribute's text becomes the entry's value (spec.md §16.5). */
export type AttributeCoercion = "string" | "number" | "boolean";

/** What is wrong with an observed name; the empty string is nothing. */
export type ObservedProblem = "not-lowercase" | "undeclared" | "unsettable" | "";

/** One name in the root `observedAttributes` list. */
export interface ObservedRow {
  name: string;
  key: string;
  coercion: AttributeCoercion | null;
  reflects: boolean;
  problem: ObservedProblem;
}

/** A state entry whose `attribute` no observed name writes into it. */
export interface UnlinkedEntry {
  key: string;
  attribute: string;
  /** The spelling that would observe it, or `null` when the key has none (the fix is to clear). */
  fix: string | null;
}

/** An entry a page could be given an attribute for. */
export interface AttributeCandidate {
  key: string;
  name: string;
  coercion: AttributeCoercion;
}

/** The document fields these reads need. */
interface ContractDoc {
  observedAttributes?: string[];
  state?: Record<string, JxStateDefinition>;
}

/** The observed names, as strings. */
function observedNames(doc: ContractDoc): string[] {
  return Array.isArray(doc.observedAttributes) ? doc.observedAttributes.filter(isString) : [];
}

/** The `state` map, or an empty one. */
function stateOf(doc: ContractDoc): Record<string, JxStateDefinition> {
  return doc.state ?? {};
}

/**
 * How an attribute's text is read into an entry: by the value the entry holds (a Shape 1 value, or
 * a typed entry's `default`). Any other object (a pure type definition, `$prototype`,
 * `$expression`, `$ref`, a Function), a template string, an array and `null` hold nothing an
 * attribute can write, and give `null`.
 *
 * @param entry - A `state` entry
 */
export function attributeCoercion(entry: JxStateDefinition | undefined): AttributeCoercion | null {
  const held = isExpandedSignal(entry) ? entry.default : entry;
  if (isNumber(held)) {
    return "number";
  }
  if (isBoolean(held)) {
    return "boolean";
  }
  if (isString(held)) {
    return isTemplateString(held) ? null : "string";
  }
  return null;
}

/**
 * One row per root `observedAttributes` string, in order, each with the first problem it has.
 *
 * @param doc - The component document
 */
export function observedRows(doc: ContractDoc): ObservedRow[] {
  const state = stateOf(doc);
  return observedNames(doc).map((name) => {
    const key = attributeStateKey(name);
    const entry = state[key];
    const declared = key in state && !isPrivateStateKey(key);
    const coercion = declared ? attributeCoercion(entry) : null;
    let problem: ObservedProblem = "";
    if (!isObservedAttributeName(name)) {
      problem = "not-lowercase";
    } else if (!declared) {
      problem = "undeclared";
    } else if (coercion === null) {
      problem = "unsettable";
    }
    return {
      coercion,
      key,
      name,
      problem,
      reflects: isJsonObject(entry) && entry.reflects === true,
    };
  });
}

/**
 * Every object entry whose string `attribute` is not in the list or does not camel-case to its key.
 *
 * @param doc - The component document
 */
export function unlinkedEntries(doc: ContractDoc): UnlinkedEntry[] {
  const observed = new Set(observedNames(doc));
  const found: UnlinkedEntry[] = [];
  for (const [key, entry] of Object.entries(stateOf(doc))) {
    if (!isJsonObject(entry) || !isString(entry.attribute)) {
      continue;
    }
    const { attribute } = entry;
    if (!observed.has(attribute) || attributeStateKey(attribute) !== key) {
      found.push({ attribute, fix: observedAttributeFor(key), key });
    }
  }
  return found;
}

/**
 * The public, settable entries an attribute could be added for, under the spelling that writes
 * each, in `state` order, leaving out the names the list already holds.
 *
 * @param doc - The component document
 */
export function attributeCandidates(doc: ContractDoc): AttributeCandidate[] {
  const observed = new Set(observedNames(doc));
  const found: AttributeCandidate[] = [];
  for (const [key, entry] of Object.entries(stateOf(doc))) {
    const name = isPrivateStateKey(key) ? null : observedAttributeFor(key);
    const coercion = attributeCoercion(entry);
    if (name !== null && coercion !== null && !observed.has(name)) {
      found.push({ coercion, key, name });
    }
  }
  return found;
}
