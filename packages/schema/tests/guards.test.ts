import { describe, expect, test } from "bun:test";

import {
  isEnvName,
  SCHEMA_ANNOTATIONS,
  SCHEMA_KEYWORDS,
  bodyReturnsValue,
  isFunctionEntry,
  maskCode,
  childrenContainArray,
  displayTagName,
  ensureNestedStyle,
  attributeStateKey,
  isObservedAttributeName,
  observedAttributeFor,
  isPrivateStateKey,
  getEventBinding,
  getNestedStyle,
  hasStructuredBody,
  isClassDef,
  isEventBinding,
  isExpandedSignal,
  isExpressionDef,
  isFunctionDef,
  isJsonObject,
  isMappedArray,
  isNamedFormulaDef,
  isNestedStyle,
  isNodeObject,
  isPrototypeDef,
  isRef,
  isPureTypeDef,
  isServerFnDef,
  isServerRequestDef,
  isTagExpression,
  isTemplateString,
  isBigInt,
  isBoolean,
  isFunction,
  isJsonPrimitive,
  isNonNullObject,
  isNumber,
  isString,
  isSymbol,
  paramNames,
  tagNameCandidates,
  templateExpressions,
} from "../src/guards";
import type { JxStyle } from "../types";

/** A genuinely-undefined value (guards take required params; a literal gets autofixed away). */
const NOTHING: undefined[] = [];
const UNDEF = NOTHING.at(0);

describe("primitive guards", () => {
  const samples = ["text", 0, Number.NaN, true, 10n, Symbol("s"), () => 1, null, UNDEF, {}, []];
  const accepted = (guard: (value: (typeof samples)[number]) => boolean) =>
    samples.flatMap((sample, index) => (guard(sample) ? [index] : []));

  test("each accepts exactly its own primitive", () => {
    expect(accepted(isString)).toEqual([0]);
    expect(accepted(isNumber)).toEqual([1, 2]);
    expect(accepted(isBoolean)).toEqual([3]);
    expect(accepted(isBigInt)).toEqual([4]);
    expect(accepted(isSymbol)).toEqual([5]);
    expect(accepted(isFunction)).toEqual([6]);
  });

  test("isNonNullObject accepts objects and arrays, never null", () => {
    expect(accepted(isNonNullObject)).toEqual([9, 10]);
  });

  test("isJsonPrimitive accepts the four JSON scalars only", () => {
    expect(accepted(isJsonPrimitive)).toEqual([0, 1, 2, 3, 7]);
  });

  test("isFunction narrows a declared union to its function member", () => {
    const measure = (handler: string | (() => number)) =>
      isFunction(handler) ? handler() : handler.length;
    expect(measure(() => 7)).toBe(7);
    expect(measure("abc")).toBe(3);
  });
});

describe("isJsonObject", () => {
  test("accepts plain objects", () => {
    expect(isJsonObject({})).toBe(true);
    expect(isJsonObject({ a: 1 })).toBe(true);
  });

  test("rejects null, arrays, and scalars", () => {
    expect(isJsonObject(null)).toBe(false);
    expect(isJsonObject([])).toBe(false);
    expect(isJsonObject([1, 2])).toBe(false);
    expect(isJsonObject("str")).toBe(false);
    expect(isJsonObject(42)).toBe(false);
    expect(isJsonObject(true)).toBe(false);
    expect(isJsonObject(UNDEF)).toBe(false);
  });
});

describe("isRef", () => {
  test("accepts a $ref string object", () => {
    expect(isRef({ $ref: "#/$defs/foo" })).toBe(true);
  });

  test("rejects non-string $ref, missing $ref, and non-objects", () => {
    expect(isRef({ $ref: 42 })).toBe(false);
    expect(isRef({ ref: "#/$defs/foo" })).toBe(false);
    expect(isRef("#/$defs/foo")).toBe(false);
    expect(isRef(null)).toBe(false);
  });
});

describe("isFunctionDef", () => {
  test("accepts $prototype: Function", () => {
    expect(isFunctionDef({ $prototype: "Function", body: "return 1" })).toBe(true);
  });

  test("rejects other prototypes and non-objects", () => {
    expect(isFunctionDef({ $prototype: "Request" })).toBe(false);
    expect(isFunctionDef({})).toBe(false);
    expect(isFunctionDef("Function")).toBe(false);
  });
});

describe("isExpressionDef", () => {
  test("accepts an object-valued $expression", () => {
    expect(isExpressionDef({ $expression: { operator: "set", target: "#/x" } })).toBe(true);
  });

  test("rejects scalar $expression and non-objects", () => {
    expect(isExpressionDef({ $expression: "x + 1" })).toBe(false);
    expect(isExpressionDef({ $expression: null })).toBe(false);
    expect(isExpressionDef({})).toBe(false);
    expect(isExpressionDef(7)).toBe(false);
  });
});

describe("isNamedFormulaDef", () => {
  const body = { operator: "+", target: 1, value: 2 };

  test("accepts an expression entry with non-empty parameters", () => {
    expect(isNamedFormulaDef({ $expression: body, parameters: ["a"] })).toBe(true);
    expect(isNamedFormulaDef({ $expression: body, parameters: [{ name: "a" }] })).toBe(true);
  });

  test("rejects empty/missing parameters and non-expressions", () => {
    expect(isNamedFormulaDef({ $expression: body })).toBe(false);
    expect(isNamedFormulaDef({ $expression: body, parameters: [] })).toBe(false);
    expect(isNamedFormulaDef({ $expression: body, parameters: "a" })).toBe(false);
    expect(isNamedFormulaDef({ parameters: ["a"] })).toBe(false);
  });
});

describe("hasStructuredBody", () => {
  test("accepts a Function entry whose body is a statement array", () => {
    expect(
      hasStructuredBody({
        $prototype: "Function",
        body: [{ operator: "=", target: { $ref: "#/state/n" }, value: 1 }],
      }),
    ).toBe(true);
  });

  test("rejects string bodies, missing bodies, and non-Function entries", () => {
    expect(hasStructuredBody({ $prototype: "Function", body: "state.n = 1" })).toBe(false);
    expect(hasStructuredBody({ $prototype: "Function" })).toBe(false);
    expect(hasStructuredBody({ $prototype: "Request", body: [] })).toBe(false);
  });
});

describe("isPrototypeDef", () => {
  test("accepts non-Function string prototypes", () => {
    expect(isPrototypeDef({ $prototype: "Request", $src: "/api" })).toBe(true);
    expect(isPrototypeDef({ $prototype: "LocalStorage" })).toBe(true);
  });

  test("rejects Function, missing, and non-string $prototype", () => {
    expect(isPrototypeDef({ $prototype: "Function" })).toBe(false);
    expect(isPrototypeDef({})).toBe(false);
    expect(isPrototypeDef({ $prototype: 3 })).toBe(false);
    expect(isPrototypeDef([])).toBe(false);
  });
});

describe("isServerRequestDef", () => {
  test("is a Request at server timing and nothing else", () => {
    expect(isServerRequestDef({ $prototype: "Request", timing: "server", url: "https://x" })).toBe(
      true,
    );
    expect(isServerRequestDef({ $prototype: "Request", url: "/x" })).toBe(false);
    expect(isServerRequestDef({ $export: "f", $src: "./f.js", timing: "server" })).toBe(false);
    expect(isServerRequestDef(null)).toBe(false);
  });
});

describe("isServerFnDef", () => {
  const valid = { $export: "getPosts", $src: "./server/posts.ts", timing: "server" };

  test("accepts a complete server function proxy", () => {
    expect(isServerFnDef(valid)).toBe(true);
  });

  test("rejects when any required field is wrong or $prototype is set", () => {
    expect(isServerFnDef({ ...valid, timing: "client" })).toBe(false);
    expect(isServerFnDef({ ...valid, $src: 1 })).toBe(false);
    expect(isServerFnDef({ ...valid, $export: undefined })).toBe(false);
    expect(isServerFnDef({ ...valid, $prototype: "Function" })).toBe(false);
    expect(isServerFnDef(null)).toBe(false);
  });
});

describe("isExpandedSignal", () => {
  test("accepts an object with a default value", () => {
    expect(isExpandedSignal({ default: 0 })).toBe(true);
    expect(isExpandedSignal({ default: null, type: "string" })).toBe(true);
  });

  test("rejects prototype defs, expression defs, and plain type defs", () => {
    expect(isExpandedSignal({ $prototype: "Request", default: {} })).toBe(false);
    expect(isExpandedSignal({ $expression: {}, default: 1 })).toBe(false);
    expect(isExpandedSignal({ type: "string" })).toBe(false);
    expect(isExpandedSignal("default")).toBe(false);
  });
});

describe("SCHEMA_KEYWORDS", () => {
  test("contains the JSON Schema vocabulary used for shape detection", () => {
    expect(SCHEMA_KEYWORDS.has("type")).toBe(true);
    expect(SCHEMA_KEYWORDS.has("enum")).toBe(true);
    expect(SCHEMA_KEYWORDS.has("$comment")).toBe(true);
    expect(SCHEMA_KEYWORDS.has("const")).toBe(true);
    expect(SCHEMA_KEYWORDS.has("anyOf")).toBe(true);
    expect(SCHEMA_KEYWORDS.has("default")).toBe(false);
    expect(SCHEMA_KEYWORDS.has("$prototype")).toBe(false);
  });

  test("every annotation is a keyword", () => {
    for (const annotation of SCHEMA_ANNOTATIONS) {
      expect(SCHEMA_KEYWORDS.has(annotation), annotation).toBe(true);
    }
  });
});

describe("isPureTypeDef (spec.md §5.7)", () => {
  test("a schema with an assertion is a pure type definition", () => {
    expect(isPureTypeDef({ type: "string" })).toBe(true);
    expect(isPureTypeDef({ description: "n", maximum: 10, minimum: 0, type: "number" })).toBe(true);
    expect(isPureTypeDef({ enum: ["a"] })).toBe(true);
    expect(isPureTypeDef({ $ref: "#/$defs/Count" })).toBe(true);
  });

  test("an object with a non-keyword key is a value", () => {
    expect(isPureTypeDef({ name: "x", type: "admin" })).toBe(false);
    expect(isPureTypeDef({ label: "x", type: "string" })).toBe(false);
    expect(isPureTypeDef({ tagName: "div" })).toBe(false);
  });

  test("annotations alone are a value", () => {
    expect(isPureTypeDef({})).toBe(false);
    expect(isPureTypeDef({ description: "x" })).toBe(false);
    expect(isPureTypeDef({ title: "Hello" })).toBe(false);
    expect(isPureTypeDef({ examples: [1] })).toBe(false);
  });

  test("a default, a prototype or an expression is never a pure type definition", () => {
    expect(isPureTypeDef({ default: 1, type: "number" })).toBe(false);
    expect(isPureTypeDef({ $prototype: "Function", type: "string" })).toBe(false);
    expect(isPureTypeDef({ $expression: {}, type: "string" })).toBe(false);
  });

  test("non-objects are not pure type definitions", () => {
    expect(isPureTypeDef([])).toBe(false);
    expect(isPureTypeDef("type")).toBe(false);
    expect(isPureTypeDef(null)).toBe(false);
  });
});

describe("isMappedArray", () => {
  test("accepts $prototype: Array", () => {
    expect(isMappedArray({ $prototype: "Array", items: { $ref: "#/x" }, map: {} })).toBe(true);
  });

  test("rejects other shapes", () => {
    expect(isMappedArray({ $prototype: "Class" })).toBe(false);
    expect(isMappedArray([])).toBe(false);
    expect(isMappedArray({})).toBe(false);
  });
});

describe("childrenContainArray", () => {
  const arr = { $prototype: "Array", items: { $ref: "#/x" }, map: { tagName: "li" } };

  test("true for a bare whole-children mapped array (legacy form)", () => {
    expect(childrenContainArray(arr)).toBe(true);
  });

  test("true when a mapped array is a member among siblings", () => {
    expect(childrenContainArray([{ tagName: "li" }, arr, "text"])).toBe(true);
  });

  test("false for a plain children array with no mapped arrays", () => {
    expect(childrenContainArray([{ tagName: "li" }, "text"])).toBe(false);
  });

  test("false for absent/non-array children", () => {
    expect(childrenContainArray()).toBe(false);
    expect(childrenContainArray(null)).toBe(false);
    expect(childrenContainArray("text")).toBe(false);
  });
});

describe("isClassDef", () => {
  test("accepts $prototype: Class", () => {
    expect(isClassDef({ $prototype: "Class", title: "MarkdownFile" })).toBe(true);
  });

  test("rejects other shapes", () => {
    expect(isClassDef({ $prototype: "Array" })).toBe(false);
    expect(isClassDef(null)).toBe(false);
    expect(isClassDef("Class")).toBe(false);
  });
});

describe("isNodeObject", () => {
  test("accepts element-shaped objects", () => {
    expect(isNodeObject({ tagName: "div" })).toBe(true);
    expect(isNodeObject({})).toBe(true);
  });

  test("rejects bare string/number children and arrays", () => {
    expect(isNodeObject("hello")).toBe(false);
    expect(isNodeObject(3)).toBe(false);
    expect(isNodeObject([{ tagName: "li" }])).toBe(false);
    expect(isNodeObject(null)).toBe(false);
  });
});

describe("isTemplateString", () => {
  test("accepts strings containing ${", () => {
    expect(isTemplateString("${count}")).toBe(true);
    expect(isTemplateString("Total: ${a + b}!")).toBe(true);
  });

  test("rejects plain strings, undefined, and non-strings", () => {
    expect(isTemplateString("count")).toBe(false);
    expect(isTemplateString("$count")).toBe(false);
    expect(isTemplateString()).toBe(false);
    expect(isTemplateString(42)).toBe(false);
  });
});

describe("isFunctionEntry", () => {
  test("a Function entry and a class member are; a field and plain data are not", () => {
    expect(isFunctionEntry({ $prototype: "Function", body: "" })).toBe(true);
    expect(isFunctionEntry({ body: "", role: "method" })).toBe(true);
    expect(isFunctionEntry({ body: "", role: "constructor" })).toBe(true);
    expect(isFunctionEntry({ role: "field" })).toBe(false);
    expect(isFunctionEntry({ body: "text" })).toBe(false);
  });
});

describe("maskCode", () => {
  test("keeps every offset through a character outside the Basic Multilingual Plane", () => {
    const body = '"😀" + state.n';
    const masked = maskCode(body);
    expect(masked).toHaveLength(body.length);
    expect(masked).toBe('"  " + state.n');
  });

  test("returns a body with nothing to blank as it is, and the same text twice the same way", () => {
    expect(maskCode("state.n++")).toBe("state.n++");
    expect(maskCode('a = "b"')).toBe(maskCode('a = "b"'));
  });

  test("forgets what it has seen past its bound, and still answers", () => {
    for (let index = 0; index < 2100; index += 1) {
      expect(maskCode(`"${index}" + x`)).toBe(`"${" ".repeat(String(index).length)}" + x`);
    }
  });

  test("blanks comments and string contents, keeping length, newlines and quotes", () => {
    const body = "const a = \"x // y\"; // note\nreturn 'q' /* c\nd */;";
    const masked = maskCode(body);
    expect(masked).toHaveLength(body.length);
    expect(masked).toBe("const a = \"      \";        \nreturn ' '     \n    ;");
  });

  test("keeps the code inside a template's substitutions, nested ones included", () => {
    expect(maskCode("`a ${state.n + `b ${q}`} c`")).toBe("`  ${state.n + `  ${q}`}  `");
    expect(maskCode("`${ { a: 1 }.a }`")).toBe("`${ { a: 1 }.a }`");
  });

  test("an escape is blanked with what it escapes, in a string and in a template", () => {
    expect(maskCode(String.raw`"a\"b" + c`)).toBe('"    " + c');
    expect(maskCode("`\\``.length")).toBe("`  `.length");
  });

  test("an unterminated string or comment ends at the line or the body", () => {
    expect(maskCode('"open\nstate.n')).toBe('"    \nstate.n');
    expect(maskCode("x /* open")).toBe("x        ");
  });

  test("a stray closing brace outside a template is just code", () => {
    expect(maskCode("} {")).toBe("} {");
  });
});

describe("bodyReturnsValue", () => {
  test("reads code, not what a comment or a string says", () => {
    expect(bodyReturnsValue("// return early\nstate.x = 1")).toBe(false);
    expect(bodyReturnsValue('state.label = "return home"')).toBe(false);
    expect(bodyReturnsValue('return "x"')).toBe(true);
  });

  test("detects a return statement (computed vs handler)", () => {
    expect(bodyReturnsValue("return state.count + 1")).toBe(true);
    expect(bodyReturnsValue("const x = 1;\n  return x")).toBe(true);
  });

  test("does not match identifiers that merely contain 'return'", () => {
    expect(bodyReturnsValue("const returned = fetchData()")).toBe(false);
    expect(bodyReturnsValue("state.count++")).toBe(false);
  });

  test("a bare return is an early-exit guard, not a value", () => {
    // Reading a guard clause as a value return classified the whole handler as a computed, so the
    // Binding that invoked it found a value where it expected a function. This body is
    // Examples/components/todo-app.json's `toggleItem`.
    expect(
      bodyReturnsValue(
        "const index = state.$map?.index ?? -1; if (index < 0) return; state.items[index].done = !state.items[index].done;",
      ),
    ).toBe(false);
    expect(bodyReturnsValue("if (!x) { return; }\n  doThing();")).toBe(false);
    expect(bodyReturnsValue("return;")).toBe(false);
    expect(bodyReturnsValue("return")).toBe(false);
  });

  test("a value must follow on the same line, since a newline is an ASI bare return", () => {
    expect(bodyReturnsValue("return\n  x")).toBe(false);
    expect(bodyReturnsValue("return x")).toBe(true);
  });

  test("a value return needs no space before it", () => {
    expect(bodyReturnsValue("return(state.a + 1)")).toBe(true);
    expect(bodyReturnsValue("return{ a: 1 }")).toBe(true);
  });
});

describe("isNestedStyle", () => {
  test("accepts nested style objects", () => {
    expect(isNestedStyle({ color: "red" })).toBe(true);
    expect(isNestedStyle({})).toBe(true);
  });

  test("rejects scalar CSS values and undefined", () => {
    expect(isNestedStyle("red")).toBe(false);
    expect(isNestedStyle(4)).toBe(false);
    expect(isNestedStyle(UNDEF)).toBe(false);
  });
});

describe("getNestedStyle", () => {
  test("returns the nested block when present", () => {
    const style: JxStyle = { ":hover": { color: "blue" }, color: "red" };
    expect(getNestedStyle(style, ":hover")).toEqual({ color: "blue" });
  });

  test("returns undefined for scalar values, missing keys, and missing style", () => {
    const style: JxStyle = { color: "red" };
    expect(getNestedStyle(style, "color")).toBeUndefined();
    expect(getNestedStyle(style, ":hover")).toBeUndefined();
    expect(getNestedStyle(undefined, ":hover")).toBeUndefined();
  });
});

describe("ensureNestedStyle", () => {
  test("returns the existing block in place", () => {
    const hover: JxStyle = { color: "blue" };
    const style: JxStyle = { ":hover": hover };
    expect(ensureNestedStyle(style, ":hover")).toBe(hover);
  });

  test("creates an empty block when absent", () => {
    const style: JxStyle = {};
    const created = ensureNestedStyle(style, "@--md");
    expect(created).toEqual({});
    expect(style["@--md"]).toBe(created);
  });

  test("replaces a scalar value with an empty block", () => {
    const style: JxStyle = { color: "red" };
    const created = ensureNestedStyle(style, "color");
    expect(created).toEqual({});
    expect(style.color).toBe(created);
  });
});

describe("isEventBinding", () => {
  test("accepts refs, function defs, and expression defs", () => {
    expect(isEventBinding({ $ref: "#/$defs/onClick" })).toBe(true);
    expect(isEventBinding({ $prototype: "Function", body: "x()" })).toBe(true);
    expect(isEventBinding({ $expression: { operator: "toggle", target: "#/open" } })).toBe(true);
  });

  test("rejects strings, plain objects, and non-objects", () => {
    expect(isEventBinding("onClick")).toBe(false);
    expect(isEventBinding({ handler: "x" })).toBe(false);
    expect(isEventBinding(null)).toBe(false);
  });
});

describe("getEventBinding", () => {
  test("returns the binding stored under an on* key", () => {
    const node = { onclick: { $ref: "#/$defs/handle" }, tagName: "button" };
    expect(getEventBinding(node, "onclick")).toEqual({ $ref: "#/$defs/handle" });
  });

  test("returns undefined for non-binding values and missing keys", () => {
    const node = { onclick: "not-a-binding", tagName: "button" };
    expect(getEventBinding(node, "onclick")).toBeUndefined();
    expect(getEventBinding(node, "onchange")).toBeUndefined();
  });
});

describe("paramNames", () => {
  test("resolves bare strings and CEM objects to names", () => {
    expect(paramNames(["event", { name: "value", type: { text: "string" } }])).toEqual([
      "event",
      "value",
    ]);
  });

  test("returns [] for undefined and empty parameter lists", () => {
    expect(paramNames(UNDEF)).toEqual([]);
    expect(paramNames([])).toEqual([]);
  });
});

describe("the tag-name helpers", () => {
  /*
   * ONE enumeration, shared by the runtime, three compiler targets and the studio — because four
   * surfaces each writing their own is four chances to disagree about what an element can be, and
   * disagreeing about that is how a `${…}` tagName shipped a page whose prerendered markup and
   * client render used different elements.
   */
  const conditional = { $expression: { initial: "div", operator: "?:", target: {}, value: "a" } };
  const multiway = {
    $expression: { cases: { "1": "h1", "2": "h2" }, default: "p", operator: "switch", target: {} },
  };

  test("isTagExpression tells a choice from a name", () => {
    expect(isTagExpression(conditional)).toBe(true);
    expect(isTagExpression(multiway)).toBe(true);
    expect(isTagExpression("div")).toBe(false);
    expect(isTagExpression(null)).toBe(false);
    expect(isTagExpression({ notAnExpression: 1 })).toBe(false);
  });

  test("an expression that is not a TAG expression is refused, not half-read", () => {
    /*
     * The Inspector's Tag row offers a Formula rung, and the formula catalog will insert any
     * operator into it. `{ $expression: { operator: "toUpperCase", … } }` then satisfied a guard
     * that looked no further than "is `$expression` an object", and `tagNameCandidates` read
     * `Object.values(expression.cases)` off a node with no `cases` — `Cannot convert undefined or
     * null to object`, out of the Command Bar, the jump bar, the Inspector and the canvas at once.
     */
    const formula = { $expression: { operator: "toUpperCase", target: { $ref: "#/state/title" } } };
    expect(isTagExpression(formula)).toBe(false);
    expect(() => tagNameCandidates(formula)).not.toThrow();
    expect(tagNameCandidates(formula)).toEqual([]);
    expect(displayTagName(formula)).toBe("");

    // A named formula's `call`, which is what picking the first "upper" row actually inserts.
    const call = {
      $expression: { operator: "call", target: { $ref: "#/state/capitalize" }, value: [] },
    };
    expect(isTagExpression(call)).toBe(false);
    expect(tagNameCandidates(call)).toEqual([]);
  });

  test("a tag expression missing a branch is not one either", () => {
    // Both forms require every branch to be a `TagName`: `?:` its `value` and `initial`, `switch` a
    // Case map of them plus the `default` an element with no tag cannot do without. A half-built
    // One answers "no candidates" rather than a candidate list with `undefined` in it.
    expect(isTagExpression({ $expression: { operator: "?:", target: {}, value: "a" } })).toBe(
      false,
    );
    expect(isTagExpression({ $expression: { cases: {}, operator: "switch", target: {} } })).toBe(
      false,
    );
    expect(
      isTagExpression({
        $expression: { cases: { "1": 7 }, default: "p", operator: "switch", target: {} },
      }),
    ).toBe(false);
    expect(tagNameCandidates({ $expression: { operator: "?:", target: {}, value: "a" } })).toEqual(
      [],
    );
  });

  test("candidates enumerate every branch, deduplicated, with the fallback", () => {
    expect(tagNameCandidates(conditional)).toEqual(["a", "div"]);
    expect(tagNameCandidates(multiway)).toEqual(["h1", "h2", "p"]);
    // A name is its own single candidate, so callers can treat both forms alike.
    expect(tagNameCandidates("section")).toEqual(["section"]);
    expect(tagNameCandidates(null)).toEqual([]);
    // Both arms the same is one candidate, not two.
    expect(
      tagNameCandidates({
        $expression: { initial: "a", operator: "?:", target: {}, value: "a" },
      }),
    ).toEqual(["a"]);
  });

  test("displayTagName is honest about not knowing which", () => {
    // The Outline draws one row per node. `a|div` says "one element, tag chosen" — showing the
    // First candidate would have been a quieter lie, and every structural lookup in the studio
    // (void elements, landmarks, component ids) correctly fails to match this string.
    expect(displayTagName(conditional)).toBe("a|div");
    expect(displayTagName("section")).toBe("section");
    expect(displayTagName(null)).toBe("");
  });
});

describe("attributeStateKey", () => {
  test("camel-cases each hyphenated segment", () => {
    expect(attributeStateKey("user-name")).toBe("userName");
    expect(attributeStateKey("a-b-c")).toBe("aBC");
    expect(attributeStateKey("plain")).toBe("plain");
    // Only a hyphen before a lowercase letter is a segment boundary.
    expect(attributeStateKey("trailing-")).toBe("trailing-");
    expect(attributeStateKey("data-1x")).toBe("data-1x");
  });
});

describe("isPrivateStateKey", () => {
  /*
   * The §5.6 rule. Trivial as a predicate; it exists because it was spelled inline at three
   * call sites and the props paths that must honour it live in two different tiers. A path that
   * forgets it does not fail — it silently makes a private entry writable from outside.
   */
  test("a leading # marks a state entry private", () => {
    expect(isPrivateStateKey("#cache")).toBe(true);
    expect(isPrivateStateKey("#lastFetchTime")).toBe(true);
  });

  test("everything else is public", () => {
    for (const key of ["count", "label", "_internal", "$map", "a#b", ""]) {
      expect({ key, private: isPrivateStateKey(key) }).toEqual({ key, private: false });
    }
  });

  /*
   * Only the leading position: a hash inside a name is an ordinary character, as it is in a $ref.
   */
  test("a hash elsewhere in the name does not count", () => {
    expect(isPrivateStateKey("colour#hex")).toBe(false);
  });
});

describe("templateExpressions", () => {
  /** The expressions alone: what most cases are about. */
  const exprs = (template: string): string[] => templateExpressions(template).map((p) => p.expr);

  test("a string with no expression has none", () => {
    expect(templateExpressions("plain text")).toEqual([]);
    expect(templateExpressions("costs $5 {really}")).toEqual([]);
  });

  test("reports where each expression starts and ends", () => {
    const template = "a ${b} c ${d.e}";
    const parts = templateExpressions(template);
    expect(parts).toEqual([
      { end: 6, expr: "b", start: 2 },
      { end: 15, expr: "d.e", start: 9 },
    ]);
    expect(parts.map((p) => template.slice(p.start, p.end))).toEqual(["${b}", "${d.e}"]);
  });

  test("an object literal's braces do not close the expression", () => {
    expect(exprs('${f(x, {"a":1})}')).toEqual(['f(x, {"a":1})']);
    expect(exprs("${{ a: { b: 1 } }.a.b} and ${c}")).toEqual(["{ a: { b: 1 } }.a.b", "c"]);
  });

  test("a brace inside a string does not close or open anything", () => {
    expect(exprs('${a ? "}" : "{"} tail')).toEqual(['a ? "}" : "{"']);
    expect(exprs("${'it\\'s }'}")).toEqual([String.raw`'it\'s }'`]);
  });

  test("a brace inside a comment does not close the expression", () => {
    expect(exprs("${a /* } */ + b}")).toEqual(["a /* } */ + b"]);
  });

  test("a nested template literal is part of the expression that holds it", () => {
    expect(exprs("${`${a}-x`}")).toEqual(["`${a}-x`"]);
    expect(exprs("${`a${`b${c}`}}`} ${d}")).toEqual(["`a${`b${c}`}}`", "d"]);
  });

  test("a regular expression literal is not read as code", () => {
    expect(exprs('${x.replace(/"/g, "")} and ${y}')).toEqual(['x.replace(/"/g, "")', "y"]);
    expect(exprs("${/[/}]/.test(x)}")).toEqual(["/[/}]/.test(x)"]);
    expect(exprs('${s.replace(/\\/}/, "")}')).toEqual([String.raw`s.replace(/\/}/, "")`]);
  });

  test("a division is not a regular expression", () => {
    expect(exprs("${a / b} ${c / d}")).toEqual(["a / b", "c / d"]);
    expect(exprs("${(a) / 2 + (b) / 2}")).toEqual(["(a) / 2 + (b) / 2"]);
    // A `/` where an operand may start, with nothing closing it on its line, divides.
    expect(exprs("${a = /\n 2}")).toEqual(["a = /\n 2"]);
    expect(exprs("${a * / 2}")).toEqual(["a * / 2"]);
  });

  test("a backtick or an escape in the template's own text is text", () => {
    expect(exprs("no `${a}` here")).toEqual(["a"]);
    expect(exprs("\\${a} then ${b}")).toEqual(["b"]);
  });

  test("an expression that never closes is not reported: its `${` is text", () => {
    expect(templateExpressions("${a")).toEqual([]);
    expect(exprs("${a} then ${b + (c")).toEqual(["a"]);
    expect(templateExpressions("${a}${")).toEqual([{ end: 4, expr: "a", start: 0 }]);
  });

  test("a complete expression after one that never closes is still found", () => {
    // What a text node holds mid-typing; inline formatting snaps a selection to these offsets.
    expect(templateExpressions("cost ${ and ${a}")).toEqual([{ end: 16, expr: "a", start: 12 }]);
    expect(templateExpressions(":+${${}")).toEqual([{ end: 7, expr: "", start: 4 }]);
  });

  test("a division after `++` or `--` is not a regular expression", () => {
    // Read as one, it ran to the `/` of the NEXT expression and the two were reported as one.
    expect(exprs("${a++ / 2} and ${b / 3}")).toEqual(["a++ / 2", "b / 3"]);
    expect(exprs("${a-- / 2} and ${b / 3}")).toEqual(["a-- / 2", "b / 3"]);
    // One `+` or `-` is still an operator a literal may follow, in this expression or the next.
    expect(exprs("${a + /}/.test(b)} ${c}")).toEqual(["a + /}/.test(b)", "c"]);
    expect(exprs("${a++}${/}/.test(b)}")).toEqual(["a++", "/}/.test(b)"]);
  });

  test("adjacent expressions, an empty one, and text braces around them", () => {
    expect(templateExpressions("${a}${b}")).toEqual([
      { end: 4, expr: "a", start: 0 },
      { end: 8, expr: "b", start: 4 },
    ]);
    expect(templateExpressions("${}")).toEqual([{ end: 3, expr: "", start: 0 }]);
    expect(templateExpressions("} ${a}} {")).toEqual([{ end: 6, expr: "a", start: 2 }]);
    expect(exprs("$${a} it's ${b} isn't")).toEqual(["a", "b"]);
  });

  test("a `${` inside a quoted string of an expression opens nothing", () => {
    expect(exprs("${'${b}'} ${c}")).toEqual(["'${b}'", "c"]);
    expect(exprs('${"\\"}"} ${c}')).toEqual([String.raw`"\"}"`, "c"]);
  });

  test("offsets count UTF-16 units, as a string index does", () => {
    const template = "\u{1F600}${'\u{1F600}}'}\u{1F600}${b}";
    const parts = templateExpressions(template);
    expect(parts.map((part) => template.slice(part.start, part.end))).toEqual([
      "${'\u{1F600}}'}",
      "${b}",
    ]);
  });

  test("an unterminated string falls back to brace depth for that expression", () => {
    expect(exprs('${a + "} ${b}')).toEqual(['a + "', "b"]);
    expect(exprs("${a // }")).toEqual(["a // "]);
  });

  test("the same template is scanned once", () => {
    const template = "${a} ${{ b: 1 }.b}";
    expect(templateExpressions(template)).toBe(templateExpressions(template));
  });

  test("the cache is bounded", () => {
    for (let i = 0; i < 2100; i += 1) {
      templateExpressions(`\${n${i}}`);
    }
    expect(exprs("${after}")).toEqual(["after"]);
  });

  test("maskCode still reads a body as code, not as a template", () => {
    // The template scan shares maskCode's scanner; a body's top-level `${` is not a substitution.
    expect(maskCode("a = '}'; b = `x${c}`")).toBe("a = ' '; b = ` ${c}`");
  });
});

describe("observed attribute names", () => {
  test("isObservedAttributeName accepts lowercase hyphenated names only", () => {
    for (const ok of ["user-name", "a1", "data-x"]) {
      expect(isObservedAttributeName(ok)).toBe(true);
    }
    for (const bad of ["userName", "-a", "a-", "a--b", "1a", "$open", ""]) {
      expect(isObservedAttributeName(bad)).toBe(false);
    }
  });

  test("observedAttributeFor spells a key as the attribute that writes it", () => {
    expect(observedAttributeFor("userName")).toBe("user-name");
    expect(observedAttributeFor("count")).toBe("count");
    expect(observedAttributeFor("userID")).toBe("user-i-d");
    expect(observedAttributeFor("item-2")).toBe("item-2");
    for (const key of ["URL", "$open", "a_b"]) {
      expect(observedAttributeFor(key)).toBe(null);
    }
  });

  test("observedAttributeFor inverts attributeStateKey on every valid name", () => {
    for (const name of ["user-name", "a", "a-b-c", "x1-y2", "item-2"]) {
      const key = attributeStateKey(name);
      expect(observedAttributeFor(key)).toBe(isObservedAttributeName(name) ? name : null);
    }
  });
});

describe("isEnvName", () => {
  test("is a name a shell accepts", () => {
    for (const name of ["STRIPE_SECRET_KEY", "_x", "a1"]) {
      expect(isEnvName(name)).toBe(true);
    }
    for (const name of ["1A", "NOT A NAME", "A-B", "", 7]) {
      expect(isEnvName(name)).toBe(false);
    }
  });
});
