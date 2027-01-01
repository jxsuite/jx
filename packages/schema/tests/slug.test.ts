import { describe, expect, test } from "bun:test";
import { projectSlug, slugifyAscii, slugifyFileName, slugifySegment } from "../src/slug";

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

  test("spells a published content URL as it always has", () => {
    expect(slugifySegment("❤️ Love")).toBe("\uFE0F-love");
  });
});

describe("slugifyFileName", () => {
  test("leaves nothing invisible behind an emoji or a keycap", () => {
    expect(slugifyFileName("❤️")).toBe("");
    expect(slugifyFileName("❤️ Love")).toBe("love");
    expect(slugifyFileName("1️⃣ Install")).toBe("1-install");
    expect(slugifyFileName("Cafe\u0301 हिन्दी")).toBe("cafe-हिन्दी");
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
