import { describe, expect, test } from "bun:test";
import { aliasTarget, movedSettingsTarget } from "@/shell/pages/settings/settingsRedirects";
import { settingsArea } from "@/shell/pages/settings/settingsAreas";

/** Every address of the menu before SETTINGS-RD-05 must land on a section (and page) the ten-page menu has. */
const OLD: Array<[string, string?]> = [
  ["profile"], ["profile", "profile"], ["profile", "accounts"], ["appearance"], ["appearance", "appearance"],
  ["chat"], ["chat", "general"], ["chat", "personalization"], ["chat", "skills"], ["chat", "shortcuts"], ["chat", "coding"],
  ["voice"], ["voice", "voice"], ["voice", "device"], ["voice", "robot"], ["voice", "playback"],
  ["data"], ["data", "data"], ["data", "developer"],
  ["household"], ["household", "people"], ["household", "general"],
  ["privacy"], ["privacy", "privacy"], ["privacy", "sites"],
  ["stack"], ["stack", "general"], ["stack", "models"], ["stack", "engines"], ["stack", "styles"], ["stack", "maintain"],
  ["media"], ["media", "pictures"], ["media", "videos"], ["media", "music"],
  ["home-voice"], ["home-voice", "voices"], ["home-voice", "commands"],
  ["search"], ["search", "search"], ["search", "books"],
  ["apps"], ["apps", "robot"], ["apps", "integrations"],
  ["backups"], ["backups", "storage"], ["backups", "maintenance"],
  ["advanced"], ["advanced", "network"], ["advanced", "checks"], ["advanced", "developer"],
  ["computers"], ["agent-admin-status"], ["agent-accounts"], ["agent-usage"],
];

describe("old settings addresses", () => {
  const sections = settingsArea("settings")!.sections;

  test.each(OLD.map(([section, tab]) => [section, tab ?? null] as const))("/settings/%s (tab %s) lands on a real page", (section, tab) => {
    const target = movedSettingsTarget(section, tab ?? undefined);
    expect(target).toBeDefined();
    const [, , id, page] = target!.split(/[?#]/)[0]!.split("/");
    const found = sections.find((candidate) => candidate.id === id);
    expect(found).toBeDefined();
    if (page) expect(found!.pages?.map((candidate) => candidate.id)).toContain(page);
  });

  test("the Devices page is not treated as an old alias", () => {
    expect(aliasTarget("/settings/devices", { canManageHousehold: true })).toBe("/settings/devices");
  });

  test("profile and robot tab addresses resolve to tab-free detail pages", () => {
    expect(movedSettingsTarget("account/profile", "pin")).toBe("/settings/account/profile/pin");
    expect(movedSettingsTarget("account/profile", "password")).toBe("/settings/account/profile/password");
    expect(movedSettingsTarget("devices", "behaviour", undefined, "robot-1")).toBe("/settings/devices/robot-1/behavior");
  });
});
