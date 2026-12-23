import { afterEach, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import { SettingsRenderer } from "@/shell/pages/settings/SettingsRenderer";
import { ApiError, api } from "@/lib/api";

afterEach(cleanup);

const def = (key: string, label: string) => SettingsKey.parse({ key, scope: "household", selector: "boolean", default: false, label, help: label, level: "basic", lives_in: "household.ai_models", honoured_by: ["home"] });
const row = (k: SettingsKey, value: boolean) => ({ key: k.key, value, source: "default", label: k.label, level: "basic", secret: false });

async function setup() {
  const a = def("engines.image.choice", "Pictures");
  const b = def("engines.video.choice", "Videos");
  const registry = spyOn(api, "settingsRegistry").mockResolvedValue([a, b] as never);
  const values = spyOn(api, "settingsValues").mockResolvedValue([row(a, false), row(b, false)] as never);
  const set = spyOn(api, "setSetting").mockRejectedValueOnce(new ApiError("That value is not allowed.", 400));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><MemoryRouter><SettingsRenderer scope="household" scopeValue="household" only={["household.ai_models"]} /></MemoryRouter></QueryClientProvider>);
  return { view, set, restore: () => { registry.mockRestore(); values.mockRestore(); set.mockRestore(); } };
}

test("a rejected save shows its message beside that field, reverts, and leaves other fields alone", async () => {
  const { view, set, restore } = await setup();
  try {
    const pictures = await view.findByRole("switch", { name: "Pictures" });
    const videos = await view.findByRole("switch", { name: "Videos" });
    await act(async () => { fireEvent.click(pictures); });
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toBe("That value is not allowed.");
    expect(pictures.getAttribute("aria-describedby")).toBe(alert.id);
    expect(pictures.getAttribute("aria-checked")).toBe("false");
    expect(videos.hasAttribute("aria-describedby")).toBe(false);
    expect(view.getAllByRole("alert")).toHaveLength(1);
    expect(set).toHaveBeenCalledTimes(1);
  } finally { restore(); }
});

test("the field error clears on the next edit", async () => {
  const { view, set, restore } = await setup();
  try {
    const pictures = await view.findByRole("switch", { name: "Pictures" });
    await act(async () => { fireEvent.click(pictures); });
    await view.findByRole("alert");
    set.mockResolvedValueOnce(row(def("engines.image.choice", "Pictures"), true) as never);
    await act(async () => { fireEvent.click(pictures); });
    await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
    expect(pictures.hasAttribute("aria-describedby")).toBe(false);
  } finally { restore(); }
});
