/** Font files small enough to write by hand: a `name` table, a `cmap`, and the three containers. */
import { brotliCompressSync, deflateSync } from "node:zlib";

export interface FontFixture {
  /** Strings by name ID. */
  names?: Record<number, string>;
  /** The characters the file maps. */
  chars?: string;
  /** Which `cmap` subtable to write. */
  cmap?: 4 | 12;
  variable?: boolean;
  /** The platform the name records claim; 1 writes single bytes. */
  platform?: 1 | 3;
  /** Name records written after `names`, as `[platform, name ID, value]`. */
  records?: [0 | 1 | 3, number, string][];
  /** Tables besides the ones above, which the parser has no use for. */
  extra?: [string, number[]][];
}

function u16(...values: number[]): number[] {
  return values.flatMap((v) => [Math.floor(v / 256) % 256, v % 256]);
}

function u32(...values: number[]): number[] {
  return values.flatMap((v) => u16(Math.floor(v / 0x1_00_00), v % 0x1_00_00));
}

function tag(text: string): number[] {
  return [...text].map((c) => c.codePointAt(0)!);
}

function nameTable(records: [0 | 1 | 3, number, string][]): number[] {
  const entries: number[] = [];
  const strings: number[] = [];
  for (const [platform, id, value] of records) {
    // Unicode and Windows records are two bytes a character, a Macintosh one is one.
    const bytes = [...value].flatMap((c) =>
      platform === 1 ? [c.codePointAt(0)!] : u16(c.codePointAt(0)!),
    );
    entries.push(
      ...u16(platform, platform === 3 ? 1 : 0, platform === 3 ? 0x4_09 : 0, id),
      ...u16(bytes.length, strings.length),
    );
    strings.push(...bytes);
  }
  const { length } = records;
  return [...u16(0, length, 6 + length * 12), ...entries, ...strings];
}

function cmapTable(chars: string, format: 4 | 12): number[] {
  const points = [...chars].map((c) => c.codePointAt(0)!).toSorted((a, b) => a - b);
  const header = [...u16(0, 1), ...u16(3, format === 4 ? 1 : 10), ...u32(12)];
  if (format === 12) {
    return [
      ...header,
      ...u16(12, 0),
      ...u32(16 + points.length * 12, 0, points.length),
      ...points.flatMap((p, i) => u32(p, p, i + 1)),
    ];
  }
  const ends = [...points, 0xff_ff];
  const count = ends.length;
  return [
    ...header,
    ...u16(4, 16 + count * 8, 0, count * 2, 0, 0, 0),
    ...u16(...ends),
    ...u16(0),
    ...u16(...ends),
    ...u16(...ends.map(() => 1)),
    ...u16(...ends.map(() => 0)),
  ];
}

function tablesOf(font: FontFixture): [string, number[]][] {
  const { names = { 1: "Test Sans", 2: "Regular" }, chars = "Aa", cmap = 4, platform = 3 } = font;
  const fvar: [string, number[]][] = font.variable ? [["fvar", [0, 1, 0, 0]]] : [];
  const records: [0 | 1 | 3, number, string][] = Object.entries(names).map(([id, value]) => [
    platform,
    Number(id),
    value,
  ]);
  records.push(...(font.records ?? []));
  return [
    ["cmap", cmapTable(chars, cmap)],
    ...fvar,
    ["name", nameTable(records)],
    ...(font.extra ?? []),
  ];
}

function buffer(bytes: number[]): ArrayBuffer {
  return Uint8Array.from(bytes).buffer;
}

/** A bare OpenType file. */
export function sfntFont(font: FontFixture = {}): ArrayBuffer {
  const tables = tablesOf(font);
  let offset = 12 + tables.length * 16;
  const records = tables.flatMap(([name, bytes]) => {
    const record = [...tag(name), ...u32(0, offset, bytes.length)];
    offset += bytes.length;
    return record;
  });
  return buffer([
    ...u32(0x1_00_00),
    ...u16(tables.length, 0, 0, 0),
    ...records,
    ...tables.flatMap(([, bytes]) => bytes),
  ]);
}

/** WOFF 1.0, each table compressed where that makes it smaller. */
export function woffFont(font: FontFixture = {}): ArrayBuffer {
  const tables = tablesOf(font).map(([name, bytes]) => {
    const packed = [...deflateSync(Uint8Array.from(bytes))];
    return { bytes, name, stored: packed.length < bytes.length ? packed : bytes };
  });
  let offset = 44 + tables.length * 20;
  const records = tables.flatMap(({ bytes, name, stored }) => {
    const record = [...tag(name), ...u32(offset, stored.length, bytes.length, 0)];
    offset += stored.length;
    return record;
  });
  return buffer([
    ...tag("wOFF"),
    ...u32(0x1_00_00, offset),
    ...u16(tables.length, 0),
    ...u32(0),
    ...u16(1, 0),
    ...u32(0, 0, 0, 0, 0),
    ...records,
    ...tables.flatMap(({ stored }) => stored),
  ]);
}

/** WOFF 2.0: a directory of known-table indexes over one Brotli stream. */
export function woff2Font(font: FontFixture = {}): ArrayBuffer {
  const index = new Map([
    ["cmap", 0],
    ["fvar", 47],
    ["name", 5],
  ]);
  const tables = tablesOf(font);
  const base128 = (value: number): number[] => {
    const digits = [value % 128];
    for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) {
      digits.unshift(128 + (rest % 128));
    }
    return digits;
  };
  // An arbitrary table first, spelled out, so the 63 escape is walked too.
  const extra = [1, 2, 3];
  const directory = [
    63,
    ...tag("TEST"),
    ...base128(extra.length),
    ...tables.flatMap(([name, bytes]) => {
      const known = index.get(name);
      if (known !== undefined) {
        return [known, ...base128(bytes.length)];
      }
      // `glyf` at transform version 0 is transformed: original length, then transformed length.
      return [10, ...base128(bytes.length * 2), ...base128(bytes.length)];
    }),
  ];
  const stream = [
    ...brotliCompressSync(Uint8Array.from([...extra, ...tables.flatMap(([, bytes]) => bytes)])),
  ];
  return buffer([
    ...tag("wOF2"),
    ...u32(0x1_00_00, 48 + directory.length + stream.length),
    ...u16(tables.length + 1, 0),
    ...u32(0, stream.length),
    ...u16(1, 0),
    ...u32(0, 0, 0, 0, 0),
    ...directory,
    ...stream,
  ]);
}
