/**
 * Which module a kit document's own script is, in every realm the kit is registered in.
 *
 * A kit element whose behaviour nothing else uses carries it as its own module script (spec.md
 * §23.2), and names it `#client`. That says nothing about WHICH document, so a host qualifies it
 * with the document's address as it reads one. The kit's documents are not read from an address:
 * they are imported into the bundle with their scripts left out (`?document`), so this is where
 * each is given the one it is preloaded under, and {@link kitScript} is the specifier its module is
 * registered by.
 *
 * @docs extending/ui-kit
 */
import { qualifyScripts, scriptSpecifier } from "@jxsuite/schema/document-scripts";
import type { JxDocument } from "@jxsuite/schema/types";

/**
 * The base every kit document resolves its references against. Here rather than in the package
 * index so a host that defines the kit lazily can name it without the index's eager behaviours.
 */
export const KIT_BASE = "jx-ui:/components/";

/** The URL a kit element's document is preloaded under. */
export function kitDocumentUrl(tag: string): string {
  return `${KIT_BASE}${tag}.jxn`;
}

/** The specifier a kit document's own module is known by, as `#client` in it is qualified. */
export function kitScript<Tag extends string>(
  tag: Tag,
): `jx-script:jx-ui:/components/${Tag}.jxn#client` {
  /* SAFETY: `scriptSpecifier` writes the prefix, the address and the side, and the address has no
     leading `./` for it to normalise away. The literal type is what keys the module tables. */
  return scriptSpecifier(
    kitDocumentUrl(tag),
    "client",
  ) as `jx-script:jx-ui:/components/${Tag}.jxn#client`;
}

/** Each document already qualified, so a document reached through two tables is one object. */
const qualified = new WeakMap<JxDocument, JxDocument>();

/**
 * A bundled kit document as the document the runtime defines its element from: every `#client` in
 * it naming this element's own module. One that names no script is returned as it is.
 *
 * @param tag - The element the document defines.
 * @param doc - The document, as its `?document` import gave it.
 */
export function kitDocument(tag: string, doc: JxDocument): JxDocument {
  let own = qualified.get(doc);
  if (own === undefined) {
    own = qualifyScripts(doc, kitDocumentUrl(tag));
    qualified.set(doc, own);
  }
  return own;
}
