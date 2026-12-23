import { afterEach, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { RobotStatusHistory } from "@/apps/settings/RobotStatusHistory";

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

const reading = { power: { state: "low", volts: 6.6, low: true, battery_level: 0.12 }, health: { state: "ok", note: null }, activity: "awake", agent_version: "0.60.0", firmware_version: null };
const hint = "The last reading was low battery (6.6 volts, 12%), so it most likely ran out of power. Plug it in and switch it on.";
function hub(status: Record<string, unknown>, entries: Record<string, unknown>[]): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    asked.push(url);
    return url.includes("/history") ? Response.json({ device_id: "r1", name: "Rivet", keep_days: 30, entries }) : Response.json(status);
  }) as typeof fetch;
  return asked;
}

test("an offline robot shows Last seen, its last power reading, the likely reason and what changed", async () => {
  const asked = hub(
    { device_id: "r1", name: "Rivet", online: false, last_seen: "2026-12-22T10:00:00.000Z", offline_since: "2026-12-22T10:02:30.000Z", reason_hint: hint, ...reading },
    [
      { at: "2026-12-22T08:00:00.000Z", kind: "online", online: true, ...reading, power: { state: "battery", volts: 7.4, low: false, battery_level: 0.6 } },
      { at: "2026-12-22T08:05:00.000Z", kind: "sample", online: true, ...reading },
      { at: "2026-12-22T09:50:00.000Z", kind: "change", online: true, ...reading },
      { at: "2026-12-22T10:02:30.000Z", kind: "offline", online: false, ...reading },
    ],
  );
  const view = render(<RobotStatusHistory deviceId="r1" />);
  await waitFor(() => expect(view.getByText("Last seen")).toBeTruthy());
  expect(view.getByText("Offline")).toBeTruthy();
  expect(view.getByText("Last power reading")).toBeTruthy();
  expect(view.getByText("Low battery · 6.6 volts · 12%")).toBeTruthy();
  expect(view.getByText(hint)).toBeTruthy();
  expect(view.getByText("Went offline")).toBeTruthy();
  expect(view.getByText("Came online")).toBeTruthy();
  // The five-minute sample is not a change, so three rows show, newest first.
  const rows = view.getByLabelText("Recent changes").querySelectorAll("[data-slot='item-title']");
  expect([...rows].map((row) => row.textContent)).toEqual(["Went offline", "Battery got low", "Came online"]);
  expect(view.getByText("Home keeps each robot's status for 30 days.")).toBeTruthy();
  expect(asked.some((url) => url.includes("/api/devices/r1/status"))).toBe(true);
  expect(asked.some((url) => url.includes("/api/devices/r1/history"))).toBe(true);
});

test("an online robot says it is reporting now and shows no reason", async () => {
  hub({ device_id: "r1", name: "Rivet", online: true, last_seen: new Date().toISOString(), offline_since: null, reason_hint: null, ...reading, power: { state: "plugged", volts: 8.1, low: false, battery_level: 1 } }, []);
  const view = render(<RobotStatusHistory deviceId="r1" />);
  await waitFor(() => expect(view.getByText("Reporting now")).toBeTruthy());
  expect(view.getByText("Online")).toBeTruthy();
  expect(view.getByText("Plugged in · 8.1 volts · 100%")).toBeTruthy();
  expect(view.queryByRole("alert")).toBeNull();
});

test("a robot whose program still reports shows when the robot itself dropped off, not the program's last report", async () => {
  hub({ device_id: "r1", name: "Rivet", online: false, last_seen: "2026-12-22T15:47:00.000Z", offline_since: "2026-12-22T10:13:00.000Z", reason_hint: "Its program is still reporting, but says the robot itself is not connected.", ...reading }, []);
  const view = render(<RobotStatusHistory deviceId="r1" />);
  await waitFor(() => expect(view.getByText("Last seen")).toBeTruthy());
  const row = view.getByText("Last seen").closest("[data-slot='item']")?.textContent ?? "";
  expect(row).toContain(":13");
  expect(row).not.toContain(":47");
});

test("a failed load says what went wrong and what to do", async () => {
  globalThis.fetch = (async () => { throw new TypeError("network"); }) as unknown as typeof fetch;
  const view = render(<RobotStatusHistory deviceId="r1" />);
  await waitFor(() => expect(view.getByRole("alert")).toBeTruthy());
});

test("a robot that sends a pulse shows how it sits, its dock and signal, and names a tip-over and why it went offline", async () => {
  const pulse = { ...reading, power: { state: "battery", volts: 7.2, low: false, critical: false, battery_level: null }, posture: "upright", docked: true, signal: "strong" };
  hub(
    { device_id: "r1", name: "Rivet", online: false, last_seen: "2026-12-22T10:00:00.000Z", offline_since: "2026-12-22T10:00:00.000Z", offline_reason: "lost_wifi", reason_hint: "It most likely lost Wi-Fi.", ...pulse, posture: "on_side", docked: false, signal: "weak" },
    [
      { at: "2026-12-22T08:00:00.000Z", kind: "online", online: true, reason: null, ...pulse },
      { at: "2026-12-22T09:00:00.000Z", kind: "change", online: true, reason: null, ...pulse, docked: false },
      { at: "2026-12-22T09:30:00.000Z", kind: "change", online: true, reason: null, ...pulse, docked: false, posture: "on_side" },
      { at: "2026-12-22T10:01:35.000Z", kind: "offline", online: false, reason: "lost_wifi", ...pulse, docked: false, posture: "on_side", signal: "weak" },
    ],
  );
  const view = render(<RobotStatusHistory deviceId="r1" />);
  await waitFor(() => expect(view.getByText("Last position and signal")).toBeTruthy());
  expect(view.getByText("Off its dock · Lying on its side · Weak Wi-Fi")).toBeTruthy();
  expect(view.getByText("Needs a hand")).toBeTruthy();
  const rows = view.getByLabelText("Recent changes").querySelectorAll("[data-slot='item-title']");
  expect([...rows].map((row) => row.textContent)).toEqual(["Went offline: lost Wi-Fi", "Tipped onto its side", "Left its dock", "Came online"]);
});
