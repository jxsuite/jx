/**
 * The cache of what each font file says about itself ({@link parseFont}), read once per file.
 *
 * `peek` answers three ways, as the other media caches do: `undefined` while nobody has asked,
 * `null` once the file has been read and could not be understood, and the facts otherwise.
 * {@link invalidateFontInfo} drops the lot wherever the media listing is invalidated.
 *
 * @docs studio/projects/media
 */

import { getPlatform } from "../platform";
import { normalizeProjectPath, previewFileSrc, storeFileRef } from "./media-paths";
import { parseFont } from "./font-parse";
import type { FontInfo } from "./font-parse";

const settled = new Map<string, FontInfo | null>();
const inFlight = new Map<string, Promise<FontInfo | null>>();

export function peekFontInfo(path: string): FontInfo | null | undefined {
  return settled.get(normalizeProjectPath(path));
}

/** The file's bytes: through the platform where it can, else from where a preview loads them. */
async function fontBytes(path: string): Promise<ArrayBuffer> {
  const platform = getPlatform();
  if (platform.readFileBytes && !storeFileRef(path)) {
    return platform.readFileBytes(path);
  }
  const response = await fetch(previewFileSrc(path));
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  return response.arrayBuffer();
}

/** Read one font, or join the read already in flight. Never rejects. */
export async function loadFontInfo(path: string): Promise<FontInfo | null> {
  const key = normalizeProjectPath(path);
  const done = settled.get(key);
  if (done !== undefined) {
    return done;
  }
  const running = inFlight.get(key);
  if (running) {
    return running;
  }
  const pending = (async () => {
    try {
      return await parseFont(await fontBytes(key));
    } catch {
      return null;
    }
  })();
  inFlight.set(key, pending);
  const info = await pending;
  // An invalidation while this was reading dropped the entry: the answer is about old bytes.
  if (inFlight.get(key) === pending) {
    inFlight.delete(key);
    settled.set(key, info);
  }
  return info;
}

export function invalidateFontInfo(): void {
  settled.clear();
  inFlight.clear();
}
