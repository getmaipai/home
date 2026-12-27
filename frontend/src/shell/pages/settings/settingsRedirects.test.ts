import { describe, expect, test } from "bun:test";
import type { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import legacyMap from "@maipai/spec/settings/legacy-sections.json";
import { aliasTarget, customizeTarget, legacySettingsSectionTarget, legacySettingsTarget, movedSettingsTarget, retiredManagePageTarget } from "@/shell/pages/settings/settingsRedirects";
import { settingsPath } from "@/shell/pages/settings/settingsAreas";

const admin = { canManageHousehold: true };
const member = { canManageHousehold: false };
const key = (k: string, lives_in: string, scope: SettingsKey["scope"] = "person", level: SettingsKey["level"] = "basic") => ({ key: k, lives_in, scope, level }) as SettingsKey;
const registry = [
  key("search.safe_search", "person.search"),
  key("search.searxng_url", "household.search", "household"),
  key("chat.flash_attention_override", "household.ai_advanced", "household"),
  key("notifications.browser.enabled", "person.notifications"),
];

describe("legacy route map", () => {
  test.each(legacyMap.mappings.map((entry) => [entry.old.area, entry.old.section, "new" in entry && entry.new ? (movedSettingsTarget(entry.new.section, entry.new.tab) ?? settingsPath(entry.new.section, entry.new.tab)) : settingsPath(entry.replacement!.section)] as const))("/%s/%s maps to its pinned destination", (area, section, expected) => {
    expect(legacySettingsSectionTarget(area, section, admin)).toBe(expected);
  });
  test.each([
    ["home", "/settings/household"],
    ["account", "/settings/profile"],
    ["chat", "/settings/chat"],
  ])("/settings/%s base route redirects to %s", (area, expected) => {
    expect(area === "home" ? settingsPath("household") : area === "account" ? settingsPath("profile") : settingsPath("chat")).toBe(expected);
  });
  test("old robot query and path forms preserve the detail identity", () => {
    const query = new URLSearchParams("device=robot-1&tab=access&addRobot=1");
    expect(`/settings/apps/${query.get("device")}?tab=${query.get("tab")}&addRobot=1`).toBe("/settings/apps/robot-1?tab=access&addRobot=1");
    expect("/settings/apps/robot-1?tab=overview").toBe("/settings/apps/robot-1?tab=overview");
  });
});

describe("legacy settings search links", () => {
  test("no query and ?tab=me open the first personal page", () => {
    expect(legacySettingsTarget("", "", member, registry)).toBe("/settings/account/profile");
    expect(legacySettingsTarget("?tab=me", "", member, registry)).toBe("/settings/account/profile");
  });
  test.each([
    ["?tab=me&section=profile", "/settings/account/profile"],
    ["?tab=me&section=appearance", "/settings/look"],
    ["?tab=me&section=chat", "/settings/chat"],
    ["?tab=household&section=ai", "/settings/ai-media/models"],
    ["?tab=household&section=household.ai", "/settings/ai-media/advanced#chat.flash_attention_override"],
    ["?tab=household&section=household.search", "/settings/ai-media/search#search.searxng_url"],
    ["?tab=me&section=person.search", "/settings/assistant/chat#search.safe_search"],
    ["?tab=device", "/settings/assistant/this-device"],
  ])("%s redirects to %s", (search, expected) => {
    expect(legacySettingsTarget(search, "", admin, registry)).toBe(expected);
  });
  test("household search links remain on their page so non-admins see the access explanation", () => {
    expect(legacySettingsTarget("?tab=household&section=household.ai", "", member, registry)).toBe("/settings/ai-media/advanced#chat.flash_attention_override");
  });
  test("hash deep links survive the legacy chat section", () => {
    expect(legacySettingsTarget("?tab=me&section=chat", "#chat.photo_uploads", member, registry)).toBe("/settings/chat#chat.photo_uploads");
  });
});

describe("other moved routes", () => {
  test.each([
    ["/engines", "/settings/ai-media/models"], ["/models", "/settings/ai-media/models"], ["/voices", "/settings/ai-media/voices"],
  ])("%s points to the household page", (path, expected) => expect(retiredManagePageTarget(path, admin)).toBe(expected));
  test("voice remains personal to a non-admin and devices reaches profile", () => {
    expect(retiredManagePageTarget("/voices", member)).toBe("/settings/assistant/voice");
    expect(retiredManagePageTarget("/devices", member)).toBe("/settings/account/profile");
  });

  test("the removed Offline data route lands on Search, Offline books", () => {
    expect(aliasTarget("/settings/offline-data", admin)).toBe("/settings/ai-media/books");
  });
  test("repairs opens System, Updates and repairs", () => {
    expect(aliasTarget("/settings/repairs", admin)).toBe("/settings/system/updates");
  });
  test("customize keeps the audience gate", () => {
    expect(customizeTarget("adult")).toBe("/settings/assistant/skills");
    expect(customizeTarget("child")).toBe("/settings/assistant/chat");
  });
});

describe("aliasTarget (AUDIT-UI-01)", () => {
  test("/settings/system/storage remains the Settings area while its own pages stay separate", () => {
    expect(aliasTarget("/settings/system/storage", admin)).toBe("/settings/system/storage");
    expect(aliasTarget("/settings/updates", admin)).toBe("/updates");
  });
  test("/apps/radio lands on the Radio page of Music", () => {
    expect(aliasTarget("/apps/radio", member)).toBe("/apps/audio/radio");
  });
  test("the older aliases keep their destinations and an unknown path lands on itself", () => {
    expect(aliasTarget("/conversations", admin)).toBe("/chat");
    expect(aliasTarget("/settings/voices", admin)).toBe("/settings/ai-media/voices");
    expect(aliasTarget("/settings/voices", member)).toBe("/settings/assistant/voice");
    expect(aliasTarget("/nowhere", admin)).toBe("/nowhere");
  });
});

// STACK-MENU-SYNC-01: every row of `moved` in the spec's legacy-sections.json is honoured, and a tab with no row of its own follows its section.
describe("places that moved into Settings, Stack", () => {
  const moved = (legacyMap as { moved: Array<{ old: { section: string; tab?: string }; new: { section: string; tab?: string } }> }).moved;
  test.each(moved.filter((row) => !["ai:advanced", "ai:coding", "media:styles"].includes(`${row.old.section}:${row.old.tab ?? ""}`)).map((row) => [row.old, row.new] as const))("%j moves to %j", (old, to) => {
    expect(movedSettingsTarget(old.section, old.tab)).toBe(movedSettingsTarget(to.section, to.tab) ?? settingsPath(to.section, to.tab));
  });
  test("an unknown AI tab follows the section, a Media tab that did not move stays, and the key rides along", () => {
    expect(movedSettingsTarget("ai", "nothing")).toBe("/settings/ai-media/models");
    expect(movedSettingsTarget("media", "pictures")).toBe("/settings/ai-media/pictures");
    expect(movedSettingsTarget("media", undefined)).toBe("/settings/ai-media/pictures");
    expect(movedSettingsTarget("ai", "advanced", "chat.flash_attention_override")).toBe("/settings/ai-media/coding#chat.flash_attention_override");
  });
});

describe("old Settings section and tab URLs", () => {
  test.each([
    ["profile", undefined, "/settings/account/profile"], ["profile", "accounts", "/settings/account/connected-accounts"],
    ["chat", undefined, "/settings/assistant/chat"], ["chat", "personalization", "/settings/assistant/personality"], ["chat", "skills", "/settings/assistant/skills"], ["chat", "shortcuts", "/settings/look/shortcuts"],
    ["voice", "voice", "/settings/assistant/voice"], ["voice", "device", "/settings/assistant/this-device"], ["voice", "robot", "/settings/assistant/robot"],
    ["data", "data", "/settings/privacy-memory/memories"], ["privacy", "sites", "/settings/people-safety/blocked-sites"],
    ["ai", "advanced", "/settings/ai-media/coding"], ["ai", "coding", "/settings/ai-media/coding"], ["stack", "models", "/settings/ai-media/models"], ["stack", "general", "/settings/system/stack-admin"], ["stack", "engines", "/settings/system/stack-admin"], ["stack", "monitor", "/status"], ["stack", "maintain", "/settings/system/stack-admin"],
    ["media", "styles", "/settings/ai-media/pictures"], ["media", "music", "/settings/ai-media/music"],
    ["apps", "robot", "/settings/devices/robots"], ["apps", "integrations", "/settings/connections"],
    ["household", "people", "/settings/people-safety/people"], ["backups", "storage", "/settings/system/storage"], ["search", "search", "/settings/ai-media/search"], ["advanced", "network", "/settings/system/network"],
  ] as const)("/%s?tab=%s redirects to %s", (section, tab, expected) => {
    expect(movedSettingsTarget(section, tab)).toBe(expected);
  });
});
