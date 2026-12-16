import { expect, test } from "bun:test";
import { settingsArea, SETTINGS_AREAS } from "@/shell/pages/settings/settingsAreas";
import { SETTINGS_VIEWS } from "@/shell/pages/settings/settingsViews";

test("Privacy and safety shows what it may do without asking, to admins only", () => {
  const section = SETTINGS_AREAS.flatMap((area) => area.sections).find((item) => item.id === "privacy");
  const card = section?.cards?.find((item) => item.view === "home.without_asking");
  expect(card).toMatchObject({ tab: "privacy", min_role: "admin" });
  expect(SETTINGS_VIEWS["home.without_asking"]).toBeDefined();
  expect(settingsArea("settings")).toBeDefined();
});
