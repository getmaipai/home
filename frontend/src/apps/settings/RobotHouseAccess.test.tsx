import { afterEach, describe, expect, test, mock, spyOn } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import { RobotHouseAccess } from "@/apps/settings/RobotHouseAccess";

afterEach(() => { cleanup(); mock.restore(); });
const rooms = [
  { id: "kitchen", name: "Kitchen", entities: [{ id: "light.ceiling", name: "Ceiling light", kind: "light", sensitive: null }, { id: "lock.back", name: "Back door", kind: "lock", sensitive: "lock" }] },
  { id: "frigate", name: "Frigate cameras", entities: [{ id: "frigate.driveway_gate", name: "Driveway gate", kind: "camera", sensitive: "camera" }] },
];
const value = (key: string, v: string) => ({ key, value: v, source: "device", secret: false }) as never;
function show(see = "", control = "") {
  spyOn(api, "houseAdminRegistry").mockResolvedValue({ rooms, people: [] });
  spyOn(api, "settingsRegistry").mockResolvedValue([]);
  spyOn(api, "settingsValues").mockResolvedValue([value("device.house.see", see), value("device.house.control", control)]);
  const set = spyOn(api, "setSetting").mockResolvedValue(value("device.house.control", "x"));
  const view = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><RobotHouseAccess deviceId="device-rivet" name="Rivet" /></MemoryRouter></QueryClientProvider>);
  return { view, set };
}

describe("RobotHouseAccess", () => {
  test("a robot with nothing says so and lists the home's rooms and Frigate cameras", async () => {
    const { view } = show();
    await view.findByText("Rivet cannot use anything in the house yet.");
    expect(view.getByText("Kitchen · 2")).toBeTruthy();
    expect(view.getByText("Frigate cameras · 1")).toBeTruthy();
    expect(view.getByLabelText("The whole house").textContent).toContain("Cannot use");
  });
  test("what is already chosen is counted, and a room choice covers its ordinary items but not its lock", async () => {
    const { view } = show("entity:frigate.driveway_gate", "area:kitchen");
    await view.findByText("2 rooms and devices chosen");
    expect(view.getByLabelText("Kitchen").textContent).toContain("Can see and change");
    fireEvent.click(view.getByText("Kitchen · 2"));
    await waitFor(() => expect(view.getByLabelText("Ceiling light (light.ceiling)").textContent).toContain("Can see and change"));
    expect(view.getByLabelText("Back door (lock.back)").textContent).toContain("Cannot use");
    expect(view.getByText("light.ceiling")).toBeTruthy();
    expect(view.getByText(/asks first/)).toBeTruthy();
  });
});
