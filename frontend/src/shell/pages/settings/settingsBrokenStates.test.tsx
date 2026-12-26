import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import { MemoryRouter } from "react-router-dom";
import { SettingField } from "@/shell/pages/settings/SettingField";
import { SettingsRenderer } from "@/shell/pages/settings/SettingsRenderer";
import { settingsArea } from "@/shell/pages/settings/settingsAreas";
import { api } from "@/lib/api";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { TOOL_BRAKE_SETTINGS_KEYS } from "@maipai/home-backend/src/settings/toolBrakeKeys";

afterEach(cleanup);

describe("broken settings states", () => {
  test("action mode rows show plain state labels instead of raw do and ask values", async () => {
    const keys = TOOL_BRAKE_SETTINGS_KEYS.filter((key) => ["tools.remind.mode", "tools.timer.mode", "tools.house.mode", "tools.lists.mode"].includes(key.key));
    const registry = spyOn(api, "settingsRegistry").mockResolvedValue(keys as never);
    const values = spyOn(api, "settingsValues").mockResolvedValue(keys.map((key, index) => ({ key: key.key, value: index === 2 ? "ask" : "do", source: "default", label: key.label, level: "basic", secret: false })) as never);
    try {
      const view = renderWithQueryClient(<MemoryRouter><SettingsRenderer scope="household" scopeValue="household" only={["household.ai_advanced"]} plainRows /></MemoryRouter>);
      expect(await view.findAllByText("Do it at once")).toHaveLength(3);
      expect(view.getByText("Ask first")).toBeTruthy();
      expect(view.queryByText("do", { exact: true })).toBeNull();
      expect(view.queryByText("ask", { exact: true })).toBeNull();
    } finally { registry.mockRestore(); values.mockRestore(); }
  });

  test("unsupported setting selectors render no row", () => {
    const def = SettingsKey.parse({ key: "test.unsupported", scope: "person", selector: "duration", default: 5, label: "Unsupported field", level: "basic", lives_in: "person.test", honoured_by: ["home"] } as never);
    const setting = { def, resolved: { key: def.key, value: 5, source: "default", label: def.label, level: "basic", secret: false } } as never;
    const view = render(<SettingField setting={setting} onChange={async () => true} onReset={() => {}} />);
    expect(view.queryByText("Unsupported field")).toBeNull();
    expect(view.queryByText("Not supported in this hub version yet.")).toBeNull();
  });

  test("Privacy and memory has no empty Developer tools page", () => {
    const data = settingsArea("settings")?.sections.find((section) => section.id === "privacy-memory");
    expect(data?.pages?.map((page) => page.id)).toEqual(["enrollment", "advanced", "memories"]);
  });
});
