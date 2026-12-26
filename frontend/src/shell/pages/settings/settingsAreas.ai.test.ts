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
});
