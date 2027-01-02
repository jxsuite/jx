/**
 * Tests for src/settings/extension-sections.ts — deriving section registrations from the extensions
 * payload (deriveSettingsSection) and syncing them into the section registry
 * (syncExtensionSettingsSections): registration, re-sync unregistration of removed extensions,
 * coalescing of concurrent syncs, and reset. The document integration (nav position, contributed
 * render) lives in settings-document.test.ts; the end-to-end parser parity in
 * contributed-content-types.test.ts.
 */
import { flush, installMockPlatform, resetStudioState } from "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  deriveSettingsSection,
  extensionSectionKeys,
  extensionSectionsReady,
  resetExtensionSettingsSections,
  syncExtensionSettingsSections,
} from "../src/settings/extension-sections";
import { mountSettingsPane } from "../src/panels/settings-pane";
import {
  groupedSettingsSections,
  setSettingsSection,
  settingsSectionKeys,
} from "../src/settings/section-registry";
import type { SettingsPaneMount } from "../src/panels/settings-pane";
import "../src/settings/settings-document";
import { refreshFormats } from "../src/format/format-host";
import type { ExtensionContributionInfo, ExtensionsInfo } from "../src/types";
import { classDefFrom } from "@jxsuite/schema/format-registry";
import contentClass from "@jxsuite/parser/Content.class.jxn?document";

// ─── Environment setup ───────────────────────────────────────────────────────

let host: HTMLElement;
let pane: SettingsPaneMount | null = null;

/**
 * Mount the settings editor on a throwaway host and read its nav.
 *
 * The chrome is a document (`surfaces/settings-pane.jxn`) and its lists are real vertical
 * `tablist`s, so a row is addressed by `part` and names itself with `label`, and the mount is
 * asynchronous, which is why three turns rather than one.
 */
async function navLabels(): Promise<(string | undefined)[]> {
  pane ??= mountSettingsPane(host, {
    back: () => {},
    backLabel: () => "Back to Design",
    openMoved: () => {},
    region: "pane.primary/settings",
  });
  await flush(3);
  return [...host.querySelectorAll('[part="nav-item"]')].map(
    (b) => b.getAttribute("label") ?? undefined,
  );
}

/** The island a section renders into. */
function body(): HTMLElement {
  const island = host.querySelector('[part="section-host"]');
  if (!(island instanceof HTMLElement)) {
    throw new TypeError('The settings editor rendered no [part="section-host"] island');
  }
  return island;
}

const guestbookContribution: ExtensionContributionInfo = {
  className: "Guestbook",
  entrySchema: {
    properties: { moderation: { type: "boolean" }, table: { type: "string" } },
    type: "object",
  },
  project: { key: "guestbook", title: "Guestbook" },
  studio: { settings: { layout: "form", order: 70 } },
};

function extensionsWith(contributions: ExtensionContributionInfo[]): ExtensionsInfo[] {
  return [
    {
      contributions,
      name: "@acme/jx-guestbook",
      specifier: "@acme/jx-guestbook",
    },
  ];
}

beforeEach(() => {
  resetExtensionSettingsSections();
  refreshFormats();
  resetStudioState({ projectConfig: { guestbook: {} } });
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(async () => {
  pane?.dispose();
  pane = null;
  host.remove();
  setSettingsSection("overview");
  await flush();
  resetExtensionSettingsSections();
});

// ─── deriveSettingsSection ───────────────────────────────────────────────────

describe("deriveSettingsSection", () => {
  test("returns null without a $studio.settings block", () => {
    expect(deriveSettingsSection({ className: "X", project: { key: "x" }, studio: null })).toBe(
      null,
    );
    expect(
      deriveSettingsSection({ className: "X", project: { key: "x" }, studio: { icon: "i" } }),
    ).toBe(null);
  });

  test("the group defaults to Integrations, and a group the nav does not draw falls back", () => {
    const base: ExtensionContributionInfo = {
      className: "X",
      project: { key: "things" },
      studio: { settings: {} },
    };
    expect(deriveSettingsSection(base)!.group).toBe("integrations");
    expect(
      deriveSettingsSection({ ...base, studio: { settings: { group: "advanced" } } })!.group,
    ).toBe("advanced");
    expect(
      deriveSettingsSection({ ...base, studio: { settings: { group: "general" } } })!.group,
    ).toBe("general");
    expect(
      deriveSettingsSection({ ...base, studio: { settings: { group: "billing" } } })!.group,
    ).toBe("integrations");
  });

  test("form layout keeps the whole section schema and defaults order to 100", () => {
    const derived = deriveSettingsSection({
      className: "Guestbook",
      entrySchema: { properties: { table: { type: "string" } }, type: "object" },
      project: { key: "guestbook", title: "Guestbook" },
      studio: { settings: {} },
    })!;
    expect(derived.key).toBe("guestbook");
    expect(derived.label).toBe("Guestbook");
    expect(derived.order).toBe(100);
    expect(derived.contribution.settings).toEqual({});
    expect(derived.contribution.entrySchema).toEqual({
      properties: { table: { type: "string" } },
      type: "object",
    });
  });

  test("map layout narrows to the section schema's additionalProperties", () => {
    const derived = deriveSettingsSection({
      className: "Content",
      entrySchema: {
        additionalProperties: { properties: { source: { type: "string" } }, type: "object" },
        type: "object",
      },
      project: { key: "content" },
      studio: {
        settings: {
          entry: { newEntry: { source: "./content/${key}/" } },
          icon: "grid-four",
          label: "Content Types",
          layout: "map",
          order: 50,
        },
      },
    })!;
    expect(derived.label).toBe("Content Types");
    expect(derived.icon).toBe("grid-four");
    expect(derived.order).toBe(50);
    expect(derived.contribution.entrySchema).toEqual({
      properties: { source: { type: "string" } },
      type: "object",
    });
    expect(derived.contribution.settings.entry?.newEntry).toEqual({
      source: "./content/${key}/",
    });
  });

  test("map layout without a usable additionalProperties degrades to an empty schema", () => {
    const derived = deriveSettingsSection({
      className: "Content",
      entrySchema: { additionalProperties: true, type: "object" },
      project: { key: "content" },
      studio: { settings: { layout: "map" } },
    })!;
    expect(derived.contribution.entrySchema).toEqual({});

    const noSchema = deriveSettingsSection({
      className: "Content",
      entrySchema: null,
      project: { key: "content" },
      studio: { settings: { layout: "map" } },
    })!;
    expect(noSchema.contribution.entrySchema).toEqual({});
  });

  test("label falls back settings.label → project.title → key", () => {
    const base: ExtensionContributionInfo = {
      className: "X",
      project: { key: "things" },
      studio: { settings: {} },
    };
    expect(deriveSettingsSection(base)!.label).toBe("Things");
    expect(
      deriveSettingsSection({ ...base, project: { key: "things", title: "Things!" } })!.label,
    ).toBe("Things!");
    expect(
      deriveSettingsSection({
        ...base,
        studio: { settings: { label: "Label wins" } },
      })!.label,
    ).toBe("Label wins");
  });
});

// ─── syncExtensionSettingsSections ───────────────────────────────────────────

describe("syncExtensionSettingsSections", () => {
  test("registers a section per $studio.settings contribution via platform.listExtensions", async () => {
    installMockPlatform({
      listExtensions: async () => extensionsWith([guestbookContribution]),
    });
    await syncExtensionSettingsSections();
    expect(extensionSectionKeys()).toEqual(["guestbook"]);
    expect(await navLabels()).toContain("Guestbook");
    // Registered in the group its block named, or Integrations when it named none.
    const integrations = groupedSettingsSections().find((group) => group.id === "integrations");
    expect(integrations?.sections.map((section) => section.key)).toContain("guestbook");
  });

  test("a contribution that names a group is listed under it", async () => {
    installMockPlatform({
      listExtensions: async () =>
        extensionsWith([
          { ...guestbookContribution, studio: { settings: { group: "advanced", order: 70 } } },
        ]),
    });
    await syncExtensionSettingsSections();
    const advanced = groupedSettingsSections().find((group) => group.id === "advanced");
    expect(advanced?.sections.map((section) => section.key)).toContain("guestbook");
  });

  test("concurrent callers share one run — the deep-link race, at its source", async () => {
    let loads = 0;
    installMockPlatform({
      listExtensions: async () => {
        loads += 1;
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
        return extensionsWith([guestbookContribution]);
      },
    });
    const first = syncExtensionSettingsSections();
    const second = syncExtensionSettingsSections();
    expect(second).toBe(first);
    expect(extensionSectionsReady()).toBe(first);
    await Promise.all([first, second]);
    expect(loads).toBe(1);
    expect(extensionSectionKeys()).toEqual(["guestbook"]);
    // With nothing in flight, readiness is immediate rather than the last run's promise.
    await extensionSectionsReady();
  });

  test("contributions without settings are skipped", async () => {
    installMockPlatform({
      listExtensions: async () =>
        extensionsWith([{ className: "Silent", project: { key: "silent" }, studio: null }]),
    });
    await syncExtensionSettingsSections();
    expect(extensionSectionKeys()).toEqual([]);
  });

  test("a re-sync unregisters sections whose extension disappeared", async () => {
    installMockPlatform({
      listExtensions: async () => extensionsWith([guestbookContribution]),
    });
    await syncExtensionSettingsSections();
    expect(extensionSectionKeys()).toEqual(["guestbook"]);

    // The project dropped the extension: a fresh payload without the contribution.
    refreshFormats();
    installMockPlatform({ listExtensions: async () => [] });
    await syncExtensionSettingsSections();
    expect(extensionSectionKeys()).toEqual([]);
    expect(await navLabels()).not.toContain("Guestbook");
  });

  test("platforms without listExtensions register nothing", async () => {
    installMockPlatform();
    await syncExtensionSettingsSections();
    expect(extensionSectionKeys()).toEqual([]);
  });

  test("resetExtensionSettingsSections unregisters everything it added", async () => {
    installMockPlatform({
      listExtensions: async () => extensionsWith([guestbookContribution]),
    });
    await syncExtensionSettingsSections();
    resetExtensionSettingsSections();
    expect(extensionSectionKeys()).toEqual([]);
    // A re-sync against the CURRENT platform — with none, nothing comes back.
    refreshFormats();
    installMockPlatform();
    await syncExtensionSettingsSections();
    expect(await navLabels()).not.toContain("Guestbook");
  });

  test("registered sections render through renderContributedSection with the live config", async () => {
    installMockPlatform({
      listExtensions: async () => extensionsWith([guestbookContribution]),
    });
    resetStudioState({ projectConfig: { guestbook: { moderation: true } } });
    await syncExtensionSettingsSections();
    expect(settingsSectionKeys()).toContain("guestbook");
    setSettingsSection("guestbook");
    await navLabels();
    /* The section is a Jx document (`src/surfaces/settings-contributed.jxn`) mounted into the host
       the pane hands it, and the schema form inside it is one of its own — so the assertion is on
       `part` and `data-prop`, and the mount needs more turns than a lit render. */
    await flush(8);
    expect(body().querySelector('[part="title"]')?.textContent).toBe("Guestbook");
    expect(body().querySelector('[data-prop="moderation"] [part="checkbox"]')).not.toBeNull();
  });

  test("a section offers a connection test when one of its providers can be tested", async () => {
    const provider = { entrySchema: {}, label: "S3", provider: "s3", testable: false };
    const section = (testable: boolean) =>
      extensionsWith([{ ...guestbookContribution, providers: [{ ...provider, testable }] }]);
    const testButton = async (testable: boolean) => {
      refreshFormats();
      installMockPlatform({
        dataConnectionTest: async () => ({ ok: true }),
        listExtensions: async () => section(testable),
      });
      resetExtensionSettingsSections();
      await syncExtensionSettingsSections();
      setSettingsSection("overview");
      await navLabels();
      setSettingsSection("guestbook");
      await navLabels();
      await flush(8);
      return body().querySelector('[part="test"]');
    };
    expect(await testButton(true)).not.toBeNull();
    expect(await testButton(false)).toBeNull();
  });

  test("a section's own intro opens the body in place of its group's sentence", async () => {
    installMockPlatform({
      listExtensions: async () =>
        extensionsWith([
          guestbookContribution,
          {
            ...guestbookContribution,
            project: { key: "visitors", title: "Visitors" },
            studio: { settings: { intro: "Who signed the guestbook, one row each." } },
          },
        ]),
    });
    resetStudioState({ projectConfig: {} });
    await syncExtensionSettingsSections();
    const intro = () => host.querySelector('[part="group-intro"]')?.textContent;
    // No intro of its own: the Integrations sentence stands.
    setSettingsSection("guestbook");
    await navLabels();
    await flush(4);
    expect(intro()).toBe(
      "Turn on what your site needs. Each one adds its own options where you use it.",
    );
    setSettingsSection("visitors");
    await flush(4);
    expect(intro()).toBe("Who signed the guestbook, one row each.");
  });

  test("the parser's Content Types section speaks of content types, not the Integrations pitch", () => {
    // Read from the shipped class descriptor: the words are the extension's, not Studio's.
    const derived = deriveSettingsSection({
      ...guestbookContribution,
      project: { key: "content", title: "Content Types" },
      studio: classDefFrom(contentClass).$studio ?? null,
    });
    expect(derived?.intro).toContain("collection");
    expect(derived?.contribution.settings.entry?.noun).toBe("content type");
  });
});
