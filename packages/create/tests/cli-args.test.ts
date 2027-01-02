import { describe, expect, test } from "bun:test";

import { parseCliArgs, shellPath, siteUrl } from "../cli-args";

describe("parseCliArgs", () => {
  test("takes the first non-flag argument as the destination", () => {
    expect(parseCliArgs(["my-site"])).toEqual({ dest: "my-site" });
  });

  test("reads --template <id> as a separate argument", () => {
    expect(parseCliArgs(["my-site", "--template", "restaurant"])).toEqual({
      dest: "my-site",
      template: "restaurant",
    });
  });

  test("reads the --template=<id> inline form", () => {
    expect(parseCliArgs(["--template=blog", "my-site"])).toEqual({
      dest: "my-site",
      template: "blog",
    });
  });

  test("returns an empty object when no destination is given", () => {
    expect(parseCliArgs([])).toEqual({});
    expect(parseCliArgs(["--template", "restaurant"])).toEqual({ template: "restaurant" });
  });

  test("reads --yes and -y wherever they appear, and never as the destination", () => {
    expect(parseCliArgs(["--yes", "my-site"])).toEqual({ dest: "my-site", yes: true });
    expect(parseCliArgs(["my-site", "-y"])).toEqual({ dest: "my-site", yes: true });
  });
});

describe("parseCliArgs, on arguments it cannot read", () => {
  test("refuses an option there is not, rather than making it the directory", () => {
    expect(parseCliArgs(["--yess", "my-site"]).error).toBe("Unknown option: --yess");
    expect(parseCliArgs(["my-site", "--tempalte", "blog"]).error).toBe(
      "Unknown option: --tempalte",
    );
  });

  test("refuses a second directory and a --template with no value", () => {
    expect(parseCliArgs(["my", "site"]).error).toContain("Unexpected argument: site");
    expect(parseCliArgs(["my-site", "--template"]).error).toBe("--template needs a template id");
    expect(parseCliArgs(["--template", "--yes", "x"]).error).toBe("--template needs a template id");
  });

  test("reads --help and -h", () => {
    expect(parseCliArgs(["--help"])).toEqual({ help: true });
    expect(parseCliArgs(["-h"])).toEqual({ help: true });
  });
});

describe("siteUrl", () => {
  test("adds a scheme to a bare domain and keeps one already there", () => {
    expect(siteUrl(" example.com ")).toBe("https://example.com");
    expect(siteUrl("http://example.com")).toBe("http://example.com");
  });

  test("is blank for nothing, and for text that is no address", () => {
    expect(siteUrl("")).toBe("");
    expect(siteUrl("not an address")).toBe("");
  });
});

describe("shellPath", () => {
  test("leaves a plain path alone, on either platform", () => {
    expect(shellPath("sites/my-site", "linux")).toBe("sites/my-site");
    expect(shellPath(String.raw`C:\sites\mine`, "win32")).toBe(String.raw`C:\sites\mine`);
  });

  test("quotes a space the way the platform's shell takes it", () => {
    expect(shellPath("my site", "linux")).toBe("'my site'");
    expect(shellPath("it's", "linux")).toBe(String.raw`'it'\''s'`);
    expect(shellPath("my site", "win32")).toBe('"my site"');
  });

  test("quotes a backslash only where it is not a folder separator", () => {
    expect(shellPath(String.raw`a\b`, "linux")).toBe(String.raw`'a\b'`);
    expect(shellPath(String.raw`a\b`, "win32")).toBe(String.raw`a\b`);
  });
});
