import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { storeConformance } from "@jxsuite/storage/conformance";
import { StoreError } from "@jxsuite/storage/provider";
import type { JsonObject } from "@jxsuite/schema/types";
import { Drive } from "../src/Drive.class.jxn";
import { FOLDER } from "../src/client.ts";
import { EMAIL, FakeDrive, KEY_FILE, refusal } from "./fake-drive.ts";
import type { FakeOptions } from "./fake-drive.ts";

let running: FakeDrive[] = [];
beforeEach(() => {
  setSystemTime();
});
afterEach(() => {
  for (const drive of running.toReversed()) {
    drive.stop();
  }
  running = [];
  setSystemTime();
});

const env = { DRIVE_KEY: KEY_FILE };
const definition = (folder: string, extra: JsonObject = {}) => ({
  $name: "photos",
  folder,
  provider: "drive",
  serviceAccountKeyEnv: "DRIVE_KEY",
  ...extra,
});

function open(options: FakeOptions = {}) {
  const drive = new FakeDrive(options);
  running.push(drive);
  return { backend: Drive.open(definition(drive.folder), env), drive };
}

/** Let what was listed go out of date. */
const later = (ms: number) => setSystemTime(new Date(Date.now() + ms));

const rejection = async <T>(action: Promise<T>) => {
  try {
    await action;
  } catch (error) {
    return error instanceof StoreError ? error : null;
  }
  return null;
};
const codeOf = async <T>(action: Promise<T>) => {
  const error = await rejection(action);
  return error?.code;
};
const paths = async (listing: Promise<{ entries: { path: string }[] }>) => {
  const { entries } = await listing;
  return entries.map(({ path }) => path);
};
const text = async (body: Promise<ReadableStream<Uint8Array>>) =>
  await new Response(await body).text();

for (const options of [{}, { pageSize: 2 }, { lags: true }] satisfies FakeOptions[]) {
  describe(`conforms (${JSON.stringify(options)})`, () => {
    for (const check of storeConformance(() => Promise.resolve(open(options).backend))) {
      test(check.name, check.run);
    }
  });
}

describe("the access token", () => {
  test("is an RS256 assertion exchanged at Google's address, whatever the key file names", async () => {
    const { backend, drive } = open();
    const before = Math.floor(Date.now() / 1000);
    await backend.list("");
    const [{ claims, header } = { claims: {}, header: {} }] = drive.assertions;
    expect(header).toEqual({ alg: "RS256", kid: "key-1", typ: "JWT" });
    expect(claims).toMatchObject({
      aud: "https://oauth2.googleapis.com/token",
      iss: EMAIL,
      scope: "https://www.googleapis.com/auth/drive",
    });
    expect(Number(claims.iat)).toBeGreaterThanOrEqual(before);
    expect(Number(claims.exp) - Number(claims.iat)).toBe(3600);
  });

  test("is shared by every request, and by every connection to the folder", async () => {
    const { backend, drive } = open();
    drive.put("a.jpg");
    const again = Drive.open(definition(drive.folder), env);
    await Promise.all([backend.list(""), backend.stat("a.jpg"), again.stat("a.jpg")]);
    expect(drive.assertions).toHaveLength(1);
    // The token, the folder itself, and one listing.
    expect(drive.requests).toHaveLength(3);
  });

  test("is renewed before it ends, and once when it is withdrawn", async () => {
    const { backend, drive } = open();
    await backend.list("");
    later(3_590_000);
    await backend.list("");
    expect(drive.assertions).toHaveLength(2);
    drive.withdraw();
    later(20_000);
    await backend.list("");
    expect(drive.assertions).toHaveLength(3);
    drive.answers.push(refusal(401, "authError"), refusal(401, "authError"));
    later(20_000);
    expect(await codeOf(backend.list(""))).toBe("denied");
  });

  test("that lasts no time still serves the request that asked", async () => {
    const { backend, drive } = open();
    drive.expiresIn = 0;
    expect(await backend.list("")).toEqual({ entries: [] });
  });

  test("a refused key is reported, and asked for again next time", async () => {
    const { backend, drive } = open();
    const fields = { error: "invalid_grant", error_description: "Invalid JWT Signature." };
    drive.tokenAnswers.push(
      Response.json(fields, { status: 400 }),
      new Response("<html>", { status: 403 }),
    );
    const refused = await rejection(backend.list(""));
    expect(refused?.code).toBe("denied");
    expect(refused?.message).toContain("invalid_grant: Invalid JWT Signature.");
    const unexplained = await rejection(backend.list(""));
    expect(unexplained?.message).toContain("HTTP 403");
    expect(await backend.list("")).toEqual({ entries: [] });
  });

  test("a damaged private key says so and repeats none of it", async () => {
    const { drive } = open();
    const damaged = JSON.stringify({ client_email: EMAIL, private_key: "c2VjcmV0LWtleQ==" });
    const backend = Drive.open(definition(drive.folder), { DRIVE_KEY: damaged });
    const error = await rejection(backend.list(""));
    expect(error?.code).toBe("config");
    expect(error?.message).toContain("private key");
    expect(error?.message).not.toContain("c2VjcmV0");
  });
});

describe("names", () => {
  test("folders come first, then files by name, and Google's own documents are left out", async () => {
    const { backend, drive } = open();
    drive.put("photo 10.jpg");
    drive.put("photo 2.jpg", "2", { description: "The deck" });
    drive.put("Notes", "", { mimeType: "application/vnd.google-apps.document" });
    const id = drive.add({
      description: "All white",
      mimeType: FOLDER,
      name: "Smith",
      parents: [drive.folder],
    });
    const { entries } = await backend.list("");
    expect(entries).toEqual([
      expect.objectContaining({ description: "All white", path: "Smith", sourceId: id }),
      expect.objectContaining({
        description: "The deck",
        digest: "c81e728d9d4c2f636f067f89cc14862c",
        mediaType: "image/jpeg",
        path: "photo 2.jpg",
        size: 1,
      }),
      expect.objectContaining({ path: "photo 10.jpg" }),
    ]);
  });

  test("the oldest of one name keeps it, and a longer name outlives the reason for it", async () => {
    const { backend, drive } = open();
    const first = drive.put("deck.jpg", "first");
    const second = drive.put("deck.jpg", "second");
    expect(await paths(backend.list(""))).toEqual(["deck.jpg", `deck~${second}.jpg`]);
    expect(await text(backend.read("deck.jpg"))).toBe("first");
    drive.files.delete(first);
    later(20_000);
    expect(await paths(backend.list(""))).toEqual(["deck.jpg"]);
    expect(await text(backend.read(`deck~${second}.jpg`))).toBe("second");
  });

  test("a name no path can hold is made into one that can", async () => {
    const { backend, drive } = open();
    const folder = drive.add({ mimeType: FOLDER, name: "Kitchen/Bath", parents: [drive.folder] });
    drive.add({ mimeType: "image/png", name: "..", parents: [folder] });
    drive.add({ mimeType: "image/png", name: "50%2Foff\n.png", parents: [folder] });
    expect(await paths(backend.list(""))).toEqual(["Kitchen-Bath"]);
    const inside = await paths(backend.list("Kitchen-Bath"));
    expect(inside.toSorted()).toEqual(["Kitchen-Bath/-", "Kitchen-Bath/50-2Foff-.png"]);
    expect(await backend.stat("Kitchen-Bath/50-2Foff-.png")).not.toBeNull();
  });

  test("two folders of one name are both reached", async () => {
    const { backend, drive } = open();
    const ids = [1, 2].map(() =>
      drive.add({ mimeType: FOLDER, name: "v1.2", parents: [drive.folder] }),
    );
    expect(await paths(backend.list(""))).toEqual(["v1.2", `v1.2~${ids[1]}`]);
    expect(await backend.list(`v1.2~${ids[1]}`)).toEqual({ entries: [] });
  });
});

describe("listings", () => {
  test("a change made elsewhere is seen once a listing is ten seconds old", async () => {
    const { backend, drive } = open();
    await backend.list("");
    drive.put("late.jpg");
    expect(await paths(backend.list(""))).toEqual([]);
    later(11_000);
    expect(await paths(backend.list(""))).toEqual(["late.jpg"]);
  });

  test("a change made elsewhere after one made here is the one shown", async () => {
    const { backend, drive } = open();
    const written = await backend.write("a.jpg", new Blob(["ours"]), {});
    const stored = drive.files.get(written.sourceId!)!;
    stored.file = { ...stored.file, description: "Theirs", modifiedTime: "2030-01-01T00:00:00Z" };
    later(11_000);
    expect(await backend.stat("a.jpg")).toMatchObject({ description: "Theirs" });
    later(31_000);
    stored.trashed = true;
    expect(await backend.stat("a.jpg")).toBeNull();
  });

  test("walk asks for many folders at once", async () => {
    const { backend, drive } = open();
    for (let i = 0; i < 90; i += 1) {
      drive.put(`w/${i}/photo.jpg`);
    }
    const files = await backend.walk!("w");
    expect(files).toHaveLength(90);
    expect(drive.requests.length).toBeLessThan(10);
    expect(await backend.walk!("nowhere")).toEqual([]);
  });

  test("walk asks folder by folder when Drive will not search several at once", async () => {
    const { backend, drive } = open({ separate: true });
    for (const path of ["a/1.jpg", "b/2.jpg", "b/c/3.jpg", "b/d/4.jpg"]) {
      drive.put(path);
    }
    expect(await backend.walk!("")).toHaveLength(4);
    const refused = drive.requests.filter(({ url }) => url.search.includes("+or+"));
    expect(refused).toHaveLength(1);
  });

  test("walk passes on any other failure of a search", async () => {
    const { backend, drive } = open();
    drive.put("a/1.jpg");
    drive.put("b/2.jpg");
    await backend.list("");
    drive.answers.push(refusal(400, "invalid"));
    expect(await codeOf(backend.walk!(""))).toBe("unavailable");
  });

  test("a folder that is not there, and a file in place of one, are not found", async () => {
    const { backend, drive } = open();
    drive.put("a.jpg");
    for (const dir of ["nowhere", "a.jpg", "a.jpg/b"]) {
      expect(await codeOf(backend.list(dir))).toBe("not-found");
    }
    drive.put("dir/a.jpg");
    later(11_000);
    expect(await codeOf(backend.read("dir"))).toBe("not-found");
  });

  test("a failed listing is not kept", async () => {
    const { backend, drive } = open();
    await backend.capabilities();
    drive.answers.push(refusal(400, "invalid"));
    const error = await rejection(backend.list(""));
    expect(error?.code).toBe("unavailable");
    expect(error?.message).toContain("invalid: Said so");
    expect(await backend.list("")).toEqual({ entries: [] });
  });
});

describe("writing", () => {
  test("a file over 5 MB goes through an upload session, and its type goes with it", async () => {
    const { backend, drive } = open();
    const big = new Blob([new Uint8Array(5 * 1024 * 1024 + 1)]);
    const entry = await backend.write("big.mp4", big, { mediaType: "video/mp4" });
    expect(entry).toMatchObject({ mediaType: "video/mp4", size: big.size });
    const session = drive.requests.at(-1)!;
    expect(session.method).toBe("PUT");
    // The session's address is its own permission, and the token stays with the API.
    expect(session.headers.has("authorization")).toBe(false);
    const again = await backend.write("big.mp4", big, { mediaType: "video/mp4" });
    expect(again.sourceId).toBe(entry.sourceId!);
  });

  test("a session elsewhere is refused, and so is one Drive then ends", async () => {
    const { backend, drive } = open();
    const big = new Blob([new Uint8Array(5 * 1024 * 1024 + 1)]);
    await backend.write("a.jpg", new Blob(["a"]), {});
    const listed = () => Response.json({ files: [] });
    drive.answers.push(
      listed(),
      new Response(null, { headers: { location: "https://elsewhere.example/" } }),
    );
    const elsewhere = await rejection(backend.write("b.mp4", big, {}));
    expect(elsewhere?.message).toContain("no upload session");
    const location = "https://www.googleapis.com/upload/drive/v3/files?upload_id=x";
    drive.answers.push(
      listed(),
      new Response(null, { headers: { location } }),
      refusal(404, "notFound"),
    );
    expect(await rejection(backend.write("b.mp4", big, {}))).not.toBeNull();
    expect(drive.names()).toEqual(["a.jpg"]);
  });

  test("a creation whose answer was lost adds one file, not two", async () => {
    const { backend, drive } = open();
    await backend.write("a.jpg", new Blob(["a"]), {});
    const fetchNow = globalThis.fetch;
    let lost = false;
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const response = await fetchNow(input, init);
        if (!lost && String(input).includes("uploadType=multipart")) {
          lost = true;
          throw new Error("connection reset");
        }
        return response;
      },
      { preconnect: fetchNow.preconnect },
    );
    const entry = await backend.write("b.jpg", new Blob(["b"]), {});
    expect(lost).toBe(true);
    expect(entry.path).toBe("b.jpg");
    expect(drive.names()).toEqual(["a.jpg", "b.jpg"]);
  });

  test("two files into a new folder at once make one folder", async () => {
    const { backend, drive } = open();
    await Promise.all(
      ["1", "2", "3"].map(
        async (name) => await backend.write(`new/in/${name}`, new Blob(["x"]), {}),
      ),
    );
    expect(drive.names()).toEqual(["1", "2", "3", "in", "new"]);
  });

  test("a folder that cannot be made does not stop the next one", async () => {
    const { backend, drive } = open();
    await backend.write("plain.jpg", new Blob(["x"]), {});
    const inFile = backend.write("plain.jpg/a.jpg", new Blob(["x"]), {});
    expect(await codeOf(inFile)).toBe("exists");
    await backend.write("dir/a.jpg", new Blob(["x"]), {});
    const overFolder = backend.write("dir", new Blob(["x"]), {});
    expect(await codeOf(overFolder)).toBe("exists");
    expect(await codeOf(backend.move("dir", "other"))).toBe("not-found");
    await backend.remove("dir");
    expect(drive.names()).toEqual(["a.jpg", "dir", "plain.jpg"]);
  });

  test("a removed file is in the trash, and one gone meanwhile is not an error", async () => {
    const { backend, drive } = open();
    const id = drive.put("a.jpg");
    await backend.remove("a.jpg");
    expect(drive.files.get(id)?.trashed).toBe(true);
    const { file } = drive.files.get(drive.put("b.jpg"))!;
    drive.answers.push(Response.json({ files: [file] }), refusal(404, "notFound"));
    await backend.remove("b.jpg");
    expect(await backend.stat("b.jpg")).toBeNull();
  });

  test("a refusal to remove is passed on", async () => {
    const { backend, drive } = open();
    const { file } = drive.files.get(drive.put("a.jpg"))!;
    await backend.capabilities();
    drive.answers.push(
      Response.json({ files: [file] }),
      refusal(403, "insufficientFilePermissions"),
    );
    const error = await rejection(backend.remove("a.jpg"));
    expect(error?.code).toBe("denied");
    expect(error?.message).toContain(EMAIL);
  });

  test("no id for a new file is a failure", async () => {
    const { backend, drive } = open();
    await backend.list("");
    drive.answers.push(Response.json({ files: [] }), Response.json({ ids: [] }));
    const error = await rejection(backend.write("a.jpg", new Blob(["x"]), {}));
    expect(error?.message).toContain("gave no id");
  });
});

describe("reading", () => {
  test("a range past the end of a file is no bytes", async () => {
    const { backend, drive } = open();
    drive.put("a.jpg", "abc");
    expect(await text(backend.read("a.jpg", { first: 10, last: 20 }))).toBe("");
  });

  test("a file that went after it was listed is not found", async () => {
    const { backend, drive } = open();
    const id = drive.put("a.jpg");
    await backend.list("");
    drive.files.delete(id);
    expect(await codeOf(backend.read("a.jpg"))).toBe("not-found");
    expect(await backend.stat("a.jpg")).toBeNull();
  });

  test("a failure to read is its own error", async () => {
    const { backend, drive } = open();
    drive.put("a.jpg");
    await backend.list("");
    drive.answers.push(refusal(403, "cannotDownloadAbusiveFile"));
    expect(await codeOf(backend.read("a.jpg"))).toBe("denied");
  });

  test("an answer that is not JSON is a failure", async () => {
    const { backend, drive } = open();
    drive.answers.push(new Response("<html>"));
    const error = await rejection(backend.list(""));
    expect(error?.message).toContain("not JSON");
  });

  test("a refusal for asking too often is waited out", async () => {
    const { backend, drive } = open();
    const slower = () => {
      const answer = refusal(403, "userRateLimitExceeded");
      answer.headers.set("retry-after", "0.01");
      return answer;
    };
    drive.answers.push(slower(), slower());
    expect(await backend.list("")).toEqual({ entries: [] });
    later(11_000);
    drive.answers.push(slower(), slower(), slower());
    const error = await rejection(backend.list(""));
    expect(error?.code).toBe("unavailable");
    expect(error?.message).toContain("limiting requests");
  });
});

describe("the folder", () => {
  test("in a personal Drive is read-only, and the test says why", async () => {
    const { backend, drive } = open({ personal: true });
    drive.put("a.jpg");
    expect(await backend.capabilities()).toEqual({ copy: false, move: false, write: false });
    const refused = await rejection(backend.write("b.jpg", new Blob(["x"]), {}));
    expect(refused?.code).toBe("unsupported");
    const result = await Drive.testConnection(definition(drive.folder), env);
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).toContain("in a personal Drive");
  });

  test("on a Shared Drive takes files, unless the account's role does not", async () => {
    const { drive } = open();
    expect(await Drive.testConnection(definition(drive.folder), env)).toEqual({
      detail: "Files can be read and added.",
      ok: true,
    });
    expect(drive.names()).toEqual(["_jx"]);
    const viewer = open({ viewer: true });
    const result = await Drive.testConnection(definition(viewer.drive.folder), env);
    expect(JSON.stringify(result)).toContain(`give ${EMAIL} the Content manager role`);
  });

  test("that is not shared, or is a file, or whose API is off, is explained", async () => {
    const { drive } = open();
    const unshared = await Drive.testConnection(definition("nobody-shared-this"), env);
    expect(JSON.stringify(unshared)).toContain(`${EMAIL} cannot see the folder`);
    const file = await Drive.testConnection(definition(drive.put("a.jpg")), env);
    expect(JSON.stringify(file)).toContain("names a file");
    drive.answers.push(refusal(403, "accessNotConfigured"));
    const off = await Drive.testConnection(definition(drive.folder), env);
    expect(JSON.stringify(off)).toContain("the Google Drive API is off");
  });

  test("is asked about again after a minute", async () => {
    const options: FakeOptions = { viewer: true };
    const { backend } = open(options);
    expect(await backend.capabilities()).toMatchObject({ write: false });
    options.viewer = false;
    later(61_000);
    expect(await backend.capabilities()).toMatchObject({ write: true });
  });
});

describe("a definition", () => {
  const problem = (extra: JsonObject, variables: Record<string, string> = env) => {
    try {
      Drive.open(definition("1a-B_c", extra), variables);
    } catch (error) {
      return error instanceof StoreError ? error.message : String(error);
    }
    return null;
  };

  test("takes a folder's address or id, and a key file as JSON or Base64", async () => {
    expect(problem({})).toBeNull();
    expect(problem({ folder: "" })).toContain('needs "folder"');
    expect(problem({ folder: "https://drive.google.com/drive/my-drive" })).toContain(
      "folder's address",
    );
    expect(problem({ folder: "a' or '1" })).toContain("or its id");
    expect(problem({}, {})).toContain("reads DRIVE_KEY");
    for (const value of ["{", "not a key", "[]", '{"client_email":"a"}']) {
      const said = problem({}, { DRIVE_KEY: value });
      expect(said).toContain("DRIVE_KEY does not hold a service account's key");
    }
    const { drive } = open();
    const address = `https://drive.google.com/drive/u/0/folders/${drive.folder}?usp=sharing`;
    const backend = Drive.open(definition(address), { DRIVE_KEY: btoa(KEY_FILE) });
    expect(await backend.list("")).toEqual({ entries: [] });
  });
});
