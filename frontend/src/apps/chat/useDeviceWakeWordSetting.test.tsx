// UI-SPEED-04: the shell mounts this hook on every page; it must not pull the whole settings registry (359 KB) to learn one switch.
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api, type Roster } from "@/lib/api";
import { useDeviceWakeWordSetting, WAKEWORD_SETTING_KEY } from "@/apps/chat/useDeviceWakeWordSetting";

afterEach(() => { cleanup(); mock.restore(); });

function Probe({ person }: { person: Roster }) {
  const setting = useDeviceWakeWordSetting(person);
  return <span>{setting.loading ? "loading" : `available:${setting.available} enabled:${setting.enabled}`}</span>;
}
const mount = (role: Roster["role"]) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Probe person={{ id: "p1", display_name: "Sage", role } as Roster} /></QueryClientProvider>);
function stub(installed: boolean, values: Array<{ key: string; value: unknown }>) {
  return {
    registry: spyOn(api, "settingsRegistry").mockResolvedValue([{ key: WAKEWORD_SETTING_KEY }] as never),
    assets: spyOn(api, "wakewordStatus").mockResolvedValue({ detectors: [], installed } as never),
    values: spyOn(api, "settingsValues").mockResolvedValue(values as never),
  };
}

describe("useDeviceWakeWordSetting", () => {
  test("no wake-word detector installed: the registry and the device values are never asked for", async () => {
    const calls = stub(false, []);
    const view = mount("owner");
    await waitFor(() => expect(view.getByText("available:false enabled:false")).toBeTruthy());
    expect(calls.registry).not.toHaveBeenCalled();
    expect(calls.values).not.toHaveBeenCalled();
  });

  test("detector installed: the switch comes from the device's own values, with no registry read", async () => {
    const calls = stub(true, [{ key: WAKEWORD_SETTING_KEY, value: true }]);
    const view = mount("owner");
    await waitFor(() => expect(view.getByText("available:true enabled:true")).toBeTruthy());
    expect(calls.registry).not.toHaveBeenCalled();
  });

  test("detector installed but the values do not list the switch: the registry decides, as before", async () => {
    const calls = stub(true, []);
    const view = mount("owner");
    await waitFor(() => expect(view.getByText("available:true enabled:false")).toBeTruthy());
    expect(calls.registry).toHaveBeenCalledTimes(1);
  });

  test("a child asks for nothing", async () => {
    const calls = stub(true, [{ key: WAKEWORD_SETTING_KEY, value: true }]);
    const view = mount("child");
    await waitFor(() => expect(view.getByText("available:false enabled:false")).toBeTruthy());
    expect(calls.assets).not.toHaveBeenCalled();
    expect(calls.registry).not.toHaveBeenCalled();
  });
});
