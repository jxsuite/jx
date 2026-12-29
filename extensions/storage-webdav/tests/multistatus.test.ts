import { describe, expect, test } from "bun:test";
import { parseXml } from "@jxsuite/storage/provider";
import { pathSegments, readMultistatus } from "../src/multistatus.ts";

const read = (source: string, base = "https://dav.example/") => {
  const root = parseXml(source);
  return root && readMultistatus(root, base);
};

/** Recorded from Apache httpd 2.4.72, with one of its two folders left out. */
const APACHE = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:ns0="DAV:">
<D:response xmlns:lp1="DAV:" xmlns:lp2="http://apache.org/dav/props/" xmlns:g0="DAV:">
<D:href>/sample/</D:href>
<D:propstat>
<D:prop>
<lp1:resourcetype><D:collection/></lp1:resourcetype>
<lp1:getlastmodified>Tue, 29 Dec 2026 21:36:03 GMT</lp1:getlastmodified>
<lp1:getetag>W/"2a-663cc93b8eeae"</lp1:getetag>
<D:getcontenttype>httpd/unix-directory</D:getcontenttype>
</D:prop>
<D:status>HTTP/1.1 200 OK</D:status>
</D:propstat>
<D:propstat>
<D:prop>
<g0:getcontentlength/>
</D:prop>
<D:status>HTTP/1.1 404 Not Found</D:status>
</D:propstat>
</D:response>
<D:response xmlns:lp1="DAV:" xmlns:lp2="http://apache.org/dav/props/">
<D:href>/sample/caf%c3%a9%20&amp;%20bar.jpg</D:href>
<D:propstat>
<D:prop>
<lp1:resourcetype/>
<lp1:getcontentlength>5</lp1:getcontentlength>
<lp1:getlastmodified>Tue, 29 Dec 2026 21:36:03 GMT</lp1:getlastmodified>
<lp1:getetag>W/"5-663cc93b8eeae"</lp1:getetag>
<D:getcontenttype>image/jpeg</D:getcontenttype>
</D:prop>
<D:status>HTTP/1.1 200 OK</D:status>
</D:propstat>
</D:response>
</D:multistatus>
`;

/** Recorded from rclone 1.76.1, which describes a file's ETag and gives a folder none. */
const RCLONE =
  '<?xml version="1.0" encoding="UTF-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/sample/spring/</D:href><D:propstat><D:prop><D:resourcetype><D:collection xmlns:D="DAV:"/></D:resourcetype><D:getlastmodified>Tue, 29 Dec 2026 21:36:03 GMT</D:getlastmodified></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat><D:propstat><D:prop><D:getcontentlength></D:getcontentlength><D:getetag></D:getetag><D:getcontenttype></D:getcontenttype></D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat></D:response></D:multistatus>';

/** Written in the form sabre/dav answers in, which Nextcloud and ownCloud are built on. */
const SABRE = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns"><d:response><d:href>/remote.php/dav/files/zo%c3%ab/deck.jpg</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>42</d:getcontentlength><d:getlastmodified>Tue, 29 Dec 2026 21:36:03 GMT</d:getlastmodified><d:getetag>&quot;6592c8f1b0a1e&quot;</d:getetag><d:getcontenttype>image/jpeg</d:getcontenttype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;

describe("a multistatus answer", () => {
  test("from Apache: a weak ETag loses its mark, and a missing property is not one", () => {
    expect(read(APACHE)).toEqual([
      {
        folder: true,
        mediaType: "httpd/unix-directory",
        modified: "2026-12-29T21:36:03.000Z",
        revision: "2a-663cc93b8eeae",
        segments: ["sample"],
        size: 0,
      },
      {
        folder: false,
        mediaType: "image/jpeg",
        modified: "2026-12-29T21:36:03.000Z",
        revision: "5-663cc93b8eeae",
        segments: ["sample", "café & bar.jpg"],
        size: 5,
      },
    ]);
  });

  test("from rclone and from sabre/dav", () => {
    expect(read(RCLONE)).toMatchObject([{ folder: true, segments: ["sample", "spring"] }]);
    expect(read(SABRE)).toMatchObject([
      {
        folder: false,
        revision: "6592c8f1b0a1e",
        segments: ["remote.php", "dav", "files", "zoë", "deck.jpg"],
        size: 42,
      },
    ]);
  });

  test("leaves out what the server would not describe or no path can name", () => {
    const refused =
      "<multistatus><response><href>/a</href><status>HTTP/1.1 403 Forbidden</status></response>" +
      "<response><href>/%ff</href><propstat><prop><getetag>x</getetag></prop>" +
      "<status>HTTP/1.1 200 OK</status></propstat></response></multistatus>";
    expect(read(refused)).toEqual([]);
  });

  test("with no ETag or date tells versions apart by what there is", () => {
    const bare =
      "<multistatus><response><href>/a</href><propstat><prop><getcontentlength>7</getcontentlength>" +
      "</prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>";
    expect(read(bare)).toMatchObject([{ modified: "", revision: "/7" }]);
  });
});

test("an address is read as segments, whole or relative", () => {
  const base = "https://dav.example/files/";
  expect(pathSegments("https://dav.example/files/a%20b/", base)).toEqual(["files", "a b"]);
  expect(pathSegments("/files//x", base)).toEqual(["files", "x"]);
  expect(pathSegments("/files/a%2Fb", base)).toBeNull();
  expect(pathSegments("https://", base)).toBeNull();
});
