import { describe, expect, test } from "bun:test";
import { checklistFromFacts, SETUP_CHECKLIST_ITEMS } from "@/lib/setupChecklist";
import { getSettingsAreas } from "@/lib/settingsAreas";
import { FRONTEND_ROUTE_PATTERNS } from "../../../frontend/src/shell/routePatterns";

describe("setup checklist facts", () => {
  test("keeps the existing facts and adds the new facts", () => {
    const items = checklistFromFacts({
      "face-sign-in": false,
      family: true,
      "backup-target": false,
      "phone-or-tablet": true,
      "web-search": true,
      apps: false,
      "away-access": true,
      "backup-key": true,
      voice: false,
      photos: true,
      "remote-engine": false,
    });
    expect(items.map(({ id, done }) => [id, done])).toEqual([
      ["face-sign-in", false],
      ["family", true],
      ["backup-target", false],
      ["phone-or-tablet", true],
      ["web-search", true],
      ["apps", false],
      ["away-access", true],
      ["backup-key", true],
      ["voice", false],
      ["photos", true],
      ["remote-engine", false],
    ]);
    expect(SETUP_CHECKLIST_ITEMS).toHaveLength(11);
  });

  test("omits items the signed-in owner or admin hid", () => {
    const items = checklistFromFacts({
      "face-sign-in": false,
      family: false,
      "backup-target": false,
      "phone-or-tablet": false,
      "web-search": false,
      apps: false,
      "away-access": false,
      "backup-key": false,
      voice: false,
      photos: false,
      "remote-engine": false,
    }, new Set(["voice"]));
    expect(items.map((item) => item.id)).not.toContain("voice");
  });

  test("every setup checklist link names a real Settings page and tab", () => {
    const settings = getSettingsAreas().areas.find((area) => area.id === "settings");
    expect(settings).toBeTruthy();
    const pages = new Map(settings!.sections.map((section) => [section.id, section]));
    for (const item of SETUP_CHECKLIST_ITEMS) {
      const url = new URL(item.open.href, "http://home");
      if (!url.pathname.startsWith("/settings/")) {
        // Not a Settings link: it must be a real app route (":id" stands for a value filled in per person).
        const shape = (path: string) => path.split("/").map((part) => (part.startsWith(":") ? ":" : part)).join("/");
        const known = FRONTEND_ROUTE_PATTERNS.some((pattern) => shape(pattern) === shape(url.pathname));
        expect(known, `${item.id} links to ${url.pathname}, which is not an app route`).toBe(true);
        continue;
      }
      const pageId = url.pathname.split("/")[2];
      expect(pages.has(pageId!), `${item.id} links to missing Settings page ${pageId}`).toBe(true);
      const tab = url.searchParams.get("tab");
      if (tab) expect(pages.get(pageId!)!.tabs?.some((entry) => entry.id === tab), `${item.id} links to missing Settings tab ${tab}`).toBe(true);
    }
  });
});
