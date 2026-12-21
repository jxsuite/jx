/**
 * What a document's `state` says its types are (`spec.md` §23.3), for the two files a checker
 * reads: one body wrapped alone (`virtual-types.ts`) and a whole `.jxn` document
 * (`virtual-document.ts`). Both say the same thing about the same entry because both ask here.
 *
 * **What `State` says is what the document can prove, and no more.** A literal gives its type, an
 * object its shape and an array the types of its items. Anything a document does not determine (a
 * `$prototype` instance, an `$expression`, a template, a `timing: "server"` call, a `null`) is
 * `any`, because an error about code the author cannot fix teaches them to ignore the checker.
 */
import {
  isBoolean,
  isExpressionDef,
  isFunctionDef,
  isJsonObject,
  isNumber,
  isServerFnDef,
  isString,
  isPureTypeDef,
} from "../guards";
import { pointerInto, propertyName, schemaParts, written } from "./schema-types";
import type { FunctionRole } from "../function-role";
import type { JsonObject, JsonValue, JxElement, ProjectConfig } from "../../types";
import type { SchemaSite, TypePart } from "./schema-types";

/** The most levels of an object's shape written out before it is `any`. */
const MAX_NESTING = 4;

/** The most distinct item types an array's type is built from. */
const MAX_ITEM_TYPES = 6;

/** What a `type` keyword says with nothing beside it, which a value written there says better. */
const VAGUE = new Set(["any", "any[]", "{ [key: string]: any; }"]);

/** The type a value's shape gives it, widened the way a mutable binding widens. */
function typeOfValue(value: JsonValue | undefined, depth: number): string {
  if (isString(value)) {
    return "string";
  }
  if (isNumber(value)) {
    return "number";
  }
  if (isBoolean(value)) {
    return "boolean";
  }
  if (Array.isArray(value)) {
    const types = [...new Set(value.map((item) => typeOfValue(item, depth + 1)))];
    if (types.length === 0 || types.length > MAX_ITEM_TYPES || types.includes("any")) {
      return "any[]";
    }
    return types.length === 1 ? `${types[0]}[]` : `(${types.join(" | ")})[]`;
  }
  if (isJsonObject(value) && depth < MAX_NESTING) {
    const members = Object.entries(value).map(
      ([key, item]) => `${propertyName(key)}: ${typeOfValue(item, depth + 1)}`,
    );
    return members.length === 0 ? "Record<string, any>" : `{ ${members.join("; ")} }`;
  }
  return "any";
}

/**
 * The type a typed entry declares (`spec.md` §5.3): `type` holds its schema, or is the first
 * keyword of one whose others stand beside it.
 */
function declaredParts(entry: JsonObject, site: SchemaSite): TypePart[] {
  const declared = isJsonObject(entry.type)
    ? schemaParts(entry.type, { ...site, pointer: pointerInto(site.pointer, "type") })
    : schemaParts(entry, site);
  const { default: initial } = entry;
  // `type: "array"` beside `default: [1, 2]` is a list of numbers, which only the value says.
  const told = initial !== undefined && initial !== null && VAGUE.has(written(declared));
  return told ? [typeOfValue(initial, 0)] : declared;
}

/**
 * The TypeScript an entry's `$type` holds (`spec.md` §23.3), where it has one the checker reads. It
 * is read beside a `default`, a `$prototype` or an `$expression`, because an object with none of
 * them is a value, and a `$type` in one is data.
 */
function typeAnnotation(entry: JsonObject): string | null {
  const { $type: type } = entry;
  const given = "default" in entry || isString(entry.$prototype) || "$expression" in entry;
  return given && isString(type) && type.trim() !== "" ? type : null;
}

/**
 * The type of one `state` entry, by the shapes of `spec.md` §5, in parts.
 *
 * @param entry - The entry.
 * @param role - What its document uses it as, when it is a function.
 * @param site - Where it is, and whether its document has `$defs`.
 */
export function entryParts(
  entry: JsonValue | undefined,
  role: "computed" | "callable" | undefined,
  site: SchemaSite,
): TypePart[] {
  if (isString(entry)) {
    // A template is a computed value of a type the document does not give.
    return [entry.includes("${") ? "any" : "string"];
  }
  if (!isJsonObject(entry)) {
    return [typeOfValue(entry, 0)];
  }
  const annotation = typeAnnotation(entry);
  if (annotation !== null) {
    // In brackets and closed on a line of its own, as a parameter's `text` is.
    const pointer = pointerInto(site.pointer, "$type");
    return ["(", { kind: "text", name: annotation, pointer, written: annotation }, "\n)"];
  }
  if (isFunctionDef(entry)) {
    return [role === "computed" ? "any" : "(...args: any[]) => any"];
  }
  if (isString(entry.$prototype) || isExpressionDef(entry) || isServerFnDef(entry)) {
    return ["any"];
  }
  return "default" in entry || isPureTypeDef(entry)
    ? declaredParts(entry, site)
    : [typeOfValue(entry, 0)];
}

/**
 * The type of one `state` entry, as text.
 *
 * @param entry - The entry.
 * @param role - What its document uses it as, when it is a function.
 * @param defs - Whether its document has `$defs`.
 */
export function typeOfEntry(
  entry: JsonValue | undefined,
  role?: FunctionRole,
  defs = false,
): string {
  return written(entryParts(entry, role, { defs, pointer: "" }));
}

/** The `state` object of an element, when it has one. */
export function stateOf(node: JsonValue | undefined): Record<string, JsonValue> | null {
  return isJsonObject(node) && isJsonObject(node.state) ? node.state : null;
}

/** One parameter a function's body is called with. */
export interface DeclaredParameter {
  /** Where the entry writes it in `parameters`, or -1 where it does not. */
  at: number;
  name: string;
  /** The type the entry declares for it, or null where it declares none. */
  type: TypePart[] | null;
}

/**
 * The type a parameter written as an object declares (`spec.md` §23.3): the TypeScript its `text`
 * holds, as a Custom Elements Manifest has it, or the schema it is, as a typed entry is one.
 */
function parameterType(parameter: JsonObject, site: SchemaSite): TypePart[] | null {
  const { type } = parameter;
  if (type === undefined) {
    return null;
  }
  const text = isJsonObject(type) && isString(type.text) ? type.text : null;
  if (text?.trim() === "") {
    // Nothing is no type, and written as one it would be an error on a line nobody wrote.
    return null;
  }
  const pointer = pointerInto(pointerInto(site.pointer, "type"), "text");
  const declared: TypePart[] =
    text === null
      ? declaredParts(parameter, site)
      : /* In brackets, so that what follows it is not read into a type that ends in a function's,
           and closed on a line of its own, so that a comment the text ends in takes nothing. */
        ["(", { kind: "text", name: text, pointer, written: text }, "\n)"];
  return parameter.optional === true ? [...declared, " | undefined"] : declared;
}

/**
 * The parameters a function's body is called with: `state` first, then the declared ones in their
 * order (`spec.md` §5.3), each with the type it declares.
 *
 * @param definition - The function's entry.
 * @param site - Where the entry is, and whether its document has `$defs`.
 */
export function declaredParameters(
  definition: JsonValue | undefined,
  site: SchemaSite,
): DeclaredParameter[] {
  const entry = isJsonObject(definition) ? definition : {};
  const within = pointerInto(site.pointer, "parameters");
  const listed: DeclaredParameter[] = Array.isArray(entry.parameters)
    ? entry.parameters.flatMap((parameter, at) => {
        if (isString(parameter)) {
          return [{ at, name: parameter, type: null }];
        }
        // What is neither a name nor an object holding one is not a parameter the runtime could bind.
        return isJsonObject(parameter) && isString(parameter.name)
          ? [
              {
                at,
                name: parameter.name,
                type: parameterType(parameter, { ...site, pointer: pointerInto(within, at) }),
              },
            ]
          : [];
      })
    : (Array.isArray(entry.arguments) ? entry.arguments : []).flatMap((name) =>
        isString(name) ? [{ at: -1, name, type: null }] : [],
      );
  // A declared `state` is moved to the front, never repeated, as the runtime builds it.
  const state = listed.find((parameter) => parameter.name === "state");
  return [
    { at: state?.at ?? -1, name: "state", type: null },
    ...listed.filter((parameter) => parameter.name !== "state"),
  ];
}

/** What a document is given that it does not say, which only its project knows. */
export interface OutsideState {
  /**
   * The components the project keeps (`imports.md` §1.4), which a document uses without declaring
   * them: the `.jxn` file each one is, by its tag, as a path from the document.
   */
  components?: Readonly<Record<string, string>> | undefined;
  /** The project names a default layout, which wraps a document that names none. */
  layout?: boolean | undefined;
  /** The project has `state` of its own, which every page reads (`site-architecture.md` §3.2). */
  state?: boolean | undefined;
  /**
   * The document is a layout. A page is merged with its layout before anything runs, the page's
   * state over the layout's, so a layout reads names only a page declares (`spec.md` §23.3).
   */
  wraps?: boolean | undefined;
}

/** What a project gives the documents in it, which its file alone says. */
export interface ProjectGives {
  /** It names a default layout. */
  layout: boolean;
  /** It has `state` of its own. */
  state: boolean;
}

/**
 * What a project's file says the project gives its documents.
 *
 * @param config - The project's configuration, as its file holds it.
 */
export function givenByProject(config: ProjectConfig): ProjectGives {
  return {
    layout: isString(config.defaults?.layout),
    state: Object.keys(config.state ?? {}).length > 0,
  };
}

/**
 * What a document is given by where its project keeps it.
 *
 * A component is a scope of its own, and nothing of the project's is merged into it. A layout is
 * what wraps a page: the default one does not wrap it, and the state of each page it wraps reaches
 * it. Every other document is a page, as far as its state goes.
 *
 * @param folder - The first folder on the document's path from its project: `layouts` for
 *   `layouts/base.jxn`.
 * @param gives - What the project gives.
 */
export function outsideAt(folder: string | undefined, gives: ProjectGives): OutsideState {
  if (folder === "components") {
    return {};
  }
  return folder === "layouts"
    ? { state: gives.state, wraps: true }
    : { layout: gives.layout, state: gives.state };
}

/**
 * The index signature that closes `State`.
 *
 * A page with a layout inherits state the page does not name, so its `State` is open, and so is one
 * in a project that has `state` of its own, and so is a layout, which is given the state of every
 * page it wraps. Otherwise only the `$` members the host adds (`$media`, `$props`) are. `$layout:
 * false` is a page saying it has no layout, the project's default included.
 *
 * @param doc - The document.
 * @param outside - What its project gives it. Nothing, when the reader knows of no project.
 */
export function stateIndex(doc: JxElement, outside: OutsideState = {}): string {
  const wrapped = doc.$layout === undefined ? outside.layout === true : doc.$layout !== false;
  const given = outside.state === true || outside.wraps === true || wrapped;
  return given ? "[key: string]: any;" : "[key: `$${string}`]: any;";
}
