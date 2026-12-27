// COMP-07: the household's companion-tone switch sits in the Personality page (the Chat page is at its ten rows), for owners and admins only.
import { describe, expect, test } from "bun:test";
import { SETTINGS_AREAS, placeForGroup } from "./settingsAreas";

describe("companion tone in Settings", () => {
  test("one household card in the Assistant section, admin and above", () => {
    const chat = SETTINGS_AREAS.flatMap((area) => area.sections).find((section) => section.id === "assistant")!;
    const cards = (chat.pages?.find((page) => page.id === "personality")?.cards ?? []).filter((card) => card.group === "household.chat");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ scope: "household", min_role: "admin" });
    expect(placeForGroup("household.chat", "household")).toMatchObject({ section: "assistant", page: "personality" });
  });
});
