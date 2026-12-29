/**
 * An image made no wider than a store keeps its originals (specs/storage.md §6.2), before it is
 * uploaded: a phone's photo is several times what any page shows.
 *
 * The Image editor's own bake does it, so orientation is applied and the output is checked, and the
 * file's alt text, tags and focal point are carried over.
 *
 * @docs studio/projects/media
 */

import { errorMessage } from "@jxsuite/schema/parse";
import { carryRecordBetween } from "../files/media-record";
import { bakeImage } from "./image-bake";
import type { BakePorts, BakeResult } from "./image-bake";
import { editRefusal, isEditableExtension, mimeForPath, sniffImage } from "./image-format";
import { IDENTITY } from "./image-recipe";

/** The file to upload, and why it is not the size asked for when it is not. */
export interface ShrunkImage {
  file: File;
  /** `""` unless an image that may be too wide was left as it is. */
  kept: string;
}

/**
 * `file` at most `maxWidth` wide, or `file` itself when it already is, or is not an image Studio
 * writes. One that could not be made smaller is uploaded whole, with the reason.
 */
export async function shrinkImage(
  file: File,
  maxWidth: number,
  ports: BakePorts = {},
): Promise<ShrunkImage> {
  const mime = mimeForPath(file.name);
  if (mime === null || !isEditableExtension(file.name)) {
    return { file, kept: "" };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { size } = sniffImage(bytes);
  // Both sides, because a turned photo's stored width is its height as anyone sees it.
  if (size !== null && size.width <= maxWidth && size.height <= maxWidth) {
    return { file, kept: "" };
  }
  const refusal = editRefusal(file.name, bytes);
  if (refusal !== null) {
    return { file, kept: refusal };
  }
  let baked: BakeResult;
  try {
    baked = await bakeImage({ ...IDENTITY, width: maxWidth }, bytes, mime, ports);
  } catch (error) {
    return { file, kept: `The browser could not process this image: ${errorMessage(error)}` };
  }
  if (!baked.ok) {
    return { file, kept: baked.reason };
  }
  if (baked.size.width < maxWidth) {
    // Narrower than the limit all along: re-encoding it would only have cost it quality.
    return { file, kept: "" };
  }
  const small = new Uint8Array(await baked.blob.arrayBuffer());
  const carried = carryRecordBetween(file.name, bytes, small);
  return { file: new File([carried], file.name, { type: mime }), kept: "" };
}
