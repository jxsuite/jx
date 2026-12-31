import { describe, expect, test } from "bun:test";
import { projectSlug, slugifyAscii, slugifySegment } from "../src/slug";

describe("slugifySegment", () => {
  test("folds Latin accents and reads & as and", () => {
    expect(slugifySegment("Café & Menu!")).toBe("cafe-and-menu");
    // The same word typed decomposed, as macOS spells it.
    expect(slugifySegment("Cafe\u0301")).toBe("cafe");
  });

  test("keeps the letters and vowel signs of other scripts", () => {
    expect(slugifySegment("Новости дня")).toBe("новости-дня");
    expect(slugifySegment("हिन्दी")).toBe("हिन्दी");
    expect(slugifySegment("ガイド")).toBe("ガイド");
  });

  test("leaves nothing invisible behind an emoji or a keycap", () => {
    expect(slugifySegment("❤️")).toBe("");
    expect(slugifySegment("❤️ Love")).toBe("love");
    expect(slugifySegment("1️⃣ Install")).toBe("1-install");
  });
});

describe("slugifyAscii", () => {
  test("spells out the letters that carry no separable accent", () => {
    expect(slugifyAscii("Straße Ærø Łódź")).toBe("strasse-aero-lodz");
  });

  test("drops the letters it cannot spell", () => {
    expect(slugifyAscii("東京 Cafe")).toBe("cafe");
    expect(slugifyAscii("東京")).toBe("");
  });
});

describe("projectSlug", () => {
  test("is never empty for a name that is not blank", () => {
    expect(projectSlug("My Site")).toBe("my-site");
    expect(projectSlug("Crème")).toBe("creme");
    expect(projectSlug("東京")).toBe("my-site");
    expect(projectSlug("  ")).toBe("");
  });
});
