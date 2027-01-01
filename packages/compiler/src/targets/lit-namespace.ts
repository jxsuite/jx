/**
 * Which lit tag a template is written with.
 *
 * Lit parses each template on its own, so one holding `<circle>` knows nothing of the `<svg>` it is
 * rendered into: under `html` its elements are unknown HTML ones, which have the right names and
 * draw nothing. Lit's `svg` and `mathml` tags parse the same text as foreign content. The namespace
 * is the one the interpreter gives the node (`elementNamespace` in `@jxsuite/runtime`).
 *
 * The emitters are synchronous and reach a template through helpers that take no options, so the
 * namespace is held here: set per module by {@link emitLitModule}, per element by
 * {@link insideElement}, and restored in `finally`.
 */

/** The export of `lit-html` a template literal is tagged with. */
type LitTag = "html" | "svg" | "mathml";

interface LitModule {
  current: LitTag;
  used: Set<LitTag>;
}

let litModule: LitModule = { current: "html", used: new Set() };

/** Emit one module, which starts in HTML and has used no other tag. */
export function emitLitModule<T>(emit: () => T): T {
  const previous = litModule;
  litModule = { current: "html", used: new Set() };
  try {
    return emit();
  } finally {
    litModule = previous;
  }
}

/** The tag for a template written here. Names it as used, so the module imports it. */
export function litTag(): LitTag {
  litModule.used.add(litModule.current);
  return litModule.current;
}

/** The tag the templates among an element's children take, for an element written here. */
export function childLitTag(tagName: string): LitTag {
  if (tagName === "svg") {
    return "svg";
  }
  if (tagName === "math") {
    return "mathml";
  }
  // `foreignObject` is an SVG element whose children are HTML.
  return tagName === "foreignObject" ? "html" : litModule.current;
}

/** Emit the content of an element written here. */
export function insideElement<T>(tagName: string, emit: () => T): T {
  const previous = litModule.current;
  litModule.current = childLitTag(tagName);
  try {
    return emit();
  } finally {
    litModule.current = previous;
  }
}

/** The names a module imports from `lit-html` for its templates: `html`, and what else it used. */
export function litTagImports(): string[] {
  return ["html", ...[...litModule.used].filter((tag) => tag !== "html").toSorted()];
}
