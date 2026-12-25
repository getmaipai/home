import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HouseholdRobotsSection } from "./HouseholdRobotsSection";

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

function renderRobot(software: unknown) {
  const robot = { id: "device-test", kind: "robot", name: "Rivet", area: "Kitchen", lastSeenAt: null, createdAt: "2026-10-20T00:00:00.000Z", capabilities: [] };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/devices/robots")) return Response.json([robot]);
    if (url.includes("/install-status")) return Response.json({ hosted: true, enrollment_pending: false });
    if (url.includes("/software")) return Response.json(software);
    if (url.includes("/api/voice/voices")) return Response.json({ voices: [] });
    if (url.includes("/companion")) return Response.json({ controls: "child", companion_id: "", companions: [], home_location_set: true, speaking: { voice_id: "default", source: "home" } });
    return Response.json([]);
  }) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/"]}><Routes><Route path="/" element={<HouseholdRobotsSection detailId="device-test" tab="overview" />} /></Routes></MemoryRouter></QueryClientProvider>);
}

describe("robot software details", () => {
  test("AWAY-LINK-01: the Connection row says how the robot is connected and what its hub link is doing", async () => {
    const view = renderRobot({ firmware: { installed: { version: "0.2.24", at: "2026-10-21T12:00:00.000Z" }, available: "0.2.24", status: "up_to_date" }, bot: { running: "0.2.24", available: "0.2.24", status: "up_to_date" }, checkin: { online: true, lastSeen: "2026-10-21T12:00:00.000Z", ip: "100.81.94.122", rssi: -48, signal: "strong", battery: { level: 87, charging: false }, boot_reason: 1, crash_resets: 0, link_path: "away", link_state: "ws_retry", link_attempt: 2, heap: { internal: 10000, minimum: 9000, psram: 20000 } } });
    await waitFor(() => expect(view.getAllByText("Up to date")).toHaveLength(2));
    expect(view.getByText(/Connected away from home \(through your laptop\)/)).toBeTruthy();
    expect(view.getByText(/The robot is reconnecting to the hub \(try 2\)/)).toBeTruthy();
  });

  test("shows recorded firmware and running Bot versions with their current badges", async () => {
    const view = renderRobot({ firmware: { installed: { version: "0.2.24", at: "2026-10-21T12:00:00.000Z" }, available: "0.2.24", status: "up_to_date" }, bot: { running: "0.2.24", available: "0.2.24", status: "up_to_date" }, checkin: { online: true, lastSeen: "2026-10-21T12:00:00.000Z", ip: "192.168.1.8", rssi: -48, signal: "strong", battery: { level: 87, charging: false }, boot_reason: 1, crash_resets: 0, heap: { internal: 10000, minimum: 9000, psram: 20000 } } });
    await waitFor(() => expect(view.getAllByText("Up to date")).toHaveLength(2));
    expect(view.getByText(/Installed 0\.2\.24, recorded/)).toBeTruthy();
    expect(view.getByText("0.2.24. Ready: 0.2.24.")).toBeTruthy();
    expect(view.getAllByText("Online").length).toBeGreaterThan(0);
    expect(view.getAllByText(/192\.168\.1\.8/)).toHaveLength(2);
    expect(view.getByText(/Wi-Fi strong.*Battery 87%/)).toBeTruthy();
    expect(view.queryByRole("button", { name: "Update firmware" })).toBeNull();
  });

  test("shows the unrecorded state and offers Update firmware only when an update is available", async () => {
    const view = renderRobot({ firmware: { installed: { version: "0.2.9", at: "2026-10-20T12:00:00.000Z" }, available: "0.2.24", status: "update_available" }, bot: { running: "0.2.9", available: "0.2.24", status: "restart_needed" } });
    await waitFor(() => expect(view.getByText(/Installed 0\.2\.9, recorded/)).toBeTruthy());
    expect(view.getByText("Update available")).toBeTruthy();
    expect(view.getByText("Restart needed")).toBeTruthy();
    expect(view.getByRole("button", { name: "Update firmware" })).toBeTruthy();
  });

  test("a test firmware is labelled, shows no Update firmware button and gives the plain reason", async () => {
    const view = renderRobot({ firmware: { installed: { version: "0.2.206-tailnet-rc", at: "2026-11-14T12:00:00.000Z" }, available: "0.2.104", status: "unknown" }, bot: { running: "0.2.104", available: "0.2.104", status: "up_to_date" } });
    await waitFor(() => expect(view.getByText(/Installed 0\.2\.206-tailnet-rc, recorded/)).toBeTruthy());
    expect(view.getByText("Test build")).toBeTruthy();
    expect(view.getByText(/This robot runs a test firmware\. Updating from here is off/)).toBeTruthy();
    expect(view.queryByRole("button", { name: "Update firmware" })).toBeNull();
  });

  test("the last seen line fills in the time and the address (no unfilled placeholders)", async () => {
    const view = renderRobot({ firmware: { installed: { version: "0.2.24", at: "2026-10-21T12:00:00.000Z" }, available: "0.2.24", status: "up_to_date" }, bot: { running: "0.2.24", available: "0.2.24", status: "up_to_date" }, checkin: { online: true, lastSeen: "2026-11-14T22:50:00.000Z", ip: "192.0.2.8", signal: "strong", battery: { level: 80, charging: false } } });
    await waitFor(() => expect(view.getByText(/Last seen .* · IP address 192\.0\.2\.8/)).toBeTruthy());
    expect(view.queryByText(/\{format\}|\{ip\}/)).toBeNull();
  });

  test("shows last seen in the robots list after a device has checked in", async () => {
    const seenAt = new Date(Date.now() - 5 * 60_000).toISOString();
    const robot = { id: "device-test", kind: "robot", name: "Rivet", area: "Kitchen", lastSeenAt: seenAt, createdAt: seenAt, capabilities: [] };
    globalThis.fetch = (async (input: RequestInfo | URL) => String(input).includes("/api/devices/robots") ? Response.json([robot]) : Response.json([])) as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={client}><MemoryRouter><HouseholdRobotsSection /></MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(view.getByText(/Offline, last seen \d{1,2}:\d{2}/)).toBeTruthy());
  });

  test("shows persisted status in the robots list", async () => {
    const robot = { id: "device-test", kind: "robot", name: "Rivet", area: "Kitchen", lastSeenAt: "2026-10-20T00:00:00.000Z", createdAt: "2026-10-20T00:00:00.000Z", capabilities: [] };
    globalThis.fetch = (async (input: RequestInfo | URL) => String(input).includes("/api/devices/robots") ? Response.json([robot]) : Response.json([])) as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={client}><MemoryRouter><HouseholdRobotsSection /></MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(view.getByText(/Offline, last seen \d{1,2}:\d{2}/)).toBeTruthy());
  });

  test("uses the device's persisted last-seen time when check-in memory is empty after restart", async () => {
    const view = renderRobot({ firmware: { installed: null, available: "0.2.24", status: "unknown" }, bot: { running: null, available: "0.2.24", status: "unknown" }, checkin: null, lastSeenAt: "2026-10-21T12:34:00.000Z" });
    await waitFor(() => expect(view.getByText(/Offline, last seen \d{1,2}:\d{2}/)).toBeTruthy());
    expect(view.queryByText("Waiting for the robot to check in.")).toBeNull();
  });

  test("offers Update firmware when the firmware is not recorded, so a flash can be started and recorded", async () => {
    const view = renderRobot({ firmware: { installed: null, available: "0.2.24", status: "unknown" }, bot: { running: null, available: "0.2.24", status: "unknown" }, checkin: null });
    await waitFor(() => expect(view.getByText(/Not recorded\. Ready to install/)).toBeTruthy());
    expect(view.getByRole("button", { name: "Update firmware" })).toBeTruthy();
    expect(view.getByText("Not running. Ready: 0.2.24.")).toBeTruthy();
  });

  test("says Offline with the time it was last seen when the robot stopped checking in", async () => {
    const view = renderRobot({ firmware: { installed: { version: "0.2.24", at: "2026-10-21T12:00:00.000Z" }, available: "0.2.24", status: "up_to_date" }, bot: { running: "0.2.24", available: "0.2.24", status: "up_to_date" }, checkin: { online: false, lastSeen: "2026-10-21T12:00:00.000Z", ip: "192.168.1.8", rssi: -48, signal: "strong", battery: { level: 87, charging: false }, boot_reason: 1, crash_resets: 0, heap: { internal: 10000, minimum: 9000, psram: 20000 } } });
    await waitFor(() => expect(view.getByText(/Offline, last seen \d{1,2}:\d{2}/)).toBeTruthy());
    expect(view.getAllByText("Offline").length).toBeGreaterThan(0);
  });
});

describe("MOOD-01: the care mood rows", () => {
  const moodKey = { key: "robot.mood.sad_after_days", scope: "device", selector: "number", range: { min: 1, max: 60 }, default: 7, label: "Sad face after", help: "How many days with no pat on the head before this robot rests with a sad face. The first pat clears it.", level: "basic", secret: false, lives_in: "robot.hello", honoured_by: ["home", "bot"] };
  const sleepKey = { key: "robot.sleep.auto", scope: "device", selector: "boolean", default: true, label: "Sleep when dark and quiet", help: "Naps when the room is dark.", level: "basic", secret: false, lives_in: "robot.hello", honoured_by: ["home", "bot"] };
  function renderBehaviour(capabilities: string[]) {
    const robot = { id: "device-test", kind: "robot", name: "Rivet", area: "Kitchen", lastSeenAt: null, createdAt: "2026-10-20T00:00:00.000Z", capabilities };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/devices/robots")) return Response.json([robot]);
      if (url.includes("/api/settings/registry")) return Response.json([moodKey, sleepKey]);
      if (url.includes("/api/settings/values") || url.includes("/api/settings?")) return Response.json([{ key: moodKey.key, value: 7, source: "default" }, { key: sleepKey.key, value: true, source: "default" }]);
      if (url.includes("/install-status")) return Response.json({ hosted: false, enrollment_pending: false });
      if (url.includes("/api/voice/voices")) return Response.json({ voices: [] });
      if (url.includes("/companion")) return Response.json({ controls: "child", companion_id: "", companions: [], home_location_set: true, speaking: { voice_id: "default", source: "home" } });
      return Response.json([]);
    }) as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/"]}><Routes><Route path="/" element={<HouseholdRobotsSection detailId="device-test" tab="behaviour" />} /></Routes></MemoryRouter></QueryClientProvider>);
  }

  test("show for a robot that has a care mood", async () => {
    const view = renderBehaviour(["care_mood"]);
    await waitFor(() => expect(view.getByText("Sleep when dark and quiet")).toBeTruthy());
    expect(view.getByText("Sad face after")).toBeTruthy();
  });

  test("stay hidden for a robot without one, while its other rows show", async () => {
    const view = renderBehaviour([]);
    await waitFor(() => expect(view.getByText("Sleep when dark and quiet")).toBeTruthy());
    expect(view.queryByText("Sad face after")).toBeNull();
  });
});

const ownerRole = "owner";

describe("the robot's own Access tab carries the SSH password step", () => {
  function renderAccess(capabilities: string[], rotated: boolean, ipAddress?: string) {
    const robot = { id: "device-gw", kind: "robot", name: "Reachy", ipAddress, area: null, lastSeenAt: null, createdAt: "2026-10-20T00:00:00.000Z", capabilities };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/devices/robots")) return Response.json([robot]);
      if (url.includes("/robot-password-status")) return Response.json({ rotated });
      if (url.includes("/install-status")) return Response.json({ error: "no" }, { status: 404 });
      if (url.includes("/api/voice/voices")) return Response.json({ voices: [] });
      return Response.json([]);
    }) as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/"]}><Routes><Route path="/" element={<HouseholdRobotsSection detailId="device-gw" tab="access" role={ownerRole} />} /></Routes></MemoryRouter></QueryClientProvider>);
  }

  test("a gateway robot (no_vendor_login) whose password is not set shows the rotate form on Access", async () => {
    const view = renderAccess(["no_vendor_login", "mic", "speaker"], false);
    await waitFor(() => expect(view.getByPlaceholderText("Robot's LAN address")).toBeTruthy());
    expect(view.getByRole("button", { name: "Rotate" })).toBeTruthy();
    // Nothing is saved yet, so there is nothing to show.
    expect(view.queryByRole("button", { name: "Show saved robot password" })).toBeNull();
  });

  test("the robot's known address fills the host field", async () => {
    const view = renderAccess([], false, "192.0.2.44");
    await waitFor(() => expect((view.getByPlaceholderText("Robot's LAN address") as HTMLInputElement).value).toBe("192.0.2.44"));
  });

  test("a robot whose password is already set offers a Rotate password button instead of an open form", async () => {
    const view = renderAccess([], true);
    await waitFor(() => expect(view.getByRole("button", { name: "Rotate password" })).toBeTruthy());
    expect(view.queryByPlaceholderText("Robot's LAN address")).toBeNull();
    await waitFor(() => expect(view.getByRole("button", { name: "Show saved robot password" })).toBeTruthy());
  });
});
