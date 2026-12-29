/** What a WebDAV server says about its resources: a PROPFIND's multistatus answer (RFC 4918 §13). */

import { childOf, textOfChild } from "@jxsuite/storage/provider";
import type { XmlElement } from "@jxsuite/storage/provider";

/** One resource a server described. */
export interface Resource {
  /** Its address as the server wrote it, decoded into segments; see {@link pathSegments}. */
  segments: string[];
  folder: boolean;
  size: number;
  /** RFC 3339, or `""` when the server does not say. */
  modified: string;
  revision: string;
  /** `""` when the server does not say. */
  mediaType: string;
}

/** The properties {@link readMultistatus} reads. */
export const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?>\n<D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/>' +
  "<D:getcontentlength/><D:getlastmodified/><D:getetag/><D:getcontenttype/></D:prop></D:propfind>";

/**
 * An address's path as decoded segments, or null for one no store path can be: bytes that are not
 * UTF-8, or a name with a slash in it.
 *
 * Names are compared as NFC, because a server on a Mac's disk answers in the other form.
 *
 * @param {string} href - An absolute address or an absolute path; servers answer with either
 * @param {string} base - What a relative one is relative to
 * @returns {string[] | null}
 */
export function pathSegments(href: string, base: string): string[] | null {
  if (!URL.canParse(href, base)) {
    return null;
  }
  const { pathname } = new URL(href, base);
  try {
    const segments = pathname
      .split("/")
      .filter((segment) => segment !== "")
      .map((segment) => decodeURIComponent(segment));
    return segments.some((segment) => segment.includes("/")) ? null : segments;
  } catch {
    return null;
  }
}

/** Whether a status line, such as `HTTP/1.1 200 OK`, is a success. */
function succeeded(line: string): boolean {
  return /^HTTP\/\S+ 2\d\d\b/.test(line);
}

/**
 * Tell a file's versions apart. An ETag does, once the mark of a weak one is gone: Apache gives a
 * file changed a moment ago a weak tag, and the same tag without the mark a second later. A server
 * with no ETags leaves its time and size.
 */
function revisionOf(etag: string, modified: string, size: number): string {
  const tag = etag.replace(/^W\//, "").replaceAll('"', "");
  return tag === "" ? `${modified}/${size}` : tag;
}

/**
 * The resources of a multistatus answer. One the server would not describe is left out.
 *
 * @param {XmlElement} multistatus - The answer's root element
 * @param {string} base - The address that was asked
 * @returns {Resource[]}
 */
export function readMultistatus(multistatus: XmlElement, base: string): Resource[] {
  return multistatus.children.flatMap((response) => {
    const found = response.children
      .filter((child) => child.name === "propstat" && succeeded(textOfChild(child, "status")))
      .flatMap((propstat) => childOf(propstat, "prop")?.children ?? []);
    const segments = pathSegments(textOfChild(response, "href"), base);
    if (found.length === 0 || segments === null) {
      return [];
    }
    const properties: XmlElement = { children: found, name: "prop", text: "" };
    const time = Date.parse(textOfChild(properties, "getlastmodified"));
    const modified = Number.isNaN(time) ? "" : new Date(time).toISOString();
    const size = Number(textOfChild(properties, "getcontentlength"));
    return [
      {
        folder: childOf(childOf(properties, "resourcetype"), "collection") !== undefined,
        mediaType: textOfChild(properties, "getcontenttype"),
        modified,
        revision: revisionOf(textOfChild(properties, "getetag"), modified, size),
        segments,
        size,
      },
    ];
  });
}
