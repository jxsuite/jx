/**
 * What a font file calls itself and which letters it holds, read from its own bytes.
 *
 * Three containers, one answer: a bare OpenType/TrueType file, WOFF 1.0 (each table zlib-compressed
 * on its own) and WOFF 2.0 (every table in one Brotli stream). Only two tables are read, `name` for
 * the family and style and `cmap` for coverage, so none of WOFF 2.0's glyph transforms need
 * undoing.
 *
 * Coverage matters because web fonts are usually served as subsets: seven files of one family, one
 * per script. They share a name, and a Cyrillic subset asked to draw "Aa" draws it in a fallback
 * face, which is a preview of a different font.
 *
 * @docs studio/projects/media
 */

/** What a media surface shows for a font file. */
export interface FontInfo {
  /** Family, then the style when it is not Regular, then the script of a non-Latin subset. */
  title: string;
  /** A couple of letters the file has, for a thumbnail. */
  sample: string;
  /** A line the file can draw, for a specimen. */
  specimen: string;
}

/** The pangram a Latin face is set in: short, and every letter of the alphabet once. */
export const LATIN_SPECIMEN = "The quick brown fox jumps over the lazy dog";

interface Script {
  /** What the title adds, `""` for basic Latin. */
  label: string;
  /** Both must be in the file for it to count as this script. */
  sample: string;
  specimen: string;
}

/** In the order a file is asked: the first script it holds is the one it is shown as. */
const SCRIPTS: readonly Script[] = [
  { label: "", sample: "Aa", specimen: LATIN_SPECIMEN },
  { label: "Greek", sample: "Αα", specimen: "Ξεσκεπάζω την ψυχοφθόρα βδελυγμία" },
  { label: "Cyrillic", sample: "Бб", specimen: "Съешь же ещё этих мягких французских булок" },
  { label: "Cyrillic Extended", sample: "Ѣѣ", specimen: "Ѣѣ Ѳѳ Ѵѵ Ғғ Җҗ Ққ Ңң Үү" },
  { label: "Greek Extended", sample: "ἀἁ", specimen: "ἀἁἂἃ ἐἑἒἓ ἠἡἢἣ ὀὁὂὃ ὠὡὢὣ" },
  { label: "Latin Extended", sample: "Āā", specimen: "Āā Ēē Łł Őő Œœ Šš Žž" },
  { label: "Vietnamese", sample: "Ạạ", specimen: "Ạạ Ảả Ấấ Ầầ Ẹẹ Ếế Ọọ Ụụ" },
  { label: "Hebrew", sample: "אב", specimen: "אבגדהוזחטיכלמנסעפצקרשת" },
  { label: "Arabic", sample: "اب", specimen: "ابجد هوز حطي كلمن" },
  { label: "Devanagari", sample: "अआ", specimen: "अआइईउऊएऐओऔ कखगघ" },
];

/** The WOFF 2.0 known-table list (§5.2): a directory entry names a table by its index here. */
const WOFF2_TAGS = [
  "cmap",
  "head",
  "hhea",
  "hmtx",
  "maxp",
  "name",
  "OS/2",
  "post",
  "cvt ",
  "fpgm",
  "glyf",
  "loca",
  "prep",
  "CFF ",
  "VORG",
  "EBDT",
  "EBLC",
  "gasp",
  "hdmx",
  "kern",
  "LTSH",
  "PCLT",
  "VDMX",
  "vhea",
  "vmtx",
  "BASE",
  "GDEF",
  "GPOS",
  "GSUB",
  "EBSC",
  "JSTF",
  "MATH",
  "CBDT",
  "CBLC",
  "COLR",
  "CPAL",
  "SVG ",
  "sbix",
  "acnt",
  "avar",
  "bdat",
  "bloc",
  "bsln",
  "cvar",
  "fdsc",
  "feat",
  "fmtx",
  "fvar",
  "gvar",
  "hsty",
  "just",
  "lcar",
  "mort",
  "morx",
  "opbd",
  "prop",
  "trak",
  "Zapf",
  "Silf",
  "Glat",
  "Gloc",
  "Feat",
  "Sill",
];

type Tables = Map<string, Uint8Array>;

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function tagAt(bytes: Uint8Array, offset: number): string {
  return String.fromCodePoint(...bytes.subarray(offset, offset + 4));
}

function sfntTables(bytes: Uint8Array): Tables {
  const data = view(bytes);
  const tables: Tables = new Map();
  const count = data.getUint16(4);
  for (let i = 0; i < count; i++) {
    const record = 12 + i * 16;
    const offset = data.getUint32(record + 8);
    tables.set(tagAt(bytes, record), bytes.subarray(offset, offset + data.getUint32(record + 12)));
  }
  return tables;
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([new Uint8Array(bytes)])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function woffTables(bytes: Uint8Array): Promise<Tables> {
  const data = view(bytes);
  const tables: Tables = new Map();
  const count = data.getUint16(12);
  for (let i = 0; i < count; i++) {
    const record = 44 + i * 20;
    const tag = tagAt(bytes, record);
    if (tag !== "name" && tag !== "cmap" && tag !== "fvar") {
      continue;
    }
    const offset = data.getUint32(record + 4);
    const length = data.getUint32(record + 8);
    const table = bytes.subarray(offset, offset + length);
    tables.set(tag, length < data.getUint32(record + 12) ? await inflate(table) : table);
  }
  return tables;
}

async function woff2Tables(bytes: Uint8Array): Promise<Tables> {
  const data = view(bytes);
  if (tagAt(bytes, 4) === "ttcf") {
    throw new Error("Font collections are not read");
  }
  let at = 48;
  /** UIntBase128 (§3.1): seven bits a byte, the high bit saying another follows. */
  const base128 = (): number => {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const byte = data.getUint8(at);
      at += 1;
      value = value * 128 + (byte % 128);
      if (byte < 128) {
        return value;
      }
    }
    throw new Error("Malformed table length");
  };
  const entries: { tag: string; length: number }[] = [];
  const count = data.getUint16(12);
  for (let i = 0; i < count; i++) {
    const flags = data.getUint8(at);
    at += 1;
    const index = flags % 64;
    let tag = WOFF2_TAGS[index];
    if (index === 63) {
      tag = tagAt(bytes, at);
      at += 4;
    }
    const transform = Math.floor(flags / 64);
    let length = base128();
    // `glyf` and `loca` are transformed at version 0 and not at 3; every other table the reverse.
    if (tag === "glyf" || tag === "loca" ? transform !== 3 : transform !== 0) {
      length = base128();
    }
    entries.push({ length, tag: tag ?? "" });
  }
  // Lazily: the decoder and its dictionary are only wanted once a WOFF 2.0 file is on screen.
  const { default: decompress } = await import("brotli/decompress.js");
  const compressed = bytes.subarray(at, at + data.getUint32(20));
  // SAFETY: the decoder only indexes its input; its types ask for Node's Buffer, a Uint8Array.
  const stream = decompress(compressed as Parameters<typeof decompress>[0]);
  const tables: Tables = new Map();
  let offset = 0;
  for (const { tag, length } of entries) {
    tables.set(tag, stream.subarray(offset, offset + length));
    offset += length;
  }
  return tables;
}

/** The `name` table's strings by name ID, taking the Windows US English spelling over any other. */
function names(table: Uint8Array): Map<number, string> {
  const data = view(table);
  const strings = data.getUint16(4);
  const best = new Map<number, { rank: number; value: string }>();
  const count = data.getUint16(2);
  for (let i = 0; i < count; i++) {
    const record = 6 + i * 12;
    const platform = data.getUint16(record);
    let rank = 1;
    if (platform === 3) {
      rank = data.getUint16(record + 4) === 0x4_09 ? 4 : 3;
    } else if (platform === 0) {
      rank = 2;
    }
    const id = data.getUint16(record + 6);
    if ((best.get(id)?.rank ?? 0) >= rank) {
      continue;
    }
    const start = strings + data.getUint16(record + 10);
    const raw = table.subarray(start, start + data.getUint16(record + 8));
    // Unicode and Windows records are UTF-16BE; a Macintosh one is a single byte a character.
    const value = new TextDecoder(platform === 1 ? "latin1" : "utf-16be").decode(raw).trim();
    if (value !== "") {
      best.set(id, { rank, value });
    }
  }
  return new Map([...best].map(([id, entry]) => [id, entry.value]));
}

/** The code point ranges `cmap` maps, from its format 12 subtable, else its format 4 one. */
function coverage(table: Uint8Array): [number, number][] {
  const data = view(table);
  let four: number | null = null;
  const count = data.getUint16(2);
  for (let i = 0; i < count; i++) {
    const offset = data.getUint32(4 + i * 8 + 4);
    const format = data.getUint16(offset);
    if (format === 12) {
      return Array.from({ length: data.getUint32(offset + 12) }, (_, group) => {
        const at = offset + 16 + group * 12;
        const range: [number, number] = [data.getUint32(at), data.getUint32(at + 4)];
        return range;
      });
    }
    if (format === 4) {
      four = offset;
    }
  }
  if (four === null) {
    return [];
  }
  const segments = data.getUint16(four + 6) / 2;
  const ranges: [number, number][] = [];
  for (let i = 0; i < segments; i++) {
    const end = data.getUint16(four + 14 + i * 2);
    const start = data.getUint16(four + 16 + segments * 2 + i * 2);
    // The last segment is the required 0xFFFF terminator, not a character.
    if (start !== 0xff_ff) {
      ranges.push([start, end]);
    }
  }
  return ranges;
}

/** The script to show a file as: a listed one it holds, else its own first few characters. */
function scriptOf(ranges: readonly [number, number][]): Script {
  const has = (char: string): boolean => {
    const point = char.codePointAt(0) ?? 0;
    return ranges.some(([start, end]) => point >= start && point <= end);
  };
  const known = SCRIPTS.find((script) => [...script.sample].every((char) => has(char)));
  if (known) {
    return known;
  }
  // An icon font, or a script not listed: draw what it has.
  const own: string[] = [];
  for (const [start, end] of ranges.toSorted((a, b) => a[0] - b[0])) {
    for (let point = Math.max(start, 0x21); point <= end && own.length < 12; point++) {
      own.push(String.fromCodePoint(point));
    }
  }
  return own.length === 0
    ? SCRIPTS[0]!
    : { label: "", sample: own.slice(0, 2).join(""), specimen: own.join(" ") };
}

/** A weight word a variable font's default instance leaves on its legacy family name. */
const WEIGHT_SUFFIX = / (Thin|ExtraLight|Light|Regular|Medium|SemiBold|Bold|ExtraBold|Black)$/;

function titleOf(strings: Map<number, string>, variable: boolean, script: Script): string | null {
  const typographic = strings.get(16);
  let family = typographic ?? strings.get(1);
  if (family === undefined) {
    return null;
  }
  let style = strings.get(17) ?? strings.get(2) ?? "";
  if (variable) {
    // One file, every weight: its default instance's weight would name only one of them.
    family = typographic ?? family.replace(WEIGHT_SUFFIX, "");
    style = style.includes("Italic") ? "Italic" : "";
  }
  const title = style === "" || style === "Regular" ? family : `${family} ${style}`;
  return script.label === "" ? title : `${title} · ${script.label}`;
}

/** Read a font file. `null` for bytes that are not a font, or one that names no family. */
export async function parseFont(buffer: ArrayBuffer): Promise<FontInfo | null> {
  try {
    const bytes = new Uint8Array(buffer);
    const signature = tagAt(bytes, 0);
    let tables: Tables;
    if (signature === "wOF2") {
      tables = await woff2Tables(bytes);
    } else if (signature === "wOFF") {
      tables = await woffTables(bytes);
    } else {
      tables = sfntTables(bytes);
    }
    const name = tables.get("name");
    const cmap = tables.get("cmap");
    if (!name || !cmap) {
      return null;
    }
    const script = scriptOf(coverage(cmap));
    const title = titleOf(names(name), tables.has("fvar"), script);
    return title === null ? null : { sample: script.sample, specimen: script.specimen, title };
  } catch {
    // Truncated or not a font: the caller shows the file by its name.
    return null;
  }
}
