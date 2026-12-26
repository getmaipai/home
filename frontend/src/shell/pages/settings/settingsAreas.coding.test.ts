import { describe, expect, test } from "bun:test";
import { audienceAllows, type SettingsViewer } from "@maipai/ui/src/settings/settingsAudience";
import { settingsArea } from "./settingsAreas";

const area = settingsArea("settings")!;
const page = (section: string, id: string) => area.sections.find((s) => s.id === section)!.pages!.find((p) => p.id === id)!;

describe("Coding pages in the unified Settings area", () => {
  test("AI and media and Account expose their declared Coding pages", () => {
    expect(page("ai-media", "coding").cards?.some((card) => card.group === "household.coding")).toBe(true);
    expect(page("account", "coding").view).toBe("account.coding_keys");
    expect(page("account", "coding").cards?.some((card) => card.group === "person.coding")).toBe(true);
  });

  test("household Coding stays admin-only while personal Coding needs the person's grant", () => {
    const ai = area.sections.find((s) => s.id === "ai-media")!;
    const personalCoding = page("account", "coding");
    const admin: SettingsViewer = { role: "admin", band: "adult" };
    const child: SettingsViewer = { role: "child", band: "child" };
    const teen: SettingsViewer = { role: "teen", band: "teen" };
    expect(audienceAllows(admin, ai)).toBe(true);
    expect(audienceAllows(child, ai)).toBe(false);
    expect(audienceAllows(child, page("ai-media", "coding"))).toBe(false);
    expect(audienceAllows(child, personalCoding)).toBe(false);
    expect(audienceAllows(teen, personalCoding)).toBe(false);
    expect(audienceAllows({ ...child, capabilities: ["coding.allowed_for_me"] }, personalCoding)).toBe(true);
  });
});
