/**
 * The XML that storage services answer with (S3 listings, WebDAV multistatus), read as elements and
 * text.
 *
 * Names lose their namespace prefix, attributes are ignored, and a document type declaration is
 * refused, so there are no entities to expand beyond XML's own five.
 */

export interface XmlElement {
  /** The local name, with no prefix. */
  name: string;
  /** The text directly inside, with its entities read and its ends trimmed. */
  text: string;
  children: XmlElement[];
}

const TOKEN =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[(?<cdata>[\s\S]*?)\]\]>|<(?<close>\/?)(?<name>[^\s/>!?"'<]+)(?:[^<>"']|"[^"]*"|'[^']*')*>|(?<text>[^<]+)/gy;
const ENTITY = /&(?:#x([0-9a-fA-F]+)|#(\d+)|(lt|gt|amp|quot|apos));/gu;
const NAMED = new Map([
  ["amp", "&"],
  ["apos", "'"],
  ["gt", ">"],
  ["lt", "<"],
  ["quot", '"'],
]);

function readEntities(text: string): string {
  return text.replaceAll(ENTITY, (whole: string, hex?: string, decimal?: string, name?: string) => {
    const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
    return NAMED.get(name ?? "") ?? (code <= 0x10_ff_ff ? String.fromCodePoint(code) : whole);
  });
}

/**
 * Read a document's root element, or null when the text is not one well-formed XML document.
 *
 * @param {string} source
 * @returns {XmlElement | null}
 */
export function parseXml(source: string): XmlElement | null {
  const document: XmlElement = { children: [], name: "", text: "" };
  const open = [document];
  let parent = document;
  let end = 0;
  for (const match of source.replace(/^\uFEFF/, "").matchAll(TOKEN)) {
    end = match.index + match[0].length;
    const { cdata, close, name, text } = match.groups ?? {};
    if (name === undefined) {
      parent.text += cdata ?? readEntities(text ?? "");
      continue;
    }
    const local = name.slice(name.indexOf(":") + 1);
    if (close === "/") {
      parent.text = parent.text.trim();
      open.pop();
      const outer = open.at(-1);
      if (parent.name !== local || !outer) {
        return null;
      }
      parent = outer;
      continue;
    }
    const element: XmlElement = { children: [], name: local, text: "" };
    parent.children.push(element);
    if (!match[0].endsWith("/>")) {
      open.push(element);
      parent = element;
    }
  }
  const complete = end === source.replace(/^\uFEFF/, "").length && open.length === 1;
  const [root, ...others] = document.children;
  return complete && root && others.length === 0 && document.text.trim() === "" ? root : null;
}

/** The first child of that name. */
export function childOf(element: XmlElement | undefined, name: string): XmlElement | undefined {
  return element?.children.find((child) => child.name === name);
}

/** The text of the first child of that name, or `""` when there is none. */
export function textOfChild(element: XmlElement | undefined, name: string): string {
  return childOf(element, name)?.text ?? "";
}
