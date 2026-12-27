import { describe, expect, test } from "bun:test";
import { settingsArea } from "./settingsAreas";

describe("AI and media settings (was AI and models)", () => {
  test("has no Manage card: its AI models and Engines links only reopened this page", () => {
    const ai = settingsArea("settings")!.sections.find((section) => section.id === "ai-media")!;
    const cards = [...(ai.cards ?? []), ...(ai.pages ?? []).flatMap((page) => page.cards ?? [])];
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.some((card) => card.label === "Manage")).toBe(false);
    expect(cards.some((card) => card.links?.some((link) => link.href === "/models" || link.href === "/engines"))).toBe(false);
  });
  test("Signed-in devices link points to the existing profile device list", () => {
    const privacy = settingsArea("settings")!.sections.find((section) => section.id === "privacy-memory")!;
    expect(privacy.cards?.flatMap((card) => card.links ?? []).find((link) => link.label === "Signed-in devices")?.href).toBe("/settings/account/profile/devices");
  });
  test("Privacy and memory Advanced contains the expert keys only for admins", () => {
    const advanced = settingsArea("settings")!.sections.find((section) => section.id === "privacy-memory")!.pages!.find((page) => page.id === "advanced")!;
    expect(advanced.min_role).toBe("admin");
    expect(advanced.cards?.map((card) => card.group)).toEqual(["person.security", "household.ai_developer"]);
    expect(advanced.cards?.[1]?.levels).toEqual(["expert"]);
  });
  test("AI and models has one renderer for its heading and Modes content", () => {
    const models = settingsArea("settings")!.sections.find((section) => section.id === "ai-media")!.pages!.find((page) => page.id === "models")!;
    expect(models.cards?.some((card) => ["ai.glance", "ai.always_on"].includes(card.view ?? ""))).toBe(false);
    expect(models.view).toBe("home.engine_admin");
    expect(models.cards?.filter((card) => card.label === "AI and models")).toHaveLength(0);
  });
});
